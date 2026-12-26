/**
 * Multi-party chat arbitration and bounded bot-to-bot protocol.
 *
 * Every game chat message is untrusted data. The arbiter decides which one
 * configured member (if any) should answer, persists conversation ownership
 * with expiry, rejects stale reply tokens, suppresses duplicates, flood and
 * bot loops, and never turns chat text into team permissions or controls.
 */
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import type { Point } from "./world.ts";
import {
  memberIdentity,
  openTeamDatabase,
  validPoint,
  validateTeamConfig,
  type MemberIdentity,
  type NormalizedTeamConfig,
  type TeamConfig,
} from "./team.ts";

export const CHAT_ROLES = [
  "owner",
  "authorized",
  "team",
  "guest",
  "server",
  "system",
] as const;
export type ChatRole = (typeof CHAT_ROLES)[number];

export const BOT_PROTOCOL_TYPES = [
  "request",
  "offer",
  "ack",
  "handoff",
  "status",
  "done",
] as const;
export type BotProtocolType = (typeof BOT_PROTOCOL_TYPES)[number];

export const BOT_PREFIX = "[cm-bot]";
const BOT_MAX_WIRE = 256;
const BOT_TEXT_MAX = 80;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const CONV_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MC_NAME_RE = /^[A-Za-z0-9_]{3,16}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const DIM_RE = /^[a-z0-9_:-]{1,64}$/;

export type BotEnvelope = {
  nonce: string;
  taskId: string;
  round: number;
  from: string;
  type: BotProtocolType;
  to?: string;
  text?: string;
};

export type BotEnvelopeInput = BotEnvelope;

export type ChatPresenceInfo = {
  online?: boolean;
  busy?: boolean;
  incapacitated?: boolean;
  paused?: boolean;
  health?: number;
  food?: number;
  position?: Point;
  dimension?: string;
};

export type ChatPresenceSnapshot = ChatPresenceInfo & { member: string };

export type ChatPresence = {
  member: string;
  online: boolean;
  busy: boolean;
  incapacitated: boolean;
  paused: boolean;
  health: number;
  food: number;
  position?: Point;
  dimension: string;
  updatedAt: number;
};

export type ChatMessageInput = {
  id?: string;
  speaker: string;
  name?: string;
  role?: ChatRole;
  text: string;
  mentions?: string[];
  replyTo?: string;
  conversationKey?: string;
  position?: Point;
  dimension?: string;
  timestamp?: number;
  presence?: ChatPresenceSnapshot[];
  fragment?: boolean;
};

export type ChatSuppressed = {
  duplicates: boolean;
  rateLimit: boolean;
  loop: boolean;
  unaddressed: boolean;
};

export type ChatDecision = {
  shouldReply: boolean;
  member: string | null;
  reason: string;
  conversationKey: string;
  conversationOwner: string | null;
  expiresAt: number | null;
  token?: string;
  mergedText?: string;
  messageIds?: string[];
  protocol?: BotEnvelope;
  responderProfile?: { persona?: string; language?: string; radius: number };
  suppressed: ChatSuppressed;
};

export type ChatReplyInput = {
  token: string;
  text: string;
  conversationKey?: string;
  messageId?: string;
};

export type ChatReplyResult = {
  ok: boolean;
  reason?: string;
  conversationKey?: string;
  conversationOwner?: string | null;
  expiresAt?: number;
  epoch?: number;
  outboundMessageId?: string;
};

export type ContextEntry = {
  id: string;
  speaker: string;
  role: ChatRole;
  text: string;
  at: number;
  outbound?: boolean;
  fragment?: boolean;
};

export type BotThreadView = {
  taskId: string;
  nonce: string;
  requester: string;
  responder: string | null;
  roundSeen: number;
  status: "open" | "terminal";
  lastType?: BotProtocolType;
  messageIds: string[];
  createdAt: number;
  lastAt: number;
};

export type ChatConversationView = {
  key: string;
  kind: "chat" | "bot";
  owner: string | null;
  ownerActive: boolean;
  epoch: number;
  ownerSince: number;
  expiresAt: number;
  lastMessageId?: string;
  lastReplyAt?: number;
  context: ContextEntry[];
  botThread?: BotThreadView;
};

export type ChatStatus = {
  conversations: ChatConversationView[];
  presence: ChatPresence[];
  recentReplies: Record<string, number>;
  recentBotMessages: Record<string, number>;
};

export type TeamChatOptions = {
  clock?: () => number;
  conversationTtlMs?: number;
  presenceTimeoutMs?: number;
  fragmentWindowMs?: number;
  maxRounds?: number;
  maxBotMessagesPerMinute?: number;
  maxRepliesPerMinute?: number;
  maxConversations?: number;
  maxMessages?: number;
};

type StoredBaseDecision = {
  target?: string;
  reason: string;
  suppressed: ChatSuppressed;
  mergedText?: string;
  messageIds?: string[];
};

type MessageRecord = {
  id: string;
  speaker: string;
  name: string;
  role: ChatRole;
  text: string;
  mentions: string[];
  replyTo?: string;
  conversationKey: string;
  position?: Point;
  dimension?: string;
  timestamp: number;
  at: number;
  decidedBy: string[];
  outbound?: boolean;
  responder?: string;
  baseDecision?: StoredBaseDecision;
  protocol?: BotEnvelope;
};

type BotThreadRecord = {
  taskId: string;
  nonce: string;
  requester: string;
  responder: string | null;
  roundSeen: number;
  status: "open" | "terminal";
  lastType?: BotProtocolType;
  messageIds: string[];
  contentHashes: string[];
  createdAt: number;
  lastAt: number;
};

type ConversationRecord = {
  key: string;
  kind: "chat" | "bot";
  owner: string | null;
  token: string | null;
  epoch: number;
  ownerSince: number;
  expiresAt: number;
  lastMessageId?: string;
  lastSpeaker?: string;
  lastIncomingAt?: number;
  lastReplyAt?: number;
  context: ContextEntry[];
  botThread?: BotThreadRecord;
};

type ChatState = {
  conversations: Record<string, ConversationRecord>;
  messages: Record<string, MessageRecord>;
  presence: Record<string, ChatPresence>;
  replyTimes: Record<string, number[]>;
  botRate: Record<string, number[]>;
  counters: { token: number; message: number; context: number };
};

const NO_SUPPRESSION: ChatSuppressed = {
  duplicates: false,
  rateLimit: false,
  loop: false,
  unaddressed: false,
};

function suppressed(partial: Partial<ChatSuppressed> = {}): ChatSuppressed {
  return { ...NO_SUPPRESSION, ...partial };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function assertObject(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw Error("invalid " + label);
  return value;
}

function assertKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
) {
  for (const key of Object.keys(obj))
    if (!allowed.includes(key))
      throw Error("unexpected field " + key + " in " + label);
}

function validateRounds(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > 16
  )
    throw Error("invalid maxRounds");
  return value;
}

function envelopeShape(
  raw: unknown,
  config: NormalizedTeamConfig,
  maxRounds: number,
): BotEnvelope {
  const env = assertObject(raw, "protocol envelope");
  assertKeys(
    env,
    ["nonce", "taskId", "round", "from", "type", "to", "text"],
    "protocol envelope",
  );
  if (typeof env.nonce !== "string" || !NONCE_RE.test(env.nonce))
    throw Error("invalid protocol nonce");
  if (typeof env.taskId !== "string" || !ID_RE.test(env.taskId))
    throw Error("invalid protocol task id");
  if (
    typeof env.round !== "number" ||
    !Number.isSafeInteger(env.round) ||
    env.round < 0 ||
    env.round > maxRounds
  )
    throw Error("invalid protocol round");
  const member = (name: unknown) =>
    typeof name === "string" && config.members.some((m) => m.name === name);
  if (!member(env.from)) throw Error("protocol sender must be a team member");
  const from = env.from as string;
  if (
    typeof env.type !== "string" ||
    !(BOT_PROTOCOL_TYPES as readonly string[]).includes(env.type)
  )
    throw Error("invalid protocol type");
  const type = env.type as BotProtocolType;
  let to: string | undefined;
  if (env.to !== undefined) {
    if (!member(env.to)) throw Error("protocol recipient must be a team member");
    if (env.to === from) throw Error("protocol recipient cannot be sender");
    to = env.to as string;
  }
  let text: string | undefined;
  if (env.text !== undefined) {
    if (
      typeof env.text !== "string" ||
      !env.text.trim() ||
      env.text.length > BOT_TEXT_MAX ||
      /[\0\r\n]/.test(env.text)
    )
      throw Error("invalid protocol text");
    text = env.text.trim();
  }
  return {
    nonce: env.nonce,
    taskId: env.taskId,
    round: env.round,
    from,
    type,
    ...(to ? { to } : {}),
    ...(text ? { text } : {}),
  };
}

export function formatBotMessage(
  input: BotEnvelopeInput,
  config: TeamConfig | NormalizedTeamConfig,
  maxRounds = 4,
): string {
  const normalized = validateTeamConfig(config);
  const max = validateRounds(maxRounds);
  const env = envelopeShape(input, normalized, max);
  const wire = BOT_PREFIX + JSON.stringify(env);
  if (wire.length > BOT_MAX_WIRE)
    throw Error("protocol message too long for chat");
  return wire;
}

export function parseBotMessage(
  text: string,
  config: TeamConfig | NormalizedTeamConfig,
  senderName?: string,
  maxRounds = 4,
): BotEnvelope | undefined {
  try {
    if (typeof text !== "string" || !text.startsWith(BOT_PREFIX)) return undefined;
    if (text.length > BOT_MAX_WIRE) return undefined;
    const normalized = validateTeamConfig(config);
    const max = validateRounds(maxRounds);
    const parsed = JSON.parse(text.slice(BOT_PREFIX.length)) as unknown;
    const env = envelopeShape(parsed, normalized, max);
    if (senderName !== undefined && env.from !== senderName) return undefined;
    return env;
  } catch {
    return undefined;
  }
}

function envelopeHash(env: BotEnvelope) {
  return createHash("sha256")
    .update(JSON.stringify(env))
    .digest("hex")
    .slice(0, 32);
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function textMentions(text: string, names: string[]) {
  const lower = text.toLowerCase();
  const found: string[] = [];
  for (const name of names) {
    const re = new RegExp(
      "(^|[^A-Za-z0-9_])@?" + escapeRegExp(name.toLowerCase()) + "(?![A-Za-z0-9_])",
    );
    if (re.test(lower)) found.push(name);
  }
  return found;
}

const IGNORE_MENTION_WORDS = new Set([
  "team",
  "all",
  "everyone",
  "here",
  "bots",
]);

const TEAM_BROADCAST_RE =
  /(^|[^A-Za-z0-9_])(team|everyone|bots)(?![A-Za-z0-9_])/i;

export class TeamChatArbiter {
  private db: DatabaseSync;
  private clock: () => number;
  private config: NormalizedTeamConfig;
  private conversationTtlMs: number;
  private presenceTimeoutMs: number;
  private fragmentWindowMs: number;
  private maxRounds: number;
  private maxBotMessagesPerMinute: number;
  private maxRepliesPerMinute: number;
  private maxConversations: number;
  private maxMessages: number;

  constructor(
    file: string,
    config: TeamConfig | NormalizedTeamConfig,
    options: TeamChatOptions = {},
  ) {
    this.config = validateTeamConfig(config);
    this.clock = options.clock ?? Date.now;
    const bounded = (
      value: unknown,
      fallback: number,
      min: number,
      max: number,
      label: string,
    ) => {
      if (value === undefined) return fallback;
      if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < min ||
        value > max
      )
        throw Error("invalid chat option " + label);
      return value;
    };
    this.conversationTtlMs = bounded(
      options.conversationTtlMs,
      15_000,
      1_000,
      300_000,
      "conversationTtlMs",
    );
    this.presenceTimeoutMs = bounded(
      options.presenceTimeoutMs,
      60_000,
      1_000,
      600_000,
      "presenceTimeoutMs",
    );
    this.fragmentWindowMs = bounded(
      options.fragmentWindowMs,
      3_000,
      0,
      60_000,
      "fragmentWindowMs",
    );
    this.maxRounds = validateRounds(options.maxRounds ?? 4);
    this.maxBotMessagesPerMinute = bounded(
      options.maxBotMessagesPerMinute,
      12,
      1,
      120,
      "maxBotMessagesPerMinute",
    );
    this.maxRepliesPerMinute = bounded(
      options.maxRepliesPerMinute,
      20,
      1,
      120,
      "maxRepliesPerMinute",
    );
    this.maxConversations = bounded(
      options.maxConversations,
      256,
      8,
      4096,
      "maxConversations",
    );
    this.maxMessages = bounded(
      options.maxMessages,
      1000,
      32,
      20_000,
      "maxMessages",
    );
    this.db = openTeamDatabase(
      file,
      "CREATE TABLE IF NOT EXISTS chat_state(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, body TEXT NOT NULL)",
    );
  }

  close() {
    this.db.close();
  }

  private tx<T>(fn: (s: ChatState, now: number) => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let row = this.db
        .prepare("SELECT body FROM chat_state WHERE id=1")
        .get() as { body?: unknown } | undefined;
      let raw: string;
      if (!row || typeof row.body !== "string") {
        const initial: ChatState = {
          conversations: {},
          messages: {},
          presence: {},
          replyTimes: {},
          botRate: {},
          counters: { token: 0, message: 0, context: 0 },
        };
        raw = JSON.stringify(initial);
        this.db
          .prepare("INSERT INTO chat_state(id,revision,body) VALUES(1,1,?)")
          .run(raw);
      } else {
        raw = row.body;
      }
      const s = JSON.parse(raw) as ChatState;
      const now = this.clock();
      this.normalize(s, now);
      const result = fn(s, now);
      const body = JSON.stringify(s);
      if (body !== raw)
        this.db
          .prepare(
            "UPDATE chat_state SET body=?, revision=revision+1 WHERE id=1",
          )
          .run(body);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private normalize(s: ChatState, now: number) {
    for (const conv of Object.values(s.conversations)) {
      if (conv.owner && conv.expiresAt <= now) {
        conv.owner = null;
        conv.token = null;
        conv.epoch++;
      }
      if (conv.context.length > 20) conv.context = conv.context.slice(-20);
    }
    for (const key of Object.keys(s.replyTimes)) {
      const kept = (s.replyTimes[key] ?? []).filter((t) => t > now - 60_000);
      if (kept.length) s.replyTimes[key] = kept;
      else delete s.replyTimes[key];
    }
    for (const key of Object.keys(s.botRate)) {
      const kept = (s.botRate[key] ?? []).filter((t) => t > now - 60_000);
      if (kept.length) s.botRate[key] = kept;
      else delete s.botRate[key];
    }
  }

  private nextToken(s: ChatState) {
    s.counters.token++;
    return "chat-" + s.counters.token;
  }

  private memberConfig(identity: MemberIdentity) {
    const checked = memberIdentity(this.config, identity);
    return this.config.members.find((m) => m.name === checked.name)!;
  }

  private validatePresencePatch(raw: unknown, memberName: string): ChatPresenceInfo {
    const patch = assertObject(raw, "chat presence");
    assertKeys(
      patch,
      [
        "online",
        "busy",
        "incapacitated",
        "paused",
        "health",
        "food",
        "position",
        "dimension",
      ],
      "chat presence",
    );
    for (const key of [
      "online",
      "busy",
      "incapacitated",
      "paused",
    ] as const) {
      if (patch[key] !== undefined && typeof patch[key] !== "boolean")
        throw Error("invalid presence " + key);
    }
    for (const key of ["health", "food"] as const) {
      if (
        patch[key] !== undefined &&
        (typeof patch[key] !== "number" ||
          !Number.isFinite(patch[key]) ||
          (patch[key] as number) < 0 ||
          (patch[key] as number) > 20)
      )
        throw Error("invalid presence " + key);
    }
    if (patch.position !== undefined && !validPoint(patch.position))
      throw Error("invalid presence position");
    if (patch.dimension !== undefined) {
      if (
        typeof patch.dimension !== "string" ||
        !DIM_RE.test(patch.dimension)
      )
        throw Error("invalid presence dimension");
      const member = this.config.members.find((m) => m.name === memberName);
      if (member && patch.dimension !== member.dimension)
        throw Error("presence dimension outside profile bounds");
    }
    return patch as ChatPresenceInfo;
  }

  private applyPresence(
    s: ChatState,
    memberName: string,
    patch: ChatPresenceInfo,
    now: number,
  ): ChatPresence {
    const existing = s.presence[memberName];
    const member = this.config.members.find((m) => m.name === memberName)!;
    const next: ChatPresence = existing
      ? { ...existing, position: existing.position ? [...existing.position] as Point : undefined }
      : {
          member: memberName,
          online: true,
          busy: false,
          incapacitated: false,
          paused: false,
          health: 20,
          food: 20,
          dimension: member.dimension,
          updatedAt: now,
        };
    if (patch.online !== undefined) next.online = patch.online;
    if (patch.busy !== undefined) next.busy = patch.busy;
    if (patch.incapacitated !== undefined) next.incapacitated = patch.incapacitated;
    if (patch.paused !== undefined) next.paused = patch.paused;
    if (patch.health !== undefined) next.health = patch.health;
    if (patch.food !== undefined) next.food = patch.food;
    if (patch.position !== undefined) next.position = [...patch.position] as Point;
    if (patch.dimension !== undefined) next.dimension = patch.dimension;
    next.updatedAt = now;
    if (!next.position) delete next.position;
    s.presence[memberName] = next;
    return clone(next);
  }

  updateChatPresence(
    identity: MemberIdentity,
    info: ChatPresenceInfo,
  ): ChatPresence {
    const member = this.memberConfig(identity);
    const patch = this.validatePresencePatch(info, member.name);
    return this.tx((s, now) => this.applyPresence(s, member.name, patch, now));
  }

  private presenceView(presence: ChatPresence): ChatPresence {
    return clone(presence);
  }

  private availability(
    s: ChatState,
    member: NormalizedTeamConfig["members"][number],
    now: number,
    options: {
      currentKey?: string;
      ignoreRadius?: boolean;
      position?: Point;
      dimension?: string;
    } = {},
  ): { ok: boolean; why: string } {
    if (member.chat?.enabled === false) return { ok: false, why: "chat-disabled" };
    const presence = s.presence[member.name];
    if (!presence) return { ok: false, why: "no-presence" };
    if (now - presence.updatedAt > this.presenceTimeoutMs)
      return { ok: false, why: "presence-stale" };
    if (!presence.online) return { ok: false, why: "offline" };
    if (presence.incapacitated) return { ok: false, why: "incapacitated" };
    if (presence.paused) return { ok: false, why: "paused" };
    if (presence.busy) return { ok: false, why: "busy" };
    if (presence.health < member.minHealth) return { ok: false, why: "low-health" };
    if (presence.food < member.minFood) return { ok: false, why: "low-food" };
    if (presence.dimension !== member.dimension)
      return { ok: false, why: "dimension" };
    if (options.dimension !== undefined && options.dimension !== member.dimension)
      return { ok: false, why: "dimension" };
    for (const conv of Object.values(s.conversations)) {
      if (
        conv.key !== options.currentKey &&
        conv.owner === member.name &&
        conv.token !== null &&
        conv.expiresAt > now
      )
        return { ok: false, why: "in-other-conversation" };
    }
    if (
      !options.ignoreRadius &&
      options.position &&
      presence.position
    ) {
      const radius = member.chat?.radius ?? 32;
      const dx = options.position[0] - presence.position[0];
      const dy = options.position[1] - presence.position[1];
      const dz = options.position[2] - presence.position[2];
      if (dx * dx + dy * dy + dz * dz > radius * radius)
        return { ok: false, why: "outside-radius" };
    }
    return { ok: true, why: "" };
  }

  private rankCandidates(
    s: ChatState,
    names: string[],
    now: number,
    options: {
      currentKey?: string;
      position?: Point;
      dimension?: string;
      ignoreRadius?: boolean;
    } = {},
  ): string[] {
    const roleOrder = this.config.chat.rolePriority;
    const order = new Map(this.config.members.map((m, i) => [m.name, i] as const));
    const candidates: Array<{
      name: string;
      role: number;
      distance: number;
      index: number;
    }> = [];
    for (const name of names) {
      const member = this.config.members.find((m) => m.name === name);
      if (!member) continue;
      const avail = this.availability(s, member, now, options);
      if (!avail.ok) continue;
      let distance = Number.POSITIVE_INFINITY;
      const presence = s.presence[member.name];
      if (
        options.position &&
        presence?.position &&
        presence.dimension === member.dimension
      ) {
        const dx = options.position[0] - presence.position[0];
        const dy = options.position[1] - presence.position[1];
        const dz = options.position[2] - presence.position[2];
        distance = dx * dx + dy * dy + dz * dz;
      }
      candidates.push({
        name,
        role: roleOrder.indexOf(member.role),
        distance,
        index: order.get(name) ?? 0,
      });
    }
    candidates.sort(
      (a, b) =>
        a.role - b.role ||
        a.distance - b.distance ||
        a.index - b.index ||
        a.name.localeCompare(b.name),
    );
    return candidates.map((c) => c.name);
  }

  private getOrCreateConversation(
    s: ChatState,
    key: string,
    kind: "chat" | "bot",
    now: number,
  ): ConversationRecord {
    let conv = s.conversations[key];
    if (!conv) {
      const keys = Object.keys(s.conversations);
      if (keys.length >= this.maxConversations) {
        const removable = keys
          .map((k) => s.conversations[k]!)
          .filter((c) => !c.owner || c.expiresAt <= now)
          .sort(
            (a, b) =>
              (a.lastIncomingAt ?? a.ownerSince) - (b.lastIncomingAt ?? b.ownerSince) ||
              a.key.localeCompare(b.key),
          )[0];
        if (!removable) throw Error("chat conversation capacity exceeded");
        delete s.conversations[removable.key];
      }
      conv = {
        key,
        kind,
        owner: null,
        token: null,
        epoch: 0,
        ownerSince: 0,
        expiresAt: 0,
        context: [],
      };
      s.conversations[key] = conv;
    }
    return conv;
  }

  private assignOwner(
    s: ChatState,
    conv: ConversationRecord,
    member: string,
    now: number,
  ) {
    const changed = conv.owner !== member || !conv.token || conv.expiresAt <= now;
    if (changed) {
      conv.epoch++;
      conv.owner = member;
      conv.token = this.nextToken(s);
      conv.ownerSince = now;
    }
    conv.expiresAt = now + this.conversationTtlMs;
    return changed;
  }

  private appendContext(
    conv: ConversationRecord,
    entry: ContextEntry,
  ) {
    conv.context.push(entry);
    if (conv.context.length > 20) conv.context = conv.context.slice(-20);
  }

  private mergedContext(
    conv: ConversationRecord,
    current: ContextEntry,
    fallbackAt: number,
  ): { text: string; ids: string[] } {
    const picked: ContextEntry[] = [current];
    for (let i = conv.context.length - 2; i >= 0 && picked.length < 8; i--) {
      const prev = conv.context[i]!;
      const next = picked[0]!;
      if (
        prev.outbound ||
        prev.speaker !== next.speaker ||
        prev.role !== next.role
      )
        break;
      const delta = next.at - prev.at;
      if (
        !Number.isFinite(delta) ||
        delta < 0 ||
        delta > this.fragmentWindowMs ||
        (prev.at === fallbackAt && prev.fragment !== true)
      )
        continue;
      picked.unshift(prev);
    }
    picked.sort((a, b) => a.at - b.at);
    const merged = picked.map((p) => p.text).join(" ");
    return {
      text: merged.length > 500 ? merged.slice(-500) : merged,
      ids: picked.map((p) => p.id),
    };
  }

  private storeMessage(s: ChatState, message: MessageRecord) {
    s.messages[message.id] = message;
    const keys = Object.keys(s.messages);
    if (keys.length > this.maxMessages) {
      for (const key of keys.slice(0, keys.length - this.maxMessages))
        delete s.messages[key];
    }
  }

  private recentTimes(times: number[], now: number) {
    return times.filter((t) => t > now - 60_000);
  }

  private baseForReceiver(
    s: ChatState,
    message: MessageRecord,
    base: StoredBaseDecision,
    receiver: MemberIdentity,
    now: number,
  ): ChatDecision {
    const conv = s.conversations[message.conversationKey];
    const ownerActive =
      conv && conv.owner !== null && conv.token !== null && conv.expiresAt > now;
    const common = {
      conversationKey: message.conversationKey,
      conversationOwner: conv?.owner ?? null,
      expiresAt: ownerActive ? conv!.expiresAt : null,
      ...(base.mergedText !== undefined ? { mergedText: base.mergedText } : {}),
      ...(base.messageIds ? { messageIds: [...base.messageIds] } : {}),
      ...(message.protocol ? { protocol: clone(message.protocol) } : {}),
    };
    if (base.target === undefined) {
      return {
        shouldReply: false,
        member: null,
        reason: base.reason,
        ...common,
        suppressed: { ...base.suppressed },
      };
    }
    if (receiver.name !== base.target) {
      return {
        shouldReply: false,
        member: base.target,
        reason: "not-elected",
        ...common,
        suppressed: { ...base.suppressed, unaddressed: true },
      };
    }
    if (!conv || conv.owner !== base.target || !ownerActive) {
      return {
        shouldReply: false,
        member: conv?.owner ?? null,
        reason: conv && conv.expiresAt <= now ? "expired" : "ownership-changed",
        ...common,
        suppressed: { ...base.suppressed },
      };
    }
    const member = this.config.members.find((m) => m.name === base.target)!;
    const avail = this.availability(s, member, now, {
      currentKey: conv.key,
      ignoreRadius: true,
    });
    if (!avail.ok) {
      return {
        shouldReply: false,
        member: base.target,
        reason: "member-unavailable",
        ...common,
        suppressed: { ...base.suppressed },
      };
    }
    return {
      shouldReply: true,
      member: base.target,
      reason: base.reason,
      ...common,
      token: conv.token!,
      responderProfile: {
        ...(member.chat?.persona ? { persona: member.chat.persona } : {}),
        ...(member.chat?.language ? { language: member.chat.language } : {}),
        radius: member.chat?.radius ?? 32,
      },
      suppressed: { ...base.suppressed },
    };
  }

  private duplicateDecision(
    s: ChatState,
    existing: MessageRecord,
    receiver: MemberIdentity,
    reason: string,
    now: number,
  ): ChatDecision {
    const conv = s.conversations[existing.conversationKey];
    const ownerActive =
      conv && conv.owner !== null && conv.token !== null && conv.expiresAt > now;
    return {
      shouldReply: false,
      member: null,
      reason,
      conversationKey: existing.conversationKey,
      conversationOwner: conv?.owner ?? null,
      expiresAt: ownerActive ? conv!.expiresAt : null,
      ...(existing.baseDecision?.mergedText !== undefined
        ? { mergedText: existing.baseDecision.mergedText }
        : {}),
      ...(existing.baseDecision?.messageIds
        ? { messageIds: [...existing.baseDecision.messageIds] }
        : {}),
      ...(existing.protocol ? { protocol: clone(existing.protocol) } : {}),
      suppressed: suppressed({ duplicates: true }),
    };
  }

  decideChatResponse(
    identity: MemberIdentity,
    rawMessage: ChatMessageInput,
  ): ChatDecision {
    const receiverConfig = this.memberConfig(identity);
    return this.tx((s, now) => {
      const raw = assertObject(rawMessage, "chat message");
      assertKeys(
        raw,
        [
          "id",
          "speaker",
          "name",
          "role",
          "text",
          "mentions",
          "replyTo",
          "conversationKey",
          "position",
          "dimension",
          "timestamp",
          "presence",
          "fragment",
        ],
        "chat message",
      );
      if (raw.id !== undefined) {
        if (typeof raw.id !== "string" || !ID_RE.test(raw.id))
          throw Error("invalid chat message id");
      }
      if (typeof raw.speaker !== "string" || !raw.speaker.trim())
        throw Error("chat speaker required");
      let speakerRaw = raw.speaker.trim();
      if (speakerRaw.length > 32) throw Error("chat speaker too long");
      if (raw.name !== undefined) {
        if (
          typeof raw.name !== "string" ||
          !raw.name.trim() ||
          raw.name.length > 32 ||
          /[\0\r\n]/.test(raw.name)
        )
          throw Error("invalid chat display name");
      }
      if (typeof raw.text !== "string") throw Error("chat text required");
      const text = raw.text.trim();
      if (!text || text.length > 500 || text.includes("\0"))
        throw Error("invalid chat text");
      if (raw.role !== undefined) {
        if (
          typeof raw.role !== "string" ||
          !(CHAT_ROLES as readonly string[]).includes(raw.role)
        )
          throw Error("invalid chat role");
      }
      if (raw.mentions !== undefined) {
        if (!Array.isArray(raw.mentions) || raw.mentions.length > 16)
          throw Error("invalid chat mentions");
        for (const mention of raw.mentions) {
          if (
            typeof mention !== "string" ||
            !/^\s*@?[A-Za-z0-9_]{1,32}\s*$/.test(mention)
          )
            throw Error("invalid chat mention");
        }
      }
      if (raw.replyTo !== undefined) {
        if (typeof raw.replyTo !== "string" || !ID_RE.test(raw.replyTo))
          throw Error("invalid reply reference");
      }
      if (raw.conversationKey !== undefined) {
        if (
          typeof raw.conversationKey !== "string" ||
          !CONV_ID_RE.test(raw.conversationKey)
        )
          throw Error("invalid conversation key");
      }
      if (raw.position !== undefined && !validPoint(raw.position))
        throw Error("invalid chat position");
      if (raw.dimension !== undefined) {
        if (typeof raw.dimension !== "string" || !DIM_RE.test(raw.dimension))
          throw Error("invalid chat dimension");
      }
      if (raw.timestamp !== undefined) {
        if (
          typeof raw.timestamp !== "number" ||
          !Number.isSafeInteger(raw.timestamp) ||
          raw.timestamp < 0 ||
          raw.timestamp > now + 60_000
        )
          throw Error("invalid chat timestamp");
      }
      if (raw.fragment !== undefined && typeof raw.fragment !== "boolean")
        throw Error("invalid fragment flag");
      // Presence snapshot is optional and applies regardless of dedupe so
      // retries with fresh liveness are not lost.
      if (raw.presence !== undefined) {
        if (!Array.isArray(raw.presence) || raw.presence.length > 16)
          throw Error("invalid presence snapshot");
        for (const entry of raw.presence) {
          const snap = assertObject(entry, "presence snapshot");
          if (
            typeof snap.member !== "string" ||
            !this.config.members.some((m) => m.name === snap.member)
          )
            throw Error("unknown presence snapshot member");
          const { member: _member, ...rest } = snap;
          const patch = this.validatePresencePatch(rest, String(snap.member));
          this.applyPresence(s, String(snap.member), patch, now);
        }
      }

      const claimedRole = raw.role as ChatRole | undefined;
      const speakerLower = speakerRaw.toLowerCase();
      let speaker = speakerRaw;
      let role: ChatRole;
      const memberMatch = this.config.members.find(
        (m) => m.name.toLowerCase() === speakerLower,
      );
      const ownerMatch = this.config.access.owners.find(
        (o) => o.toLowerCase() === speakerLower,
      );
      const authMatch = this.config.access.authorized.find(
        (a) => a.toLowerCase() === speakerLower,
      );
      if (
        (claimedRole === "server" || claimedRole === "system") &&
        speakerLower === claimedRole
      ) {
        role = claimedRole;
        speaker = claimedRole;
      } else if (memberMatch) {
        role = "team";
        speaker = memberMatch.name;
      } else if (ownerMatch) {
        role = "owner";
        speaker = ownerMatch;
      } else if (authMatch) {
        role = "authorized";
        speaker = authMatch;
      } else {
        role = "guest";
        speaker = speakerRaw;
      }
      const hasId = raw.id !== undefined;
      const existing = hasId ? s.messages[raw.id as string] : undefined;
      if (existing) {
        const sameContent =
          existing.speaker === speaker &&
          existing.role === role &&
          existing.text === text &&
          (existing.replyTo ?? undefined) === (raw.replyTo ?? undefined);
        if (!sameContent)
          return this.duplicateDecision(
            s,
            existing,
            receiverConfig,
            "duplicate-id-conflict",
            now,
          );
        if (existing.decidedBy.includes(receiverConfig.name))
          return this.duplicateDecision(
            s,
            existing,
            receiverConfig,
            "duplicate-delivery",
            now,
          );
        if (!existing.baseDecision)
          throw Error("chat message has no committed decision");
        existing.decidedBy.push(receiverConfig.name);
        return this.baseForReceiver(
          s,
          existing,
          existing.baseDecision,
          receiverConfig,
          now,
        );
      }
      const messageId =
        (raw.id as string | undefined) ??
        (() => {
          s.counters.message++;
          return "in-" + s.counters.message;
        })();
      const timestamp =
        (raw.timestamp as number | undefined) ?? now;
      const inputMentions = ((raw.mentions as string[] | undefined) ?? []).map(
        (m) => m.trim().replace(/^@/, ""),
      );
      const inputMentionNames = inputMentions.map((m) => {
        const lower = m.toLowerCase();
        const member = this.config.members.find(
          (x) => x.name.toLowerCase() === lower,
        );
        if (member) return member.name;
        const owner = this.config.access.owners.find(
          (x) => x.toLowerCase() === lower,
        );
        if (owner) return owner;
        const auth = this.config.access.authorized.find(
          (x) => x.toLowerCase() === lower,
        );
        return auth ?? m;
      });
      const memberNames = this.config.members.map((m) => m.name);
      const teamMentions: string[] = [];
      for (const name of [
        ...inputMentionNames.filter((n) => memberNames.includes(n)),
        ...textMentions(text, memberNames),
      ]) {
        if (!teamMentions.includes(name)) teamMentions.push(name);
      }
      // Sort text mentions by first appearance for deterministic candidate order.
      teamMentions.sort((a, b) => {
        const ai = text.toLowerCase().indexOf(a.toLowerCase());
        const bi = text.toLowerCase().indexOf(b.toLowerCase());
        if (ai !== bi) return (ai === -1 ? Number.MAX_SAFE_INTEGER : ai) - (bi === -1 ? Number.MAX_SAFE_INTEGER : bi);
        return a.localeCompare(b);
      });
      const externalNames = [
        ...this.config.access.owners,
        ...this.config.access.authorized,
      ].filter((n) => n.toLowerCase() !== speaker.toLowerCase());
      const externalMentions: string[] = [];
      for (const name of [
        ...inputMentionNames.filter(
          (n) =>
            !memberNames.includes(n) &&
            !IGNORE_MENTION_WORDS.has(n.toLowerCase()) &&
            !externalNames.some((e) => e.toLowerCase() === n.toLowerCase()),
        ),
        ...externalNames.filter((n) =>
          textMentions(text, [n]).length > 0,
        ),
      ]) {
        if (!externalMentions.includes(name)) externalMentions.push(name);
      }
      const parent =
        raw.replyTo !== undefined
          ? s.messages[raw.replyTo as string]
          : undefined;

      let envelope: BotEnvelope | undefined;
      if (role === "team") {
        envelope = parseBotMessage(
          text,
          this.config,
          speaker,
          this.maxRounds,
        );
      }
      let conversationKey: string;
      if (envelope) {
        conversationKey = "bot:" + envelope.taskId + ":" + envelope.nonce;
      } else if (raw.conversationKey !== undefined) {
        conversationKey = raw.conversationKey as string;
      } else if (parent) {
        conversationKey = parent.conversationKey;
      } else if (teamMentions.length === 1) {
        conversationKey = "dm:" + speaker.toLowerCase() + ":" + teamMentions[0]!.toLowerCase();
      } else if (teamMentions.length > 1) {
        const digest = createHash("sha256")
          .update(
            [...teamMentions]
              .map((m) => m.toLowerCase())
              .sort()
              .join(","),
          )
          .digest("hex")
          .slice(0, 16);
        conversationKey =
          "group:" + speaker.toLowerCase() + ":m" + digest;
      } else {
        // An unaddressed follow-up from the same speaker stays in their most
        // recent live chat thread (e.g. after "@Alpha gather wood" -> "and
        // bring torches"), instead of spawning a second conversation.
        const speakerKey = speaker.toLowerCase();
        const recent = TEAM_BROADCAST_RE.test(text)
          ? undefined
          : Object.values(s.conversations)
              .filter(
                (conv) =>
                  conv.kind === "chat" &&
                  conv.lastSpeaker?.toLowerCase() === speakerKey &&
                  conv.lastIncomingAt !== undefined &&
                  now - conv.lastIncomingAt <= this.conversationTtlMs,
              )
              .sort(
                (a, b) =>
                  (b.lastIncomingAt ?? 0) - (a.lastIncomingAt ?? 0) ||
                  a.key.localeCompare(b.key),
              )[0];
        conversationKey = recent?.key ?? "group:" + speakerKey;
      }
      if (conversationKey.length > 127 || !CONV_ID_RE.test(conversationKey))
        throw Error("invalid derived conversation key");

      const message: MessageRecord = {
        id: messageId,
        speaker,
        name:
          typeof raw.name === "string" ? raw.name.trim() : speaker,
        role,
        text,
        mentions: inputMentions,
        ...(raw.replyTo !== undefined ? { replyTo: raw.replyTo as string } : {}),
        conversationKey,
        ...(raw.position ? { position: [...(raw.position as Point)] as Point } : {}),
        ...(raw.dimension ? { dimension: raw.dimension as string } : {}),
        timestamp,
        at: timestamp,
        decidedBy: [],
        ...(envelope ? { protocol: clone(envelope) } : {}),
      };
      this.storeMessage(s, message);
      message.decidedBy.push(receiverConfig.name);

      let base: StoredBaseDecision;
      const setBase = (value: StoredBaseDecision) => {
        base = value;
        message.baseDecision = value;
        return value;
      };

      if (role === "server" || role === "system") {
        const value = setBase({
          reason: role === "server" ? "server-notice" : "system-notice",
          suppressed: suppressed({ unaddressed: true }),
        });
        return this.baseForReceiver(
          s,
          message,
          value,
          receiverConfig,
          now,
        );
      }

      if (role === "team") {
        if (!envelope) {
          const value = setBase({
            reason:
              text.startsWith(BOT_PREFIX)
                ? "invalid-bot-protocol"
                : "bot-chatter-ignored",
            suppressed: suppressed({ loop: true, unaddressed: true }),
          });
          return this.baseForReceiver(
            s,
            message,
            value,
            receiverConfig,
            now,
          );
        }
        const conv = this.getOrCreateConversation(
          s,
          conversationKey,
          "bot",
          now,
        );
        const value = this.processBotProtocol(
          s,
          message,
          conv,
          envelope,
          now,
        );
        setBase(value);
        return this.baseForReceiver(
          s,
          message,
          value,
          receiverConfig,
          now,
        );
      }

      if (role === "guest" && !this.config.access.allowGuestChat) {
        const value = setBase({
          reason: "guest-ignored",
          suppressed: suppressed({ unaddressed: true }),
        });
        return this.baseForReceiver(
          s,
          message,
          value,
          receiverConfig,
          now,
        );
      }

      // A player message with no team mention that targets another external
      // player (or replies to another external player's message) is directed
      // elsewhere and must not consume team attention.
      if (teamMentions.length === 0 && externalMentions.length > 0) {
        const value = setBase({
          reason: "directed-elsewhere",
          suppressed: suppressed({ unaddressed: true }),
        });
        return this.baseForReceiver(
          s,
          message,
          value,
          receiverConfig,
          now,
        );
      }
      if (
        teamMentions.length === 0 &&
        parent &&
        !parent.outbound &&
        parent.role !== "team" &&
        parent.speaker.toLowerCase() !== speaker.toLowerCase()
      ) {
        const value = setBase({
          reason: "directed-elsewhere",
          suppressed: suppressed({ unaddressed: true }),
        });
        return this.baseForReceiver(
          s,
          message,
          value,
          receiverConfig,
          now,
        );
      }

      const conv = this.getOrCreateConversation(
        s,
        conversationKey,
        "chat",
        now,
      );
      const entry: ContextEntry = {
        id: message.id,
        speaker,
        role,
        text,
        at: message.at,
        ...(raw.fragment === true ? { fragment: true } : {}),
      };
      this.appendContext(conv, entry);
      const merged = this.mergedContext(conv, entry, now);
      conv.lastMessageId = message.id;
      conv.lastSpeaker = speaker;
      conv.lastIncomingAt = now;

      if (raw.fragment === true) {
        const value = setBase({
          reason: "fragment-merged",
          suppressed: suppressed(),
          mergedText: merged.text,
          messageIds: merged.ids,
        });
        return this.baseForReceiver(
          s,
          message,
          value,
          receiverConfig,
          now,
        );
      }

      const explicitNames = [...teamMentions];
      const activeOwner =
        conv.owner && conv.token && conv.expiresAt > now ? conv.owner : null;
      const ownerMember = activeOwner
        ? this.config.members.find((m) => m.name === activeOwner)
        : undefined;
      const ownerAvail =
        activeOwner && ownerMember
          ? this.availability(s, ownerMember, now, {
              currentKey: conv.key,
              ignoreRadius: true,
            })
          : { ok: false, why: "no-owner" };
      const replyPreferred =
        parent?.outbound && parent.responder
          ? parent.responder
          : parent && this.config.members.some((m) => m.name === parent.speaker)
            ? parent.speaker
            : parent?.baseDecision?.target;
      let chosen: string | undefined;
      let reason = "";
      let handoffReason: string | undefined;

      const explicitAvailable = (name: string) => {
        const member = this.config.members.find((m) => m.name === name)!;
        return this.availability(s, member, now, {
          currentKey: conv.key,
          ignoreRadius: true,
          ...(message.dimension ? { dimension: message.dimension } : {}),
        });
      };
      const rank = (names: string[], ignoreRadius = false) =>
        this.rankCandidates(s, names, now, {
          currentKey: conv.key,
          ...(message.position ? { position: message.position } : {}),
          ...(message.dimension ? { dimension: message.dimension } : {}),
          ignoreRadius,
        });

      if (explicitNames.length > 0) {
        if (
          explicitNames.length > 1 &&
          activeOwner &&
          explicitNames.includes(activeOwner) &&
          ownerAvail.ok
        ) {
          chosen = activeOwner;
          reason = "explicit-addressee-follow-up";
        } else {
          const availableExplicit = explicitNames.filter(
            (n) => explicitAvailable(n).ok,
          );
          if (explicitNames.length === 1 && availableExplicit.length === 1) {
            chosen = availableExplicit[0];
            reason =
              chosen === activeOwner
                ? "explicit-addressee-follow-up"
                : "explicit-addressee";
          } else if (availableExplicit.length > 0) {
            chosen =
              availableExplicit.length > 1
                ? rank(availableExplicit, true)[0]
                : availableExplicit[0];
            reason = "explicit-addressee";
          } else {
            const unavailable = explicitAvailable(explicitNames[0]!);
            handoffReason = "handoff-" + unavailable.why;
            if (
              activeOwner &&
              !explicitNames.includes(activeOwner) &&
              ownerAvail.ok
            ) {
              chosen = activeOwner;
              reason = handoffReason;
            } else if (
              replyPreferred &&
              !explicitNames.includes(replyPreferred) &&
              explicitAvailable(replyPreferred).ok
            ) {
              chosen = replyPreferred;
              reason = handoffReason;
            } else {
              chosen = rank(
                memberNames.filter((n) => !explicitNames.includes(n)),
              )[0];
              reason = handoffReason;
            }
          }
        }
      } else if (activeOwner && ownerAvail.ok) {
        chosen = activeOwner;
        reason = "conversation-owner";
      } else if (
        replyPreferred &&
        memberNames.includes(replyPreferred) &&
        explicitAvailable(replyPreferred).ok
      ) {
        chosen = replyPreferred;
        reason = "reply-owner";
      } else {
        if (activeOwner && !ownerAvail.ok)
          handoffReason = "handoff-" + ownerAvail.why;
        chosen = rank(memberNames)[0];
        reason = handoffReason ?? "broadcast-election";
      }

      if (!chosen) {
        const value = setBase({
          reason: "no-available-member",
          suppressed: suppressed(),
          mergedText: merged.text,
          messageIds: merged.ids,
        });
        return this.baseForReceiver(
          s,
          message,
          value,
          receiverConfig,
          now,
        );
      }
      const chosenMember = this.config.members.find((m) => m.name === chosen)!;
      const replyTimes = this.recentTimes(s.replyTimes[chosen] ?? [], now);
      if (replyTimes.length >= this.maxRepliesPerMinute) {
        const value = setBase({
          reason: "rate-limit",
          suppressed: suppressed({ rateLimit: true }),
          mergedText: merged.text,
          messageIds: merged.ids,
        });
        return this.baseForReceiver(
          s,
          message,
          value,
          receiverConfig,
          now,
        );
      }
      this.assignOwner(s, conv, chosen, now);
      conv.lastMessageId = message.id;
      const value = setBase({
        target: chosen,
        reason,
        suppressed: suppressed(),
        mergedText: merged.text,
        messageIds: merged.ids,
      });
      void chosenMember;
      return this.baseForReceiver(
        s,
        message,
        value,
        receiverConfig,
        now,
      );
    });
  }

  private processBotProtocol(
    s: ChatState,
    message: MessageRecord,
    conv: ConversationRecord,
    envelope: BotEnvelope,
    now: number,
  ): StoredBaseDecision {
    const thread =
      conv.botThread ??
      (conv.botThread = {
        taskId: envelope.taskId,
        nonce: envelope.nonce,
        requester: envelope.from,
        responder: null,
        roundSeen: -1,
        status: "open",
        messageIds: [],
        contentHashes: [],
        createdAt: now,
        lastAt: now,
      });
    if (thread.taskId !== envelope.taskId || thread.nonce !== envelope.nonce)
      return {
        reason: "protocol-thread-mismatch",
        suppressed: suppressed({ loop: true, unaddressed: true }),
      };
    const hash = envelopeHash(envelope);
    if (thread.messageIds.includes(message.id))
      return {
        reason: "protocol-duplicate-id",
        suppressed: suppressed({ duplicates: true }),
      };
    if (thread.contentHashes.includes(hash))
      return {
        reason: "protocol-duplicate-content",
        suppressed: suppressed({ duplicates: true }),
      };
    if (thread.status === "terminal")
      return {
        reason: "protocol-terminal",
        suppressed: suppressed({ loop: true }),
      };
    if (envelope.round > this.maxRounds)
      return {
        reason: "protocol-round-limit",
        suppressed: suppressed({ loop: true }),
      };
    const senderTimes = this.recentTimes(s.botRate[envelope.from] ?? [], now);
    if (senderTimes.length >= this.maxBotMessagesPerMinute)
      return {
        reason: "bot-rate-limit",
        suppressed: suppressed({ rateLimit: true }),
      };
    const recordProtocolMessage = (accepted = true) => {
      if (!thread.messageIds.includes(message.id))
        thread.messageIds.push(message.id);
      if (!thread.contentHashes.includes(hash))
        thread.contentHashes.push(hash);
      if (thread.messageIds.length > 64)
        thread.messageIds = thread.messageIds.slice(-64);
      if (thread.contentHashes.length > 64)
        thread.contentHashes = thread.contentHashes.slice(-64);
      thread.roundSeen = Math.max(thread.roundSeen, envelope.round);
      thread.lastType = envelope.type;
      thread.lastAt = now;
      if (accepted) {
        senderTimes.push(now);
        s.botRate[envelope.from] = senderTimes;
      }
      conv.lastIncomingAt = now;
      conv.lastMessageId = message.id;
    };
    if (envelope.type === "ack" || envelope.type === "done") {
      recordProtocolMessage(true);
      thread.status = "terminal";
      if (conv.owner || conv.token) {
        conv.owner = null;
        conv.token = null;
        conv.epoch++;
      }
      return {
        reason: "protocol-" + envelope.type + "-received",
        suppressed: suppressed(),
      };
    }
    const explicit = envelope.to;
    const candidatesExcludingSender = () =>
      this.config.members
        .map((m) => m.name)
        .filter((name) => name !== envelope.from);
    let chosen: string | undefined;
    let reason = "";
    const availabilityFor = (name: string, ignoreRadius: boolean) => {
      const member = this.config.members.find((m) => m.name === name);
      if (!member) return { ok: false, why: "unknown" };
      return this.availability(s, member, now, {
        currentKey: conv.key,
        ignoreRadius,
        ...(message.position ? { position: message.position } : {}),
        ...(message.dimension ? { dimension: message.dimension } : {}),
      });
    };
    const broadcastRank = (exclude: string[]) =>
      this.rankCandidates(
        s,
        candidatesExcludingSender().filter((n) => !exclude.includes(n)),
        now,
        {
          currentKey: conv.key,
          ...(message.position ? { position: message.position } : {}),
          ...(message.dimension ? { dimension: message.dimension } : {}),
        },
      );
    if (explicit) {
      const avail = availabilityFor(explicit, true);
      if (avail.ok && thread.responder === null) {
        chosen = explicit;
        reason = "protocol-" + envelope.type;
      } else if (avail.ok && thread.responder === explicit) {
        chosen = explicit;
        reason = "protocol-" + envelope.type + "-followup";
      } else if (avail.ok) {
        chosen = explicit;
        reason = "protocol-" + envelope.type;
      } else {
        const prev = thread.responder;
        if (
          prev &&
          prev !== envelope.from &&
          availabilityFor(prev, true).ok
        ) {
          chosen = prev;
          reason = "protocol-handoff";
        } else {
          chosen = broadcastRank([explicit])[0];
          reason = "protocol-handoff";
        }
      }
    } else if (
      thread.responder &&
      availabilityFor(thread.responder, true).ok
    ) {
      chosen = thread.responder;
      reason = "protocol-" + envelope.type + "-followup";
    } else {
      const previous = thread.responder;
      chosen = broadcastRank([])[0];
      reason = previous ? "protocol-handoff" : "protocol-" + envelope.type + "-broadcast";
    }
    if (!chosen) {
      recordProtocolMessage(true);
      return {
        reason: "no-available-member",
        suppressed: suppressed(),
      };
    }
    const replyTimes = this.recentTimes(s.replyTimes[chosen] ?? [], now);
    if (replyTimes.length >= this.maxRepliesPerMinute) {
      return {
        reason: "rate-limit",
        suppressed: suppressed({ rateLimit: true }),
      };
    }
    recordProtocolMessage(true);
    thread.responder = chosen;
    thread.status = "open";
    this.assignOwner(s, conv, chosen, now);
    return {
      target: chosen,
      reason,
      suppressed: suppressed(),
      messageIds: [message.id],
    };
  }

  recordChatReply(
    identity: MemberIdentity,
    rawInput: ChatReplyInput,
  ): ChatReplyResult {
    const member = this.memberConfig(identity);
    const input = assertObject(rawInput, "chat reply");
    assertKeys(
      input,
      ["token", "text", "conversationKey", "messageId"],
      "chat reply",
    );
    if (
      typeof input.token !== "string" ||
      !input.token ||
      input.token.length > 128
    )
      throw Error("invalid reply token");
    if (typeof input.text !== "string") throw Error("reply text required");
    const text = input.text.trim();
    if (!text || text.length > 500 || text.includes("\0"))
      throw Error("invalid reply text");
    if (input.messageId !== undefined) {
      if (typeof input.messageId !== "string" || !ID_RE.test(input.messageId))
        throw Error("invalid outbound message id");
    }
    if (input.conversationKey !== undefined) {
      if (
        typeof input.conversationKey !== "string" ||
        !CONV_ID_RE.test(input.conversationKey)
      )
        throw Error("invalid conversation key");
    }
    return this.tx((s, now) => {
      let conv: ConversationRecord | undefined;
      if (input.conversationKey !== undefined)
        conv = s.conversations[input.conversationKey as string];
      else
        conv = Object.values(s.conversations).find(
          (c) => c.token === input.token,
        );
      if (!conv)
        return {
          ok: false,
          reason: "stale-token",
          ...(input.conversationKey !== undefined
            ? { conversationKey: input.conversationKey as string }
            : {}),
        };
      const baseResult = {
        conversationKey: conv.key,
        conversationOwner: conv.owner,
        ...(conv.expiresAt > now ? { expiresAt: conv.expiresAt } : {}),
        epoch: conv.epoch,
      };
      if (conv.expiresAt <= now)
        return {
          ok: false,
          reason: "expired",
          ...baseResult,
        };
      if (!conv.owner || !conv.token || conv.token !== input.token)
        return {
          ok: false,
          reason: "stale-token",
          ...baseResult,
        };
      if (conv.owner !== member.name)
        return {
          ok: false,
          reason: "not-owner",
          ...baseResult,
        };
      const avail = this.availability(s, member, now, {
        currentKey: conv.key,
        ignoreRadius: true,
      });
      if (!avail.ok)
        return {
          ok: false,
          reason: "member-unavailable",
          ...baseResult,
        };
      const replies = this.recentTimes(s.replyTimes[member.name] ?? [], now);
      if (replies.length >= this.maxRepliesPerMinute)
        return {
          ok: false,
          reason: "rate-limit",
          ...baseResult,
        };
      let outboundEnvelope: BotEnvelope | undefined;
      if (conv.kind === "bot" || conv.botThread) {
        const env = parseBotMessage(text, this.config, member.name, this.maxRounds);
        if (!env || !conv.botThread)
          return {
            ok: false,
            reason: "invalid-protocol-reply",
            ...baseResult,
          };
        const thread = conv.botThread;
        if (env.taskId !== thread.taskId || env.nonce !== thread.nonce)
          return {
            ok: false,
            reason: "invalid-protocol-reply",
            ...baseResult,
          };
        if (env.round <= thread.roundSeen)
          return {
            ok: false,
            reason: "stale-protocol-round",
            ...baseResult,
          };
        const botTimes = this.recentTimes(s.botRate[member.name] ?? [], now);
        if (botTimes.length >= this.maxBotMessagesPerMinute)
          return {
            ok: false,
            reason: "bot-rate-limit",
            ...baseResult,
          };
        outboundEnvelope = env;
      }
      const outboundId =
        (input.messageId as string | undefined) ??
        (() => {
          s.counters.message++;
          return "out-" + s.counters.message;
        })();
      if (s.messages[outboundId])
        return {
          ok: false,
          reason: "duplicate-outbound-id",
          ...baseResult,
        };
      // The reply token is single-use and rotates, so a duplicate submission
      // cannot produce two chat replies.
      replies.push(now);
      s.replyTimes[member.name] = replies;
      if (outboundEnvelope) {
        const botTimes = this.recentTimes(s.botRate[member.name] ?? [], now);
        botTimes.push(now);
        s.botRate[member.name] = botTimes;
        const thread = conv.botThread!;
        thread.messageIds.push(outboundId);
        thread.contentHashes.push(envelopeHash(outboundEnvelope));
        if (thread.messageIds.length > 64)
          thread.messageIds = thread.messageIds.slice(-64);
        if (thread.contentHashes.length > 64)
          thread.contentHashes = thread.contentHashes.slice(-64);
        thread.roundSeen = Math.max(thread.roundSeen, outboundEnvelope.round);
        thread.lastType = outboundEnvelope.type;
        thread.lastAt = now;
        if (outboundEnvelope.type === "ack" || outboundEnvelope.type === "done") {
          thread.status = "terminal";
          conv.owner = null;
          conv.token = null;
          conv.epoch++;
          conv.expiresAt = now + this.conversationTtlMs;
        } else if (
          outboundEnvelope.type === "handoff" &&
          outboundEnvelope.to !== undefined
        ) {
          thread.responder = outboundEnvelope.to;
          conv.owner = null;
          conv.token = null;
          conv.epoch++;
          conv.expiresAt = now + this.conversationTtlMs;
        } else {
          conv.token = this.nextToken(s);
          conv.expiresAt = now + this.conversationTtlMs;
        }
      } else {
        conv.token = this.nextToken(s);
        conv.expiresAt = now + this.conversationTtlMs;
      }
      conv.lastReplyAt = now;
      const entry: ContextEntry = {
        id: outboundId,
        speaker: member.name,
        role: "team",
        text,
        at: now,
        outbound: true,
      };
      this.appendContext(conv, entry);
      const outboundRecord: MessageRecord = {
        id: outboundId,
        speaker: member.name,
        name: member.name,
        role: "team",
        text,
        mentions: [],
        conversationKey: conv.key,
        timestamp: now,
        at: now,
        decidedBy: [],
        outbound: true,
        responder: member.name,
        ...(outboundEnvelope ? { protocol: clone(outboundEnvelope) } : {}),
      };
      this.storeMessage(s, outboundRecord);
      return {
        ok: true,
        conversationKey: conv.key,
        conversationOwner: conv.owner,
        expiresAt: conv.expiresAt,
        epoch: conv.epoch,
        outboundMessageId: outboundId,
      };
    });
  }

  status(): ChatStatus {
    return this.tx((s, now) => {
      const conversations = Object.keys(s.conversations)
        .sort()
        .map((key) => {
          const conv = s.conversations[key]!;
          return {
            key: conv.key,
            kind: conv.kind,
            owner: conv.owner,
            ownerActive:
              conv.owner !== null &&
              conv.token !== null &&
              conv.expiresAt > now,
            epoch: conv.epoch,
            ownerSince: conv.ownerSince,
            expiresAt: conv.expiresAt,
            ...(conv.lastMessageId
              ? { lastMessageId: conv.lastMessageId }
              : {}),
            ...(conv.lastReplyAt !== undefined
              ? { lastReplyAt: conv.lastReplyAt }
              : {}),
            context: clone(conv.context),
            ...(conv.botThread
              ? {
                  botThread: {
                    taskId: conv.botThread.taskId,
                    nonce: conv.botThread.nonce,
                    requester: conv.botThread.requester,
                    responder: conv.botThread.responder,
                    roundSeen: conv.botThread.roundSeen,
                    status: conv.botThread.status,
                    ...(conv.botThread.lastType
                      ? { lastType: conv.botThread.lastType }
                      : {}),
                    messageIds: [...conv.botThread.messageIds],
                    createdAt: conv.botThread.createdAt,
                    lastAt: conv.botThread.lastAt,
                  },
                }
              : {}),
          };
        });
      const presence = this.config.members
        .map((m) => s.presence[m.name])
        .filter((p): p is ChatPresence => !!p)
        .map((p) => this.presenceView(p));
      const recentReplies: Record<string, number> = {};
      for (const [name, times] of Object.entries(s.replyTimes))
        recentReplies[name] = this.recentTimes(times, now).length;
      const recentBotMessages: Record<string, number> = {};
      for (const [name, times] of Object.entries(s.botRate))
        recentBotMessages[name] = this.recentTimes(times, now).length;
      return {
        conversations,
        presence,
        recentReplies,
        recentBotMessages,
      };
    });
  }
}
