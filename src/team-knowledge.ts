/**
 * Shared, provenance-aware team knowledge.
 *
 * Per-bot private observations stay in each bot's own profile state. This store
 * only accepts explicitly published facts with an observer, scope, permission
 * scope, timestamp, expiry, confidence and source. Facts are never instructions:
 * receivers still validate them against current observed evidence, and facts
 * are filtered by the receiver's authorized areas and dimension before return.
 */
import { DatabaseSync } from "node:sqlite";
import type { Box } from "./world.ts";
import {
  boxContainsBox,
  boxesOverlap,
  memberIdentity,
  openTeamDatabase,
  validBox,
  validateTeamConfig,
  type MemberIdentity,
  type NormalizedTeamConfig,
  type TeamConfig,
} from "./team.ts";

export const KNOWLEDGE_KINDS = [
  "tree",
  "ore",
  "cave",
  "water",
  "animal",
  "station",
  "container",
  "route",
  "hazard",
  "denied",
  "claim",
] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];

export const KNOWLEDGE_SOURCES = [
  "observed",
  "reported",
  "inferred",
  "stale",
] as const;
export type KnowledgeSource = (typeof KNOWLEDGE_SOURCES)[number];

export const KNOWLEDGE_STATUSES = [
  "fresh",
  "confirmed",
  "depleted",
  "obstructed",
  "stale",
  "forbidden",
  "invalidated",
  "superseded",
] as const;
export type KnowledgeStatus = (typeof KNOWLEDGE_STATUSES)[number];

export type KnowledgeValue = string | number | boolean;
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type KnowledgePayload = { [key: string]: JsonValue };

export type KnowledgeFactInput = {
  id?: string;
  kind: KnowledgeKind;
  value: KnowledgeValue;
  payload?: KnowledgePayload;
  count?: number;
  scope: Box;
  dimension?: string;
  permissions?: { members?: string[] };
  observer: MemberIdentity;
  source?: KnowledgeSource;
  observedAt?: number;
  expiresAt?: number;
  ttlMs?: number;
  confidence?: number;
};

export type KnowledgeValidationRecord = {
  member: string;
  status: KnowledgeStatus;
  observedAt: number;
  recordedAt: number;
  detail: string;
  source: KnowledgeSource;
  confidence?: number;
};

export type KnowledgeFactView = {
  id: string;
  kind: KnowledgeKind;
  value: KnowledgeValue;
  payload?: KnowledgePayload;
  count?: number;
  scope: Box;
  dimension: string;
  visibility: "team" | "restricted";
  permissions?: { members: string[] };
  observer: string;
  source: KnowledgeSource;
  observedAt: number;
  recordedAt: number;
  expiresAt: number;
  confidence: number;
  status: KnowledgeStatus;
  actionable: boolean;
  validated: boolean;
  validationRequired: true;
  lastValidatedAt?: number;
  lastValidatedBy?: string;
  lastEvidenceAt?: number;
  supersededBy?: string;
  statusDetail?: string;
  validations: KnowledgeValidationRecord[];
};

export type KnowledgeValidationStatus =
  | "fresh"
  | "confirmed"
  | "depleted"
  | "obstructed"
  | "stale"
  | "forbidden"
  | "invalidated";

export type KnowledgeEvidence = {
  status: KnowledgeValidationStatus;
  observedAt?: number;
  detail: string;
  source?: KnowledgeSource;
  confidence?: number;
  value?: KnowledgeValue;
  count?: number;
  payload?: KnowledgePayload;
  expiresAt?: number;
  ttlMs?: number;
};

export type KnowledgeQuery = {
  kinds?: KnowledgeKind[];
  area?: Box;
  includeInactive?: boolean;
  dimension?: string;
};

export type KnowledgeValidationResult = {
  fact: KnowledgeFactView;
  superseded: string[];
};

export type KnowledgeStoreOptions = {
  config: TeamConfig | NormalizedTeamConfig;
  clock?: () => number;
  maxFacts?: number;
};

type FactRecord = {
  id: string;
  kind: KnowledgeKind;
  value: KnowledgeValue;
  payload?: KnowledgePayload;
  count?: number;
  scope: Box;
  dimension: string;
  permissions?: { members: string[] };
  observer: string;
  observerProfileId: string;
  source: KnowledgeSource;
  observedAt: number;
  recordedAt: number;
  expiresAt: number;
  confidence: number;
  status: KnowledgeStatus;
  lastValidatedAt?: number;
  lastValidatedBy?: string;
  lastEvidenceAt?: number;
  supersededBy?: string;
  supersededAt?: number;
  statusDetail?: string;
  validations: Array<KnowledgeValidationRecord & { memberProfileId: string }>;
};

type KnowledgeState = {
  version: 1;
  facts: FactRecord[];
  counter: number;
};

type KnowledgeEvent = {
  seq: number;
  at: number;
  kind: string;
  fact: string;
  member: string;
  detail: string;
};

const DEFAULT_TTL_MS = 60_000;
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NAME_KEYS = new Set(["value", "payload", "count"]);
const KIND_SET = new Set<string>(KNOWLEDGE_KINDS);
const SOURCE_SET = new Set<string>(KNOWLEDGE_SOURCES);
const VALIDATION_STATUSES = new Set<string>([
  "fresh",
  "confirmed",
  "depleted",
  "obstructed",
  "stale",
  "forbidden",
  "invalidated",
]);
const SENSITIVE_KEY =
  /(?:password|passwd|secret|token|credential|api[_-]?key|private[_-]?key|private[_-]?state|authori[sz]ation|cookie|chat.?log|messages|history|session|profile)/i;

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

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (isPlainObject(value)) {
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(value[k]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validateValue(value: unknown): KnowledgeValue {
  if (typeof value === "string") {
    if (!value.trim() || value.length > 200 || value.includes("\0"))
      throw Error("invalid knowledge value");
    return value.trim();
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Math.abs(value) > 1_000_000_000_000)
      throw Error("invalid knowledge value");
    return value;
  }
  if (typeof value === "boolean") return value;
  throw Error("invalid knowledge value");
}

function validateCount(value: unknown, label = "knowledge count"): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 1_000_000
  )
    throw Error("invalid " + label);
  return value;
}

function validatePayloadValue(value: unknown, depth: number, budget: { size: number }): JsonValue {
  if (typeof value === "string") {
    if (value.length > 120 || value.includes("\0"))
      throw Error("invalid knowledge payload string");
    budget.size += value.length;
    if (budget.size > 1024) throw Error("knowledge payload too large");
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw Error("invalid knowledge payload number");
    budget.size += 16;
    return value;
  }
  if (typeof value === "boolean" || value === null) {
    budget.size += 5;
    return value;
  }
  if (Array.isArray(value)) {
    if (depth >= 3 || value.length > 32) throw Error("invalid knowledge payload array");
    return value.map((item) => validatePayloadValue(item, depth + 1, budget));
  }
  if (isPlainObject(value)) {
    if (depth >= 3) throw Error("knowledge payload too deep");
    const keys = Object.keys(value);
    if (keys.length > 16) throw Error("too many knowledge payload fields");
    const out: { [key: string]: JsonValue } = {};
    for (const key of keys.sort()) {
      if (
        !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/.test(key) ||
        SENSITIVE_KEY.test(key)
      )
        throw Error("invalid knowledge payload field " + key);
      if (key === "count") validateCount(value[key], "payload count");
      out[key] = validatePayloadValue(value[key], depth + 1, budget);
    }
    return out;
  }
  throw Error("invalid knowledge payload");
}

function validatePayload(value: unknown): KnowledgePayload {
  if (!isPlainObject(value)) throw Error("invalid knowledge payload");
  const budget = { size: 0 };
  const validated = validatePayloadValue(value, 0, budget) as KnowledgePayload;
  return validated;
}

function validateConfidence(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  )
    throw Error("invalid knowledge confidence");
  return value;
}

function validateTimestamp(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  )
    throw Error("invalid " + label);
  return value;
}

function validatePermissionMembers(
  config: NormalizedTeamConfig,
  permissions: unknown,
): { members: string[] } | undefined {
  if (permissions === undefined) return undefined;
  const p = assertObject(permissions, "knowledge permissions");
  assertKeys(p, ["members"], "knowledge permissions");
  if (!Array.isArray(p.members)) throw Error("invalid knowledge permissions");
  if (!p.members.length || p.members.length > 16)
    throw Error("knowledge permissions need 1..16 members");
  const members: string[] = [];
  for (const name of p.members) {
    if (typeof name !== "string" || !config.members.some((m) => m.name === name))
      throw Error("unknown knowledge member " + String(name));
    if (members.includes(name)) throw Error("duplicate knowledge member");
    members.push(name);
  }
  return { members };
}

export class KnowledgeStore {
  private db: DatabaseSync;
  private clock: () => number;
  private config: NormalizedTeamConfig;
  private maxFacts: number;

  constructor(file: string, options: KnowledgeStoreOptions) {
    if (!options || !options.config) throw Error("team config required");
    this.config = validateTeamConfig(options.config);
    this.clock = options.clock ?? Date.now;
    this.maxFacts = Math.max(1, Math.min(20_000, Math.trunc(options.maxFacts ?? 2_000)));
    this.db = openTeamDatabase(
      file,
      "CREATE TABLE IF NOT EXISTS knowledge_state(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, body TEXT NOT NULL); " +
        "CREATE TABLE IF NOT EXISTS knowledge_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, fact TEXT NOT NULL, member TEXT NOT NULL, detail TEXT NOT NULL)",
    );
  }

  close() {
    this.db.close();
  }

  private log(fact: string, kind: string, member = "", detail = "") {
    this.db
      .prepare(
        "INSERT INTO knowledge_events(at,kind,fact,member,detail) VALUES(?,?,?,?,?)",
      )
      .run(this.clock(), kind, fact.slice(0, 64), member.slice(0, 64), detail.slice(0, 240));
    this.db
      .prepare(
        "DELETE FROM knowledge_events WHERE seq <= (SELECT seq FROM knowledge_events ORDER BY seq DESC LIMIT 1 OFFSET 5000)",
      )
      .run();
  }

  private tx<T>(fn: (s: KnowledgeState, now: number) => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let row = this.db
        .prepare("SELECT body FROM knowledge_state WHERE id=1")
        .get() as { body?: unknown } | undefined;
      let raw: string;
      if (!row || typeof row.body !== "string") {
        const initial: KnowledgeState = { version: 1, facts: [], counter: 0 };
        raw = JSON.stringify(initial);
        this.db
          .prepare("INSERT INTO knowledge_state(id,revision,body) VALUES(1,1,?)")
          .run(raw);
      } else {
        raw = row.body;
      }
      const s = JSON.parse(raw) as KnowledgeState;
      const now = this.clock();
      this.normalize(s, now);
      const result = fn(s, now);
      const body = JSON.stringify(s);
      if (body !== raw)
        this.db
          .prepare(
            "UPDATE knowledge_state SET body=?, revision=revision+1 WHERE id=1",
          )
          .run(body);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private normalize(s: KnowledgeState, now: number) {
    for (const fact of s.facts) {
      if (
        (fact.status === "fresh" || fact.status === "confirmed") &&
        fact.expiresAt <= now
      ) {
        fact.status = "stale";
        fact.statusDetail = "expired";
        this.log(fact.id, "knowledge-expired", fact.observer, "expiresAt " + fact.expiresAt);
      }
    }
  }

  private memberConfig(identity: MemberIdentity) {
    const checked = memberIdentity(this.config, identity);
    return this.config.members.find((m) => m.name === checked.name)!;
  }

  private canSee(fact: FactRecord, member: NormalizedTeamConfig["members"][number]) {
    if (fact.dimension !== member.dimension) return false;
    if (
      fact.permissions &&
      !fact.permissions.members.includes(member.name)
    )
      return false;
    return member.areas.some((area) => boxContainsBox(area, fact.scope));
  }

  private factView(fact: FactRecord, now: number): KnowledgeFactView {
    const actionable =
      (fact.status === "fresh" || fact.status === "confirmed") &&
      fact.expiresAt > now;
    return {
      id: fact.id,
      kind: fact.kind,
      value: clone(fact.value),
      ...(fact.payload ? { payload: clone(fact.payload) } : {}),
      ...(fact.count !== undefined ? { count: fact.count } : {}),
      scope: [...fact.scope] as Box,
      dimension: fact.dimension,
      visibility: fact.permissions ? "restricted" : "team",
      ...(fact.permissions
        ? { permissions: { members: [...fact.permissions.members] } }
        : {}),
      observer: fact.observer,
      source: fact.source,
      observedAt: fact.observedAt,
      recordedAt: fact.recordedAt,
      expiresAt: fact.expiresAt,
      confidence: fact.confidence,
      status: fact.status,
      actionable,
      validated:
        fact.lastValidatedAt !== undefined || fact.status === "confirmed",
      validationRequired: true,
      ...(fact.lastValidatedAt !== undefined
        ? { lastValidatedAt: fact.lastValidatedAt }
        : {}),
      ...(fact.lastValidatedBy
        ? { lastValidatedBy: fact.lastValidatedBy }
        : {}),
      ...(fact.lastEvidenceAt !== undefined
        ? { lastEvidenceAt: fact.lastEvidenceAt }
        : {}),
      ...(fact.supersededBy ? { supersededBy: fact.supersededBy } : {}),
      ...(fact.statusDetail ? { statusDetail: fact.statusDetail } : {}),
      validations: fact.validations.slice(-12).map((v) => ({
        member: v.member,
        status: v.status,
        observedAt: v.observedAt,
        recordedAt: v.recordedAt,
        detail: v.detail,
        source: v.source,
        ...(v.confidence !== undefined ? { confidence: v.confidence } : {}),
      })),
    };
  }

  private validateFactScopeAndPayload(
    observer: NormalizedTeamConfig["members"][number],
    input: {
      kind: unknown;
      value: unknown;
      payload?: unknown;
      count?: unknown;
      scope: unknown;
      dimension?: unknown;
    },
    now: number,
    observedAt: unknown,
    expiresAt: unknown,
    ttlMs: unknown,
    source: unknown,
    confidence: unknown,
  ) {
    if (typeof input.kind !== "string" || !KIND_SET.has(input.kind))
      throw Error("unsupported knowledge kind");
    const kind = input.kind as KnowledgeKind;
    const value = validateValue(input.value);
    const payload =
      input.payload === undefined ? undefined : validatePayload(input.payload);
    const count =
      input.count === undefined ? undefined : validateCount(input.count);
    if (!validBox(input.scope)) throw Error("invalid knowledge scope");
    const scope = [...input.scope] as Box;
    if (!observer.areas.some((a) => boxContainsBox(a, scope)))
      throw Error("knowledge scope outside observer authorized areas");
    const dimension =
      input.dimension === undefined ? observer.dimension : input.dimension;
    if (typeof dimension !== "string" || dimension !== observer.dimension)
      throw Error("knowledge dimension outside observer authorization");
    let sourceValue: KnowledgeSource = "observed";
    if (source !== undefined) {
      if (typeof source !== "string" || !SOURCE_SET.has(source))
        throw Error("invalid knowledge source");
      sourceValue = source as KnowledgeSource;
    }
    const observed =
      observedAt === undefined ? now : validateTimestamp(observedAt, "observedAt");
    if (observed > now + 60_000)
      throw Error("knowledge observation is in the future");
    let expires: number;
    if (expiresAt !== undefined) {
      expires = validateTimestamp(expiresAt, "expiresAt");
      if (ttlMs !== undefined) throw Error("specify expiresAt or ttlMs, not both");
    } else {
      let ttl = DEFAULT_TTL_MS;
      if (ttlMs !== undefined) {
        if (
          typeof ttlMs !== "number" ||
          !Number.isSafeInteger(ttlMs) ||
          ttlMs < 1_000 ||
          ttlMs > MAX_TTL_MS
        )
          throw Error("invalid knowledge ttl");
        ttl = ttlMs;
      }
      expires = observed + ttl;
    }
    if (expires <= observed) throw Error("knowledge expiresAt must be after observedAt");
    if (expires - observed > MAX_TTL_MS)
      throw Error("knowledge ttl too long");
    const confidenceValue =
      confidence === undefined ? 0.5 : validateConfidence(confidence);
    return {
      kind,
      value,
      ...(payload ? { payload } : {}),
      ...(count !== undefined ? { count } : {}),
      scope,
      dimension,
      source: sourceValue,
      observedAt: observed,
      expiresAt: expires,
      confidence: confidenceValue,
    };
  }

  publishKnowledge(raw: KnowledgeFactInput): KnowledgeFactView {
    const input = assertObject(raw, "knowledge fact");
    assertKeys(
      input,
      [
        "id",
        "kind",
        "value",
        "payload",
        "count",
        "scope",
        "dimension",
        "permissions",
        "observer",
        "source",
        "observedAt",
        "expiresAt",
        "ttlMs",
        "confidence",
      ],
      "knowledge fact",
    );
    if (input.id !== undefined) {
      if (
        typeof input.id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(input.id)
      )
        throw Error("invalid knowledge id");
    }
    const observerIdentity = memberIdentity(
      this.config,
      input.observer as MemberIdentity,
    );
    const observer = this.config.members.find(
      (m) => m.name === observerIdentity.name,
    )!;
    const permissions = validatePermissionMembers(this.config, input.permissions);
    return this.tx((s, now) => {
      if (s.facts.length >= this.maxFacts)
        throw Error("knowledge capacity exceeded");
      const checked = this.validateFactScopeAndPayload(
        observer,
        input as {
          kind: unknown;
          value: unknown;
          payload?: unknown;
          count?: unknown;
          scope: unknown;
          dimension?: unknown;
        },
        now,
        input.observedAt,
        input.expiresAt,
        input.ttlMs,
        input.source,
        input.confidence,
      );
      let id: string;
      if (input.id !== undefined) {
        id = input.id as string;
        if (s.facts.some((f) => f.id === id))
          throw Error("duplicate knowledge id " + id);
      } else {
        s.counter++;
        id = "k-" + s.counter;
      }
      const fact: FactRecord = {
        id,
        ...checked,
        ...(permissions ? { permissions } : {}),
        observer: observer.name,
        observerProfileId: observer.profileId,
        recordedAt: now,
        status:
          checked.source === "stale" || checked.expiresAt <= now
            ? "stale"
            : "fresh",
        ...(checked.source === "stale"
          ? { statusDetail: "published as stale" }
          : checked.expiresAt <= now
            ? { statusDetail: "published already expired" }
            : {}),
        validations: [],
      };
      s.facts.push(fact);
      this.log(fact.id, "knowledge-published", observer.name, checked.kind);
      return this.factView(fact, now);
    });
  }

  getKnowledgeForMember(
    identity: MemberIdentity,
    query: KnowledgeQuery = {},
  ): KnowledgeFactView[] {
    const member = this.memberConfig(identity);
    if (query.dimension !== undefined && query.dimension !== member.dimension)
      return [];
    if (query.kinds !== undefined) {
      if (
        !Array.isArray(query.kinds) ||
        !query.kinds.length ||
        !query.kinds.every((k) => typeof k === "string" && KIND_SET.has(k))
      )
        throw Error("invalid knowledge kind filter");
    }
    const areaFilter = query.area;
    const kindFilter = query.kinds;
    const includeInactive = query.includeInactive === true;
    if (areaFilter !== undefined) {
      if (!validBox(areaFilter))
        throw Error("invalid knowledge query area");
      if (!member.areas.some((a) => boxContainsBox(a, areaFilter)))
        throw Error("knowledge query outside member authorized areas");
    }
    return this.tx((s, now) => {
      const filtered = s.facts.filter((fact) => {
        if (!this.canSee(fact, member)) return false;
        if (kindFilter && !kindFilter.includes(fact.kind)) return false;
        if (areaFilter && !boxesOverlap(areaFilter, fact.scope, 0))
          return false;
        if (!includeInactive) {
          if (fact.status !== "fresh" && fact.status !== "confirmed")
            return false;
          if (fact.expiresAt <= now) return false;
        }
        return true;
      });
      filtered.sort(
        (a, b) =>
          b.observedAt - a.observedAt ||
          b.recordedAt - a.recordedAt ||
          a.id.localeCompare(b.id),
      );
      return filtered.map((f) => this.factView(f, now));
    });
  }

  getKnowledge(
    id: string,
    identity: MemberIdentity,
  ): KnowledgeFactView | undefined {
    if (typeof id !== "string") throw Error("invalid knowledge id");
    const member = this.memberConfig(identity);
    return this.tx((s, now) => {
      const fact = s.facts.find((f) => f.id === id);
      if (!fact) return undefined;
      if (!this.canSee(fact, member)) return undefined;
      return this.factView(fact, now);
    });
  }

  validateKnowledge(
    id: string,
    validatorIdentity: MemberIdentity,
    rawEvidence: KnowledgeEvidence,
  ): KnowledgeValidationResult {
    if (typeof id !== "string") throw Error("invalid knowledge id");
    const validator = this.memberConfig(validatorIdentity);
    const evidence = assertObject(rawEvidence, "knowledge evidence");
    assertKeys(
      evidence,
      [
        "status",
        "observedAt",
        "detail",
        "source",
        "confidence",
        "value",
        "count",
        "payload",
        "expiresAt",
        "ttlMs",
      ],
      "knowledge evidence",
    );
    if (
      typeof evidence.status !== "string" ||
      !VALIDATION_STATUSES.has(evidence.status)
    )
      throw Error("invalid validation status");
    const status = evidence.status as KnowledgeValidationStatus;
    if (
      typeof evidence.detail !== "string" ||
      !evidence.detail.trim() ||
      evidence.detail.length > 240
    )
      throw Error("validation evidence detail required");
    const detail = evidence.detail.trim();
    if (evidence.observedAt !== undefined)
      validateTimestamp(evidence.observedAt, "evidence observedAt");
    let sourceValue: KnowledgeSource = "observed";
    if (evidence.source !== undefined) {
      if (typeof evidence.source !== "string" || !SOURCE_SET.has(evidence.source))
        throw Error("invalid evidence source");
      sourceValue = evidence.source as KnowledgeSource;
    }
    const confidence =
      evidence.confidence === undefined
        ? undefined
        : validateConfidence(evidence.confidence);
    const newValue =
      evidence.value === undefined ? undefined : validateValue(evidence.value);
    const newCount =
      evidence.count === undefined
        ? undefined
        : validateCount(evidence.count);
    const newPayload =
      evidence.payload === undefined
        ? undefined
        : validatePayload(evidence.payload);
    return this.tx((s, now) => {
      const fact = s.facts.find((f) => f.id === id);
      if (!fact) throw Error("unknown knowledge " + id);
      if (!this.canSee(fact, validator))
        throw Error("knowledge not accessible to member");
      const observedAt =
        evidence.observedAt === undefined
          ? now
          : (evidence.observedAt as number);
      if (observedAt < fact.observedAt)
        throw Error("validation evidence predates the knowledge fact");
      if (observedAt > now + 60_000)
        throw Error("validation evidence is in the future");
      let expiresAt: number | undefined;
      if (status === "fresh" || status === "confirmed") {
        if (evidence.expiresAt !== undefined) {
          expiresAt = validateTimestamp(evidence.expiresAt, "evidence expiresAt");
          if (evidence.ttlMs !== undefined)
            throw Error("specify expiresAt or ttlMs, not both");
        } else {
          let ttl = DEFAULT_TTL_MS;
          if (evidence.ttlMs !== undefined) {
            if (
              typeof evidence.ttlMs !== "number" ||
              !Number.isSafeInteger(evidence.ttlMs) ||
              evidence.ttlMs < 1_000 ||
              evidence.ttlMs > MAX_TTL_MS
            )
              throw Error("invalid evidence ttl");
            ttl = evidence.ttlMs;
          }
          expiresAt = now + ttl;
        }
        if (expiresAt <= observedAt)
          throw Error("validation expiry must be after observation");
        if (expiresAt - observedAt > MAX_TTL_MS)
          throw Error("validation ttl too long");
      }
      if (newValue !== undefined) fact.value = newValue;
      if (newCount !== undefined) fact.count = newCount;
      if (newPayload !== undefined) fact.payload = newPayload;
      if (confidence !== undefined) fact.confidence = confidence;
      const record: KnowledgeValidationRecord & { memberProfileId: string } = {
        member: validator.name,
        memberProfileId: validator.profileId,
        status: status as KnowledgeStatus,
        observedAt,
        recordedAt: now,
        detail,
        source: sourceValue,
        ...(confidence !== undefined ? { confidence } : {}),
      };
      fact.validations.push(record);
      if (fact.validations.length > 12)
        fact.validations = fact.validations.slice(-12);
      fact.lastValidatedAt = now;
      fact.lastValidatedBy = validator.name;
      fact.lastEvidenceAt = observedAt;
      fact.status = status;
      fact.statusDetail = detail;
      if (expiresAt !== undefined) fact.expiresAt = expiresAt;
      let superseded: string[] = [];
      if (status === "fresh" || status === "confirmed") {
        const conflicts = s.facts.filter(
          (other) =>
            other.id !== fact.id &&
            other.kind === fact.kind &&
            other.dimension === fact.dimension &&
            (other.status === "fresh" || other.status === "confirmed") &&
            boxesOverlap(other.scope, fact.scope, 0) &&
            canonical({
              value: other.value,
              count: other.count,
              payload: other.payload,
            }) !==
              canonical({
                value: fact.value,
                count: fact.count,
                payload: fact.payload,
              }),
        );
        const newerValidated = conflicts.filter(
          (other) =>
            other.lastEvidenceAt !== undefined &&
            other.lastEvidenceAt >= observedAt,
        );
        if (newerValidated.length) {
          newerValidated.sort(
            (a, b) =>
              (b.lastEvidenceAt ?? -1) - (a.lastEvidenceAt ?? -1) ||
              a.id.localeCompare(b.id),
          );
          const winner = newerValidated[0]!;
          fact.status = "superseded";
          fact.supersededBy = winner.id;
          fact.supersededAt = now;
          fact.statusDetail = "superseded by newer validated evidence " + winner.id;
          superseded.push(fact.id);
          this.log(fact.id, "knowledge-superseded", validator.name, winner.id);
        } else {
          for (const other of conflicts) {
            other.status = "superseded";
            other.supersededBy = fact.id;
            other.supersededAt = now;
            other.statusDetail = "superseded by validated evidence " + fact.id;
            superseded.push(other.id);
            this.log(other.id, "knowledge-superseded", validator.name, fact.id);
          }
        }
      }
      this.log(fact.id, "knowledge-validated", validator.name, status + ": " + detail);
      return { fact: this.factView(fact, now), superseded };
    });
  }

  history(limit = 50): KnowledgeEvent[] {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    return this.db
      .prepare(
        "SELECT seq,at,kind,fact,member,detail FROM knowledge_events ORDER BY seq DESC LIMIT ?",
      )
      .all(bounded) as KnowledgeEvent[];
  }
}
