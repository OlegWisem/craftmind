/**
 * Durable multi-bot team core for CraftMind.
 *
 * A TeamBoard is shared by independently profiled bot processes through one
 * SQLite file. Every operation is a short BEGIN IMMEDIATE transaction, so
 * claims, reservations, transfers, leases and coordinator election serialize
 * across connections/processes. The SQLite file is local team state, never a
 * profile, credential store or chat log.
 *
 * This module deliberately has no mineflayer/network dependency. Callers move
 * the actual player and provide observed receipts; the board enforces policy,
 * bounds, leasing, fencing tokens, locks and stock conservation.
 */
import { DatabaseSync } from "node:sqlite";
import type { Box, Point } from "./world.ts";
import { chestTransferDeltas } from "./chest-transfer.ts";

export const TEAM_ROLES = [
  "owner",
  "builder",
  "gatherer",
  "crafter",
  "scout",
  "coordinator",
] as const;

export const TEAM_SKILLS = [
  "build",
  "gather",
  "craft",
  "deliver",
  "retrieve",
  "farm",
  "inspect",
  "repair",
  "scout",
  "coordinate",
] as const;

export type TeamSkill = (typeof TEAM_SKILLS)[number];
export type BuiltinTeamRole = (typeof TEAM_ROLES)[number];
export type Stock = Record<string, number>;

export const MEMBER_STATUSES = [
  "registered",
  "online",
  "offline",
  "incapacitated",
  "left",
] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const ITEM_RE = /^[a-z0-9_]{1,64}$/;
const DIM_RE = /^[a-z0-9_:-]{1,64}$/;
const CHEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;
const LOCK_RE = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$/;
const ROLE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const MAX_COORD = 30_000_000;
const MAX_MEMBERS = 16;
const MAX_AREAS = 16;
const MAX_CHESTS = 32;
const MAX_STOCK_KEYS = 32;
const MAX_LOCK_ITEMS = 32;

const MEMBER_DEFAULTS = {
  minHealth: 14,
  minFood: 12,
  night: false,
  dimension: "overworld",
  chatRadius: 32,
} as const;

export type MemberChatConfig = {
  persona?: string;
  language?: string;
  radius?: number;
  enabled?: boolean;
};

export type TeamMemberConfig = {
  name: string;
  profileId: string;
  privateStateKey: string;
  role: string;
  skills: TeamSkill[];
  areas: Box[];
  home?: Point;
  dimension?: string;
  minHealth?: number;
  minFood?: number;
  night?: boolean;
  chat?: MemberChatConfig;
};

export type TeamChestConfig = {
  id: string;
  position: Point;
  dimension?: string;
};

export type TeamAccessConfig = {
  owners: string[];
  authorized?: string[];
  allowGuestChat?: boolean;
};

export type TeamSharedConfig = {
  editAreas: Box[];
  protectedAreas?: Box[];
  chests?: TeamChestConfig[];
  overlapGap?: number;
};

export type TeamCoordinatorConfig = {
  eligibleRoles?: string[];
  preferred?: string[];
  leaseMs?: number;
};

export type TeamPolicy = {
  allowSharedEdits?: boolean;
  allowTransfers?: boolean;
  allowLoans?: boolean;
  allowExchange?: boolean;
  maxTransferQuantity?: number;
  maxOfferQuantity?: number;
  maxLoanQuantity?: number;
  taskLeaseMs?: number;
  memberTimeoutMs?: number;
  transferTtlMs?: number;
  reservationTtlMs?: number;
  offerTtlMs?: number;
  maxTasksPerPlan?: number;
  maxTotalTasks?: number;
  maxActiveTransfers?: number;
  maxOffers?: number;
  maxReservations?: number;
};

export type TeamChatConfig = {
  rolePriority?: string[];
};

export type CustomRoleConfig = {
  skills: TeamSkill[];
};

export type TeamConfig = {
  version: 1;
  teamId: string;
  world: string;
  members: TeamMemberConfig[];
  access: TeamAccessConfig;
  shared: TeamSharedConfig;
  policy?: TeamPolicy;
  coordinator?: TeamCoordinatorConfig;
  roles?: Record<string, CustomRoleConfig>;
  chat?: TeamChatConfig;
};

export type NormalizedTeamConfig = Omit<
  TeamConfig,
  | "members"
  | "access"
  | "shared"
  | "policy"
  | "coordinator"
  | "roles"
  | "chat"
> & {
  members: Array<
    Required<Pick<TeamMemberConfig, "minHealth" | "minFood" | "night" | "dimension">> &
      Omit<TeamMemberConfig, "minHealth" | "minFood" | "night" | "dimension">
  >;
  access: { owners: string[]; authorized: string[]; allowGuestChat: boolean };
  shared: {
    editAreas: Box[];
    protectedAreas: Box[];
    chests: Array<{ id: string; position: Point; dimension: string }>;
    overlapGap: number;
  };
  policy: Required<TeamPolicy>;
  coordinator: { eligibleRoles: string[]; preferred: string[]; leaseMs: number };
  roles: Record<string, CustomRoleConfig>;
  chat: { rolePriority: string[] };
};

export type MemberIdentity = { name: string; profileId: string };
export type Registration = MemberIdentity & { privateStateKey: string };
export type Vitals = { health: number; food: number; night: boolean };

export type HeartbeatInput = MemberIdentity & {
  privateStateKey?: string;
  status?: MemberStatus;
  health: number;
  food: number;
  night?: boolean;
  position?: Point;
  dimension?: string;
  busy?: boolean;
  boundsRevision?: number;
  reason?: string;
};

export type MemberView = {
  name: string;
  profileId: string;
  role: string;
  status: MemberStatus;
  online: boolean;
  health: number;
  food: number;
  night: boolean;
  busy: boolean;
  paused: boolean;
  position?: Point;
  dimension: string;
  boundsRevision: number;
  lastSeen: number;
  joinedAt: number;
  reason?: string;
  activeTaskId?: string;
};

export type CoordinatorLease = {
  member: string;
  token: string;
  epoch: number;
  until: number;
  electedAt: number;
};

export type CoordinatorView = {
  member: string;
  epoch: number;
  until: number;
  electedAt: number;
} | null;

export type TaskReservations = {
  stock?: Stock;
  chests?: string[];
  cells?: string[];
  areas?: Box[];
};

export type TaskInput = {
  id: string;
  kind: TeamSkill;
  phase?: string;
  priority?: number;
  skills?: TeamSkill[];
  area: Box;
  target?: Point;
  product?: string;
  quantity?: number;
  after?: string[];
  project?: string;
  section?: string;
  expected?: string;
  worker?: string;
  dimension?: string;
  reservations?: TaskReservations;
};

export type PlanInput = {
  id: string;
  title?: string;
  priority?: number;
  createdBy?: string;
  tasks: TaskInput[];
};

export type PlanView = {
  id: string;
  title?: string;
  priority: number;
  createdBy?: string;
  createdAt: number;
  taskIds: string[];
};

export type TaskStatus = "pending" | "running" | "review" | "done" | "cancelled";

export type TaskView = {
  id: string;
  planId: string;
  kind: TeamSkill;
  phase?: string;
  priority: number;
  skills: TeamSkill[];
  area: Box;
  target?: Point;
  product?: string;
  quantity?: number;
  after: string[];
  project?: string;
  section?: string;
  expected?: string;
  dimension?: string;
  assignedTo?: string;
  reservations: {
    stock: Stock;
    chests: string[];
    cells: string[];
    areas: Box[];
  };
  status: TaskStatus;
  worker?: string;
  epoch: number;
  attempts: number;
  leaseUntil?: number;
  progress?: string;
  detail?: string;
  evidence?: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  checkpoint?: ChestTransferCheckpoint;
  checkpointBlocked?: string;
};

export type TaskTicket = {
  taskId: string;
  worker: string;
  token: string;
  epoch: number;
  leaseUntil: number;
  task: TaskView;
};

export type ChestTransferCheckpoint = {
  direction: "deliver" | "retrieve";
  chestId: string;
  worker: string;
  item: string;
  itemType?: number;
  itemMetadata?: number | null;
  quantity: number;
  chestBefore: number;
  carriedBefore: number;
  token: string;
  epoch: number;
  createdAt: number;
  verifiedMoved?: number;
  verifiedRemaining?: number;
  verifiedAt?: number;
};

export type ChestCheckpointInput = {
  chestId: string;
  item: string;
  itemType?: number;
  itemMetadata?: number | null;
  chestBefore: number;
  carriedBefore: number;
};

export type ChestVerificationInput = {
  chestId: string;
  item: string;
  itemType?: number;
  itemMetadata?: number | null;
  chestNow: number;
  carriedNow: number;
};

export type ChestVerification = {
  ok: true;
  moved: number;
  remaining: number;
  complete: boolean;
  checkpoint: ChestTransferCheckpoint;
};

export type ReservationTicket = {
  reservationId: string;
  member: string;
  kind: "stock" | "chest";
  token: string;
  until: number;
  items?: Stock;
  chestId?: string;
};

export type TransferEndpoint =
  | { kind: "stock" }
  | { kind: "chest"; chestId: string }
  | { kind: "member"; member: string }
  | { kind: "drop"; position: Point; dimension?: string };

export type TransferPreconditions = {
  sourceAtLeast?: number;
  destinationCapacity?: number;
};

export type TransferReceipt = {
  transferId: string;
  item: string;
  count: number;
  sourceBefore: number;
  sourceAfter: number;
  destinationBefore: number;
  destinationAfter: number;
  destinationCapacity?: number;
  observedAt: number;
  evidence?: string;
};

export type TransferStatus = "open" | "review" | "confirmed" | "partial" | "failed";

export type TransferView = {
  id: string;
  provider: string;
  receiver?: string;
  item: string;
  count: number;
  source: TransferEndpoint;
  destination: TransferEndpoint;
  preconditions: TransferPreconditions;
  locks: string[];
  status: TransferStatus;
  createdAt: number;
  updatedAt: number;
  until: number;
  epoch: number;
  attempts: number;
  confirmedCount?: number;
  lastError?: string;
  evidence?: string;
  receipt?: TransferReceipt;
  movedAt?: number;
};

export type TransferPlan = {
  transfer: TransferView;
  token: string;
};

export type PlanTransferInput = {
  id?: string;
  provider: MemberIdentity;
  receiver?: MemberIdentity;
  item: string;
  count: number;
  source: TransferEndpoint;
  destination: TransferEndpoint;
  preconditions?: TransferPreconditions;
  ttlMs?: number;
};

export type ConfirmTransferInput = {
  transferId: string;
  token: string;
  provider: MemberIdentity;
  receiver?: MemberIdentity;
  receipt: TransferReceipt;
};

export type FailTransferInput = {
  transferId: string;
  token: string;
  provider: MemberIdentity;
  receiver?: MemberIdentity;
  reason: string;
  retryable?: boolean;
  receipt?: TransferReceipt;
};

export type ReconcileTransferInput = {
  transferId: string;
  provider: MemberIdentity;
  receiver?: MemberIdentity;
  outcome: "not-moved" | "moved" | "partial";
  movedCount?: number;
  token?: string;
  receipt?: TransferReceipt;
  evidence: string;
};

export type OfferKind = "give" | "take" | "loan" | "exchange";
export type OfferStatus = "open" | "accepted" | "declined" | "cancelled" | "expired";

export type CreateOfferInput = {
  id?: string;
  kind: OfferKind;
  from: MemberIdentity;
  to?: string;
  items: Stock;
  want?: Stock;
  note?: string;
  ttlMs?: number;
  dueAt?: number;
};

export type OfferView = {
  id: string;
  kind: OfferKind;
  from: string;
  to?: string;
  items: Stock;
  want?: Stock;
  note?: string;
  status: OfferStatus;
  createdAt: number;
  expiresAt: number;
  dueAt?: number;
  acceptedBy?: string;
  acceptedAt?: number;
};

export type LoanView = {
  id: string;
  offerId: string;
  lender: string;
  borrower: string;
  items: Stock;
  repayment: Stock;
  dueAt?: number;
  status: "open" | "repaid";
  createdAt: number;
};

export type TeamControlView = {
  paused: boolean;
  halted: boolean;
  actor?: string;
  reason?: string;
  updatedAt: number;
};

export type TeamEvent = {
  seq: number;
  at: number;
  kind: string;
  member: string;
  detail: string;
};

export type TeamStatus = {
  teamId: string;
  world: string;
  control: TeamControlView;
  paused: boolean;
  halted: boolean;
  coordinator: CoordinatorView;
  members: MemberView[];
  stock: Stock;
  free: Stock;
  holds: Stock;
  plans: PlanView[];
  tasks: TaskView[];
  reservations: ReservationView[];
  transfers: TransferView[];
  offers: OfferView[];
  loans: LoanView[];
};

export type ReservationView = {
  id: string;
  kind: "stock" | "chest";
  member: string;
  items?: Stock;
  chestId?: string;
  status: "active" | "released" | "expired" | "consumed";
  reason?: string;
  createdAt: number;
  until: number;
};

export type TeamBoardOptions = {
  clock?: () => number;
};

export function validBox(box: unknown): box is Box {
  return (
    Array.isArray(box) &&
    box.length === 6 &&
    box.every(
      (v) => typeof v === "number" && Number.isSafeInteger(v) && Math.abs(v) <= MAX_COORD,
    ) &&
    box.slice(0, 3).every((v, i) => v <= box[i + 3]!)
  );
}

export function validPoint(point: unknown): point is Point {
  return (
    Array.isArray(point) &&
    point.length === 3 &&
    point.every(
      (v) => typeof v === "number" && Number.isSafeInteger(v) && Math.abs(v) <= MAX_COORD,
    )
  );
}

export function boxContainsBox(outer: Box, inner: Box) {
  return [0, 1, 2].every(
    (i) => outer[i]! <= inner[i]! && outer[i + 3]! >= inner[i + 3]!,
  );
}

export function boxContainsPoint(box: Box, point: Point) {
  return [0, 1, 2].every(
    (i) => point[i]! >= box[i]! && point[i]! <= box[i + 3]!,
  );
}

export function boxesOverlap(a: Box, b: Box, gap = 0) {
  return [0, 1, 2].every(
    (i) => a[i]! <= b[i + 3]! + gap && a[i + 3]! + gap >= b[i]!,
  );
}

export function validateStock(
  stock: unknown,
  options: { allowZero?: boolean; maxCount?: number } = {},
): Stock {
  const allowZero = options.allowZero ?? true;
  const maxCount = options.maxCount ?? 1_000_000;
  if (!stock || typeof stock !== "object" || Array.isArray(stock))
    throw Error("invalid stock ledger");
  const entries = Object.entries(stock as Record<string, unknown>);
  if (entries.length > MAX_STOCK_KEYS) throw Error("too many stock items");
  const out: Stock = {};
  for (const [item, raw] of entries) {
    if (!ITEM_RE.test(item)) throw Error("invalid item id " + item);
    if (
      typeof raw !== "number" ||
      !Number.isSafeInteger(raw) ||
      raw < (allowZero ? 0 : 1) ||
      raw > maxCount
    )
      throw Error("invalid stock count for " + item);
    out[item] = raw;
  }
  const sorted: Stock = {};
  for (const key of Object.keys(out).sort()) sorted[key] = out[key]!;
  return sorted;
}

function stockSum(a: Stock, b: Stock): Stock {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    out[k] = (out[k] ?? 0) + v;
    if (out[k]! > 1_000_000) throw Error("stock count overflow");
  }
  return validateStock(out);
}

function stockSubtract(a: Stock, b: Stock): Stock {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const next = (out[k] ?? 0) - v;
    if (next < 0) throw Error("insufficient stock for " + k);
    if (next === 0) delete out[k];
    else out[k] = next;
  }
  return validateStock(out);
}

function sameStock(a: Stock, b: Stock) {
  const ak = Object.keys(a).sort();
  const bk = Object.keys(b).sort();
  return (
    ak.length === bk.length &&
    ak.every((k, i) => k === bk[i] && a[k] === b[k])
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function assertObject(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw Error("invalid " + label);
  return value;
}

function assertKeys(obj: Record<string, unknown>, allowed: readonly string[], label: string) {
  for (const key of Object.keys(obj))
    if (!allowed.includes(key)) throw Error("unexpected field " + key + " in " + label);
}

function assertName(value: unknown, label: string): string {
  if (typeof value !== "string" || !NAME_RE.test(value))
    throw Error("invalid Minecraft name in " + label);
  return value;
}

function assertId(value: unknown, label: string): string {
  if (typeof value !== "string" || !ID_RE.test(value))
    throw Error("invalid id in " + label);
  return value;
}

function assertDimension(value: unknown, label: string): string {
  if (typeof value !== "string" || !DIM_RE.test(value))
    throw Error("invalid dimension in " + label);
  return value;
}

function assertInt(value: unknown, min: number, max: number, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw Error("invalid " + label);
  return value;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function memberIdentity(
  config: TeamConfig,
  identity: MemberIdentity,
): MemberIdentity {
  if (!isPlainObject(identity)) throw Error("member identity required");
  assertName(identity.name, "identity");
  if (typeof identity.profileId !== "string" || !ID_RE.test(identity.profileId))
    throw Error("invalid profile identity");
  const member = config.members.find((m) => m.name === identity.name);
  if (!member) throw Error("unknown member " + identity.name);
  if (member.profileId !== identity.profileId)
    throw Error("profile identity mismatch for " + identity.name);
  return { name: member.name, profileId: member.profileId };
}

/**
 * Validate a team file strictly. Extra fields (including credential/chat-log
 * shaped fields) are rejected. Returns a canonical copy with defaults applied.
 */
export function validateTeamConfig(raw: unknown): NormalizedTeamConfig {
  const config = assertObject(raw, "team config");
  assertKeys(
    config,
    [
      "version",
      "teamId",
      "world",
      "members",
      "access",
      "shared",
      "policy",
      "coordinator",
      "roles",
      "chat",
    ],
    "team config",
  );
  if (config.version !== 1) throw Error("unsupported team config version");
  const teamId = assertId(config.teamId, "teamId");
  const world = assertId(config.world, "world");

  const rolesIn = config.roles === undefined ? {} : assertObject(config.roles, "roles");
  if (Object.keys(rolesIn).length > 8) throw Error("too many custom roles");
  const roles: Record<string, CustomRoleConfig> = {};
  for (const [name, value] of Object.entries(rolesIn)) {
    if (!ROLE_RE.test(name) || (TEAM_ROLES as readonly string[]).includes(name))
      throw Error("invalid custom role " + name);
    const role = assertObject(value, "custom role");
    assertKeys(role, ["skills"], "custom role");
    if (!Array.isArray(role.skills) || !role.skills.length)
      throw Error("custom role needs skills");
    const skills = role.skills.map((s) => {
      if (typeof s !== "string" || !(TEAM_SKILLS as readonly string[]).includes(s))
        throw Error("unsupported skill " + String(s));
      return s as TeamSkill;
    });
    if (new Set(skills).size !== skills.length)
      throw Error("duplicate skills in role " + name);
    roles[name] = { skills };
  }
  const roleNames = new Set<string>([...TEAM_ROLES, ...Object.keys(roles)]);

  if (!Array.isArray(config.members) || !config.members.length)
    throw Error("team needs at least one member");
  if (config.members.length > MAX_MEMBERS) throw Error("too many team members");
  const memberNames = new Set<string>();
  const profileIds = new Set<string>();
  const privateKeys = new Set<string>();
  const members: NormalizedTeamConfig["members"] = [];
  for (const rawMember of config.members) {
    const member = assertObject(rawMember, "member");
    assertKeys(
      member,
      [
        "name",
        "profileId",
        "privateStateKey",
        "role",
        "skills",
        "areas",
        "home",
        "dimension",
        "minHealth",
        "minFood",
        "night",
        "chat",
      ],
      "member",
    );
    const name = assertName(member.name, "member name");
    const key = name.toLowerCase();
    if (memberNames.has(key)) throw Error("duplicate member name " + name);
    memberNames.add(key);
    const profileId = assertId(member.profileId, "profileId");
    if (profileIds.has(profileId.toLowerCase()))
      throw Error("duplicate profileId " + profileId);
    profileIds.add(profileId.toLowerCase());
    const privateStateKey = assertId(member.privateStateKey, "privateStateKey");
    if (privateKeys.has(privateStateKey.toLowerCase()))
      throw Error("duplicate privateStateKey");
    privateKeys.add(privateStateKey.toLowerCase());
    if (typeof member.role !== "string" || !roleNames.has(member.role))
      throw Error("unsupported role " + String(member.role));
    const role = member.role;
    if (!Array.isArray(member.skills) || !member.skills.length)
      throw Error("member needs skills");
    const skills: TeamSkill[] = [];
    for (const skill of member.skills) {
      if (typeof skill !== "string" || !(TEAM_SKILLS as readonly string[]).includes(skill))
        throw Error("unsupported skill " + String(skill));
      if (skills.includes(skill as TeamSkill)) throw Error("duplicate skill " + skill);
      skills.push(skill as TeamSkill);
    }
    if (roles[role] && !skills.every((s) => roles[role]!.skills.includes(s)))
      throw Error("skill not allowed by role " + role);
    if (!Array.isArray(member.areas) || !member.areas.length)
      throw Error("member needs authorized areas");
    if (member.areas.length > MAX_AREAS) throw Error("too many member areas");
    const areas: Box[] = [];
    for (const box of member.areas) {
      if (!validBox(box)) throw Error("invalid area for " + name);
      if (areas.some((a) => boxesOverlap(a, box, 0) && a.every((v, i) => v === box[i])))
        throw Error("duplicate member area");
      areas.push([...box] as Box);
    }
    let home: Point | undefined;
    if (member.home !== undefined) {
      if (!validPoint(member.home)) throw Error("invalid home for " + name);
      if (!areas.some((a) => boxContainsPoint(a, member.home as Point)))
        throw Error("home outside authorized areas for " + name);
      home = [...member.home] as Point;
    }
    const dimension =
      member.dimension === undefined
        ? MEMBER_DEFAULTS.dimension
        : assertDimension(member.dimension, "member dimension");
    const minHealth =
      member.minHealth === undefined
        ? MEMBER_DEFAULTS.minHealth
        : (() => {
            if (
              typeof member.minHealth !== "number" ||
              !Number.isFinite(member.minHealth) ||
              member.minHealth <= 0 ||
              member.minHealth > 20
            )
              throw Error("invalid minHealth for " + name);
            return member.minHealth;
          })();
    const minFood =
      member.minFood === undefined
        ? MEMBER_DEFAULTS.minFood
        : (() => {
            if (
              typeof member.minFood !== "number" ||
              !Number.isFinite(member.minFood) ||
              member.minFood <= 0 ||
              member.minFood > 20
            )
              throw Error("invalid minFood for " + name);
            return member.minFood;
          })();
    let night: boolean = MEMBER_DEFAULTS.night;
    if (member.night !== undefined) {
      if (typeof member.night !== "boolean") throw Error("invalid night policy");
      night = member.night;
    }
    let chat: MemberChatConfig | undefined;
    if (member.chat !== undefined) {
      const c = assertObject(member.chat, "member chat");
      assertKeys(c, ["persona", "language", "radius", "enabled"], "member chat");
      chat = {};
      if (c.persona !== undefined) {
        if (
          typeof c.persona !== "string" ||
          !c.persona.trim() ||
          c.persona.length > 240
        )
          throw Error("invalid chat persona");
        chat.persona = c.persona.trim();
      }
      if (c.language !== undefined) {
        if (typeof c.language !== "string" || !/^[A-Za-z0-9_-]{1,24}$/.test(c.language))
          throw Error("invalid chat language");
        chat.language = c.language;
      }
      if (c.radius !== undefined) {
        chat.radius = assertInt(c.radius, 1, 256, "chat radius");
      }
      if (c.enabled !== undefined) {
        if (typeof c.enabled !== "boolean") throw Error("invalid chat enabled flag");
        chat.enabled = c.enabled;
      }
    }
    members.push({
      name,
      profileId,
      privateStateKey,
      role,
      skills,
      areas,
      ...(home ? { home } : {}),
      dimension,
      minHealth,
      minFood,
      night,
      ...(chat ? { chat } : {}),
    });
  }

  const accessIn = assertObject(config.access, "access");
  assertKeys(accessIn, ["owners", "authorized", "allowGuestChat"], "access");
  const parsePlayers = (value: unknown, label: string, required: boolean) => {
    if (value === undefined && !required) return [] as string[];
    if (!Array.isArray(value)) throw Error("invalid " + label);
    if (value.length > 32) throw Error("too many " + label);
    const out: string[] = [];
    for (const raw of value) {
      const name = assertName(raw, label);
      if (out.some((n) => n.toLowerCase() === name.toLowerCase()))
        throw Error("duplicate " + label + " " + name);
      if (memberNames.has(name.toLowerCase()))
        throw Error("external player overlaps team member " + name);
      out.push(name);
    }
    return out;
  };
  const owners = parsePlayers(accessIn.owners, "owners", true);
  if (!owners.length) throw Error("at least one owner is required");
  const authorized = parsePlayers(accessIn.authorized, "authorized players", false);
  if (
    authorized.some((a) => owners.some((o) => o.toLowerCase() === a.toLowerCase()))
  )
    throw Error("owner and authorized player lists overlap");
  if (
    accessIn.allowGuestChat !== undefined &&
    typeof accessIn.allowGuestChat !== "boolean"
  )
    throw Error("invalid guest chat policy");

  const sharedIn = assertObject(config.shared, "shared");
  assertKeys(
    sharedIn,
    ["editAreas", "protectedAreas", "chests", "overlapGap"],
    "shared",
  );
  if (!Array.isArray(sharedIn.editAreas) || sharedIn.editAreas.length > MAX_AREAS)
    throw Error("invalid shared edit areas");
  const editAreas: Box[] = [];
  for (const box of sharedIn.editAreas) {
    if (!validBox(box)) throw Error("invalid shared edit area");
    editAreas.push([...box] as Box);
  }
  let protectedAreas: Box[] = [];
  if (sharedIn.protectedAreas !== undefined) {
    if (
      !Array.isArray(sharedIn.protectedAreas) ||
      sharedIn.protectedAreas.length > 32
    )
      throw Error("invalid protected areas");
    for (const box of sharedIn.protectedAreas) {
      if (!validBox(box)) throw Error("invalid protected area");
      protectedAreas.push([...box] as Box);
    }
  }
  for (const edit of editAreas)
    for (const guard of protectedAreas)
      if (boxesOverlap(edit, guard, 0))
        throw Error("protected area overlaps shared edit area");
  let overlapGap = 2;
  if (sharedIn.overlapGap !== undefined) {
    overlapGap = assertInt(sharedIn.overlapGap, 0, 16, "overlap gap");
  }
  const chests: Array<{ id: string; position: Point; dimension: string }> = [];
  if (sharedIn.chests !== undefined) {
    if (!Array.isArray(sharedIn.chests) || sharedIn.chests.length > MAX_CHESTS)
      throw Error("invalid shared chests");
    for (const rawChest of sharedIn.chests) {
      const chest = assertObject(rawChest, "shared chest");
      assertKeys(chest, ["id", "position", "dimension"], "shared chest");
      if (typeof chest.id !== "string" || !CHEST_ID_RE.test(chest.id))
        throw Error("invalid chest id");
      if (chests.some((c) => c.id === chest.id)) throw Error("duplicate chest id");
      if (!validPoint(chest.position)) throw Error("invalid chest position");
      const position = [...chest.position] as Point;
      const dimension =
        chest.dimension === undefined
          ? "overworld"
          : assertDimension(chest.dimension, "chest dimension");
      if (!editAreas.some((a) => boxContainsPoint(a, position)))
        throw Error("chest outside shared edit area");
      if (protectedAreas.some((a) => boxContainsPoint(a, position)))
        throw Error("chest in protected area");
      if (
        chests.some(
          (c) =>
            c.dimension === dimension &&
            c.position.every((v, i) => v === position[i]),
        )
      )
        throw Error("duplicate chest position");
      chests.push({ id: chest.id, position, dimension });
    }
  }

  const policyIn = config.policy === undefined ? {} : assertObject(config.policy, "policy");
  assertKeys(
    policyIn,
    [
      "allowSharedEdits",
      "allowTransfers",
      "allowLoans",
      "allowExchange",
      "maxTransferQuantity",
      "maxOfferQuantity",
      "maxLoanQuantity",
      "taskLeaseMs",
      "memberTimeoutMs",
      "transferTtlMs",
      "reservationTtlMs",
      "offerTtlMs",
      "maxTasksPerPlan",
      "maxTotalTasks",
      "maxActiveTransfers",
      "maxOffers",
      "maxReservations",
    ],
    "policy",
  );
  const bool = (key: keyof TeamPolicy, fallback = false) => {
    const value = policyIn[key];
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") throw Error("invalid policy " + key);
    return value;
  };
  const intPolicy = (
    key: keyof TeamPolicy,
    fallback: number,
    min: number,
    max: number,
  ) => {
    const value = policyIn[key];
    if (value === undefined) return fallback;
    return assertInt(value, min, max, "policy " + key);
  };
  const policy: Required<TeamPolicy> = {
    allowSharedEdits: bool("allowSharedEdits"),
    allowTransfers: bool("allowTransfers"),
    allowLoans: bool("allowLoans"),
    allowExchange: bool("allowExchange"),
    maxTransferQuantity: intPolicy("maxTransferQuantity", 256, 1, 100_000),
    maxOfferQuantity: intPolicy("maxOfferQuantity", 256, 1, 100_000),
    maxLoanQuantity: intPolicy("maxLoanQuantity", 64, 1, 100_000),
    taskLeaseMs: intPolicy("taskLeaseMs", 20_000, 1_000, 300_000),
    memberTimeoutMs: intPolicy("memberTimeoutMs", 15_000, 1_000, 300_000),
    transferTtlMs: intPolicy("transferTtlMs", 20_000, 1_000, 300_000),
    reservationTtlMs: intPolicy("reservationTtlMs", 20_000, 1_000, 300_000),
    offerTtlMs: intPolicy("offerTtlMs", 30_000, 1_000, 300_000),
    maxTasksPerPlan: intPolicy("maxTasksPerPlan", 64, 1, 256),
    maxTotalTasks: intPolicy("maxTotalTasks", 512, 1, 2_000),
    maxActiveTransfers: intPolicy("maxActiveTransfers", 128, 1, 512),
    maxOffers: intPolicy("maxOffers", 128, 1, 512),
    maxReservations: intPolicy("maxReservations", 128, 1, 512),
  };

  const coordIn =
    config.coordinator === undefined
      ? {}
      : assertObject(config.coordinator, "coordinator");
  assertKeys(coordIn, ["eligibleRoles", "preferred", "leaseMs"], "coordinator");
  let eligibleRoles = ["coordinator", "owner"];
  if (coordIn.eligibleRoles !== undefined) {
    if (
      !Array.isArray(coordIn.eligibleRoles) ||
      !coordIn.eligibleRoles.length ||
      coordIn.eligibleRoles.length > roleNames.size
    )
      throw Error("invalid coordinator roles");
    eligibleRoles = [];
    for (const role of coordIn.eligibleRoles) {
      if (typeof role !== "string" || !roleNames.has(role))
        throw Error("unknown coordinator role");
      if (eligibleRoles.includes(role)) throw Error("duplicate coordinator role");
      eligibleRoles.push(role);
    }
  }
  if (!members.some((m) => eligibleRoles.includes(m.role)))
    throw Error("no member eligible to coordinate");
  let preferred: string[] = [];
  if (coordIn.preferred !== undefined) {
    if (!Array.isArray(coordIn.preferred) || coordIn.preferred.length > MAX_MEMBERS)
      throw Error("invalid coordinator preference");
    for (const name of coordIn.preferred) {
      if (typeof name !== "string" || !members.some((m) => m.name === name))
        throw Error("coordinator preference must name a member");
      if (preferred.includes(name)) throw Error("duplicate coordinator preference");
      preferred.push(name);
    }
  }
  const coordLeaseMs =
    coordIn.leaseMs === undefined
      ? 15_000
      : assertInt(coordIn.leaseMs, 1_000, 300_000, "coordinator lease");

  const fullRoleOrder = [
    "owner",
    "coordinator",
    "builder",
    "gatherer",
    "crafter",
    "scout",
    ...Object.keys(roles).sort(),
  ];
  let rolePriority = fullRoleOrder;
  if (config.chat !== undefined) {
    const chatIn = assertObject(config.chat, "chat");
    assertKeys(chatIn, ["rolePriority"], "chat");
    if (chatIn.rolePriority !== undefined) {
      if (
        !Array.isArray(chatIn.rolePriority) ||
        !chatIn.rolePriority.length ||
        chatIn.rolePriority.length > fullRoleOrder.length
      )
        throw Error("invalid chat role priority");
      const order: string[] = [];
      for (const role of chatIn.rolePriority) {
        if (typeof role !== "string" || !roleNames.has(role))
          throw Error("unknown chat role");
        if (order.includes(role)) throw Error("duplicate chat role");
        order.push(role);
      }
      for (const role of fullRoleOrder)
        if (!order.includes(role)) order.push(role);
      rolePriority = order;
    }
  }

  return {
    version: 1,
    teamId,
    world,
    members,
    access: {
      owners,
      authorized,
      allowGuestChat: accessIn.allowGuestChat === true,
    },
    shared: { editAreas, protectedAreas, chests, overlapGap },
    policy,
    coordinator: { eligibleRoles, preferred, leaseMs: coordLeaseMs },
    roles,
    chat: { rolePriority },
  };
}

// ---------------------------------------------------------------------------
// Internal durable state
// ---------------------------------------------------------------------------

type MemberRecord = {
  name: string;
  profileId: string;
  privateStateKey: string;
  status: MemberStatus;
  joinedAt: number;
  lastSeen: number;
  health: number;
  food: number;
  night: boolean;
  busy: boolean;
  paused: boolean;
  dimension: string;
  boundsRevision: number;
  position?: Point;
  reason?: string;
};

type TaskRecord = {
  id: string;
  planId: string;
  sequence: number;
  kind: TeamSkill;
  phase?: string;
  priority: number;
  skills: TeamSkill[];
  area: Box;
  target?: Point;
  product?: string;
  quantity?: number;
  after: string[];
  project?: string;
  section?: string;
  expected?: string;
  dimension?: string;
  reservations: {
    stock: Stock;
    chests: string[];
    cells: string[];
    areas: Box[];
  };
  assignedTo?: string;
  status: TaskStatus;
  worker?: string;
  token?: string;
  epoch: number;
  attempts: number;
  leaseUntil?: number;
  progress?: string;
  detail?: string;
  evidence?: string;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  checkpoint?: ChestTransferCheckpoint;
  checkpointBlocked?: string;
};

type PlanRecord = {
  id: string;
  title?: string;
  priority: number;
  createdBy?: string;
  createdAt: number;
  taskIds: string[];
};

type CoordinatorRecord = CoordinatorLease;

type ReservationRecord = {
  id: string;
  kind: "stock" | "chest";
  member: string;
  items?: Stock;
  chestId?: string;
  token: string;
  status: "active" | "released" | "expired" | "consumed";
  reason?: string;
  createdAt: number;
  until: number;
};

type TransferRecord = {
  id: string;
  provider: string;
  receiver?: string;
  item: string;
  count: number;
  source: TransferEndpoint;
  destination: TransferEndpoint;
  preconditions: TransferPreconditions;
  locks: string[];
  token?: string;
  status: TransferStatus;
  createdAt: number;
  updatedAt: number;
  until: number;
  epoch: number;
  attempts: number;
  confirmedCount?: number;
  lastError?: string;
  evidence?: string;
  receipt?: TransferReceipt;
  movedAt?: number;
};

type OfferRecord = {
  id: string;
  kind: OfferKind;
  from: string;
  to?: string;
  items: Stock;
  want?: Stock;
  note?: string;
  status: OfferStatus;
  createdAt: number;
  expiresAt: number;
  dueAt?: number;
  acceptedBy?: string;
  acceptedAt?: number;
};

type LoanRecord = {
  id: string;
  offerId: string;
  lender: string;
  borrower: string;
  items: Stock;
  repayment: Stock;
  dueAt?: number;
  status: "open" | "repaid";
  createdAt: number;
};

type TeamState = {
  version: 1;
  config: NormalizedTeamConfig;
  control: TeamControlView;
  stock: Stock;
  members: Record<string, MemberRecord>;
  coordinator: CoordinatorRecord | null;
  coordinatorEpoch: number;
  plans: PlanRecord[];
  tasks: TaskRecord[];
  reservations: ReservationRecord[];
  transfers: TransferRecord[];
  offers: OfferRecord[];
  loans: LoanRecord[];
  counters: {
    token: number;
    reservation: number;
    transfer: number;
    offer: number;
    taskSequence: number;
  };
};

type TxContext = {
  now: number;
  expiredTasks: string[];
  expiredTransfers: string[];
  coordinatorChanged: boolean;
};

function normalizeCopy(config: NormalizedTeamConfig): NormalizedTeamConfig {
  return clone(config);
}

/** Open a shared SQLite file with WAL/busy timeout, retrying transient
 * multi-process startup locks (for example several agents launched at once). */
export function openTeamDatabase(file: string, schemaSql: string): DatabaseSync {
  const db = new DatabaseSync(file);
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 8000;
  for (;;) {
    try {
      db.exec("PRAGMA busy_timeout=5000");
      db.exec("PRAGMA journal_mode=WAL");
      db.exec(schemaSql);
      return db;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/locked|busy/i.test(message) || Date.now() >= deadline) {
        try {
          db.close();
        } catch {}
        throw error;
      }
      Atomics.wait(sleeper, 0, 0, 40);
    }
  }
}

export class TeamBoard {
  private db: DatabaseSync;
  private clock: () => number;

  constructor(file: string, options: TeamBoardOptions = {}) {
    this.clock = options.clock ?? Date.now;
    this.db = openTeamDatabase(
      file,
      "CREATE TABLE IF NOT EXISTS team_state(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, body TEXT NOT NULL); " +
        "CREATE TABLE IF NOT EXISTS team_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, member TEXT NOT NULL, detail TEXT NOT NULL)",
    );
  }

  close() {
    this.db.close();
  }

  private log(s: TeamState, kind: string, member = "", detail = "") {
    this.db
      .prepare("INSERT INTO team_events(at,kind,member,detail) VALUES(?,?,?,?)")
      .run(this.clock(), kind, member.slice(0, 64), detail.slice(0, 240));
    this.db
      .prepare(
        "DELETE FROM team_events WHERE seq <= (SELECT seq FROM team_events ORDER BY seq DESC LIMIT 1 OFFSET 5000)",
      )
      .run();
  }

  private tx<T>(fn: (s: TeamState, ctx: TxContext) => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare("SELECT body FROM team_state WHERE id=1")
        .get() as { body?: unknown } | undefined;
      if (!row || typeof row.body !== "string")
        throw Error("team not initialized");
      const raw = row.body;
      const s = JSON.parse(raw) as TeamState;
      const ctx: TxContext = {
        now: this.clock(),
        expiredTasks: [],
        expiredTransfers: [],
        coordinatorChanged: false,
      };
      this.normalize(s, ctx.now, ctx);
      const result = fn(s, ctx);
      const body = JSON.stringify(s);
      if (body !== raw)
        this.db
          .prepare(
            "UPDATE team_state SET body=?, revision=revision+1 WHERE id=1",
          )
          .run(body);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private assertIdentity(s: TeamState, identity: MemberIdentity) {
    const checked = memberIdentity(s.config, identity);
    const memberConfig = s.config.members.find((m) => m.name === checked.name)!;
    const record = s.members[checked.name];
    if (!record) throw Error("member not registered: " + checked.name);
    if (
      record.profileId !== checked.profileId ||
      record.privateStateKey !== memberConfig.privateStateKey
    )
      throw Error("member state identity mismatch for " + checked.name);
    return { memberConfig, record };
  }

  private nextToken(s: TeamState, prefix: string) {
    s.counters.token++;
    return prefix + "-" + s.counters.token;
  }

  init(config: TeamConfig, initialStock: Stock = {}) {
    const normalized = validateTeamConfig(config);
    const stock = validateStock(initialStock);
    const existing = this.db
      .prepare("SELECT 1 AS present FROM team_state WHERE id=1")
      .get();
    if (existing) throw Error("team already initialized");
    const now = this.clock();
    const state: TeamState = {
      version: 1,
      config: normalizeCopy(normalized),
      control: { paused: false, halted: false, updatedAt: now },
      stock,
      members: {},
      coordinator: null,
      coordinatorEpoch: 0,
      plans: [],
      tasks: [],
      reservations: [],
      transfers: [],
      offers: [],
      loans: [],
      counters: {
        token: 0,
        reservation: 0,
        transfer: 0,
        offer: 0,
        taskSequence: 0,
      },
    };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const again = this.db
        .prepare("SELECT 1 AS present FROM team_state WHERE id=1")
        .get();
      if (again) throw Error("team already initialized");
      this.db
        .prepare("INSERT INTO team_state(id,revision,body) VALUES(1,1,?)")
        .run(JSON.stringify(state));
      this.db
        .prepare("INSERT INTO team_events(at,kind,member,detail) VALUES(?,?,?,?)")
        .run(now, "team-init", "", normalized.teamId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getConfig();
  }

  getConfig(): NormalizedTeamConfig {
    const row = this.db
      .prepare("SELECT body FROM team_state WHERE id=1")
      .get() as { body?: unknown } | undefined;
    if (!row || typeof row.body !== "string")
      throw Error("team not initialized");
    const state = JSON.parse(row.body) as TeamState;
    return clone(state.config);
  }

  history(limit = 50): TeamEvent[] {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    return this.db
      .prepare(
        "SELECT seq,at,kind,member,detail FROM team_events ORDER BY seq DESC LIMIT ?",
      )
      .all(bounded) as TeamEvent[];
  }

  // ----- normalization / expiry -----

  private quotaMemberOffline(
    s: TeamState,
    rec: MemberRecord,
    status: MemberStatus,
    reason: string,
    now: number,
    logEvent = true,
    ctx?: TxContext,
  ) {
    rec.status = status;
    rec.busy = false;
    rec.reason = reason.slice(0, 120);
    if (logEvent) this.log(s, "member-" + status, rec.name, reason);
    if (s.coordinator?.member === rec.name) {
      s.coordinator = null;
      if (ctx) ctx.coordinatorChanged = true;
      this.log(s, "coordinator-released", rec.name, status + ": " + reason);
    }
    this.quarantineMemberWork(s, rec.name, `member ${status}: ${reason}`, now, ctx);
    for (const reservation of s.reservations) {
      if (
        reservation.status === "active" &&
        reservation.member === rec.name
      ) {
        reservation.status = "released";
        this.log(
          s,
          "reservation-released",
          rec.name,
          reservation.id + " " + reason,
        );
      }
    }
  }

  private quarantineMemberWork(
    s: TeamState,
    member: string,
    reason: string,
    now: number,
    ctx?: TxContext,
  ) {
    for (const task of s.tasks) {
      if (task.status === "running" && task.worker === member) {
        this.toReviewTask(s, task, reason, now);
        if (ctx) ctx.expiredTasks.push(task.id);
        this.log(s, "task-quarantine", member, task.id + " " + reason);
      }
    }
    for (const transfer of s.transfers) {
      if (transfer.status === "open" && transfer.provider === member) {
        this.toReviewTransfer(s, transfer, reason, now);
        if (ctx) ctx.expiredTransfers.push(transfer.id);
        this.log(s, "transfer-quarantine", member, transfer.id + " " + reason);
      }
    }
  }

  private toReviewTask(s: TeamState, task: TaskRecord, detail: string, now: number) {
    task.status = "review";
    task.epoch++;
    task.token = undefined;
    task.leaseUntil = undefined;
    task.detail = detail.slice(0, 240);
    task.updatedAt = now;
  }

  private toReviewTransfer(
    s: TeamState,
    transfer: TransferRecord,
    detail: string,
    now: number,
  ) {
    transfer.status = "review";
    transfer.epoch++;
    transfer.token = undefined;
    transfer.lastError = detail.slice(0, 240);
    transfer.updatedAt = now;
  }

  private normalize(s: TeamState, now: number, ctx?: TxContext) {
    const timeout = s.config.policy.memberTimeoutMs;
    for (const rec of Object.values(s.members)) {
      if (
        (rec.status === "online" || rec.status === "incapacitated") &&
        rec.lastSeen + timeout <= now
      ) {
        this.quotaMemberOffline(
          s,
          rec,
          "offline",
          "heartbeat timeout",
          now,
          true,
          ctx,
        );
      }
    }
    for (const task of s.tasks) {
      if (
        task.status === "running" &&
        task.leaseUntil !== undefined &&
        task.leaseUntil <= now
      ) {
        this.toReviewTask(s, task, "lease expired: verify world and stock", now);
        if (ctx) ctx.expiredTasks.push(task.id);
        this.log(s, "task-expired", task.worker ?? "", task.id);
      }
    }
    for (const transfer of s.transfers) {
      if (transfer.status === "open" && transfer.until <= now) {
        this.toReviewTransfer(
          s,
          transfer,
          "intent expired: reconcile physical state",
          now,
        );
        if (ctx) ctx.expiredTransfers.push(transfer.id);
        this.log(s, "transfer-expired", transfer.provider, transfer.id);
      }
    }
    for (const reservation of s.reservations) {
      if (reservation.status === "active" && reservation.until <= now) {
        reservation.status = "expired";
        this.log(
          s,
          "reservation-expired",
          reservation.member,
          reservation.id,
        );
      }
    }
    for (const offer of s.offers) {
      if (offer.status === "open" && offer.expiresAt <= now) {
        offer.status = "expired";
        this.log(s, "offer-expired", offer.from, offer.id);
      }
    }
    if (s.coordinator && s.coordinator.until <= now) {
      this.log(
        s,
        "coordinator-expired",
        s.coordinator.member,
        String(s.coordinator.epoch),
      );
      s.coordinator = null;
      if (ctx) ctx.coordinatorChanged = true;
    }
  }

  // ----- members / presence -----

  registerMember(registration: Registration): MemberView {
    const reg = assertObject(registration, "registration");
    assertKeys(
      reg,
      ["name", "profileId", "privateStateKey"],
      "registration",
    );
    if (typeof reg.privateStateKey !== "string")
      throw Error("private state key required");
    return this.tx((s, { now }) => {
      const identity = memberIdentity(s.config, {
        name: reg.name as string,
        profileId: reg.profileId as string,
      });
      const config = s.config.members.find((m) => m.name === identity.name)!;
      if (reg.privateStateKey !== config.privateStateKey)
        throw Error("private state binding mismatch for " + identity.name);
      const existing = s.members[identity.name];
      if (existing) {
        if (
          existing.profileId !== identity.profileId ||
          existing.privateStateKey !== reg.privateStateKey
        )
          throw Error("cannot bind another profile's state");
        if (existing.status === "left") {
          existing.status = "registered";
          existing.lastSeen = now;
          existing.joinedAt = now;
          existing.reason = undefined;
          this.log(s, "member-join", identity.name, "rejoined");
        }
        return this.memberView(s, existing);
      }
      const record: MemberRecord = {
        name: identity.name,
        profileId: identity.profileId,
        privateStateKey: config.privateStateKey,
        status: "registered",
        joinedAt: now,
        lastSeen: now,
        health: 20,
        food: 20,
        night: false,
        busy: false,
        paused: false,
        dimension: config.dimension,
        boundsRevision: 0,
      };
      s.members[identity.name] = record;
      this.log(s, "member-register", identity.name, config.role);
      return this.memberView(s, record);
    });
  }

  heartbeat(input: HeartbeatInput): MemberView {
    const beat = assertObject(input, "heartbeat");
    assertKeys(
      beat,
      [
        "name",
        "profileId",
        "privateStateKey",
        "status",
        "health",
        "food",
        "night",
        "position",
        "dimension",
        "busy",
        "boundsRevision",
        "reason",
      ],
      "heartbeat",
    );
    if (
      typeof input.health !== "number" ||
      !Number.isFinite(input.health) ||
      input.health < 0 ||
      input.health > 20
    )
      throw Error("invalid health");
    if (
      typeof input.food !== "number" ||
      !Number.isFinite(input.food) ||
      input.food < 0 ||
      input.food > 20
    )
      throw Error("invalid food");
    if (input.night !== undefined && typeof input.night !== "boolean")
      throw Error("invalid night flag");
    if (input.busy !== undefined && typeof input.busy !== "boolean")
      throw Error("invalid busy flag");
    if (input.position !== undefined && !validPoint(input.position))
      throw Error("invalid position");
    if (input.dimension !== undefined && typeof input.dimension !== "string")
      throw Error("invalid dimension");
    if (input.status !== undefined && !MEMBER_STATUSES.includes(input.status))
      throw Error("invalid member status");
    if (
      input.boundsRevision !== undefined &&
      (typeof input.boundsRevision !== "number" ||
        !Number.isSafeInteger(input.boundsRevision) ||
        input.boundsRevision < 0)
    )
      throw Error("invalid bounds revision");
    if (
      input.reason !== undefined &&
      (typeof input.reason !== "string" || input.reason.length > 240)
    )
      throw Error("invalid status reason");

    return this.tx((s, { now }) => {
      const { memberConfig, record } = this.assertIdentity(s, input);
      if (
        input.privateStateKey !== undefined &&
        input.privateStateKey !== memberConfig.privateStateKey
      )
        throw Error("private state binding mismatch");
      if (
        input.boundsRevision !== undefined &&
        input.boundsRevision < record.boundsRevision
      )
        throw Error("stale bounds revision");
      const status: MemberStatus =
        input.health <= 0
          ? "incapacitated"
          : input.status ?? "online";
      if (status === "left" || status === "registered")
        throw Error("heartbeat cannot set " + status + " status");
      const wasStatus = record.status;
      const wasBusy = record.busy;
      const previousCoordinator = s.coordinator?.member === record.name;
      record.health = input.health;
      record.food = input.food;
      record.night = input.night ?? record.night;
      if (input.position !== undefined)
        record.position = [...input.position] as Point;
      record.dimension =
        input.dimension !== undefined
          ? input.dimension
          : memberConfig.dimension;
      if (input.dimension !== undefined && input.dimension !== memberConfig.dimension)
        throw Error("member dimension outside profile bounds");
      record.busy = input.busy ?? false;
      if (input.boundsRevision !== undefined)
        record.boundsRevision = input.boundsRevision;
      record.lastSeen = now;
      record.reason = input.reason;
      if (status === "offline" || status === "incapacitated") {
        if (wasStatus !== status || record.busy || previousCoordinator) {
          // quarantine through transition, preserving busy false
          record.busy = input.busy ?? record.busy;
          this.quotaMemberOffline(
            s,
            record,
            status,
            input.reason ?? "member " + status,
            now,
          );
        }
        return this.memberView(s, record);
      }
      record.status = "online";
      if (wasStatus !== "online")
        this.log(s, "member-online", record.name, input.reason ?? "");
      else if (wasBusy !== record.busy && record.busy)
        this.log(s, "member-busy", record.name, "busy");
      // A healthy coordinator heartbeat keeps its lease alive.
      if (s.coordinator?.member === record.name) {
        if (this.coordinatorEligible(s, memberConfig, record)) {
          s.coordinator.until = now + s.config.coordinator.leaseMs;
        } else {
          s.coordinator = null;
          this.log(s, "coordinator-released", record.name, "ineligible");
        }
      }
      return this.memberView(s, record);
    });
  }

  leaveMember(identity: MemberIdentity, reason = "left"): MemberView {
    return this.tx((s, { now }) => {
      const { record } = this.assertIdentity(s, identity);
      this.quotaMemberOffline(s, record, "left", reason, now);
      return this.memberView(s, record);
    });
  }

  offlineMember(identity: MemberIdentity, reason = "disconnected"): MemberView {
    return this.tx((s, { now }) => {
      const { record } = this.assertIdentity(s, identity);
      this.quotaMemberOffline(s, record, "offline", reason, now);
      return this.memberView(s, record);
    });
  }

  setMemberPaused(
    name: string,
    paused: boolean,
    options: { actor?: string; reason?: string } = {},
  ): MemberView {
    if (typeof paused !== "boolean") throw Error("invalid pause flag");
    return this.tx((s, { now }) => {
      const config = s.config.members.find((m) => m.name === name);
      if (!config) throw Error("unknown member " + name);
      const record = s.members[name];
      if (!record) throw Error("member not registered: " + name);
      record.paused = paused;
      record.reason = options.reason?.slice(0, 120);
      if (paused) {
        if (s.coordinator?.member === name) {
          s.coordinator = null;
          this.log(s, "coordinator-released", name, "member paused");
        }
        this.quarantineMemberWork(
          s,
          name,
          "member paused: " + (options.reason ?? "local pause"),
          now,
        );
      }
      this.log(
        s,
        paused ? "member-paused" : "member-resumed",
        name,
        (options.actor ? options.actor + ": " : "") + (options.reason ?? ""),
      );
      return this.memberView(s, record);
    });
  }

  private coordinatorEligible(
    s: TeamState,
    memberConfig: NormalizedTeamConfig["members"][number],
    record: MemberRecord,
  ) {
    return (
      s.config.coordinator.eligibleRoles.includes(memberConfig.role) &&
      record.status === "online" &&
      !record.paused &&
      record.health >= memberConfig.minHealth &&
      record.food >= memberConfig.minFood
    );
  }

  private memberView(s: TeamState, record: MemberRecord): MemberView {
    const config = s.config.members.find((m) => m.name === record.name)!;
    const activeTask = s.tasks.find(
      (t) => t.status === "running" && t.worker === record.name,
    );
    return {
      name: record.name,
      profileId: record.profileId,
      role: config.role,
      status: record.status,
      online: record.status === "online",
      health: record.health,
      food: record.food,
      night: record.night,
      busy: record.busy,
      paused: record.paused,
      ...(record.position ? { position: [...record.position] as Point } : {}),
      dimension: record.dimension,
      boundsRevision: record.boundsRevision,
      lastSeen: record.lastSeen,
      joinedAt: record.joinedAt,
      ...(record.reason ? { reason: record.reason } : {}),
      ...(activeTask ? { activeTaskId: activeTask.id } : {}),
    };
  }

  member(name: string): MemberView | undefined {
    return this.tx((s) => {
      const record = s.members[name];
      return record ? this.memberView(s, record) : undefined;
    });
  }

  members(): MemberView[] {
    return this.tx((s) =>
      s.config.members
        .map((m) => s.members[m.name])
        .filter((r): r is MemberRecord => !!r)
        .map((r) => this.memberView(s, r)),
    );
  }

  listMembers(): MemberView[] {
    return this.members();
  }

  // ----- team controls -----

  pauseTeam(
    paused: boolean,
    options: { actor?: string; reason?: string } = {},
  ): TeamControlView {
    if (typeof paused !== "boolean") throw Error("invalid pause flag");
    return this.tx((s, { now }) => {
      s.control = {
        paused,
        halted: s.control.halted && paused,
        actor: options.actor?.slice(0, 64),
        reason: options.reason?.slice(0, 200),
        updatedAt: now,
      };
      if (paused) {
        for (const task of s.tasks)
          if (task.status === "running") {
            this.toReviewTask(
              s,
              task,
              "team paused: reconcile world and stock",
              now,
            );
            this.log(s, "task-quarantine", task.worker ?? "", task.id + " paused");
          }
      }
      this.log(
        s,
        paused ? "team-pause" : "team-resume",
        options.actor ?? "",
        options.reason ?? "",
      );
      return clone(s.control);
    });
  }

  haltTeam(
    options: { actor?: string; reason?: string } = {},
  ): TeamControlView {
    return this.tx((s, { now }) => {
      s.control = {
        paused: true,
        halted: true,
        actor: options.actor?.slice(0, 64),
        reason: (options.reason ?? "halt").slice(0, 200),
        updatedAt: now,
      };
      for (const task of s.tasks)
        if (task.status === "running") {
          this.toReviewTask(
            s,
            task,
            "team halted: reconcile world and stock",
            now,
          );
          this.log(s, "task-quarantine", task.worker ?? "", task.id + " halted");
        }
      for (const transfer of s.transfers)
        if (transfer.status === "open") {
          this.toReviewTransfer(
            s,
            transfer,
            "team halted: reconcile physical state",
            now,
          );
          this.log(s, "transfer-quarantine", transfer.provider, transfer.id + " halted");
        }
      if (s.coordinator) {
        this.log(s, "coordinator-released", s.coordinator.member, "team halted");
        s.coordinator = null;
      }
      this.log(s, "team-halt", options.actor ?? "", options.reason ?? "");
      return clone(s.control);
    });
  }

  resumeTeam(options: { actor?: string; reason?: string } = {}): TeamControlView {
    return this.tx((s, { now }) => {
      s.control = {
        paused: false,
        halted: false,
        actor: options.actor?.slice(0, 64),
        reason: options.reason?.slice(0, 200),
        updatedAt: now,
      };
      this.log(s, "team-resume", options.actor ?? "", options.reason ?? "");
      return clone(s.control);
    });
  }

  // ----- coordinator -----

  private coordinatorViewOf(coordinator: CoordinatorRecord | null): CoordinatorView {
    if (!coordinator) return null;
    return {
      member: coordinator.member,
      epoch: coordinator.epoch,
      until: coordinator.until,
      electedAt: coordinator.electedAt,
    };
  }

  coordinatorView(): CoordinatorView {
    return this.tx((s) => this.coordinatorViewOf(s.coordinator));
  }

  electCoordinator(ttlMs?: number): CoordinatorLease | undefined {
    if (ttlMs !== undefined) assertInt(ttlMs, 1000, 300000, "coordinator lease");
    return this.tx((s, { now }) => {
      const leaseMs = ttlMs ?? s.config.coordinator.leaseMs;
      if (s.coordinator) {
        // Existing lease remains authoritative until expiry/step-down.
        return clone(s.coordinator);
      }
      const eligible = s.config.members.filter((m) => {
        const rec = s.members[m.name];
        return rec && this.coordinatorEligible(s, m, rec);
      });
      if (!eligible.length) return undefined;
      const preference = s.config.coordinator.preferred;
      const order = new Map(
        s.config.members.map((m, i) => [m.name, i] as const),
      );
      eligible.sort((a, b) => {
        const ap = preference.indexOf(a.name);
        const bp = preference.indexOf(b.name);
        const av = ap === -1 ? Number.MAX_SAFE_INTEGER : ap;
        const bv = bp === -1 ? Number.MAX_SAFE_INTEGER : bp;
        if (av !== bv) return av - bv;
        const ai = order.get(a.name)!;
        const bi = order.get(b.name)!;
        return ai - bi || a.name.localeCompare(b.name);
      });
      const winner = eligible[0]!;
      s.coordinatorEpoch++;
      const lease: CoordinatorLease = {
        member: winner.name,
        token: this.nextToken(s, "coord"),
        epoch: s.coordinatorEpoch,
        until: now + leaseMs,
        electedAt: now,
      };
      s.coordinator = lease;
      this.log(
        s,
        "coordinator-elected",
        lease.member,
        "epoch " + lease.epoch,
      );
      return clone(lease);
    });
  }

  renewCoordinator(
    input: { member: MemberIdentity | string; token: string },
    ttlMs?: number,
  ): boolean {
    if (ttlMs !== undefined) assertInt(ttlMs, 1000, 300000, "coordinator lease");
    return this.tx((s, { now }) => {
      if (!s.coordinator) return false;
      const name =
        typeof input.member === "string" ? input.member : input.member.name;
      const config = s.config.members.find((m) => m.name === name);
      if (!config) return false;
      const record = s.members[name];
      if (!record) return false;
      if (typeof input.member !== "string") {
        const checked = memberIdentity(s.config, input.member);
        if (checked.name !== name) return false;
      }
      if (
        s.coordinator.member !== name ||
        s.coordinator.token !== input.token ||
        !this.coordinatorEligible(s, config, record)
      )
        return false;
      s.coordinator.until = now + (ttlMs ?? s.config.coordinator.leaseMs);
      return true;
    });
  }

  resignCoordinator(input: { member: string; token: string }): boolean {
    return this.tx((s, { now }) => {
      if (
        !s.coordinator ||
        s.coordinator.member !== input.member ||
        s.coordinator.token !== input.token
      )
        return false;
      const member = s.coordinator.member;
      s.coordinator = null;
      this.log(s, "coordinator-resigned", member, String(now));
      return true;
    });
  }

  // ----- plans and tasks -----

  addPlan(plan: PlanInput): PlanView {
    if (!s_isPlan(plan)) throw Error("invalid plan");
    return this.tx((s, { now }) => {
      if (!s.config.policy.allowSharedEdits)
        throw Error("shared edit policy disabled");
      assertId(plan.id, "plan id");
      if (s.plans.some((p) => p.id === plan.id))
        throw Error("duplicate plan id " + plan.id);
      if (
        plan.title !== undefined &&
        (typeof plan.title !== "string" ||
          !plan.title.trim() ||
          plan.title.length > 120)
      )
        throw Error("invalid plan title");
      let priority = 0;
      if (plan.priority !== undefined)
        priority = assertInt(plan.priority, -1000, 1000, "plan priority");
      if (plan.createdBy !== undefined) {
        if (typeof plan.createdBy !== "string")
          throw Error("invalid plan author");
        if (!s.config.members.some((m) => m.name === plan.createdBy))
          throw Error("unknown plan author");
      }
      if (!Array.isArray(plan.tasks) || !plan.tasks.length)
        throw Error("plan needs tasks");
      if (plan.tasks.length > s.config.policy.maxTasksPerPlan)
        throw Error("too many tasks in plan");
      if (s.tasks.length + plan.tasks.length > s.config.policy.maxTotalTasks)
        throw Error("team task capacity exceeded");
      const existingIds = new Set(s.tasks.map((t) => t.id));
      const planIds = new Set<string>();
      const inputs: TaskRecord[] = [];
      for (const raw of plan.tasks) {
        if (!isPlainObject(raw)) throw Error("invalid task");
        assertId(raw.id, "task id");
        if (existingIds.has(raw.id) || planIds.has(raw.id))
          throw Error("duplicate task id " + raw.id);
        planIds.add(raw.id);
        inputs.push(this.buildTask(s, plan.id, raw, now));
      }
      // Dependencies must stay inside this plan and be acyclic.
      const byId = new Map(inputs.map((t) => [t.id, t] as const));
      for (const task of inputs) {
        for (const dep of task.after) {
          if (!byId.has(dep))
            throw Error("missing dependency " + dep + " for " + task.id);
        }
      }
      const visiting = new Set<string>();
      const done = new Set<string>();
      const visit = (id: string) => {
        if (done.has(id)) return;
        if (visiting.has(id)) throw Error("dependency cycle at " + id);
        visiting.add(id);
        for (const dep of byId.get(id)!.after) visit(dep);
        visiting.delete(id);
        done.add(id);
      };
      for (const task of inputs) visit(task.id);
      for (const task of inputs) {
        if (
          !s.config.members.some((m) => this.taskConfigEligible(s, m, task))
        )
          throw Error("no eligible member for task " + task.id);
      }
      let sequence = s.counters.taskSequence;
      for (const task of inputs) {
        task.sequence = ++sequence;
        s.tasks.push(task);
      }
      s.counters.taskSequence = sequence;
      const record: PlanRecord = {
        id: plan.id,
        ...(plan.title !== undefined ? { title: plan.title.trim() } : {}),
        priority,
        ...(plan.createdBy ? { createdBy: plan.createdBy } : {}),
        createdAt: now,
        taskIds: inputs.map((t) => t.id),
      };
      s.plans.push(record);
      this.log(
        s,
        "plan-added",
        plan.createdBy ?? "",
        plan.id + " (" + inputs.length + " tasks)",
      );
      return this.planView(record);
    });
  }

  private buildTask(
    s: TeamState,
    planId: string,
    raw: Record<string, unknown>,
    now: number,
  ): TaskRecord {
    assertKeys(
      raw,
      [
        "id",
        "kind",
        "phase",
        "priority",
        "skills",
        "area",
        "target",
        "product",
        "quantity",
        "after",
        "project",
        "section",
        "expected",
        "worker",
        "dimension",
        "reservations",
      ],
      "task",
    );
    const id = assertId(raw.id, "task id");
    if (
      typeof raw.kind !== "string" ||
      !(TEAM_SKILLS as readonly string[]).includes(raw.kind)
    )
      throw Error("unsupported task kind for " + id);
    const kind = raw.kind as TeamSkill;
    if (!validBox(raw.area)) throw Error("invalid task area for " + id);
    const area = [...raw.area] as Box;
    if (!s.config.shared.editAreas.some((a) => boxContainsBox(a, area)))
      throw Error("task area outside shared edit zones: " + id);
    if (
      s.config.shared.protectedAreas.some((p) => boxesOverlap(area, p, 0))
    )
      throw Error("task area overlaps protected zone: " + id);
    if (raw.phase !== undefined) {
      if (
        typeof raw.phase !== "string" ||
        !raw.phase.trim() ||
        raw.phase.length > 64
      )
        throw Error("invalid task phase");
    }
    let priority = 0;
    if (raw.priority !== undefined)
      priority = assertInt(raw.priority, -1000, 1000, "task priority");
    let skills: TeamSkill[] = [kind];
    if (raw.skills !== undefined) {
      if (!Array.isArray(raw.skills) || !raw.skills.length)
        throw Error("invalid task skills");
      skills = [];
      for (const skill of raw.skills) {
        if (typeof skill !== "string" || !(TEAM_SKILLS as readonly string[]).includes(skill))
          throw Error("unsupported task skill");
        if (!skills.includes(skill as TeamSkill)) skills.push(skill as TeamSkill);
      }
      if (!skills.includes(kind)) throw Error("task skills must include kind");
    }
    let target: Point | undefined;
    if (raw.target !== undefined) {
      if (!validPoint(raw.target)) throw Error("invalid task target");
      target = [...raw.target] as Point;
      if (!boxContainsPoint(area, target))
        throw Error("task target outside its area: " + id);
    }
    let product: string | undefined;
    if (raw.product !== undefined) {
      if (typeof raw.product !== "string" || !ITEM_RE.test(raw.product))
        throw Error("invalid task product");
      product = raw.product;
    }
    let quantity: number | undefined;
    if (raw.quantity !== undefined)
      quantity = assertInt(raw.quantity, 1, 100_000, "task quantity");
    let expected: string | undefined;
    if (raw.expected !== undefined) {
      if (
        typeof raw.expected !== "string" ||
        !/^[a-z0-9_]{1,64}$/.test(raw.expected)
      )
        throw Error("invalid expected block");
      expected = raw.expected;
    }
    let project: string | undefined;
    let section: string | undefined;
    if (raw.project !== undefined) {
      if (typeof raw.project !== "string" || !ID_RE.test(raw.project))
        throw Error("invalid project id");
      project = raw.project;
    }
    if (raw.section !== undefined) {
      if (
        typeof raw.section !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/.test(raw.section)
      )
        throw Error("invalid project section");
      section = raw.section;
    }
    if ((project && !section) || (section && !project))
      throw Error("project and section must be paired");
    let dimension: string | undefined;
    if (raw.dimension !== undefined)
      dimension = assertDimension(raw.dimension, "task dimension");
    let worker: string | undefined;
    if (raw.worker !== undefined) {
      if (
        typeof raw.worker !== "string" ||
        !s.config.members.some((m) => m.name === raw.worker)
      )
        throw Error("unknown task worker");
      worker = raw.worker;
    }
    let after: string[] = [];
    if (raw.after !== undefined) {
      if (!Array.isArray(raw.after) || raw.after.length > 32)
        throw Error("invalid task dependencies");
      after = [];
      for (const dep of raw.after) {
        const depId = assertId(dep, "dependency");
        if (after.includes(depId)) throw Error("duplicate dependency " + depId);
        if (depId === id) throw Error("dependency cycle at " + id);
        after.push(depId);
      }
    }
    let reservationsInput: Record<string, unknown> = {};
    if (raw.reservations !== undefined)
      reservationsInput = assertObject(raw.reservations, "task reservations");
    assertKeys(
      reservationsInput,
      ["stock", "chests", "cells", "areas"],
      "task reservations",
    );
    const stock: Stock = {};
    if (reservationsInput.stock !== undefined) {
      const normalized = validateStock(reservationsInput.stock, {
        allowZero: false,
        maxCount: 100_000,
      });
      for (const [k, v] of Object.entries(normalized)) stock[k] = v;
    }
    const chests: string[] = [];
    if (reservationsInput.chests !== undefined) {
      if (
        !Array.isArray(reservationsInput.chests) ||
        reservationsInput.chests.length > MAX_LOCK_ITEMS
      )
        throw Error("invalid chest reservations");
      for (const chestId of reservationsInput.chests) {
        if (
          typeof chestId !== "string" ||
          !s.config.shared.chests.some((c) => c.id === chestId)
        )
          throw Error("unknown chest reservation " + String(chestId));
        if (chests.includes(chestId)) throw Error("duplicate chest reservation");
        chests.push(chestId);
      }
    }
    const cells: string[] = [];
    if (reservationsInput.cells !== undefined) {
      if (
        !Array.isArray(reservationsInput.cells) ||
        reservationsInput.cells.length > MAX_LOCK_ITEMS
      )
        throw Error("invalid cell reservations");
      for (const cell of reservationsInput.cells) {
        if (typeof cell !== "string" || !LOCK_RE.test(cell))
          throw Error("invalid cell reservation");
        if (cells.includes(cell)) throw Error("duplicate cell reservation");
        cells.push(cell);
      }
    }
    if (project && section) {
      const cell = "cell:" + project + "/" + section;
      if (!cells.includes(cell)) cells.push(cell);
    }
    const extraAreas: Box[] = [];
    if (reservationsInput.areas !== undefined) {
      if (
        !Array.isArray(reservationsInput.areas) ||
        reservationsInput.areas.length > 8
      )
        throw Error("invalid reservation areas");
      for (const box of reservationsInput.areas) {
        if (!validBox(box)) throw Error("invalid reservation area");
        const copy = [...box] as Box;
        if (!s.config.shared.editAreas.some((a) => boxContainsBox(a, copy)))
          throw Error("reservation area outside shared edit zones");
        if (s.config.shared.protectedAreas.some((p) => boxesOverlap(copy, p, 0)))
          throw Error("reservation area overlaps protected zone");
        extraAreas.push(copy);
      }
    }
    if (kind === "deliver" || kind === "retrieve") {
      if (!product || quantity === undefined || !target || !chests.length)
        throw Error("delivery task needs product, quantity, target and chest lock");
      const chest = s.config.shared.chests.find(
        (c) =>
          c.position.every((v, i) => v === target![i]) &&
          (dimension === undefined || c.dimension === dimension),
      );
      if (!chest || !chests.includes(chest.id))
        throw Error("delivery target must be the reserved registered chest");
      if (kind === "deliver" && Object.keys(stock).length)
        throw Error("delivery cannot consume reserved stock");
      if (kind === "retrieve") {
        const expectedStock = { [product]: quantity! };
        if (!sameStock(stock, expectedStock))
          throw Error("retrieval must reserve exactly its withdrawal");
      }
    } else {
      // Edit tasks must not include a registered shared chest in their area.
      for (const chest of s.config.shared.chests) {
        if (boxContainsPoint(area, chest.position))
          throw Error("task area contains registered shared chest: " + id);
      }
    }
    if (kind === "inspect") {
      if (!target || !expected)
        throw Error("inspection requires target and expected block");
    }
    return {
      id,
      planId,
      sequence: 0,
      kind,
      ...(raw.phase !== undefined ? { phase: (raw.phase as string).trim() } : {}),
      priority,
      skills,
      area,
      ...(target ? { target } : {}),
      ...(product ? { product } : {}),
      ...(quantity !== undefined ? { quantity } : {}),
      after,
      ...(project ? { project } : {}),
      ...(section ? { section } : {}),
      ...(expected ? { expected } : {}),
      ...(dimension ? { dimension } : {}),
      reservations: { stock, chests, cells, areas: extraAreas },
      ...(worker ? { assignedTo: worker } : {}),
      status: "pending",
      epoch: 0,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    };
  }

  private taskConfigEligible(
    s: TeamState,
    member: NormalizedTeamConfig["members"][number],
    task: TaskRecord,
  ) {
    if (task.assignedTo && task.assignedTo !== member.name) return false;
    if (!task.skills.every((skill) => member.skills.includes(skill)))
      return false;
    if (!member.areas.some((a) => boxContainsBox(a, task.area)))
      return false;
    for (const box of task.reservations.areas)
      if (!member.areas.some((a) => boxContainsBox(a, box))) return false;
    if (task.dimension && task.dimension !== member.dimension) return false;
    return true;
  }

  private planView(plan: PlanRecord): PlanView {
    return clone(plan);
  }

  private taskView(s: TeamState, task: TaskRecord): TaskView {
    const {
      token: _token,
      sequence: _sequence,
      ...rest
    } = task;
    return clone(rest);
  }

  private taskRecord(s: TeamState, id: string): TaskRecord {
    const task = s.tasks.find((t) => t.id === id);
    if (!task) throw Error("unknown task " + id);
    return task;
  }

  private activeTasks(s: TeamState) {
    return s.tasks.filter((t) => t.status === "running" || t.status === "review");
  }

  private stockHolds(s: TeamState): Stock {
    const holds: Stock = {};
    const add = (item: string, count: number) => {
      holds[item] = (holds[item] ?? 0) + count;
    };
    for (const task of this.activeTasks(s))
      for (const [item, count] of Object.entries(task.reservations.stock))
        add(item, count);
    for (const reservation of s.reservations) {
      if (reservation.kind !== "stock" || reservation.status !== "active")
        continue;
      for (const [item, count] of Object.entries(reservation.items ?? {}))
        add(item, count);
    }
    for (const transfer of s.transfers) {
      if (
        (transfer.status === "open" || transfer.status === "review") &&
        transfer.source.kind === "stock"
      )
        add(transfer.item, transfer.count);
    }
    return validateStock(holds);
  }

  private availableStock(s: TeamState, item: string) {
    return (s.stock[item] ?? 0) - (this.stockHolds(s)[item] ?? 0);
  }

  private activeChestLocks(s: TeamState): Set<string> {
    const locks = new Set<string>();
    for (const task of this.activeTasks(s))
      for (const chest of task.reservations.chests) locks.add(chest);
    for (const reservation of s.reservations)
      if (reservation.kind === "chest" && reservation.status === "active")
        locks.add(reservation.chestId!);
    for (const transfer of s.transfers) {
      if (transfer.status !== "open" && transfer.status !== "review") continue;
      for (const endpoint of [transfer.source, transfer.destination])
        if (endpoint.kind === "chest") locks.add(endpoint.chestId);
    }
    return locks;
  }

  private taskBoxes(task: TaskRecord): Box[] {
    return [task.area, ...task.reservations.areas];
  }

  private tasksConflict(a: TaskRecord, b: TaskRecord, gap: number) {
    if (
      a.reservations.chests.some((c) => b.reservations.chests.includes(c))
    )
      return true;
    if (a.reservations.cells.some((c) => b.reservations.cells.includes(c)))
      return true;
    for (const ab of this.taskBoxes(a))
      for (const bb of this.taskBoxes(b))
        if (boxesOverlap(ab, bb, gap)) return true;
    return false;
  }

  private claimEligible(
    s: TeamState,
    memberConfig: NormalizedTeamConfig["members"][number],
    record: MemberRecord,
    task: TaskRecord,
    now: number,
  ) {
    if (s.control.paused || s.control.halted) return false;
    if (record.status !== "online" || record.paused || record.busy) return false;
    if (record.health < memberConfig.minHealth) return false;
    if (record.food < memberConfig.minFood) return false;
    if (record.night && !memberConfig.night) return false;
    if (task.assignedTo && task.assignedTo !== record.name) return false;
    if (!this.taskConfigEligible(s, memberConfig, task)) return false;
    if (
      s.tasks.some(
        (other) =>
          (other.status === "running" || other.status === "review") &&
          other.worker === record.name,
      )
    )
      return false;
    for (const dep of task.after) {
      const depTask = s.tasks.find((t) => t.id === dep);
      if (!depTask || depTask.status !== "done") return false;
    }
    const gap = s.config.shared.overlapGap;
    if (this.activeTasks(s).some((other) => this.tasksConflict(task, other, gap)))
      return false;
    const chestLocks = this.activeChestLocks(s);
    if (task.reservations.chests.some((c) => chestLocks.has(c))) return false;
    for (const [item, count] of Object.entries(task.reservations.stock))
      if (this.availableStock(s, item) < count) return false;
    return true;
  }

  claimTask(
    identity: MemberIdentity,
    options: { ttlMs?: number; taskId?: string } = {},
  ): TaskTicket | undefined {
    if (options.ttlMs !== undefined)
      assertInt(options.ttlMs, 1000, 300000, "task lease");
    return this.tx((s, { now }) => {
      const { memberConfig, record } = this.assertIdentity(s, identity);
      if (options.taskId !== undefined) assertId(options.taskId, "task id");
      if (s.control.paused || s.control.halted) return undefined;
      const ttl = options.ttlMs ?? s.config.policy.taskLeaseMs;
      const candidates = s.tasks
        .filter(
          (t) =>
            t.status === "pending" &&
            (options.taskId === undefined || t.id === options.taskId),
        )
        .filter((t) => this.claimEligible(s, memberConfig, record, t, now))
        .sort((a, b) => {
          const planA =
            s.plans.find((p) => p.id === a.planId)?.priority ?? 0;
          const planB =
            s.plans.find((p) => p.id === b.planId)?.priority ?? 0;
          return (
            planB - planA ||
            b.priority - a.priority ||
            a.attempts - b.attempts ||
            a.sequence - b.sequence ||
            a.id.localeCompare(b.id)
          );
        });
      const task = candidates[0];
      if (!task) return undefined;
      task.epoch++;
      task.status = "running";
      task.worker = record.name;
      task.token = this.nextToken(s, "task");
      task.leaseUntil = now + ttl;
      task.attempts++;
      task.progress = "claimed";
      task.detail = undefined;
      task.updatedAt = now;
      this.log(
        s,
        "task-claim",
        record.name,
        task.id + " epoch " + task.epoch,
      );
      return {
        taskId: task.id,
        worker: record.name,
        token: task.token,
        epoch: task.epoch,
        leaseUntil: task.leaseUntil,
        task: this.taskView(s, task),
      };
    });
  }

  private ownedTask(s: TeamState, ticket: {
    taskId: string;
    worker: string;
    token: string;
    epoch?: number;
  }) {
    const task = s.tasks.find((t) => t.id === ticket.taskId);
    if (!task || task.status !== "running") return undefined;
    if (task.worker !== ticket.worker || task.token !== ticket.token)
      return undefined;
    if (ticket.epoch !== undefined && task.epoch !== ticket.epoch)
      return undefined;
    return task;
  }

  pulseTask(
    ticket: { taskId: string; worker: string; token: string; epoch?: number },
    progress?: string,
    ttlMs?: number,
  ): boolean {
    if (ttlMs !== undefined) assertInt(ttlMs, 1000, 300000, "task lease");
    if (
      progress !== undefined &&
      (typeof progress !== "string" || progress.length > 240)
    )
      throw Error("invalid progress detail");
    return this.tx((s, { now }) => {
      if (s.control.paused || s.control.halted) return false;
      const task = this.ownedTask(s, ticket);
      if (!task) return false;
      const record = s.members[task.worker!];
      if (!record || record.status !== "online" || record.paused) return false;
      const config = s.config.members.find((m) => m.name === task.worker)!;
      if (record.health < config.minHealth || record.food < config.minFood)
        return false;
      if (record.night && !config.night) return false;
      task.leaseUntil = now + (ttlMs ?? s.config.policy.taskLeaseMs);
      if (progress !== undefined) task.progress = progress.slice(0, 240);
      task.updatedAt = now;
      return true;
    });
  }

  recordChestCheckpoint(
    ticket: { taskId: string; worker: string; token: string; epoch?: number },
    input: ChestCheckpointInput,
  ): { checkpoint: ChestTransferCheckpoint } {
    const raw = assertObject(input, "chest checkpoint");
    assertKeys(
      raw,
      ["chestId", "item", "itemType", "itemMetadata", "chestBefore", "carriedBefore"],
      "chest checkpoint",
    );
    const chestId = assertId(raw.chestId, "chest checkpoint chest");
    if (typeof raw.item !== "string" || !ITEM_RE.test(raw.item))
      throw Error("invalid chest checkpoint item");
    const itemType =
      raw.itemType === undefined
        ? undefined
        : assertInt(raw.itemType, 0, 10_000_000, "item type");
    let itemMetadata: number | null | undefined;
    if (raw.itemMetadata !== undefined && raw.itemMetadata !== null)
      itemMetadata = assertInt(raw.itemMetadata, 0, 10_000_000, "item metadata");
    else if (raw.itemMetadata === null) itemMetadata = null;
    const chestBefore = assertInt(raw.chestBefore, 0, 100_000, "chest before");
    const carriedBefore = assertInt(raw.carriedBefore, 0, 100_000, "carried before");
    return this.tx((s, { now }) => {
      const task = this.ownedTask(s, ticket);
      if (!task) throw Error("task lease is not current");
      if (task.kind !== "deliver" && task.kind !== "retrieve")
        throw Error("chest checkpoint requires deliver/retrieve task");
      if (task.checkpoint) throw Error("chest checkpoint already recorded");
      if (!task.product || task.quantity === undefined)
        throw Error("chest task product or quantity missing");
      if (raw.item !== task.product) throw Error("chest checkpoint item mismatch");
      const chest = s.config.shared.chests?.find((entry) => entry.id === chestId);
      if (!chest) throw Error("chest checkpoint target is not a registered chest");
      if (!task.reservations.chests.includes(chestId))
        throw Error("task does not hold the chest lock");
      if (
        task.target &&
        !task.target.every((value, index) => value === chest.position[index])
      )
        throw Error("chest checkpoint target position mismatch");
      if (task.dimension && chest.dimension && task.dimension !== chest.dimension)
        throw Error("chest checkpoint dimension mismatch");
      const checkpoint: ChestTransferCheckpoint = {
        direction: task.kind,
        chestId,
        worker: task.worker!,
        item: raw.item,
        ...(itemType !== undefined ? { itemType } : {}),
        ...(itemMetadata !== undefined ? { itemMetadata } : {}),
        quantity: task.quantity,
        chestBefore,
        carriedBefore,
        token: ticket.token,
        epoch: task.epoch,
        createdAt: now,
      };
      task.checkpoint = checkpoint;
      task.progress = `checkpoint ${task.kind} ${raw.item} chest=${chestBefore} carried=${carriedBefore}`;
      task.updatedAt = now;
      this.log(
        s,
        "chest-checkpoint",
        task.worker!,
        `${task.id} ${task.kind} ${raw.item} chest=${chestBefore} carried=${carriedBefore}`,
      );
      return { checkpoint: clone(checkpoint) };
    });
  }

  verifyChestTransfer(
    ticket: { taskId: string; worker: string; token: string; epoch?: number },
    input: ChestVerificationInput,
  ): ChestVerification {
    const raw = assertObject(input, "chest verification");
    assertKeys(
      raw,
      ["chestId", "item", "itemType", "itemMetadata", "chestNow", "carriedNow"],
      "chest verification",
    );
    const chestId = assertId(raw.chestId, "chest verification chest");
    if (typeof raw.item !== "string" || !ITEM_RE.test(raw.item))
      throw Error("invalid chest verification item");
    const chestNow = assertInt(raw.chestNow, 0, 100_000, "chest now");
    const carriedNow = assertInt(raw.carriedNow, 0, 100_000, "carried now");
    return this.tx((s, { now }) => {
      const task = this.ownedTask(s, ticket);
      if (!task) throw Error("task lease is not current");
      const cp = task.checkpoint;
      if (!cp) throw Error("chest checkpoint missing");
      if (cp.worker !== ticket.worker || task.worker !== cp.worker)
        throw Error("chest checkpoint worker mismatch");
      if (raw.chestId !== cp.chestId) throw Error("chest checkpoint chest mismatch");
      if (raw.item !== cp.item) throw Error("chest checkpoint item mismatch");
      if (cp.itemType !== undefined && raw.itemType !== cp.itemType)
        throw Error("chest checkpoint item type mismatch");
      if (cp.itemMetadata !== undefined && raw.itemMetadata !== cp.itemMetadata)
        throw Error("chest checkpoint item variant mismatch");
      const { chestDelta, carriedDelta, equal } = chestTransferDeltas(
        cp.direction,
        { chestBefore: cp.chestBefore, carriedBefore: cp.carriedBefore },
        { chestNow, carriedNow },
      );
      if (!equal)
        throw Error(
          `chest checkpoint deltas disagree: chest ${chestDelta}, carried ${carriedDelta}`,
        );
      if (!Number.isSafeInteger(chestDelta) || chestDelta < 0 || chestDelta > cp.quantity)
        throw Error("chest checkpoint movement outside bounds: " + chestDelta);
      if (chestDelta < (cp.verifiedMoved ?? 0))
        throw Error(
          `chest checkpoint movement regressed: ${chestDelta} < ${cp.verifiedMoved}`,
        );
      cp.verifiedMoved = chestDelta;
      cp.verifiedRemaining = cp.quantity - chestDelta;
      cp.verifiedAt = now;
      task.progress = `moved ${chestDelta}/${cp.quantity} ${cp.item} ${cp.direction}`;
      task.updatedAt = now;
      this.log(
        s,
        "chest-verified",
        task.worker!,
        `${task.id} moved=${chestDelta}/${cp.quantity} remaining=${cp.verifiedRemaining}`,
      );
      return {
        ok: true,
        moved: chestDelta,
        remaining: cp.verifiedRemaining,
        complete: cp.verifiedRemaining === 0,
        checkpoint: clone(cp),
      };
    });
  }

  resumeChestTask(
    identity: MemberIdentity,
    options: { ttlMs?: number; taskId?: string } = {},
  ): TaskTicket | undefined {
    if (options.ttlMs !== undefined)
      assertInt(options.ttlMs, 1000, 300000, "task lease");
    return this.tx((s, { now }) => {
      const { memberConfig, record } = this.assertIdentity(s, identity);
      if (options.taskId !== undefined) assertId(options.taskId, "task id");
      if (s.control.paused || s.control.halted) return undefined;
      if (record.status !== "online" || record.paused || record.busy) return undefined;
      if (record.health < memberConfig.minHealth || record.food < memberConfig.minFood)
        return undefined;
      if (record.night && !memberConfig.night) return undefined;
      const ttl = options.ttlMs ?? s.config.policy.taskLeaseMs;
      const candidates = s.tasks
        .filter(
          (task) =>
            task.status === "review" &&
            (task.kind === "deliver" || task.kind === "retrieve") &&
            !!task.checkpoint &&
            !task.checkpointBlocked &&
            task.checkpoint.worker === record.name &&
            (options.taskId === undefined || task.id === options.taskId),
        )
        .filter((task) => {
          if (task.assignedTo && task.assignedTo !== record.name) return false;
          if (!this.taskConfigEligible(s, memberConfig, task)) return false;
          if (
            s.tasks.some(
              (other) =>
                other.id !== task.id &&
                (other.status === "running" || other.status === "review") &&
                other.worker === record.name,
            )
          )
            return false;
          for (const dep of task.after) {
            const depTask = s.tasks.find((t) => t.id === dep);
            if (!depTask || depTask.status !== "done") return false;
          }
          const chests = new Set<string>();
          for (const other of this.activeTasks(s)) {
            if (other.id === task.id) continue;
            for (const chest of other.reservations.chests) chests.add(chest);
          }
          for (const reservation of s.reservations)
            if (reservation.kind === "chest" && reservation.status === "active")
              chests.add(reservation.chestId!);
          for (const transfer of s.transfers) {
            if (transfer.status !== "open" && transfer.status !== "review") continue;
            for (const endpoint of [transfer.source, transfer.destination])
              if (endpoint.kind === "chest") chests.add(endpoint.chestId);
          }
          if (task.reservations.chests.some((chest) => chests.has(chest)))
            return false;
          return true;
        })
        .sort(
          (a, b) =>
            (s.plans.find((p) => p.id === b.planId)?.priority ?? 0) -
              (s.plans.find((p) => p.id === a.planId)?.priority ?? 0) ||
            b.priority - a.priority ||
            a.sequence - b.sequence ||
            a.id.localeCompare(b.id),
        );
      const task = candidates[0];
      if (!task) return undefined;
      task.epoch++;
      task.status = "running";
      task.worker = record.name;
      task.token = this.nextToken(s, "task");
      task.leaseUntil = now + ttl;
      task.attempts++;
      task.detail = undefined;
      task.progress = `resumed chest ${task.checkpoint!.verifiedMoved ?? 0}/${task.checkpoint!.quantity}`;
      task.updatedAt = now;
      this.log(
        s,
        "task-resume-chest",
        record.name,
        `${task.id} epoch ${task.epoch}`,
      );
      return {
        taskId: task.id,
        worker: record.name,
        token: task.token,
        epoch: task.epoch,
        leaseUntil: task.leaseUntil,
        task: this.taskView(s, task),
      };
    });
  }

  completeTask(
    ticket: { taskId: string; worker: string; token: string; epoch?: number },
    evidence: string,
  ): boolean {
    if (typeof evidence !== "string" || !evidence.trim())
      throw Error("verified evidence required");
    if (evidence.length > 500) throw Error("evidence too long");
    return this.tx((s, { now }) => {
      const task = this.ownedTask(s, ticket);
      if (!task || s.control.paused || s.control.halted) return false;
      const record = s.members[task.worker!];
      if (!record || record.status !== "online" || record.paused) return false;
      if (task.checkpoint) {
        const cp = task.checkpoint;
        if (
          cp.worker !== task.worker ||
          cp.verifiedRemaining !== 0 ||
          cp.verifiedMoved !== cp.quantity
        )
          throw Error("chest task cannot complete without verified checkpoint movement");
      }
      const reserved = task.reservations.stock;
      for (const [item, count] of Object.entries(reserved))
        if ((s.stock[item] ?? 0) < count)
          throw Error("stock ledger cannot cover reservation for " + item);
      s.stock = stockSubtract(s.stock, reserved);
      if (task.kind === "deliver") {
        if (!task.product || task.quantity === undefined)
          throw Error("delivery task missing product");
        s.stock = stockSum(s.stock, { [task.product]: task.quantity });
      }
      task.status = "done";
      task.evidence = evidence.trim().slice(0, 500);
      task.detail = task.evidence;
      task.completedAt = now;
      task.updatedAt = now;
      task.epoch++;
      task.token = undefined;
      task.leaseUntil = undefined;
      task.progress = "done";
      this.checkStockInvariant(s);
      this.log(s, "task-done", task.worker ?? "", task.id);
      return true;
    });
  }

  blockTask(
    ticket: { taskId: string; worker: string; token: string; epoch?: number },
    detail: string,
    options: { checkpointBlocked?: boolean } = {},
  ): boolean {
    if (typeof detail !== "string" || !detail.trim())
      throw Error("block reason required");
    if (detail.length > 500) throw Error("block reason too long");
    return this.tx((s, { now }) => {
      const task = this.ownedTask(s, ticket);
      if (!task) return false;
      const trimmed = detail.trim();
      const checkpointFailure =
        !!task.checkpoint &&
        (options.checkpointBlocked === true ||
          /chest checkpoint .*(?:disagree|mismatch|regressed|missing|outside bounds)|chest chunk receipt mismatch|final chest checkpoint incomplete|chest checkpoint identity mismatch|shared chest .* insufficient|carried .* insufficient|inventory full for retrieval|chest destination capacity insufficient|registered chest .* missing|chest .* mismatch/i.test(
            trimmed,
          ));
      this.toReviewTask(s, task, trimmed, now);
      if (checkpointFailure) {
        task.checkpointBlocked = trimmed.slice(0, 240);
        this.log(
          s,
          "task-checkpoint-blocked",
          task.worker ?? "",
          task.id + " " + trimmed.slice(0, 200),
        );
      }
      this.log(s, "task-blocked", task.worker ?? "", task.id + " " + trimmed);
      return true;
    });
  }

  reconcileTask(
    taskId: string,
    decision: "pending" | "done" | "cancelled",
    evidence: string,
  ): TaskView {
    assertId(taskId, "task id");
    if (!["pending", "done", "cancelled"].includes(decision))
      throw Error("invalid reconciliation decision");
    if (typeof evidence !== "string" || !evidence.trim())
      throw Error("reconciliation evidence required");
    if (evidence.length > 500) throw Error("evidence too long");
    return this.tx((s, { now }) => {
      const task = this.taskRecord(s, taskId);
      if (task.status !== "review")
        throw Error("task is not quarantined for review: " + taskId);
      if (task.checkpoint)
        throw Error("journaled chest task requires original worker checkpoint completion");
      const trimmed = evidence.trim().slice(0, 500);
      if (decision === "done") {
        const reserved = task.reservations.stock;
        for (const [item, count] of Object.entries(reserved))
          if ((s.stock[item] ?? 0) < count)
            throw Error("stock check failed for " + item);
        s.stock = stockSubtract(s.stock, reserved);
        if (task.kind === "deliver") {
          if (!task.product || task.quantity === undefined)
            throw Error("delivery task missing product");
          s.stock = stockSum(s.stock, { [task.product]: task.quantity });
        }
        task.status = "done";
        task.completedAt = now;
        task.detail = trimmed;
        task.evidence = trimmed;
        task.progress = "done";
      } else {
        task.status = decision;
        task.worker = undefined;
        task.assignedTo = undefined;
        task.progress = undefined;
        task.detail = trimmed;
        task.evidence = trimmed;
      }
      task.epoch++;
      task.token = undefined;
      task.leaseUntil = undefined;
      task.updatedAt = now;
      this.checkStockInvariant(s);
      this.log(s, "task-reconcile-" + decision, "", task.id);
      return this.taskView(s, task);
    });
  }

  reassignTask(
    taskId: string,
    input: { to?: string; evidence: string },
  ): TaskView {
    assertId(taskId, "task id");
    if (!input || typeof input.evidence !== "string" || !input.evidence.trim())
      throw Error("reassignment evidence required");
    if (input.evidence.length > 500) throw Error("evidence too long");
    if (input.to !== undefined && typeof input.to !== "string")
      throw Error("invalid reassign target");
    return this.tx((s, { now }) => {
      const task = this.taskRecord(s, taskId);
      if (task.status !== "review")
        throw Error("only quarantined tasks can be reassigned");
      if (task.checkpoint)
        throw Error("journaled chest task must resume the original worker");
      if (input.to !== undefined) {
        const member = s.config.members.find((m) => m.name === input.to);
        if (!member) throw Error("unknown reassign target " + input.to);
        if (!this.taskConfigEligible(s, member, task))
          throw Error("member ineligible for reassignment " + input.to);
        task.assignedTo = input.to;
      } else {
        task.assignedTo = undefined;
      }
      task.status = "pending";
      task.worker = undefined;
      task.progress = undefined;
      task.detail = "requeued: " + input.evidence.trim().slice(0, 200);
      task.epoch++;
      task.token = undefined;
      task.leaseUntil = undefined;
      task.updatedAt = now;
      this.checkStockInvariant(s);
      this.log(
        s,
        "task-reassigned",
        input.to ?? "",
        task.id + " " + input.evidence.trim(),
      );
      return this.taskView(s, task);
    });
  }

  expireLeases(): { tasks: string[]; transfers: string[]; coordinator: boolean } {
    return this.tx((_s, ctx) => {
      return {
        tasks: [...new Set(ctx.expiredTasks)],
        transfers: [...new Set(ctx.expiredTransfers)],
        coordinator: ctx.coordinatorChanged,
      };
    });
  }

  private checkStockInvariant(s: TeamState) {
    const holds = this.stockHolds(s);
    for (const [item, count] of Object.entries(holds))
      if ((s.stock[item] ?? 0) < count)
        throw Error("stock reservation invariant violated for " + item);
  }

  // ----- standalone reservations -----

  reserveStock(
    identity: MemberIdentity,
    items: Stock,
    options: { ttlMs?: number; reason?: string } = {},
  ): ReservationTicket | undefined {
    const normalized = validateStock(items, {
      allowZero: false,
      maxCount: 100_000,
    });
    if (!Object.keys(normalized).length) throw Error("reservation needs items");
    const ttl =
      options.ttlMs === undefined
        ? undefined
        : assertInt(options.ttlMs, 1000, 300000, "reservation ttl");
    if (
      options.reason !== undefined &&
      (typeof options.reason !== "string" || options.reason.length > 120)
    )
      throw Error("invalid reservation reason");
    return this.tx((s, { now }) => {
      const { memberConfig, record } = this.assertIdentity(s, identity);
      if (s.control.paused || s.control.halted) return undefined;
      if (record.status !== "online" || record.paused) return undefined;
      if (record.health < memberConfig.minHealth || record.food < memberConfig.minFood)
        return undefined;
      const active = s.reservations.filter((r) => r.status === "active").length;
      if (active >= s.config.policy.maxReservations)
        throw Error("reservation capacity exceeded");
      const holds = this.stockHolds(s);
      for (const [item, count] of Object.entries(normalized)) {
        if ((s.stock[item] ?? 0) - (holds[item] ?? 0) < count) return undefined;
      }
      s.counters.reservation++;
      const reservation: ReservationRecord = {
        id: "res-" + s.counters.reservation,
        kind: "stock",
        member: record.name,
        items: normalized,
        token: this.nextToken(s, "reserve"),
        status: "active",
        ...(options.reason ? { reason: options.reason } : {}),
        createdAt: now,
        until: now + (ttl ?? s.config.policy.reservationTtlMs),
      };
      s.reservations.push(reservation);
      if (s.reservations.length > 512) {
        s.reservations = s.reservations.filter((r) => r.status === "active");
        if (s.reservations.length > 512)
          throw Error("reservation journal capacity exceeded");
      }
      this.log(s, "reservation-stock", record.name, reservation.id);
      return {
        reservationId: reservation.id,
        member: record.name,
        kind: "stock",
        token: reservation.token,
        until: reservation.until,
        items: normalized,
      };
    });
  }

  reserveChest(
    identity: MemberIdentity,
    chestId: string,
    options: { ttlMs?: number; reason?: string } = {},
  ): ReservationTicket | undefined {
    if (typeof chestId !== "string") throw Error("invalid chest id");
    const ttl =
      options.ttlMs === undefined
        ? undefined
        : assertInt(options.ttlMs, 1000, 300000, "reservation ttl");
    if (
      options.reason !== undefined &&
      (typeof options.reason !== "string" || options.reason.length > 120)
    )
      throw Error("invalid reservation reason");
    return this.tx((s, { now }) => {
      const { memberConfig, record } = this.assertIdentity(s, identity);
      if (s.control.paused || s.control.halted) return undefined;
      if (record.status !== "online" || record.paused || record.busy)
        return undefined;
      if (record.health < memberConfig.minHealth || record.food < memberConfig.minFood)
        return undefined;
      const chest = s.config.shared.chests.find((c) => c.id === chestId);
      if (!chest) throw Error("unknown shared chest " + chestId);
      if (
        chest.dimension !== memberConfig.dimension ||
        !memberConfig.areas.some((a) => boxContainsPoint(a, chest.position))
      )
        return undefined;
      if (this.activeChestLocks(s).has(chestId)) return undefined;
      const active = s.reservations.filter((r) => r.status === "active").length;
      if (active >= s.config.policy.maxReservations)
        throw Error("reservation capacity exceeded");
      s.counters.reservation++;
      const reservation: ReservationRecord = {
        id: "res-" + s.counters.reservation,
        kind: "chest",
        member: record.name,
        chestId,
        token: this.nextToken(s, "reserve"),
        status: "active",
        ...(options.reason ? { reason: options.reason } : {}),
        createdAt: now,
        until: now + (ttl ?? s.config.policy.reservationTtlMs),
      };
      s.reservations.push(reservation);
      if (s.reservations.length > 512) {
        s.reservations = s.reservations.filter((r) => r.status === "active");
        if (s.reservations.length > 512)
          throw Error("reservation journal capacity exceeded");
      }
      this.log(s, "reservation-chest", record.name, reservation.id + " " + chestId);
      return {
        reservationId: reservation.id,
        member: record.name,
        kind: "chest",
        token: reservation.token,
        until: reservation.until,
        chestId,
      };
    });
  }

  releaseReservation(ticket: {
    reservationId: string;
    member: string;
    token: string;
  }): boolean {
    return this.tx((s) => {
      const reservation = s.reservations.find(
        (r) => r.id === ticket.reservationId,
      );
      if (
        !reservation ||
        reservation.status !== "active" ||
        reservation.member !== ticket.member ||
        reservation.token !== ticket.token
      )
        return false;
      reservation.status = "released";
      this.log(
        s,
        "reservation-released",
        reservation.member,
        reservation.id,
      );
      return true;
    });
  }

  // ----- transfers -----

  private endpointDimension(s: TeamState, endpoint: TransferEndpoint, fallback: string) {
    if (endpoint.kind === "chest") {
      const chest = s.config.shared.chests.find((c) => c.id === endpoint.chestId);
      if (!chest) throw Error("unknown shared chest " + endpoint.chestId);
      return chest.dimension;
    }
    if (endpoint.kind === "drop") return endpoint.dimension ?? "overworld";
    if (endpoint.kind === "member") {
      const member = s.config.members.find((m) => m.name === endpoint.member);
      if (!member) throw Error("unknown member endpoint " + endpoint.member);
      return member.dimension;
    }
    return fallback;
  }

  private validateEndpoint(
    s: TeamState,
    endpoint: unknown,
    providerConfig: NormalizedTeamConfig["members"][number],
    label: string,
  ): TransferEndpoint {
    if (!isPlainObject(endpoint)) throw Error("invalid " + label + " endpoint");
    if (typeof endpoint.kind !== "string") throw Error("invalid endpoint kind");
    if (endpoint.kind === "stock") {
      assertKeys(endpoint, ["kind"], "stock endpoint");
      return { kind: "stock" };
    }
    if (endpoint.kind === "chest") {
      assertKeys(endpoint, ["kind", "chestId"], "chest endpoint");
      if (typeof endpoint.chestId !== "string")
        throw Error("invalid chest endpoint");
      const chest = s.config.shared.chests.find((c) => c.id === endpoint.chestId);
      if (!chest) throw Error("unknown shared chest " + endpoint.chestId);
      if (chest.dimension !== providerConfig.dimension)
        throw Error("chest dimension outside provider permissions");
      if (
        !s.config.shared.editAreas.some((a) => boxContainsPoint(a, chest.position))
      )
        throw Error("chest outside shared edit areas");
      if (
        s.config.shared.protectedAreas.some((a) => boxContainsPoint(a, chest.position))
      )
        throw Error("chest is protected");
      if (!providerConfig.areas.some((a) => boxContainsPoint(a, chest.position)))
        throw Error("provider not authorized for chest " + chest.id);
      return { kind: "chest", chestId: chest.id };
    }
    if (endpoint.kind === "member") {
      assertKeys(endpoint, ["kind", "member"], "member endpoint");
      if (typeof endpoint.member !== "string")
        throw Error("invalid member endpoint");
      const member = s.config.members.find((m) => m.name === endpoint.member);
      if (!member) throw Error("unknown member endpoint " + endpoint.member);
      if (member.dimension !== providerConfig.dimension)
        throw Error("member endpoint in another dimension");
      return { kind: "member", member: member.name };
    }
    if (endpoint.kind === "drop") {
      assertKeys(endpoint, ["kind", "position", "dimension"], "drop endpoint");
      if (!validPoint(endpoint.position)) throw Error("invalid drop position");
      const position = [...endpoint.position] as Point;
      const dimension =
        endpoint.dimension === undefined
          ? "overworld"
          : assertDimension(endpoint.dimension, "drop dimension");
      if (dimension !== providerConfig.dimension)
        throw Error("drop dimension outside provider permissions");
      if (!s.config.shared.editAreas.some((a) => boxContainsPoint(a, position)))
        throw Error("drop outside shared edit areas");
      if (s.config.shared.protectedAreas.some((a) => boxContainsPoint(a, position)))
        throw Error("drop in protected area");
      if (!providerConfig.areas.some((a) => boxContainsPoint(a, position)))
        throw Error("provider not authorized for drop position");
      return { kind: "drop", position, dimension };
    }
    throw Error("unsupported transfer endpoint");
  }

  private sameEndpoint(a: TransferEndpoint, b: TransferEndpoint) {
    if (a.kind !== b.kind) return false;
    if (a.kind === "stock" || b.kind === "stock") return true;
    if (a.kind === "chest" && b.kind === "chest")
      return a.chestId === b.chestId;
    if (a.kind === "member" && b.kind === "member")
      return a.member === b.member;
    if (a.kind === "drop" && b.kind === "drop")
      return a.position.every((v, i) => v === b.position[i]);
    return false;
  }

  private transferLocks(
    source: TransferEndpoint,
    destination: TransferEndpoint,
  ) {
    const locks: string[] = [];
    for (const endpoint of [source, destination])
      if (endpoint.kind === "chest") locks.push("chest:" + endpoint.chestId);
    return locks;
  }

  private transferView(transfer: TransferRecord): TransferView {
    const { token: _token, ...rest } = transfer;
    return clone(rest);
  }

  planTransfer(input: PlanTransferInput): TransferPlan | undefined {
    const rawInput = assertObject(input, "transfer plan");
    assertKeys(
      rawInput,
      [
        "id",
        "provider",
        "receiver",
        "item",
        "count",
        "source",
        "destination",
        "preconditions",
        "ttlMs",
      ],
      "transfer plan",
    );
    return this.tx((s, { now }) => {
      if (!s.config.policy.allowTransfers)
        throw Error("transfer policy disabled");
      if (s.control.paused || s.control.halted) return undefined;
      const { memberConfig: providerConfig, record: provider } =
        this.assertIdentity(s, input.provider);
      if (provider.status !== "online" || provider.paused || provider.busy)
        return undefined;
      if (
        provider.health < providerConfig.minHealth ||
        provider.food < providerConfig.minFood
      )
        return undefined;
      if (input.id !== undefined) assertId(input.id, "transfer id");
      if (typeof input.item !== "string" || !ITEM_RE.test(input.item))
        throw Error("invalid transfer item");
      const count = assertInt(input.count, 1, 100_000, "transfer count");
      if (count > s.config.policy.maxTransferQuantity)
        throw Error("transfer exceeds policy quantity limit");
      const source = this.validateEndpoint(
        s,
        input.source,
        providerConfig,
        "source",
      );
      const destination = this.validateEndpoint(
        s,
        input.destination,
        providerConfig,
        "destination",
      );
      if (this.sameEndpoint(source, destination))
        throw Error("source and destination cannot be the same");
      // Member endpoints must bind to the stated identities.
      let receiverName: string | undefined;
      if (input.receiver !== undefined) {
        const checked = memberIdentity(s.config, input.receiver);
        if (!s.members[checked.name])
          throw Error("receiver not registered: " + checked.name);
        receiverName = checked.name;
      }
      if (source.kind === "member") {
        if (source.member !== provider.name)
          throw Error("source member must be the provider");
      }
      if (destination.kind === "member") {
        if (!input.receiver)
          throw Error("receiver identity required for member destination");
        if (destination.member !== receiverName)
          throw Error("receiver identity does not match destination member");
      } else if (receiverName !== undefined) {
        // A receiver may be recorded for a chest/drop handoff as the beneficiary,
        // but identity still has to be a configured member.
      }
      if (
        source.kind === "member" &&
        destination.kind === "member" &&
        source.member === destination.member
      )
        throw Error("self inventory transfer forbidden");
      if (receiverName === provider.name && destination.kind === "member")
        throw Error("receiver and provider must differ");
      let preconditions: TransferPreconditions = {};
      if (input.preconditions !== undefined) {
        const p = assertObject(input.preconditions, "preconditions");
        assertKeys(p, ["sourceAtLeast", "destinationCapacity"], "preconditions");
        preconditions = {};
        if (p.sourceAtLeast !== undefined)
          preconditions.sourceAtLeast = assertInt(
            p.sourceAtLeast,
            0,
            1_000_000_000,
            "sourceAtLeast",
          );
        if (p.destinationCapacity !== undefined)
          preconditions.destinationCapacity = assertInt(
            p.destinationCapacity,
            0,
            1_000_000_000,
            "destinationCapacity",
          );
      }
      const ttl =
        input.ttlMs === undefined
          ? s.config.policy.transferTtlMs
          : assertInt(input.ttlMs, 1000, 300000, "transfer ttl");
      const activeTransfers = s.transfers.filter(
        (t) => t.status === "open" || t.status === "review",
      );
      if (activeTransfers.length >= s.config.policy.maxActiveTransfers)
        throw Error("transfer capacity exceeded");
      const locks = this.transferLocks(source, destination);
      const chestLocks = this.activeChestLocks(s);
      for (const lock of locks) {
        const chestId = lock.slice("chest:".length);
        if (chestLocks.has(chestId)) return undefined;
      }
      if (source.kind === "stock") {
        if (this.availableStock(s, input.item) < count) return undefined;
      }
      let id: string;
      if (input.id !== undefined) {
        assertId(input.id, "transfer id");
        if (s.transfers.some((t) => t.id === input.id))
          throw Error("duplicate transfer id " + input.id);
        id = input.id;
      } else {
        s.counters.transfer++;
        id = "tr-" + s.counters.transfer;
      }
      const transfer: TransferRecord = {
        id,
        provider: provider.name,
        ...(receiverName ? { receiver: receiverName } : {}),
        item: input.item,
        count,
        source,
        destination,
        preconditions,
        locks,
        token: this.nextToken(s, "transfer"),
        status: "open",
        createdAt: now,
        updatedAt: now,
        until: now + ttl,
        epoch: 1,
        attempts: 0,
      };
      s.transfers.push(transfer);
      if (s.transfers.length > 1024) {
        const active = s.transfers.filter(
          (t) => t.status === "open" || t.status === "review",
        );
        const terminal = s.transfers
          .filter((t) => t.status !== "open" && t.status !== "review")
          .slice(-512);
        s.transfers = [...terminal, ...active].sort(
          (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
        );
      }
      this.checkStockInvariant(s);
      this.log(
        s,
        "transfer-plan",
        provider.name,
        id + " " + count + " " + input.item,
      );
      return { transfer: this.transferView(transfer), token: transfer.token! };
    });
  }

  private assertTransferIdentity(
    s: TeamState,
    transfer: TransferRecord,
    provider: MemberIdentity,
    receiver?: MemberIdentity,
  ) {
    const checked = this.assertIdentity(s, provider);
    if (transfer.provider !== checked.record.name)
      throw Error("transfer provider identity mismatch");
    if (transfer.destination.kind === "member") {
      if (!receiver) throw Error("receiver identity required");
      const checkedReceiver = this.assertIdentity(s, receiver);
      if (checkedReceiver.record.name !== transfer.destination.member)
        throw Error("receiver identity mismatch");
      if (transfer.receiver !== checkedReceiver.record.name)
        throw Error("receiver endpoint mismatch");
    } else if (receiver !== undefined) {
      const checkedReceiver = this.assertIdentity(s, receiver);
      if (transfer.receiver && checkedReceiver.record.name !== transfer.receiver)
        throw Error("receiver identity mismatch");
    }
    return checked;
  }

  private validateReceipt(
    transfer: TransferRecord,
    receipt: unknown,
    expectedCount: number,
    now: number,
    options: { zeroMovement?: boolean; requireEvidence?: boolean } = {},
  ): TransferReceipt {
    const r = assertObject(receipt, "transfer receipt");
    assertKeys(
      r,
      [
        "transferId",
        "item",
        "count",
        "sourceBefore",
        "sourceAfter",
        "destinationBefore",
        "destinationAfter",
        "destinationCapacity",
        "observedAt",
        "evidence",
      ],
      "transfer receipt",
    );
    if (r.transferId !== transfer.id)
      throw Error("receipt transfer id mismatch");
    if (r.item !== transfer.item) throw Error("receipt item mismatch");
    const count = assertInt(r.count, 0, 1_000_000_000, "receipt count");
    if (count !== expectedCount) throw Error("receipt count mismatch");
    const sourceBefore = assertInt(r.sourceBefore, 0, 1_000_000_000, "sourceBefore");
    const sourceAfter = assertInt(r.sourceAfter, 0, 1_000_000_000, "sourceAfter");
    const destinationBefore = assertInt(
      r.destinationBefore,
      0,
      1_000_000_000,
      "destinationBefore",
    );
    const destinationAfter = assertInt(
      r.destinationAfter,
      0,
      1_000_000_000,
      "destinationAfter",
    );
    if (options.zeroMovement) {
      if (sourceBefore !== sourceAfter || destinationBefore !== destinationAfter)
        throw Error("failure receipt shows physical movement; reconcile instead");
    } else {
      if (sourceBefore - sourceAfter !== expectedCount)
        throw Error("receipt source delta mismatch");
      if (destinationAfter - destinationBefore !== expectedCount)
        throw Error("receipt destination delta mismatch");
    }
    if (r.destinationCapacity !== undefined)
      assertInt(
        r.destinationCapacity,
        0,
        1_000_000_000,
        "destinationCapacity",
      );
    const observedAt = assertInt(r.observedAt, 0, Number.MAX_SAFE_INTEGER, "observedAt");
    if (observedAt < transfer.createdAt)
      throw Error("receipt predates transfer intent");
    if (observedAt > now + 60_000)
      throw Error("receipt timestamp is in the future");
    if (r.evidence !== undefined) {
      if (typeof r.evidence !== "string" || r.evidence.length > 500)
        throw Error("invalid receipt evidence");
    }
    const out: TransferReceipt = {
      transferId: transfer.id,
      item: transfer.item,
      count,
      sourceBefore,
      sourceAfter,
      destinationBefore,
      destinationAfter,
      ...(typeof r.destinationCapacity === "number"
        ? { destinationCapacity: r.destinationCapacity }
        : {}),
      observedAt,
      ...(typeof r.evidence === "string" && r.evidence.trim()
        ? { evidence: r.evidence.trim() }
        : {}),
    };
    if (!options.zeroMovement) {
      if (options.requireEvidence !== false && !out.evidence)
        throw Error("receipt evidence required");
      if (
        transfer.preconditions.sourceAtLeast !== undefined &&
        out.sourceBefore < transfer.preconditions.sourceAtLeast
      )
        throw Error("transfer precondition failed: source count");
      if (
        transfer.preconditions.destinationCapacity !== undefined
      ) {
        if (out.destinationCapacity === undefined)
          throw Error("transfer precondition failed: destination capacity missing");
        if (
          out.destinationCapacity < transfer.preconditions.destinationCapacity ||
          out.destinationCapacity < expectedCount
        )
          throw Error("transfer precondition failed: destination capacity");
      }
    }
    return out;
  }

  private postLedger(
    s: TeamState,
    transfer: TransferRecord,
    movedCount: number,
  ) {
    let stock = s.stock;
    if (transfer.source.kind === "stock") {
      if ((stock[transfer.item] ?? 0) < movedCount)
        throw Error("insufficient stock ledger for transfer");
      stock = stockSubtract(stock, { [transfer.item]: movedCount });
    }
    if (transfer.destination.kind === "stock")
      stock = stockSum(stock, { [transfer.item]: movedCount });
    s.stock = stock;
  }

  private finishTransfer(
    s: TeamState,
    transfer: TransferRecord,
    status: "confirmed" | "partial" | "failed",
    movedCount: number,
    receipt: TransferReceipt | undefined,
    evidence: string,
    now: number,
  ) {
    if (status !== "failed") this.postLedger(s, transfer, movedCount);
    transfer.status = status;
    transfer.token = undefined;
    transfer.epoch++;
    transfer.updatedAt = now;
    transfer.evidence = evidence.slice(0, 500);
    if (receipt) transfer.receipt = receipt;
    if (status !== "failed") {
      transfer.confirmedCount = movedCount;
      transfer.movedAt = now;
    }
    this.checkStockInvariant(s);
  }

  confirmTransfer(input: ConfirmTransferInput): TransferView {
    const rawInput = assertObject(input, "transfer confirmation");
    assertKeys(
      rawInput,
      ["transferId", "token", "provider", "receiver", "receipt"],
      "transfer confirmation",
    );
    const receiptEvidence =
      isPlainObject(input.receipt) && typeof input.receipt.evidence === "string"
        ? input.receipt.evidence.trim()
        : "";
    return this.tx((s, { now }) => {
      assertId(input.transferId, "transfer id");
      const transfer = s.transfers.find((t) => t.id === input.transferId);
      if (!transfer) throw Error("unknown transfer " + input.transferId);
      if (transfer.status !== "open")
        throw Error(
          transfer.status === "review"
            ? "transfer expired/quarantined; reconcile instead"
            : "transfer is already " + transfer.status,
        );
      if (typeof input.token !== "string" || input.token !== transfer.token)
        throw Error("stale transfer token");
      this.assertTransferIdentity(s, transfer, input.provider, input.receiver);
      const receipt = this.validateReceipt(
        transfer,
        input.receipt,
        transfer.count,
        now,
      );
      const evidence = receipt.evidence || receiptEvidence;
      if (!evidence) throw Error("receipt evidence required");
      this.finishTransfer(
        s,
        transfer,
        "confirmed",
        transfer.count,
        receipt,
        evidence,
        now,
      );
      transfer.attempts++;
      this.log(
        s,
        "transfer-confirmed",
        transfer.provider,
        transfer.id + " " + transfer.count + " " + transfer.item,
      );
      return this.transferView(transfer);
    });
  }

  failTransfer(input: FailTransferInput): TransferView {
    const rawInput = assertObject(input, "transfer failure report");
    assertKeys(
      rawInput,
      [
        "transferId",
        "token",
        "provider",
        "receiver",
        "reason",
        "retryable",
        "receipt",
      ],
      "transfer failure report",
    );
    if (typeof input.reason !== "string" || !input.reason.trim())
      throw Error("failure reason required");
    if (input.reason.length > 500) throw Error("failure reason too long");
    if (input.retryable !== undefined && typeof input.retryable !== "boolean")
      throw Error("invalid retryable flag");
    return this.tx((s, { now }) => {
      assertId(input.transferId, "transfer id");
      const transfer = s.transfers.find((t) => t.id === input.transferId);
      if (!transfer) throw Error("unknown transfer " + input.transferId);
      if (transfer.status !== "open")
        throw Error(
          transfer.status === "review"
            ? "transfer expired; use reconcileTransfer"
            : "transfer is already " + transfer.status,
        );
      if (typeof input.token !== "string" || input.token !== transfer.token)
        throw Error("stale transfer token");
      this.assertTransferIdentity(s, transfer, input.provider, input.receiver);
      if (input.receipt !== undefined)
        this.validateReceipt(transfer, input.receipt, transfer.count, now, {
          zeroMovement: true,
        });
      transfer.lastError = input.reason.trim().slice(0, 500);
      transfer.updatedAt = now;
      transfer.attempts++;
      if (input.retryable) {
        transfer.until = now + s.config.policy.transferTtlMs;
        this.log(
          s,
          "transfer-retry",
          transfer.provider,
          transfer.id + " " + input.reason.trim(),
        );
      } else {
        transfer.status = "failed";
        transfer.token = undefined;
        transfer.epoch++;
        transfer.evidence = input.reason.trim().slice(0, 500);
        this.checkStockInvariant(s);
        this.log(
          s,
          "transfer-failed",
          transfer.provider,
          transfer.id + " " + input.reason.trim(),
        );
      }
      return this.transferView(transfer);
    });
  }

  reconcileTransfer(input: ReconcileTransferInput): TransferView {
    const rawInput = assertObject(input, "transfer reconciliation");
    assertKeys(
      rawInput,
      [
        "transferId",
        "provider",
        "receiver",
        "outcome",
        "movedCount",
        "token",
        "receipt",
        "evidence",
      ],
      "transfer reconciliation",
    );
    if (!["not-moved", "moved", "partial"].includes(input.outcome))
      throw Error("invalid reconciliation outcome");
    if (typeof input.evidence !== "string" || !input.evidence.trim())
      throw Error("reconciliation evidence required");
    if (input.evidence.length > 500) throw Error("evidence too long");
    return this.tx((s, { now }) => {
      assertId(input.transferId, "transfer id");
      const transfer = s.transfers.find((t) => t.id === input.transferId);
      if (!transfer) throw Error("unknown transfer " + input.transferId);
      if (transfer.status !== "open" && transfer.status !== "review")
        throw Error("transfer is already " + transfer.status);
      if (transfer.status === "open") {
        if (typeof input.token !== "string" || input.token !== transfer.token)
          throw Error("stale transfer token");
      }
      this.assertTransferIdentity(s, transfer, input.provider, input.receiver);
      const evidence = input.evidence.trim().slice(0, 500);
      if (input.outcome === "not-moved") {
        if (input.receipt)
          this.validateReceipt(transfer, input.receipt, transfer.count, now, {
            zeroMovement: true,
          });
        this.finishTransfer(
          s,
          transfer,
          "failed",
          0,
          undefined,
          evidence,
          now,
        );
        transfer.lastError = evidence;
        this.log(s, "transfer-reconciled-not-moved", transfer.provider, transfer.id);
        return this.transferView(transfer);
      }
      if (input.outcome === "moved") {
        if (input.movedCount !== undefined && input.movedCount !== transfer.count)
          throw Error("moved reconciliation count mismatch");
        if (!input.receipt) throw Error("receipt required for moved transfer");
        const receipt = this.validateReceipt(
          transfer,
          input.receipt,
          transfer.count,
          now,
          { requireEvidence: false },
        );
        this.finishTransfer(
          s,
          transfer,
          "confirmed",
          transfer.count,
          receipt,
          evidence,
          now,
        );
        this.log(s, "transfer-reconciled-moved", transfer.provider, transfer.id);
        return this.transferView(transfer);
      }
      if (
        typeof input.movedCount !== "number" ||
        !Number.isSafeInteger(input.movedCount) ||
        input.movedCount <= 0 ||
        input.movedCount >= transfer.count
      )
        throw Error("partial reconciliation needs a moved count between 1 and count-1");
      if (!input.receipt) throw Error("receipt required for partial transfer");
      const receipt = this.validateReceipt(
        transfer,
        input.receipt,
        input.movedCount,
        now,
        { requireEvidence: false },
      );
      this.finishTransfer(
        s,
        transfer,
        "partial",
        input.movedCount,
        receipt,
        evidence,
        now,
      );
      this.log(
        s,
        "transfer-reconciled-partial",
        transfer.provider,
        transfer.id + " " + input.movedCount,
      );
      return this.transferView(transfer);
    });
  }

  // ----- offers / requests / loans / exchanges -----

  private offerView(offer: OfferRecord): OfferView {
    return clone(offer);
  }

  private validateOfferStock(
    stock: unknown,
    label: string,
    maxPerItem: number,
  ): Stock {
    const normalized = validateStock(stock, {
      allowZero: false,
      maxCount: maxPerItem,
    });
    if (!Object.keys(normalized).length) throw Error("offer needs " + label);
    return normalized;
  }

  createOffer(input: CreateOfferInput): OfferView {
    const rawInput = assertObject(input, "offer");
    assertKeys(
      rawInput,
      ["id", "kind", "from", "to", "items", "want", "note", "ttlMs", "dueAt"],
      "offer",
    );
    return this.tx((s, { now }) => {
      if (!["give", "take", "loan", "exchange"].includes(input.kind))
        throw Error("invalid offer kind");
      if (s.control.paused || s.control.halted)
        throw Error("team controls block new offers");
      if (input.kind === "give" || input.kind === "take") {
        if (!s.config.policy.allowTransfers)
          throw Error("transfer policy disabled");
      } else if (input.kind === "loan") {
        if (!s.config.policy.allowLoans) throw Error("loan policy disabled");
      } else if (!s.config.policy.allowExchange) {
        throw Error("exchange policy disabled");
      }
      const { record: from } = this.assertIdentity(s, input.from);
      if (from.status !== "online" || from.paused)
        throw Error("offer sender unavailable");
      let to: string | undefined;
      if (input.to !== undefined) {
        if (
          typeof input.to !== "string" ||
          !s.config.members.some((m) => m.name === input.to)
        )
          throw Error("unknown offer recipient");
        if (input.to === from.name)
          throw Error("cannot offer to self");
        to = input.to;
      }
      const items = this.validateOfferStock(
        input.items,
        "items",
        s.config.policy.maxOfferQuantity,
      );
      if (input.kind === "loan") {
        for (const count of Object.values(items))
          if (count > s.config.policy.maxLoanQuantity)
            throw Error("loan exceeds policy quantity limit");
      }
      let want: Stock | undefined;
      if (input.want !== undefined) {
        want = this.validateOfferStock(
          input.want,
          "requested items",
          s.config.policy.maxOfferQuantity,
        );
      }
      if (input.kind === "exchange" && !want)
        throw Error("exchange needs requested items");
      if (
        (input.kind === "give" || input.kind === "take") &&
        want !== undefined
      )
        throw Error("give/take offers cannot request return items");
      if (input.kind === "loan" && !want) want = { ...items };
      let note: string | undefined;
      if (input.note !== undefined) {
        if (typeof input.note !== "string" || input.note.length > 120)
          throw Error("invalid offer note");
        note = input.note.trim();
      }
      let dueAt: number | undefined;
      if (input.dueAt !== undefined) {
        dueAt = assertInt(input.dueAt, now + 1, numberSafe(), "loan due time");
      }
      const ttl =
        input.ttlMs === undefined
          ? s.config.policy.offerTtlMs
          : assertInt(input.ttlMs, 1000, 300000, "offer ttl");
      if (s.offers.length >= s.config.policy.maxOffers)
        throw Error("offer capacity exceeded");
      let id: string;
      if (input.id !== undefined) {
        assertId(input.id, "offer id");
        if (s.offers.some((o) => o.id === input.id))
          throw Error("duplicate offer id " + input.id);
        id = input.id;
      } else {
        s.counters.offer++;
        id = "off-" + s.counters.offer;
      }
      const offer: OfferRecord = {
        id,
        kind: input.kind,
        from: from.name,
        ...(to ? { to } : {}),
        items,
        ...(want ? { want } : {}),
        ...(note ? { note } : {}),
        ...(dueAt !== undefined ? { dueAt } : {}),
        status: "open",
        createdAt: now,
        expiresAt: now + ttl,
      };
      s.offers.push(offer);
      if (s.offers.length > s.config.policy.maxOffers + 128) {
        s.offers = s.offers.filter((o) => o.status === "open").slice(-s.config.policy.maxOffers);
      }
      this.log(s, "offer-created", from.name, id + " " + input.kind);
      return this.offerView(offer);
    });
  }

  acceptOffer(offerId: string, member: MemberIdentity): OfferView {
    assertId(offerId, "offer id");
    return this.tx((s, { now }) => {
      if (s.control.paused || s.control.halted)
        throw Error("team controls block accepting offers");
      const { record: acceptor } = this.assertIdentity(s, member);
      if (acceptor.status !== "online" || acceptor.paused || acceptor.busy)
        throw Error("accepting member unavailable");
      const offer = s.offers.find((o) => o.id === offerId);
      if (!offer) throw Error("unknown offer " + offerId);
      if (offer.status !== "open")
        throw Error(offer.status === "expired" ? "offer expired" : "offer already " + offer.status);
      if (offer.expiresAt <= now) {
        offer.status = "expired";
        throw Error("offer expired");
      }
      if (offer.from === acceptor.name)
        throw Error("cannot accept own offer");
      if (offer.to !== undefined && offer.to !== acceptor.name)
        throw Error("offer directed to another member");
      offer.status = "accepted";
      offer.acceptedBy = acceptor.name;
      offer.acceptedAt = now;
      if (offer.kind === "loan") {
        const loan: LoanRecord = {
          id: "loan-" + offer.id,
          offerId: offer.id,
          lender: offer.from,
          borrower: acceptor.name,
          items: clone(offer.items),
          repayment: clone(offer.want ?? offer.items),
          ...(offer.dueAt !== undefined ? { dueAt: offer.dueAt } : {}),
          status: "open",
          createdAt: now,
        };
        s.loans.push(loan);
      }
      this.log(s, "offer-accepted", acceptor.name, offer.id);
      return this.offerView(offer);
    });
  }

  declineOffer(offerId: string, member: MemberIdentity): OfferView {
    assertId(offerId, "offer id");
    return this.tx((s, { now }) => {
      const { record } = this.assertIdentity(s, member);
      const offer = s.offers.find((o) => o.id === offerId);
      if (!offer) throw Error("unknown offer " + offerId);
      if (offer.status !== "open") throw Error("offer is already " + offer.status);
      if (offer.expiresAt <= now) {
        offer.status = "expired";
        throw Error("offer expired");
      }
      if (offer.to !== undefined && offer.to !== record.name)
        throw Error("offer directed to another member");
      if (offer.from === record.name) throw Error("cannot decline own offer");
      offer.status = "declined";
      offer.acceptedBy = record.name;
      offer.acceptedAt = now;
      this.log(s, "offer-declined", record.name, offer.id);
      return this.offerView(offer);
    });
  }

  cancelOffer(offerId: string, from: MemberIdentity): OfferView {
    assertId(offerId, "offer id");
    return this.tx((s, { now }) => {
      const { record } = this.assertIdentity(s, from);
      const offer = s.offers.find((o) => o.id === offerId);
      if (!offer) throw Error("unknown offer " + offerId);
      if (offer.status !== "open") throw Error("offer is already " + offer.status);
      if (offer.from !== record.name)
        throw Error("only the offer owner can cancel it");
      offer.status = "cancelled";
      offer.acceptedAt = now;
      this.log(s, "offer-cancelled", record.name, offer.id);
      return this.offerView(offer);
    });
  }

  // ----- stock admin -----

  restock(stock: Stock, evidence: string): Stock {
    if (typeof evidence !== "string" || !evidence.trim())
      throw Error("stock adjustment evidence required");
    const normalized = validateStock(stock);
    return this.tx((s, { now }) => {
      const holds = this.stockHolds(s);
      for (const [item, count] of Object.entries(holds))
        if ((normalized[item] ?? 0) < count)
          throw Error("restock would violate reservation for " + item);
      s.stock = normalized;
      this.log(s, "stock-restock", "", evidence.trim());
      return clone(s.stock);
    });
  }

  // ----- status -----

  status(): TeamStatus {
    return this.tx((s) => {
      const holds = this.stockHolds(s);
      const free: Stock = {};
      const items = new Set([...Object.keys(s.stock), ...Object.keys(holds)]);
      for (const item of [...items].sort())
        free[item] = (s.stock[item] ?? 0) - (holds[item] ?? 0);
      return {
        teamId: s.config.teamId,
        world: s.config.world,
        control: clone(s.control),
        paused: s.control.paused,
        halted: s.control.halted,
        coordinator: this.coordinatorViewOf(s.coordinator),
        members: s.config.members
          .map((m) => s.members[m.name])
          .filter((r): r is MemberRecord => !!r)
          .map((r) => this.memberView(s, r)),
        stock: clone(s.stock),
        free,
        holds,
        plans: s.plans.map((p) => clone(p)),
        tasks: s.tasks.map((t) => this.taskView(s, t)),
        reservations: s.reservations.map((r) => ({
          id: r.id,
          kind: r.kind,
          member: r.member,
          ...(r.items ? { items: clone(r.items) } : {}),
          ...(r.chestId ? { chestId: r.chestId } : {}),
          status: r.status,
          ...(r.reason ? { reason: r.reason } : {}),
          createdAt: r.createdAt,
          until: r.until,
        })),
        transfers: s.transfers.map((t) => this.transferView(t)),
        offers: s.offers.map((o) => this.offerView(o)),
        loans: s.loans.map((l) => clone(l)),
      };
    });
  }
}

function numberSafe() {
  return Number.MAX_SAFE_INTEGER;
}

function s_isPlan(value: unknown): value is PlanInput {
  return isPlainObject(value);
}
