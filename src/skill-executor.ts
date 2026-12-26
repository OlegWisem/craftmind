/**
 * Deterministic execution layer for data-only skills in `skill-library.ts`.
 *
 * The executor never evaluates model output, scripts or dynamically loaded
 * code. Each skill step may only invoke an explicitly injected capability
 * handler whose identifier is registered in the skill registry, and success is
 * only reported after the generated receipt passes `verifySkillReceipt`.
 */

import {
  BUILTIN_SKILLS,
  SUPPORTED_SKILL_VERSIONS,
  SkillLibraryError,
  checkRequirements,
  verifySkillReceipt,
  type SkillDefinition,
  type SkillEffect,
  type SkillParamScalar,
  type SkillParams,
  type SkillReceipt,
  type SkillRegistry,
  type SkillState,
  type SkillStep,
  type SkillStepReceipt,
} from "./skill-library.ts";

const MAX_ERROR_LENGTH = 300;
const MAX_EVIDENCE_STRING = 200;
const MAX_EVIDENCE_KEYS = 24;
const MAX_EVIDENCE_ARRAY = 16;
const PARAM_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
const ITEM_PATTERN = /^[a-z0-9][a-z0-9_:-]{0,63}$/;
const RECEIPT_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const FORBIDDEN_KEYS = new Set([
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

export type SkillExecutionErrorCode =
  | "invalid_options"
  | "missing_skill"
  | "unsupported_version"
  | "invalid_skill"
  | "precondition_failed"
  | "missing_capability"
  | "invalid_handler_result"
  | "invalid_receipt"
  | "step_failed"
  | "handler_exception"
  | "cancelled"
  | "timeout"
  | "lease_released"
  | "internal_error";

/**
 * Plain, serialization-safe error attached to a skill outcome. Handler stacks
 * and arbitrary thrown values are deliberately not copied into the outcome.
 */
export interface SkillExecutionErrorInfo {
  code: SkillExecutionErrorCode;
  message: string;
  stepIndex?: number;
  capability?: string;
  details?: Record<string, string | number | boolean | null>;
}

export class SkillExecutionError extends Error {
  readonly code: SkillExecutionErrorCode;
  readonly stepIndex?: number;
  readonly capability?: string;
  readonly details?: Record<string, string | number | boolean | null>;

  constructor(
    code: SkillExecutionErrorCode,
    message: string,
    options: {
      stepIndex?: number;
      capability?: string;
      details?: Record<string, string | number | boolean | null>;
      cause?: unknown;
    } = {},
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "SkillExecutionError";
    this.code = code;
    if (options.stepIndex !== undefined) this.stepIndex = options.stepIndex;
    if (options.capability !== undefined) this.capability = options.capability;
    if (options.details !== undefined) this.details = options.details;
  }
}

/**
 * Structural subset of CraftMind's supervisor `ControlLease`. A supervisor
 * lease can be supplied in `SkillExecutorOptions.lease`; otherwise the
 * executor creates and releases its own lease for the execution.
 */
export interface SkillControlLease {
  readonly signal: AbortSignal;
  readonly held: boolean;
  readonly ended: boolean;
  readonly endReason?: string;
  readonly id?: string;
  check(): void;
  release(): unknown;
}

let leaseSequence = 0;

class ExecutionLease implements SkillControlLease {
  readonly id: string;
  #controller = new AbortController();
  #held = true;
  #ended = false;
  #reason: string | undefined;

  constructor(id: string) {
    this.id = id;
  }

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  get held(): boolean {
    return this.#held;
  }

  get ended(): boolean {
    return this.#ended;
  }

  get endReason(): string | undefined {
    return this.#reason;
  }

  check(): void {
    if (!this.#held || this.#ended || this.#controller.signal.aborted) {
      throw new SkillExecutionError(
        "lease_released",
        boundedText(
          `Skill control lease "${this.id}" is no longer held${this.#reason ? ` (${this.#reason})` : ""}`,
        ),
      );
    }
  }

  release(): boolean {
    if (this.#ended) return false;
    this.#ended = true;
    this.#held = false;
    this.#reason = "released";
    this.#controller.abort(
      new SkillExecutionError(
        "cancelled",
        boundedText(`Skill control lease "${this.id}" was released`),
      ),
    );
    return true;
  }
}

export function createSkillControlLease(
  id = `skill-lease-${++leaseSequence}`,
): SkillControlLease {
  return new ExecutionLease(String(id));
}

export interface SkillCapabilityDelta {
  /** Signed inventory changes, for example `{ oak_log: -1, planks: 4 }`. */
  inventory?: Readonly<Record<string, number>>;
  /** Signed health change, clamped to 0..20 when health is known. */
  health?: number;
  /** Signed food change, clamped to 0..20 when food is known. */
  food?: number;
  stations?: readonly string[];
  zones?: readonly string[];
  tools?: readonly string[];
  effects?: readonly SkillEffect[];
}

/**
 * Data returned by a capability handler. Deltas update the working snapshot
 * only for later steps/inspection; they can never make a failed receipt pass.
 */
export interface SkillCapabilityResult {
  ok?: boolean;
  /** Receipt identifier produced by this step; must match the step if named. */
  receipt?: string;
  /** Plain, bounded evidence stored in the step receipt. */
  evidence?: SkillParams;
  /** Bounded error description when the capability reports failure. */
  error?: string;
  deltas?: SkillCapabilityDelta;
}

export interface SkillStepContext {
  readonly skillId: string;
  readonly version: number;
  readonly stepIndex: number;
  readonly step: SkillStep;
  readonly params: SkillParams;
  /** Working snapshot at the start of this step (cloned). */
  readonly state: SkillState;
  /** Alias for `state`, useful for snapshot-oriented adapters. */
  readonly snapshot: SkillState;
  readonly initialState: SkillState;
  readonly signal: AbortSignal;
  readonly lease: SkillControlLease;
  readonly now: () => number;
  /**
   * Checks cancellation/timeout/lease state. When a boolean condition is
   * supplied, a false condition fails the step with a bounded typed error.
   */
  check(condition?: boolean, message?: string): void;
  /** Registers cleanup to run when the execution closes (reverse order). */
  onCleanup(hook: () => void | Promise<void>): void;
}

export type SkillCapabilityHandler = (
  params: SkillParams,
  ctx: SkillStepContext,
) =>
  | SkillCapabilityResult
  | void
  | Promise<SkillCapabilityResult | void>;

export type SkillHandlerMap =
  | Readonly<Record<string, SkillCapabilityHandler>>
  | ReadonlyMap<string, SkillCapabilityHandler>;

export interface SkillExecutorOptions {
  signal?: AbortSignal;
  /** Total execution budget in milliseconds. */
  timeoutMs?: number;
  /** Implied per-step budget in milliseconds. */
  stepTimeoutMs?: number;
  /** Maximum time allowed for each cleanup hook (default 1000ms). */
  cleanupTimeoutMs?: number;
  /** Optional supervisor control lease to observe and release on close. */
  lease?: SkillControlLease;
  /** Identifier for the executor-owned lease when `lease` is omitted. */
  leaseId?: string;
  /** Injectable clock for deterministic receipts/tests. */
  now?: () => number;
  /** Optional validated parameter overrides merged into every step's params.
   * Handler receipts still require real observation; overrides can choose a
   * target/item/count but cannot fabricate success. */
  params?: SkillParams;
  /** Close hook invoked once after execution, before lease release. */
  onClose?: (outcome: SkillExecutionOutcome) => void | Promise<void>;
}

export interface SkillExecutionOutcome {
  ok: boolean;
  skillId: string;
  version: number;
  steps: SkillStepReceipt[];
  receipt: SkillReceipt;
  error?: SkillExecutionErrorInfo;
  durationMs: number;
  cancelled?: boolean;
  timedOut?: boolean;
  state: SkillState;
  effects?: SkillEffect[];
  cleanupErrors?: string[];
  leaseId?: string;
}

/** State/snapshot accepted by `executeSkill`. */
export interface SkillExecutionContext extends SkillState {
  /** Optional nested snapshot form: `{ state: { inventory, ... } }`. */
  state?: SkillState;
  snapshot?: SkillState;
}

/**
 * Small adapter interface for a runner/executor to expose typed handlers for
 * already-registered capability ids. No dynamic code loading is involved.
 */
export interface SkillCapabilityAdapter {
  readonly id?: string;
  resolve(capabilityId: string): SkillCapabilityHandler | undefined;
  close?(): void | Promise<void>;
}

/** Unique, deterministic capability ids invoked by a skill definition. */
export function requiredCapabilities(definition: SkillDefinition): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const step of definition.steps ?? []) {
    if (typeof step.capability !== "string" || seen.has(step.capability))
      continue;
    seen.add(step.capability);
    result.push(step.capability);
  }
  return result;
}

export function skillCapabilityMap(
  registry: Pick<SkillRegistry, "ids" | "describe">,
): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const id of [...registry.ids()].sort(compareIds)) {
    result[id] = requiredCapabilities(registry.describe(id));
  }
  return result;
}

/** Deterministic map of built-in skill id -> ordered capability handler names. */
export function builtinSkillCapabilityMap(): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const definition of [...BUILTIN_SKILLS].sort((a, b) =>
    compareIds(a.id, b.id),
  )) {
    result[definition.id] = requiredCapabilities(definition);
  }
  return result;
}

export const BUILTIN_SKILL_CAPABILITIES: Readonly<
  Record<string, readonly string[]>
> = Object.freeze(builtinSkillCapabilityMap());

export function builtinSkillCapabilities(skillId: string): string[] {
  const definition = BUILTIN_SKILLS.find((skill) => skill.id === skillId);
  if (!definition) {
    throw new SkillLibraryError(
      "missing_skill",
      `Unknown built-in skill "${skillId}"`,
      { skillId },
    );
  }
  return requiredCapabilities(definition);
}

/**
 * Resolves typed handlers from an adapter for the named capability ids.
 * Missing capabilities are simply omitted so `executeSkill` can fail with a
 * typed `missing_capability` error before invoking any handler.
 */
export function handlersFromAdapter(
  adapter: SkillCapabilityAdapter,
  capabilityIds: readonly string[],
): Record<string, SkillCapabilityHandler> {
  const handlers: Record<string, SkillCapabilityHandler> = {};
  const seen = new Set<string>();
  for (const id of capabilityIds) {
    if (typeof id !== "string" || seen.has(id)) continue;
    seen.add(id);
    const handler = adapter.resolve(id);
    if (typeof handler === "function") handlers[id] = handler;
  }
  return handlers;
}

type NormalizedResult =
  | {
      ok: true;
      receipt?: string;
      evidence?: SkillParams;
      delta?: unknown;
    }
  | { ok: false; error: SkillExecutionError };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function errorText(error: unknown): string {
  try {
    if (error instanceof Error) return error.message || error.name;
    if (typeof error === "string") return error;
    if (error && typeof error === "object" && "message" in error) {
      const message = (error as { message?: unknown }).message;
      if (typeof message === "string") return message;
    }
    return String(error);
  } catch {
    return "unknown error";
  }
}

function boundedText(value: string, max = MAX_ERROR_LENGTH): string {
  let normalized = "";
  try {
    normalized = value.replace(/\s+/g, " ").trim();
  } catch {
    normalized = "invalid text";
  }
  if (normalized.length <= max) return normalized;
  if (max <= 3) return normalized.slice(0, Math.max(0, max));
  return `${normalized.slice(0, max - 3)}...`;
}

function truncateText(value: string, max = MAX_EVIDENCE_STRING): string {
  return value.length <= max ? value : value.slice(0, Math.max(0, max - 3)) + "...";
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

function cloneState(raw: unknown): SkillState {
  if (!isPlainRecord(raw)) return {};
  const state: SkillState = {};
  if (isPlainRecord(raw.inventory)) {
    const inventory: Record<string, number> = {};
    for (const [item, count] of Object.entries(raw.inventory)) {
      if (
        !item ||
        FORBIDDEN_KEYS.has(item.toLowerCase()) ||
        typeof count !== "number" ||
        !Number.isFinite(count)
      )
        continue;
      inventory[item] = count;
    }
    state.inventory = inventory;
  }
  for (const key of ["stations", "zones", "tools"] as const) {
    const value = raw[key];
    if (Array.isArray(value)) {
      state[key] = value.filter(
        (entry): entry is string => typeof entry === "string",
      );
    }
  }
  for (const key of ["health", "food", "timeOfDay"] as const) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value))
      state[key] = value;
  }
  if (typeof raw.goal === "string") state.goal = truncateText(raw.goal, 160);
  return state;
}

function normalizeContext(context: unknown): SkillState {
  if (!isPlainRecord(context)) return {};
  const merged: Record<string, unknown> = {};
  for (const key of ["state", "snapshot"] as const) {
    const nested = context[key];
    if (!isPlainRecord(nested)) continue;
    for (const [entryKey, entryValue] of Object.entries(nested)) {
      if (entryKey === "__proto__" || entryKey === "constructor") continue;
      merged[entryKey] = entryValue;
    }
  }
  for (const [key, value] of Object.entries(context)) {
    if (
      key === "state" ||
      key === "snapshot" ||
      key === "__proto__" ||
      key === "constructor"
    )
      continue;
    merged[key] = value;
  }
  return cloneState(merged);
}

function cloneParams(params: SkillParams | undefined): SkillParams {
  const clone: SkillParams = {};
  if (!params) return clone;
  for (const [key, value] of Object.entries(params)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) continue;
    clone[key] = Array.isArray(value) ? [...value] : value;
  }
  return clone;
}

function cloneSkillParams(params: SkillParams | undefined): SkillParams {
  return cloneParams(params);
}

function sanitizeEvidence(raw: unknown): SkillParams | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const evidence: SkillParams = {};
  let count = 0;
  for (const key of Object.keys(raw)) {
    if (count >= MAX_EVIDENCE_KEYS) break;
    if (!PARAM_KEY_PATTERN.test(key) || FORBIDDEN_KEYS.has(key.toLowerCase()))
      continue;
    const value = raw[key];
    if (Array.isArray(value)) {
      const list: SkillParamScalar[] = [];
      for (const entry of value.slice(0, MAX_EVIDENCE_ARRAY)) {
        if (typeof entry === "string") list.push(truncateText(entry));
        else if (typeof entry === "boolean" || entry === null)
          list.push(entry);
        else if (typeof entry === "number" && Number.isFinite(entry))
          list.push(entry);
      }
      evidence[key] = list;
      count++;
      continue;
    }
    if (typeof value === "string") {
      evidence[key] = truncateText(value);
      count++;
    } else if (typeof value === "boolean" || value === null) {
      evidence[key] = value;
      count++;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      evidence[key] = value;
      count++;
    }
  }
  return count > 0 ? evidence : undefined;
}

function sanitizeEffect(raw: unknown): SkillEffect | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const kind = raw.kind;
  if (kind !== "inventory" && kind !== "world" && kind !== "state")
    return undefined;
  if (
    typeof raw.description !== "string" ||
    !raw.description.trim() ||
    raw.description.length > 300
  )
    return undefined;
  const effect: SkillEffect = {
    kind,
    description: boundedText(raw.description, 300),
  };
  if (kind === "inventory") {
    if (typeof raw.item !== "string" || !ITEM_PATTERN.test(raw.item))
      return undefined;
    if (
      typeof raw.delta !== "number" ||
      !Number.isInteger(raw.delta) ||
      raw.delta === 0
    )
      return undefined;
    effect.item = raw.item;
    effect.delta = raw.delta;
    return effect;
  }
  if (kind === "world") {
    if (typeof raw.block === "string" && ITEM_PATTERN.test(raw.block))
      effect.block = raw.block;
    if (typeof raw.station === "string" && ITEM_PATTERN.test(raw.station))
      effect.station = raw.station;
    if (effect.block === undefined && effect.station === undefined)
      return undefined;
    return effect;
  }
  return effect;
}

function appendUnique(target: string[] | undefined, incoming: unknown): string[] | undefined {
  if (!Array.isArray(incoming)) return target;
  let result = target;
  for (const entry of incoming) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > 64)
      continue;
    if (!result) result = [];
    if (!result.includes(entry)) result.push(entry);
  }
  return result;
}

function applyDeltas(
  raw: unknown,
  state: SkillState,
  effects: SkillEffect[],
): void {
  if (!isPlainRecord(raw)) return;
  if (isPlainRecord(raw.inventory)) {
    const inventory = state.inventory ?? (state.inventory = {});
    for (const [item, rawDelta] of Object.entries(raw.inventory)) {
      if (
        !ITEM_PATTERN.test(item) ||
        typeof rawDelta !== "number" ||
        !Number.isFinite(rawDelta)
      )
        continue;
      const delta = Math.trunc(rawDelta);
      if (delta === 0) continue;
      const next = Math.max(0, (inventory[item] ?? 0) + delta);
      inventory[item] = next;
    }
  }
  if (
    typeof raw.health === "number" &&
    Number.isFinite(raw.health) &&
    state.health !== undefined
  ) {
    state.health = Math.max(0, Math.min(20, state.health + raw.health));
  }
  if (
    typeof raw.food === "number" &&
    Number.isFinite(raw.food) &&
    state.food !== undefined
  ) {
    state.food = Math.max(0, Math.min(20, state.food + raw.food));
  }
  const stations = appendUnique(state.stations, raw.stations);
  if (stations) state.stations = stations;
  const zones = appendUnique(state.zones, raw.zones);
  if (zones) state.zones = zones;
  const tools = appendUnique(state.tools, raw.tools);
  if (tools) state.tools = tools;
  if (Array.isArray(raw.effects)) {
    for (const entry of raw.effects.slice(0, 12)) {
      const effect = sanitizeEffect(entry);
      if (effect) effects.push(effect);
    }
  }
}

function normalizeHandlerResult(
  raw: unknown,
  step: SkillStep,
  stepIndex: number,
): NormalizedResult {
  if (raw === undefined) return { ok: true };
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      error: new SkillExecutionError(
        "invalid_handler_result",
        `Capability "${step.capability}" handler must return a plain result object`,
        { stepIndex, capability: step.capability },
      ),
    };
  }
  const record = raw as Record<string, unknown>;
  if (record.ok !== undefined && typeof record.ok !== "boolean") {
    return {
      ok: false,
      error: new SkillExecutionError(
        "invalid_handler_result",
        `Capability "${step.capability}" result.ok must be boolean`,
        { stepIndex, capability: step.capability },
      ),
    };
  }
  if (record.error !== undefined && typeof record.error !== "string") {
    return {
      ok: false,
      error: new SkillExecutionError(
        "invalid_handler_result",
        `Capability "${step.capability}" result.error must be a string`,
        { stepIndex, capability: step.capability },
      ),
    };
  }
  if (record.ok === false || record.error !== undefined) {
    const message =
      typeof record.error === "string" && record.error.trim()
        ? record.error
        : `Capability "${step.capability}" reported failure`;
    return {
      ok: false,
      error: new SkillExecutionError("step_failed", message, {
        stepIndex,
        capability: step.capability,
      }),
    };
  }
  let receipt: string | undefined;
  if (record.receipt !== undefined) {
    if (
      typeof record.receipt !== "string" ||
      !RECEIPT_PATTERN.test(record.receipt)
    ) {
      return {
        ok: false,
        error: new SkillExecutionError(
          "invalid_receipt",
          `Capability "${step.capability}" returned an invalid receipt; receipts must be recognized identifiers, not embedded objects`,
          { stepIndex, capability: step.capability },
        ),
      };
    }
    receipt = record.receipt;
    if (step.receipt !== undefined && receipt !== step.receipt) {
      return {
        ok: false,
        error: new SkillExecutionError(
          "invalid_receipt",
          `Capability "${step.capability}" returned receipt "${receipt}" but step expects "${step.receipt}"`,
          {
            stepIndex,
            capability: step.capability,
            details: { expected: step.receipt, actual: receipt },
          },
        ),
      };
    }
  }
  if (record.evidence !== undefined && !isPlainRecord(record.evidence)) {
    return {
      ok: false,
      error: new SkillExecutionError(
        "invalid_handler_result",
        `Capability "${step.capability}" result.evidence must be a plain object`,
        { stepIndex, capability: step.capability },
      ),
    };
  }
  if (record.deltas !== undefined && !isPlainRecord(record.deltas)) {
    return {
      ok: false,
      error: new SkillExecutionError(
        "invalid_handler_result",
        `Capability "${step.capability}" result.deltas must be a plain object`,
        { stepIndex, capability: step.capability },
      ),
    };
  }
  const evidence = sanitizeEvidence(record.evidence);
  const result: NormalizedResult = { ok: true };
  if (receipt !== undefined) result.receipt = receipt;
  if (evidence !== undefined) result.evidence = evidence;
  if (record.deltas !== undefined) result.delta = record.deltas;
  return result;
}

function getHandler(
  handlers: SkillHandlerMap | null | undefined,
  capability: string,
): SkillCapabilityHandler | undefined {
  if (!handlers) return undefined;
  if (handlers instanceof Map) {
    const handler = handlers.get(capability);
    return typeof handler === "function" ? handler : undefined;
  }
  if (typeof handlers !== "object") return undefined;
  if (!Object.prototype.hasOwnProperty.call(handlers, capability))
    return undefined;
  const handler = (handlers as Record<string, unknown>)[capability];
  return typeof handler === "function"
    ? (handler as SkillCapabilityHandler)
    : undefined;
}

function registryHasCapability(registry: SkillRegistry, capability: string): boolean {
  try {
    if (typeof registry.hasCapability === "function")
      return registry.hasCapability(capability) === true;
    if (typeof registry.capabilities === "function") {
      const capabilities = registry.capabilities();
      return (
        isPlainRecord(capabilities) &&
        Object.prototype.hasOwnProperty.call(capabilities, capability)
      );
    }
    return false;
  } catch {
    return false;
  }
}

function abortError(reason: unknown, fallback = "Skill execution was cancelled"): SkillExecutionError {
  if (reason instanceof SkillExecutionError) return reason;
  if (reason === undefined || reason === null) {
    return new SkillExecutionError("cancelled", fallback);
  }
  const message = errorText(reason);
  return new SkillExecutionError(
    "cancelled",
    message && message !== "undefined" ? `${fallback}: ${message}` : fallback,
  );
}

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortError(signal.reason));
    };
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
    if (signal.aborted) queueMicrotask(onAbort);
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function runWithCleanupTimeout(
  hook: () => void | Promise<void>,
  timeoutMs: number,
): Promise<void> {
  const result = hook();
  if (
    !result ||
    typeof (result as PromiseLike<unknown>).then !== "function"
  )
    return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve(result),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new SkillExecutionError(
                "timeout",
                `Cleanup hook timed out after ${timeoutMs}ms`,
              ),
            ),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isValidDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isSignalLike(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AbortSignal).aborted === "boolean" &&
    typeof (value as AbortSignal).addEventListener === "function" &&
    typeof (value as AbortSignal).removeEventListener === "function"
  );
}

function isLeaseLike(value: unknown): value is SkillControlLease {
  return (
    typeof value === "object" &&
    value !== null &&
    isSignalLike((value as SkillControlLease).signal) &&
    typeof (value as SkillControlLease).check === "function" &&
    typeof (value as SkillControlLease).release === "function"
  );
}

function optionIssue(options: SkillExecutorOptions): string | undefined {
  if (options.signal !== undefined && !isSignalLike(options.signal))
    return "options.signal must be an AbortSignal";
  if (options.timeoutMs !== undefined && !isValidDuration(options.timeoutMs))
    return "options.timeoutMs must be a finite non-negative number";
  if (
    options.stepTimeoutMs !== undefined &&
    !isValidDuration(options.stepTimeoutMs)
  )
    return "options.stepTimeoutMs must be a finite non-negative number";
  if (
    options.cleanupTimeoutMs !== undefined &&
    !isValidDuration(options.cleanupTimeoutMs)
  )
    return "options.cleanupTimeoutMs must be a finite non-negative number";
  if (options.lease !== undefined && !isLeaseLike(options.lease))
    return "options.lease must be a control lease";
  if (options.now !== undefined && typeof options.now !== "function")
    return "options.now must be a function";
  if (options.params !== undefined) {
    if (!isPlainRecord(options.params))
      return "options.params must be a plain parameter object";
    const entries = Object.entries(options.params);
    if (entries.length > 24)
      return "options.params exceeds 24 keys";
    for (const [key, value] of entries) {
      if (
        !PARAM_KEY_PATTERN.test(key) ||
        FORBIDDEN_KEYS.has(key.toLowerCase())
      )
        return `options.params contains invalid key "${key}"`;
      if (Array.isArray(value)) {
        if (value.length > MAX_EVIDENCE_ARRAY)
          return `options.params["${key}"] exceeds ${MAX_EVIDENCE_ARRAY} entries`;
        for (const item of value) {
          if (
            !(
              typeof item === "string" ||
              typeof item === "boolean" ||
              item === null ||
              (typeof item === "number" && Number.isFinite(item))
            )
          )
            return `options.params["${key}"] must contain scalar values`;
        }
      } else if (
        !(
          typeof value === "string" ||
          typeof value === "boolean" ||
          value === null ||
          (typeof value === "number" && Number.isFinite(value))
        )
      )
        return `options.params["${key}"] must be a scalar or scalar array`;
    }
  }
  if (options.onClose !== undefined && typeof options.onClose !== "function")
    return "options.onClose must be a function";
  return undefined;
}

function errorInfo(
  error: SkillExecutionError,
): SkillExecutionErrorInfo {
  const info: SkillExecutionErrorInfo = {
    code: error.code,
    message: boundedText(error.message),
  };
  if (error.stepIndex !== undefined) info.stepIndex = error.stepIndex;
  if (error.capability !== undefined) info.capability = error.capability;
  if (error.details !== undefined) {
    const details: Record<string, string | number | boolean | null> = {};
    for (const [key, value] of Object.entries(error.details)) {
      if (
        typeof value === "string" ||
        typeof value === "boolean" ||
        value === null
      )
        details[key] = typeof value === "string" ? boundedText(value, 200) : value;
      else if (typeof value === "number" && Number.isFinite(value))
        details[key] = value;
    }
    if (Object.keys(details).length > 0) info.details = details;
  }
  return info;
}

function cloneStepReceipts(receipts: readonly SkillStepReceipt[]): SkillStepReceipt[] {
  const clone: SkillStepReceipt[] = [];
  for (const receipt of receipts) {
    const entry: SkillStepReceipt = {
      capability: receipt.capability,
      ok: receipt.ok,
    };
    if (receipt.verified !== undefined) entry.verified = receipt.verified;
    if (receipt.evidence !== undefined) {
      const evidence = sanitizeEvidence(receipt.evidence);
      if (evidence !== undefined) entry.evidence = evidence;
    }
    if (receipt.error !== undefined) entry.error = boundedText(receipt.error);
    if (receipt.at !== undefined) entry.at = receipt.at;
    clone.push(entry);
  }
  return clone;
}

/**
 * Executes a validated registered skill through explicitly injected typed
 * capability handlers. All prechecks run before the first handler invocation;
 * steps run in order and stop at the first failure. Success is only returned
 * after `verifySkillReceipt` accepts the generated receipt.
 */
export async function executeSkill(
  registry: SkillRegistry,
  skillId: string,
  context: SkillExecutionContext | SkillState,
  handlers: SkillHandlerMap,
  options: SkillExecutorOptions = {},
): Promise<SkillExecutionOutcome> {
  const opts = (
    options && typeof options === "object" ? options : {}
  ) as SkillExecutorOptions;
  const clock = createClock(opts.now);
  const startedAt = clock();
  const requestedSkillId =
    typeof skillId === "string" && skillId ? skillId : String(skillId);
  const lease =
    opts.lease ??
    createSkillControlLease(
      typeof opts.leaseId === "string" && opts.leaseId.trim()
        ? opts.leaseId
        : `skill-lease-${++leaseSequence}`,
    );
  const controller = new AbortController();
  const cleanups: Array<() => void | Promise<void>> = [];
  const cleanupErrors: string[] = [];
  const appliedEffects: SkillEffect[] = [];
  const steps: SkillStepReceipt[] = [];
  const workingState = normalizeContext(context);
  const initialState = cloneState(workingState);
  let definition: SkillDefinition | undefined;
  let failure: SkillExecutionError | undefined;
  let totalTimer: ReturnType<typeof setTimeout> | undefined;
  const removeAbortListeners: Array<() => void> = [];

  const abortExecution = (error: SkillExecutionError) => {
    if (!controller.signal.aborted) controller.abort(error);
  };

  const optionError = optionIssue(opts);
  if (optionError !== undefined) {
    failure = new SkillExecutionError("invalid_options", optionError);
  } else {
    if (opts.signal) {
      const externalSignal = opts.signal;
      const onAbort = () =>
        abortExecution(
          abortError(externalSignal.reason, "Skill execution was cancelled"),
        );
      if (externalSignal.aborted) onAbort();
      else {
        externalSignal.addEventListener("abort", onAbort, { once: true });
        removeAbortListeners.push(() =>
          externalSignal.removeEventListener("abort", onAbort),
        );
      }
    }

    const leaseAbort = () => {
      const reason = lease.endReason ?? errorText(lease.signal.reason);
      const code: SkillExecutionErrorCode =
        reason === "timeout" ? "timeout" : "lease_released";
      abortExecution(
        new SkillExecutionError(
          code,
          reason === "timeout"
            ? `Skill control lease ended by timeout`
            : `Skill control lease ended: ${reason || "released"}`,
        ),
      );
    };
    if (lease.ended || lease.signal.aborted) leaseAbort();
    else {
      lease.signal.addEventListener("abort", leaseAbort, { once: true });
      removeAbortListeners.push(() =>
        lease.signal.removeEventListener("abort", leaseAbort),
      );
    }

    if (opts.timeoutMs !== undefined) {
      const timeoutError = new SkillExecutionError(
        "timeout",
        `Skill execution timed out after ${opts.timeoutMs}ms`,
      );
      if (opts.timeoutMs === 0) abortExecution(timeoutError);
      else {
        totalTimer = setTimeout(
          () => abortExecution(timeoutError),
          opts.timeoutMs,
        );
      }
    }
  }

  const checkLeaseCurrent = (): void => {
    if (lease.ended || lease.signal.aborted) {
      throw new SkillExecutionError(
        "lease_released",
        `Skill control lease${lease.id ? ` "${lease.id}"` : ""} is no longer held`,
      );
    }
    try {
      lease.check();
    } catch (error) {
      if (error instanceof SkillExecutionError) throw error;
      throw new SkillExecutionError(
        "lease_released",
        `Skill control lease${lease.id ? ` "${lease.id}"` : ""} is stale: ${errorText(error)}`,
      );
    }
  };

  const run = async (): Promise<void> => {
    if (controller.signal.aborted)
      throw abortError(controller.signal.reason);
    checkLeaseCurrent();

    try {
      definition = registry.describe(requestedSkillId);
    } catch (error) {
      if (
        error instanceof SkillLibraryError &&
        error.code === "missing_skill"
      ) {
        throw new SkillExecutionError("missing_skill", error.message);
      }
      throw new SkillExecutionError(
        "missing_skill",
        `Unknown skill "${requestedSkillId}": ${errorText(error)}`,
      );
    }
    if (!definition || typeof definition !== "object") {
      throw new SkillExecutionError(
        "invalid_skill",
        `Skill "${requestedSkillId}" could not be resolved`,
      );
    }
    if (definition.id !== requestedSkillId) {
      throw new SkillExecutionError(
        "invalid_skill",
        `Registry returned skill "${String(definition.id)}" for requested "${requestedSkillId}"`,
      );
    }
    if (
      typeof definition.version !== "number" ||
      !Number.isInteger(definition.version)
    ) {
      throw new SkillExecutionError(
        "invalid_skill",
        `Skill "${definition.id}" has an invalid version`,
      );
    }
    if (
      !(SUPPORTED_SKILL_VERSIONS as readonly number[]).includes(
        definition.version,
      )
    ) {
      throw new SkillExecutionError(
        "unsupported_version",
        `Skill "${definition.id}" version ${definition.version} is not supported`,
        { details: { version: definition.version } },
      );
    }
    if (
      !Array.isArray(definition.steps) ||
      definition.steps.length === 0 ||
      definition.steps.some(
        (step) =>
          !step ||
          typeof step.capability !== "string" ||
          !step.capability ||
          typeof step.verify !== "string" ||
          !step.verify.trim(),
      )
    ) {
      throw new SkillExecutionError(
        "invalid_skill",
        `Skill "${definition.id}" has invalid steps`,
      );
    }

    const requirementCheck = checkRequirements(
      definition.preconditions ?? [],
      workingState,
    );
    if (!requirementCheck.ok) {
      throw new SkillExecutionError(
        "precondition_failed",
        `Skill "${definition.id}" preconditions not met: ${requirementCheck.unmet.map((entry) => entry.reason).join("; ")}`,
        {
          details: {
            unmet: requirementCheck.unmet
              .map((entry) => entry.reason)
              .join("; "),
          },
        },
      );
    }

    const qualifiedHandlers: SkillCapabilityHandler[] = [];
    for (let index = 0; index < definition.steps.length; index++) {
      const step = definition.steps[index]!;
      if (!registryHasCapability(registry, step.capability)) {
        throw new SkillExecutionError(
          "missing_capability",
          `Skill "${definition.id}" step ${index} uses unregistered capability "${step.capability}"`,
          {
            stepIndex: index,
            capability: step.capability,
            details: { step: index, capability: step.capability },
          },
        );
      }
      const handler = getHandler(handlers, step.capability);
      if (typeof handler !== "function") {
        throw new SkillExecutionError(
          "missing_capability",
          `No handler registered for capability "${step.capability}"`,
          {
            stepIndex: index,
            capability: step.capability,
            details: { step: index, capability: step.capability },
          },
        );
      }
      qualifiedHandlers.push(handler);
    }

    for (let index = 0; index < definition.steps.length; index++) {
      if (controller.signal.aborted)
        throw abortError(controller.signal.reason);
      checkLeaseCurrent();
      const step = definition.steps[index]!;
      const handler = qualifiedHandlers[index]!;
      let stepController: AbortController | undefined;
      let stepTimer: ReturnType<typeof setTimeout> | undefined;
      let removeTotalListener: (() => void) | undefined;
      let handlerInvoked = false;
      let stepReceipt: SkillStepReceipt | undefined;

      try {
        stepController = new AbortController();
        if (controller.signal.aborted) {
          stepController.abort(controller.signal.reason);
        } else {
          const onTotalAbort = () =>
            stepController!.abort(controller.signal.reason);
          controller.signal.addEventListener("abort", onTotalAbort, {
            once: true,
          });
          removeTotalListener = () =>
            controller.signal.removeEventListener("abort", onTotalAbort);
        }
        if (opts.stepTimeoutMs !== undefined) {
          const stepTimeout = new SkillExecutionError(
            "timeout",
            `Step ${index} (${step.capability}) timed out after ${opts.stepTimeoutMs}ms`,
            { stepIndex: index, capability: step.capability },
          );
          if (opts.stepTimeoutMs === 0)
            stepController.abort(stepTimeout);
          else {
            const activeStepController = stepController;
            stepTimer = setTimeout(
              () => activeStepController.abort(stepTimeout),
              opts.stepTimeoutMs,
            );
          }
        }
        if (stepController.signal.aborted)
          throw abortError(stepController.signal.reason);

        const stepSignal = stepController.signal;
        const stepParams = cloneParams(step.params);
        if (opts.params) {
          for (const [key, value] of Object.entries(cloneParams(opts.params)))
            stepParams[key] = value;
        }
        const stepSnapshot = cloneState(workingState);
        const ctx: SkillStepContext = {
          skillId: definition.id,
          version: definition.version,
          stepIndex: index,
          step: cloneStepObject(step),
          params: cloneSkillParams(stepParams),
          state: stepSnapshot,
          snapshot: cloneState(stepSnapshot),
          initialState: cloneState(initialState),
          signal: stepSignal,
          lease,
          now: clock,
          check(condition?: boolean, message?: string): void {
            if (stepSignal.aborted)
              throw abortError(stepSignal.reason);
            try {
              if (lease.ended || lease.signal.aborted) {
                throw new SkillExecutionError(
                  "lease_released",
                  `Skill control lease${lease.id ? ` "${lease.id}"` : ""} is no longer held`,
                );
              }
              lease.check();
            } catch (error) {
              if (error instanceof SkillExecutionError) throw error;
              throw new SkillExecutionError(
                "lease_released",
                `Skill control lease${lease.id ? ` "${lease.id}"` : ""} is stale: ${errorText(error)}`,
              );
            }
            if (condition === false) {
              throw new SkillExecutionError(
                "step_failed",
                message && message.trim()
                  ? message
                  : `Check failed for capability "${step.capability}"`,
                { stepIndex: index, capability: step.capability },
              );
            }
          },
          onCleanup(hook: () => void | Promise<void>): void {
            if (typeof hook !== "function") {
              throw new SkillExecutionError(
                "invalid_handler_result",
                "onCleanup requires a function",
                { stepIndex: index, capability: step.capability },
              );
            }
            cleanups.push(hook);
          },
        };

        handlerInvoked = true;
        let rawResult: unknown;
        let handlerPromise: Promise<unknown>;
        try {
          handlerPromise = Promise.resolve(handler(stepParams, ctx));
        } catch (error) {
          if (stepSignal.aborted)
            throw abortError(stepSignal.reason);
          if (error instanceof SkillExecutionError) throw error;
          throw new SkillExecutionError(
            "handler_exception",
            `Capability "${step.capability}" handler failed: ${errorText(error)}`,
            { stepIndex: index, capability: step.capability },
          );
        }
        try {
          rawResult = await raceWithSignal(handlerPromise, stepSignal);
        } catch (error) {
          if (stepSignal.aborted)
            throw abortError(stepSignal.reason);
          if (error instanceof SkillExecutionError) throw error;
          throw new SkillExecutionError(
            "handler_exception",
            `Capability "${step.capability}" handler failed: ${errorText(error)}`,
            { stepIndex: index, capability: step.capability },
          );
        }
        if (stepSignal.aborted) throw abortError(stepSignal.reason);

        const normalized = normalizeHandlerResult(rawResult, step, index);
        if (!normalized.ok) throw normalized.error;

        applyDeltas(normalized.delta, workingState, appliedEffects);
        const success: SkillStepReceipt = {
          capability: step.capability,
          ok: true,
        };
        const verified = normalized.receipt ?? step.receipt;
        if (verified !== undefined) success.verified = verified;
        if (normalized.evidence !== undefined)
          success.evidence = normalized.evidence;
        success.at = clock();
        stepReceipt = success;
      } catch (error) {
        let execError: SkillExecutionError;
        if (error instanceof SkillExecutionError) {
          execError = error;
        } else if (stepController?.signal.aborted) {
          execError = abortError(stepController.signal.reason);
        } else {
          execError = new SkillExecutionError(
            "handler_exception",
            `Capability "${step.capability}" handler failed: ${errorText(error)}`,
            { stepIndex: index, capability: step.capability },
          );
        }
        if (handlerInvoked && stepReceipt === undefined) {
          steps.push({
            capability: step.capability,
            ok: false,
            error: boundedText(execError.message),
            at: clock(),
          });
        }
        throw execError;
      } finally {
        if (stepTimer !== undefined) clearTimeout(stepTimer);
        removeTotalListener?.();
      }
      if (stepReceipt !== undefined) steps.push(stepReceipt);
    }

    if (controller.signal.aborted)
      throw abortError(controller.signal.reason);
  };

  if (failure === undefined) {
    try {
      await run();
    } catch (error) {
      if (error instanceof SkillExecutionError) {
        failure = error;
      } else if (controller.signal.aborted) {
        failure = abortError(controller.signal.reason);
      } else {
        failure = new SkillExecutionError(
          "internal_error",
          `Skill execution failed unexpectedly: ${errorText(error)}`,
        );
      }
    }
  }

  const finishedAt = clock();
  const resolvedSkillId =
    definition && typeof definition.id === "string"
      ? definition.id
      : requestedSkillId;
  const resolvedVersion =
    definition && typeof definition.version === "number"
      ? definition.version
      : 0;
  const receipt: SkillReceipt = {
    skillId: resolvedSkillId,
    version: resolvedVersion,
    ok: failure === undefined,
    steps: cloneStepReceipts(steps),
    startedAt,
    finishedAt,
  };
  if (failure !== undefined) {
    receipt.note = boundedText(`${failure.code}: ${failure.message}`);
  } else if (definition) {
    const check = verifySkillReceipt(definition, receipt);
    if (!check.ok) {
      const message = boundedText(
        `Skill receipt verification failed: ${check.issues.join("; ")}`,
      );
      failure = new SkillExecutionError("invalid_receipt", message, {
        details: { issues: check.issues.join("; ") },
      });
      receipt.ok = false;
      receipt.note = message;
    }
  }

  const durationRaw = clock() - startedAt;
  const durationMs =
    typeof durationRaw === "number" && Number.isFinite(durationRaw)
      ? Math.max(0, Math.round(durationRaw * 1000) / 1000)
      : 0;
  const outcome: SkillExecutionOutcome = {
    ok: failure === undefined,
    skillId: resolvedSkillId,
    version: resolvedVersion,
    steps: cloneStepReceipts(steps),
    receipt,
    durationMs,
    state: cloneState(workingState),
  };
  if (failure !== undefined) {
    outcome.error = errorInfo(failure);
    if (failure.code === "cancelled" || failure.code === "lease_released")
      outcome.cancelled = true;
    if (failure.code === "timeout") outcome.timedOut = true;
  }
  if (appliedEffects.length > 0)
    outcome.effects = appliedEffects.map((effect) => ({ ...effect }));
  if (typeof lease.id === "string" && lease.id)
    outcome.leaseId = lease.id;

  if (totalTimer !== undefined) clearTimeout(totalTimer);
  for (const remove of removeAbortListeners) remove();

  const cleanupTimeoutMs = opts.cleanupTimeoutMs ?? 1000;
  if (opts.onClose) {
    try {
      await runWithCleanupTimeout(
        () => opts.onClose!(outcome),
        cleanupTimeoutMs,
      );
    } catch (error) {
      cleanupErrors.push(
        boundedText(`onClose cleanup failed: ${errorText(error)}`),
      );
    }
  }
  for (const hook of [...cleanups].reverse()) {
    try {
      await runWithCleanupTimeout(hook, cleanupTimeoutMs);
    } catch (error) {
      cleanupErrors.push(boundedText(`cleanup hook failed: ${errorText(error)}`));
    }
  }
  if (cleanupErrors.length > 0) outcome.cleanupErrors = cleanupErrors;
  try {
    lease.release();
  } catch (error) {
    const message = boundedText(`lease release failed: ${errorText(error)}`);
    if (outcome.cleanupErrors) outcome.cleanupErrors.push(message);
    else outcome.cleanupErrors = [message];
  }
  return outcome;
}

function cloneStepObject(step: SkillStep): SkillStep {
  const clone: SkillStep = {
    capability: step.capability,
    verify: step.verify,
  };
  if (step.params !== undefined) clone.params = cloneParams(step.params);
  if (step.receipt !== undefined) clone.receipt = step.receipt;
  if (step.optional === true) clone.optional = true;
  return clone;
}

/**
 * Small stateful facade for callers that want to bind a handler map once and
 * execute multiple skills with shared defaults.
 */
export class SkillExecutor {
  #handlers: SkillHandlerMap;
  #options: SkillExecutorOptions;

  constructor(
    handlers: SkillHandlerMap,
    options: SkillExecutorOptions = {},
  ) {
    this.#handlers = handlers;
    this.#options = options;
  }

  execute(
    registry: SkillRegistry,
    skillId: string,
    context: SkillExecutionContext | SkillState,
    options: SkillExecutorOptions = {},
  ): Promise<SkillExecutionOutcome> {
    return executeSkill(registry, skillId, context, this.#handlers, {
      ...this.#options,
      ...options,
    });
  }

  handlers(): SkillHandlerMap {
    return this.#handlers;
  }
}

