/**
 * Runner-side bridge between live control / mission planning and the verified
 * deterministic skill executor.
 *
 * Only registered skill ids and plain scalar/array parameters are accepted.
 * Execution always runs through `runHomesteadSkill` under a real supervisor
 * bot lease, and a success record is only produced when both the executor
 * outcome and the generated receipt verify.
 */

import type { Bot } from "mineflayer";
import {
  observeHomesteadSkillState,
  runHomesteadSkill,
  type HomesteadHomeLike,
  type HomesteadHomeStateLike,
  type HomesteadSkillsLike,
} from "./skill-adapter.ts";
import type {
  SkillExecutionOutcome,
} from "./skill-executor.ts";
import {
  SkillRegistry,
  verifySkillReceipt,
  type SkillDefinition,
  type SkillParamScalar,
  type SkillParams,
  type SkillState,
  type SkillStepReceipt,
} from "./skill-library.ts";
import type { ControlSupervisor } from "./supervisor.ts";
import { withControlLease } from "./skills.ts";

export const SKILL_ID_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
export const SKILL_PARAM_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
export const MAX_SKILL_PARAMS = 24;
export const MAX_SKILL_PARAM_ARRAY = 16;
export const MAX_SKILL_PARAM_STRING = 200;
export const MAX_SKILL_PARAMS_JSON_LENGTH = 2048;
export const MAX_SKILL_COMMAND_LENGTH = 4096;
export const DEFAULT_SKILL_QUEUE_LIMIT = 4;
export const MAX_SKILL_QUEUE_LIMIT = 16;
export const DEFAULT_SKILL_TIMEOUT_MS = 120000;
export const MAX_SKILL_TIMEOUT_MS = 300000;

const FORBIDDEN_PARAM_KEYS = new Set([
  "code",
  "script",
  "command",
  "shell",
  "exec",
  "eval",
  "function",
  "fn",
  "js",
  "javascript",
  "source",
  "run",
  "__proto__",
  "constructor",
  "prototype",
]);

export interface ParsedSkillCommand {
  skillId: string;
  params?: SkillParams;
}

export interface SkillRequest {
  skillId: string;
  params?: SkillParams;
  reason?: string;
  source?: "control" | "mission";
}

export interface QueuedSkillRequest extends SkillRequest {
  id: string;
  source: "control" | "mission";
  requestedAt: number;
}

export interface SkillRunStep {
  capability: string;
  ok: boolean;
  verified?: string;
  evidence?: SkillParams;
  error?: string;
}

export interface SkillRunError {
  code: string;
  message: string;
  stepIndex?: number;
  capability?: string;
}

export interface SkillRunReceipt {
  skillId: string;
  version: number;
  ok: boolean;
  steps: SkillRunStep[];
  note?: string;
  startedAt?: number;
  finishedAt?: number;
}

export type SkillRunStatus = "completed" | "failed" | "cancelled";

export interface SkillRunRecord {
  id: string;
  skillId: string;
  params?: SkillParams;
  source: "control" | "mission";
  reason?: string;
  status: SkillRunStatus;
  ok: boolean;
  result: string;
  error?: SkillRunError;
  receipt?: SkillRunReceipt;
  steps: SkillRunStep[];
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  leaseId?: string;
}

export type HomesteadSkillHomeLike = HomesteadHomeLike & {
  skills?: (homeState: HomesteadHomeStateLike) => HomesteadSkillsLike;
};

export interface ExecuteSkillRequestArgs {
  request: SkillRequest | QueuedSkillRequest;
  bot: Bot;
  supervisor: ControlSupervisor;
  home: HomesteadSkillHomeLike;
  skills?: HomesteadSkillsLike;
  registry?: SkillRegistry;
  signal?: AbortSignal;
  timeoutMs?: number;
  check?: () => void;
  now?: () => number;
  adapterOptions?: Parameters<typeof runHomesteadSkill>[0]["adapterOptions"];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function bounded(value: string, max = 300): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  return max > 3 ? `${text.slice(0, max - 3)}...` : text.slice(0, max);
}

function errorMessage(error: unknown): string {
  try {
    if (error instanceof Error) return bounded(error.message || error.name);
    if (typeof error === "string") return bounded(error);
    if (error && typeof error === "object" && "message" in error) {
      const value = (error as { message?: unknown }).message;
      if (typeof value === "string") return bounded(value);
    }
    return bounded(String(error));
  } catch {
    return "operation failed";
  }
}

export function isValidSkillId(value: unknown): value is string {
  return typeof value === "string" && SKILL_ID_PATTERN.test(value);
}

/** Validate and clone plain scalar/array skill parameters with bounded size. */
export function parseSkillParams(raw: unknown): SkillParams {
  if (!isPlainRecord(raw))
    throw Error("Skill parameters must be a plain JSON object");
  const keys = Object.keys(raw);
  if (keys.length > MAX_SKILL_PARAMS)
    throw Error(`Skill parameters exceed ${MAX_SKILL_PARAMS} keys`);
  const params: SkillParams = {};
  for (const key of keys) {
    if (FORBIDDEN_PARAM_KEYS.has(key.toLowerCase()))
      throw Error(`Skill parameters contain forbidden key "${key}"`);
    if (!SKILL_PARAM_KEY_PATTERN.test(key))
      throw Error(`Skill parameters contain invalid key "${key}"`);
    const value = raw[key];
    if (Array.isArray(value)) {
      if (value.length > MAX_SKILL_PARAM_ARRAY)
        throw Error(
          `Skill parameter "${key}" exceeds ${MAX_SKILL_PARAM_ARRAY} entries`,
        );
      const list: SkillParamScalar[] = [];
      for (const entry of value) {
        if (typeof entry === "string") {
          if (entry.length > MAX_SKILL_PARAM_STRING)
            throw Error(`Skill parameter "${key}" contains an oversized string`);
          list.push(entry);
        } else if (typeof entry === "number") {
          if (!Number.isFinite(entry))
            throw Error(`Skill parameter "${key}" must contain finite numbers`);
          list.push(entry);
        } else if (typeof entry === "boolean" || entry === null) {
          list.push(entry);
        } else {
          throw Error(
            `Skill parameter "${key}" must contain only scalar values`,
          );
        }
      }
      params[key] = list;
      continue;
    }
    if (typeof value === "string") {
      if (value.length > MAX_SKILL_PARAM_STRING)
        throw Error(`Skill parameter "${key}" is an oversized string`);
      params[key] = value;
    } else if (typeof value === "number") {
      if (!Number.isFinite(value))
        throw Error(`Skill parameter "${key}" must be a finite number`);
      params[key] = value;
    } else if (typeof value === "boolean" || value === null) {
      params[key] = value;
    } else {
      throw Error(`Skill parameter "${key}" must be a scalar or scalar array`);
    }
  }
  let encoded = "";
  try {
    encoded = JSON.stringify(params);
  } catch {
    throw Error("Skill parameters must be JSON-serializable");
  }
  if (encoded.length > MAX_SKILL_PARAMS_JSON_LENGTH)
    throw Error(
      `Skill parameters exceed ${MAX_SKILL_PARAMS_JSON_LENGTH} characters`,
    );
  return params;
}

function cloneParams(params: SkillParams): SkillParams {
  const clone: SkillParams = {};
  for (const [key, value] of Object.entries(params))
    clone[key] = Array.isArray(value) ? [...value] : value;
  return clone;
}

/** Parse a live control command: `skill <skillId> [json params]`. */
export function parseSkillCommand(command: string): ParsedSkillCommand {
  if (typeof command !== "string")
    throw Error("Skill command must be text");
  const text = command.trim();
  if (text.length > MAX_SKILL_COMMAND_LENGTH)
    throw Error("Skill command exceeds limit");
  const match = /^skill(?:\s+([\s\S]+))?$/.exec(text);
  if (!match || !match[1] || !match[1].trim())
    throw Error("Usage: skill <skillId> [json params]");
  const body = match[1].trim();
  const parts = /^(\S+)(?:\s+([\s\S]+))?$/.exec(body);
  if (!parts) throw Error("Usage: skill <skillId> [json params]");
  const skillId = parts[1]!;
  if (!isValidSkillId(skillId))
    throw Error(
      "Invalid skill id; must match /^[a-z][a-z0-9_]{1,63}$/",
    );
  if (parts[2] === undefined) return { skillId };
  const rawParams = parts[2].trim();
  if (!rawParams)
    throw Error("Usage: skill <skillId> [json params]");
  if (rawParams.length > MAX_SKILL_PARAMS_JSON_LENGTH)
    throw Error(
      `Skill parameters exceed ${MAX_SKILL_PARAMS_JSON_LENGTH} characters`,
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawParams);
  } catch {
    throw Error("Skill parameters must be valid JSON");
  }
  const params = parseSkillParams(parsed);
  return { skillId, params };
}

let requestSequence = 0;

export function createQueuedSkillRequest(
  request: SkillRequest,
  now = Date.now(),
): QueuedSkillRequest {
  if (!request || typeof request !== "object")
    throw Error("Skill request must be an object");
  if (!isValidSkillId(request.skillId))
    throw Error(
      "Invalid skill id; must match /^[a-z][a-z0-9_]{1,63}$/",
    );
  const params =
    request.params === undefined ? undefined : parseSkillParams(request.params);
  const source = request.source === "mission" ? "mission" : "control";
  const requestedAt =
    typeof now === "number" && Number.isFinite(now) ? now : Date.now();
  return {
    id: `skill-${++requestSequence}`,
    skillId: request.skillId,
    ...(params !== undefined ? { params: cloneParams(params) } : {}),
    source,
    ...(typeof request.reason === "string"
      ? { reason: bounded(request.reason, 200) }
      : {}),
    requestedAt,
  };
}

function cloneQueuedRequest(request: QueuedSkillRequest): QueuedSkillRequest {
  return {
    ...request,
    ...(request.params ? { params: cloneParams(request.params) } : {}),
  };
}

/** Bounded FIFO queue for one-shot skill requests. */
export class SkillRequestQueue {
  readonly limit: number;
  #items: QueuedSkillRequest[] = [];

  constructor(limit = DEFAULT_SKILL_QUEUE_LIMIT) {
    const requested =
      typeof limit === "number" && Number.isFinite(limit)
        ? Math.trunc(limit)
        : DEFAULT_SKILL_QUEUE_LIMIT;
    this.limit = Math.max(1, Math.min(MAX_SKILL_QUEUE_LIMIT, requested));
  }

  get size(): number {
    return this.#items.length;
  }

  get full(): boolean {
    return this.#items.length >= this.limit;
  }

  enqueue(
    request: SkillRequest,
  ):
    | { ok: true; request: QueuedSkillRequest; position: number }
    | { ok: false; error: string } {
    if (this.full)
      return {
        ok: false,
        error: `Skill queue is full (${this.limit} pending); wait for a skill to finish or halt the runner`,
      };
    let queued: QueuedSkillRequest;
    try {
      queued = createQueuedSkillRequest(request);
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
    this.#items.push(queued);
    return { ok: true, request: cloneQueuedRequest(queued), position: this.#items.length };
  }

  dequeue(): QueuedSkillRequest | undefined {
    const next = this.#items.shift();
    return next ? cloneQueuedRequest(next) : undefined;
  }

  peek(): QueuedSkillRequest | undefined {
    const next = this.#items[0];
    return next ? cloneQueuedRequest(next) : undefined;
  }

  clear(): number {
    const count = this.#items.length;
    this.#items.length = 0;
    return count;
  }

  list(): QueuedSkillRequest[] {
    return this.#items.map(cloneQueuedRequest);
  }
}

export function clampSkillTimeoutMs(value?: number): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    return DEFAULT_SKILL_TIMEOUT_MS;
  return Math.max(1, Math.min(MAX_SKILL_TIMEOUT_MS, Math.trunc(value)));
}

/** Resolve fresh home skills/state when `home.load()`/`home.skills()` exist. */
export function resolveHomesteadSkillContext(
  home: HomesteadSkillHomeLike,
  fallbackSkills?: HomesteadSkillsLike,
): {
  skills: HomesteadSkillsLike;
  state: SkillState;
  homeState?: HomesteadHomeStateLike;
} {
  if (!home || typeof home !== "object")
    throw Error("Skill home context is unavailable");
  let homeState: HomesteadHomeStateLike | undefined;
  if (typeof home.load === "function") {
    try {
      const loaded = home.load();
      if (loaded && typeof loaded === "object")
        homeState = loaded as HomesteadHomeStateLike;
    } catch {
      // Fall back to explicitly supplied Skills, for example before a home exists.
    }
  }
  let skills: HomesteadSkillsLike | undefined;
  if (homeState && typeof home.skills === "function") {
    try {
      const resolved = home.skills(homeState);
      if (resolved && typeof resolved === "object") skills = resolved;
    } catch {
      // Fall back to the supplied Skills instance.
    }
  }
  if (!skills) skills = fallbackSkills;
  if (!skills) throw Error("Skill context unavailable: no verified home skills");
  const state = observeHomesteadSkillState(home, skills);
  return {
    skills,
    state,
    ...(homeState !== undefined ? { homeState } : {}),
  };
}

function boundParams(
  raw: SkillParams | undefined,
  maxKeys = 12,
  maxString = 160,
  maxArray = 8,
): SkillParams | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const result: SkillParams = {};
  let count = 0;
  for (const key of Object.keys(raw)) {
    if (count >= maxKeys) break;
    if (
      !SKILL_PARAM_KEY_PATTERN.test(key) ||
      FORBIDDEN_PARAM_KEYS.has(key.toLowerCase())
    )
      continue;
    const value = raw[key];
    if (Array.isArray(value)) {
      const list: SkillParamScalar[] = [];
      for (const entry of value.slice(0, maxArray)) {
        if (typeof entry === "string") list.push(bounded(entry, maxString));
        else if (typeof entry === "number" && Number.isFinite(entry))
          list.push(entry);
        else if (typeof entry === "boolean" || entry === null) list.push(entry);
      }
      result[key] = list;
      count++;
      continue;
    }
    if (typeof value === "string") result[key] = bounded(value, maxString);
    else if (typeof value === "number" && Number.isFinite(value))
      result[key] = value;
    else if (typeof value === "boolean" || value === null) result[key] = value;
    else continue;
    count++;
  }
  return count > 0 ? result : undefined;
}

function summarizeSteps(
  steps: readonly SkillStepReceipt[] | undefined,
): SkillRunStep[] {
  if (!Array.isArray(steps)) return [];
  return steps.slice(0, 24).map((step) => {
    const summary: SkillRunStep = {
      capability: bounded(String(step.capability ?? ""), 64),
      ok: step.ok === true,
    };
    if (typeof step.verified === "string" && step.verified)
      summary.verified = bounded(step.verified, 80);
    const evidence = boundParams(step.evidence);
    if (evidence !== undefined) summary.evidence = evidence;
    if (typeof step.error === "string" && step.error)
      summary.error = bounded(step.error, 200);
    return summary;
  });
}

function createClock(now?: () => number): () => number {
  if (typeof now !== "function") return Date.now;
  return () => {
    try {
      const value = now();
      return typeof value === "number" && Number.isFinite(value)
        ? value
        : Date.now();
    } catch {
      return Date.now();
    }
  };
}

function normalizeRequest(
  raw: unknown,
): { ok: true; request: QueuedSkillRequest } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object")
    return { ok: false, message: "Skill request must be an object" };
  const record = raw as Record<string, unknown>;
  const skillId = record.skillId;
  if (!isValidSkillId(skillId))
    return {
      ok: false,
      message: "Invalid skill id; must match /^[a-z][a-z0-9_]{1,63}$/",
    };
  let params: SkillParams | undefined;
  if (record.params !== undefined) {
    try {
      params = parseSkillParams(record.params);
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
  }
  const source = record.source === "mission" ? "mission" : "control";
  const id =
    typeof record.id === "string" && record.id.trim()
      ? bounded(record.id, 80)
      : `skill-${++requestSequence}`;
  const requestedAt =
    typeof record.requestedAt === "number" && Number.isFinite(record.requestedAt)
      ? record.requestedAt
      : Date.now();
  const reason =
    typeof record.reason === "string" && record.reason.trim()
      ? bounded(record.reason, 200)
      : undefined;
  return {
    ok: true,
    request: {
      id,
      skillId,
      ...(params !== undefined ? { params } : {}),
      source,
      ...(reason !== undefined ? { reason } : {}),
      requestedAt,
    },
  };
}

function failureRecord(
  request: QueuedSkillRequest | undefined,
  startedAt: number,
  finishedAt: number,
  status: SkillRunStatus,
  code: string,
  message: string,
  leaseId?: string,
): SkillRunRecord {
  const safeMessage = bounded(message);
  const record: SkillRunRecord = {
    id: request?.id ?? `skill-${++requestSequence}`,
    skillId: request?.skillId ?? "invalid",
    ...(request?.params ? { params: cloneParams(request.params) } : {}),
    source: request?.source ?? "control",
    ...(request?.reason ? { reason: request.reason } : {}),
    status,
    ok: false,
    result: bounded(`${code}: ${safeMessage}`, 500),
    error: { code, message: safeMessage },
    steps: [],
    startedAt,
    finishedAt,
    durationMs: Math.max(0, finishedAt - startedAt),
  };
  if (leaseId) record.leaseId = leaseId;
  return record;
}

function recordFromOutcome(
  request: QueuedSkillRequest,
  outcome: SkillExecutionOutcome,
  definition: SkillDefinition,
  startedAt: number,
  finishedAt: number,
): SkillRunRecord {
  const receiptSteps = summarizeSteps(
    outcome.receipt?.steps ?? outcome.steps,
  );
  let ok =
    outcome.ok === true &&
    outcome.receipt?.ok === true &&
    outcome.skillId === request.skillId;
  let error: SkillRunError | undefined;
  if (ok) {
    let check = { ok: false, issues: ["receipt unavailable"] };
    try {
      check = verifySkillReceipt(definition, outcome.receipt);
    } catch (failure) {
      check = {
        ok: false,
        issues: [errorMessage(failure)],
      };
    }
    if (!check.ok) {
      ok = false;
      error = {
        code: "invalid_receipt",
        message: bounded(
          `Skill receipt verification failed: ${check.issues.join("; ")}`,
        ),
      };
    }
  } else if (outcome.skillId !== request.skillId) {
    error = {
      code: "invalid_receipt",
      message: bounded(
        `Skill outcome id "${outcome.skillId}" does not match requested "${request.skillId}"`,
      ),
    };
  } else if (outcome.error) {
    error = {
      code: outcome.error.code,
      message: bounded(outcome.error.message),
    };
    if (outcome.error.stepIndex !== undefined)
      error.stepIndex = outcome.error.stepIndex;
    if (outcome.error.capability)
      error.capability = outcome.error.capability;
  } else {
    error = {
      code: outcome.cancelled ? "cancelled" : "failed",
      message: bounded(
        outcome.receipt?.note ?? `Skill ${request.skillId} did not complete`,
      ),
    };
  }

  const receipt: SkillRunReceipt = {
    skillId: outcome.receipt?.skillId ?? outcome.skillId,
    version: outcome.receipt?.version ?? outcome.version,
    ok: ok && outcome.receipt?.ok === true,
    steps: receiptSteps,
  };
  if (outcome.receipt?.note)
    receipt.note = bounded(outcome.receipt.note);
  if (outcome.receipt?.startedAt !== undefined)
    receipt.startedAt = outcome.receipt.startedAt;
  if (outcome.receipt?.finishedAt !== undefined)
    receipt.finishedAt = outcome.receipt.finishedAt;

  const status: SkillRunStatus = ok
    ? "completed"
    : outcome.cancelled ||
        error?.code === "cancelled" ||
        error?.code === "lease_released"
      ? "cancelled"
      : "failed";
  const verifiedSummary = outcome.steps
    .map(
      (step) =>
        `${step.capability}${step.verified ? `(${step.verified})` : ""}`,
    )
    .join(", ");
  const result = ok
    ? bounded(
        `Verified ${request.skillId}: ${verifiedSummary || "receipt verified"}`,
        500,
      )
    : bounded(`${error?.code ?? "failed"}: ${error?.message ?? "skill failed"}`, 500);
  const record: SkillRunRecord = {
    id: request.id,
    skillId: request.skillId,
    ...(request.params ? { params: cloneParams(request.params) } : {}),
    source: request.source,
    ...(request.reason ? { reason: request.reason } : {}),
    status,
    ok,
    result,
    ...(error ? { error } : {}),
    receipt,
    steps: receiptSteps,
    startedAt,
    finishedAt,
    durationMs: Math.max(0, finishedAt - startedAt),
  };
  if (outcome.leaseId) record.leaseId = outcome.leaseId;
  return record;
}

class SkillRequestCancelledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillRequestCancelledError";
  }
}

function classifyWrapperError(
  error: unknown,
  signal?: AbortSignal,
): { status: SkillRunStatus; code: string; message: string } {
  const message = errorMessage(error);
  if (error instanceof SkillRequestCancelledError || signal?.aborted)
    return { status: "cancelled", code: "cancelled", message };
  const cause =
    error && typeof error === "object" && "cause" in error
      ? (error as { cause?: unknown }).cause
      : undefined;
  for (const candidate of [error, cause]) {
    if (!candidate || typeof candidate !== "object") continue;
    const code = (candidate as { code?: unknown }).code;
    const name = (candidate as { name?: unknown }).name;
    if (code === "conflict")
      return { status: "failed", code: "control_conflict", message };
    if (code === "stale")
      return { status: "cancelled", code: "lease_released", message };
    if (code === "closed" || code === "aborted")
      return { status: "cancelled", code: "cancelled", message };
    if (typeof code === "string" && name === "SkillExecutionError")
      return {
        status:
          code === "cancelled" || code === "lease_released"
            ? "cancelled"
            : "failed",
        code,
        message,
      };
  }
  if (/abort|cancel|stale|stopped/i.test(message))
    return { status: "cancelled", code: "cancelled", message };
  return { status: "failed", code: "skill_failed", message };
}

/**
 * Execute one validated skill request through `runHomesteadSkill` under a
 * real `ControlSupervisor` bot lease (`category: "use"`) and bounded timeout.
 * Success is only reported after the receipt verifies.
 */
export async function executeSkillRequest(
  args: ExecuteSkillRequestArgs,
): Promise<SkillRunRecord> {
  const startedAt =
    typeof args?.now === "function" ? createClock(args.now)() : Date.now();
  const clock = createClock(args?.now);
  if (!args || typeof args !== "object")
    return failureRecord(
      undefined,
      startedAt,
      clock(),
      "failed",
      "invalid_request",
      "Skill execution requires an argument object",
    );
  const normalized = normalizeRequest(args.request);
  if (!normalized.ok)
    return failureRecord(
      undefined,
      startedAt,
      clock(),
      "failed",
      "invalid_request",
      normalized.message,
    );
  const request = normalized.request;
  const fail = (
    status: SkillRunStatus,
    code: string,
    message: string,
    leaseId?: string,
  ) => failureRecord(request, startedAt, clock(), status, code, message, leaseId);

  const assertActive = () => {
    if (args.signal?.aborted)
      throw new SkillRequestCancelledError("Skill request was cancelled");
    if (typeof args.check !== "function") return;
    try {
      args.check();
    } catch (error) {
      throw new SkillRequestCancelledError(
        errorMessage(error) || "Skill request cannot run",
      );
    }
  };
  try {
    assertActive();
  } catch (error) {
    return fail("cancelled", "cancelled", errorMessage(error));
  }

  const registry = args.registry ?? new SkillRegistry();
  if (!registry.has(request.skillId))
    return fail(
      "failed",
      "missing_skill",
      `Unknown or unregistered skill "${request.skillId}"`,
    );
  let definition: SkillDefinition;
  try {
    definition = registry.describe(request.skillId);
  } catch (error) {
    return fail("failed", "missing_skill", errorMessage(error));
  }

  let context: ReturnType<typeof resolveHomesteadSkillContext>;
  try {
    context = resolveHomesteadSkillContext(args.home, args.skills);
  } catch (error) {
    return fail("failed", "context_unavailable", errorMessage(error));
  }

  const timeoutMs = clampSkillTimeoutMs(args.timeoutMs);
  let outcome: SkillExecutionOutcome | undefined;
  try {
    await withControlLease(
      args.bot,
      args.supervisor,
      async (lease) => {
        assertActive();
        lease?.check();
        const signal = args.signal ?? new AbortController().signal;
        outcome = await runHomesteadSkill({
          home: args.home,
          skills: context.skills,
          registry,
          skillId: request.skillId,
          state: context.state,
          options: {
            signal,
            timeoutMs,
            ...(request.params ? { params: request.params } : {}),
            ...(lease ? { lease } : {}),
          },
          ...(args.adapterOptions
            ? { adapterOptions: args.adapterOptions }
            : {}),
        });
      },
      {
        category: "use",
        label: `skill:${request.skillId}`,
        owner: "runner",
        timeoutMs,
      },
    );
  } catch (error) {
    const classified = classifyWrapperError(error, args.signal);
    return fail(classified.status, classified.code, classified.message);
  }
  if (!outcome)
    return fail(
      "failed",
      "internal_error",
      "Skill execution produced no outcome",
    );
  return recordFromOutcome(request, outcome, definition, startedAt, clock());
}
