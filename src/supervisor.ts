/** Single-owner control arbitration with epoch tokens and cancellable leases.
 *
 * CraftMind operations (walking, digging, attacking, windows, model calls and
 * chat) share one Minecraft client. A lease records which resources an owner
 * controls; conflicting exclusive owners are rejected unless the newcomer
 * explicitly preempts them. Forced ownership changes (preempt, halt, death,
 * task replacement, close) advance the epoch so in-flight operations and
 * stale advice can prove they still apply.
 *
 * There is no process-wide singleton: create one supervisor per bot (or per
 * test) and call close() to end every lease, timer and listener.
 */

export type ControlCategory =
  | "move"
  | "dig"
  | "attack"
  | "use"
  | "window"
  | "model"
  | "chat"
  | (string & {});

export type ControlEndReason =
  | "released"
  | "preempted"
  | "halted"
  | "death"
  | "task-replaced"
  | "timeout"
  | "aborted"
  | "closed";

export type ControlErrorCode = "conflict" | "stale" | "closed" | "aborted";

export type ControlToken =
  | number
  | { readonly epoch: number }
  | ControlLease;

export type ControlEndInfo = {
  readonly reason: ControlEndReason;
  readonly detail?: string;
  readonly owner: string;
  readonly category: string;
  /** Epoch in which the cancelled lease was acquired. */
  readonly epoch: number;
};

export type ControlLeaseOptions = {
  /** Stable component name, for example "runner", "guard" or "advisor". */
  owner: string;
  /** Operation category. Control categories share the "bot" resource;
   * other categories claim a resource named after themselves. */
  category?: ControlCategory;
  /** Explicit resources to claim, overriding the category default. */
  resources?: readonly string[];
  /** Set false for a shared, read-only observer that claims no resources. */
  exclusive?: boolean;
  /** Displace conflicting owners instead of failing with a conflict. */
  preempt?: boolean;
  priority?: number;
  label?: string;
  /** Automatically cancel the lease after this many milliseconds. */
  timeoutMs?: number;
  /** Cancel the lease when this signal aborts. */
  signal?: AbortSignal;
  /** Reject stale reacquisition if this token no longer names the epoch. */
  token?: ControlToken;
  /** Cleanup callback for forced cancellation (not voluntary release). */
  cancel?: (info: ControlEndInfo) => void;
  /** Notification callback for forced cancellation / preemption. */
  onPreempt?: (info: ControlEndInfo) => void;
};

export type ControlLeaseInfo = {
  readonly owner: string;
  readonly category: string;
  readonly resources: readonly string[];
  readonly exclusive: boolean;
  readonly priority: number;
  readonly label?: string;
  readonly epoch: number;
  readonly held: boolean;
};

export type ControlState = {
  readonly epoch: number;
  readonly closed: boolean;
  /** Current owner of the physical bot control resource, if any. */
  readonly owner?: string;
  readonly category?: string;
  readonly held: boolean;
  readonly leases: readonly ControlLeaseInfo[];
};

export type ControlLease = {
  readonly owner: string;
  readonly category: string;
  readonly resources: readonly string[];
  readonly exclusive: boolean;
  readonly priority: number;
  readonly label?: string;
  /** Epoch in which this lease was acquired. */
  readonly epoch: number;
  /** Internal AbortSignal; aborted when the lease ends for any reason. */
  readonly signal: AbortSignal;
  readonly held: boolean;
  readonly ended: boolean;
  readonly endReason?: ControlEndReason;
  /** Throws ControlStaleError if this lease no longer owns its resources. */
  check(): void;
  isCurrent(): boolean;
  /** Pause the lease at a safe checkpoint. Preemption still works while held. */
  hold(reason?: string): void;
  resume(): void;
  /** Resolves immediately unless held; while held waits for resume or rejects
   * with ControlStaleError if the lease is invalidated first. */
  checkpoint(): Promise<void>;
  /** Voluntarily end the lease. A stale lease cannot affect a newer owner. */
  release(): boolean;
};

export class ControlError extends Error {
  readonly code: ControlErrorCode;
  readonly reason?: ControlEndReason;
  readonly epoch?: number;
  constructor(
    code: ControlErrorCode,
    message: string,
    options: {
      reason?: ControlEndReason;
      epoch?: number;
      cause?: unknown;
    } = {},
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "ControlError";
    this.code = code;
    this.reason = options.reason;
    this.epoch = options.epoch;
  }
}

export class ControlConflictError extends ControlError {
  readonly holder: string;
  readonly resources: readonly string[];
  constructor(holder: string, resources: readonly string[], epoch: number) {
    super(
      "conflict",
      `control resources ${resources.join(", ")} are owned by ${holder}`,
      { epoch },
    );
    this.name = "ControlConflictError";
    this.holder = holder;
    this.resources = resources;
  }
}

export class ControlStaleError extends ControlError {
  readonly lease?: ControlLease;
  constructor(
    message: string,
    options: {
      reason?: ControlEndReason;
      epoch?: number;
      lease?: ControlLease;
      cause?: unknown;
    } = {},
  ) {
    super("stale", message, options);
    this.name = "ControlStaleError";
    this.lease = options.lease;
  }
}

export class ControlClosedError extends ControlError {
  constructor(message = "control supervisor is closed", epoch?: number) {
    super("closed", message, { reason: "closed", epoch });
    this.name = "ControlClosedError";
  }
}

export class ControlAbortedError extends ControlError {
  constructor(
    message = "control acquisition aborted",
    options: {
      reason?: ControlEndReason;
      epoch?: number;
      cause?: unknown;
    } = {},
  ) {
    super("aborted", message, options);
    this.name = "ControlAbortedError";
  }
}

const BOT_CATEGORIES = new Set([
  "move",
  "walk",
  "dig",
  "mine",
  "attack",
  "combat",
  "use",
  "interact",
  "window",
  "place",
  "break",
  "equip",
  "eat",
  "control",
]);

/** Resources claimed by a category when the caller does not name them. */
export function resourcesForCategory(category: ControlCategory): string[] {
  return [BOT_CATEGORIES.has(category) ? "bot" : category];
}

type CheckpointWaiter = {
  resolve: () => void;
  reject: (error: Error) => void;
};

type LeaseInternals = {
  supervisor: ControlSupervisor;
  controller: AbortController;
  resources: readonly string[];
  exclusive: boolean;
  active: boolean;
  endedReason?: ControlEndReason;
  held: boolean;
  holdReason?: string;
  waiters: Set<CheckpointWaiter>;
  timer?: ReturnType<typeof setTimeout>;
  externalSignal?: AbortSignal;
  abortListener?: () => void;
  cancel?: (info: ControlEndInfo) => void;
  onPreempt?: (info: ControlEndInfo) => void;
};

type SupervisorState = {
  epoch: number;
  closed: boolean;
  leases: Set<ControlLease>;
  owners: Map<string, ControlLease>;
  subscribers: Set<(state: ControlState) => void>;
};

const leaseStates = new WeakMap<ControlLease, LeaseInternals>();
const supervisorStates = new WeakMap<ControlSupervisor, SupervisorState>();

function supervisorState(supervisor: ControlSupervisor): SupervisorState {
  const state = supervisorStates.get(supervisor);
  if (!state) throw new TypeError("unknown control supervisor");
  return state;
}

function leaseState(lease: ControlLease): LeaseInternals {
  const state = leaseStates.get(lease);
  if (!state) throw new TypeError("control lease was not created by a supervisor");
  return state;
}

function safeCall(callback: () => void) {
  try {
    callback();
  } catch {
    // Cancellation cleanup must not prevent the remaining callbacks, timers
    // or listener cleanup from running.
  }
}

function staleError(
  lease: ControlLease,
  supervisor: ControlSupervisor,
  reason?: ControlEndReason,
  detail?: string,
) {
  return new ControlStaleError(
    `control lease ${lease.owner}/${lease.category} is stale` +
      (reason ? ` (${reason})` : "") +
      (detail ? `: ${detail}` : ""),
    { reason, epoch: supervisor.epoch, lease },
  );
}

function abortDetail(signal: AbortSignal) {
  const reason = signal.reason as unknown;
  if (reason instanceof Error) return reason.message;
  return reason === undefined ? undefined : String(reason);
}

function abortedError(
  signal: AbortSignal,
  owner: string,
  epoch: number,
): ControlAbortedError {
  const detail = abortDetail(signal);
  return new ControlAbortedError(
    `control acquisition for ${owner} aborted` +
      (detail ? `: ${detail}` : ""),
    { reason: "aborted", epoch, cause: signal.reason },
  );
}

function assertLeaseCurrent(lease: ControlLease) {
  const state = leaseState(lease);
  const supervisor = state.supervisor;
  if (state.active && !state.endedReason && !supervisor.closed && lease.epoch === supervisor.epoch)
    return;
  throw staleError(
    lease,
    supervisor,
    state.endedReason ?? (supervisor.closed ? "closed" : undefined),
  );
}

function addTokenWaiter(lease: ControlLease) {
  return new Promise<void>((resolve, reject) => {
    leaseState(lease).waiters.add({ resolve, reject });
  });
}

function holdLease(lease: ControlLease, reason = "hold") {
  assertLeaseCurrent(lease);
  const state = leaseState(lease);
  if (state.held) {
    state.holdReason = reason;
    return;
  }
  state.held = true;
  state.holdReason = reason;
  notify(state.supervisor);
}

function resumeLease(lease: ControlLease) {
  assertLeaseCurrent(lease);
  const state = leaseState(lease);
  if (!state.held) return;
  state.held = false;
  state.holdReason = undefined;
  const waiters = [...state.waiters];
  state.waiters.clear();
  for (const waiter of waiters) waiter.resolve();
  notify(state.supervisor);
}

function checkpointLease(lease: ControlLease): Promise<void> {
  assertLeaseCurrent(lease);
  const state = leaseState(lease);
  if (!state.held) return Promise.resolve();
  return addTokenWaiter(lease);
}

function releaseLease(lease: ControlLease): boolean {
  const state = leaseState(lease);
  if (
    !state.active ||
    state.endedReason ||
    state.supervisor.closed ||
    lease.epoch !== state.supervisor.epoch
  )
    return false;
  return endLease(state.supervisor, lease, "released");
}

class Lease implements ControlLease {
  readonly owner: string;
  readonly category: string;
  readonly resources: readonly string[];
  readonly exclusive: boolean;
  readonly priority: number;
  readonly label?: string;
  readonly epoch: number;

  constructor(
    options: {
      owner: string;
      category: string;
      resources: readonly string[];
      exclusive: boolean;
      priority: number;
      label?: string;
      epoch: number;
    },
    internals: LeaseInternals,
  ) {
    this.owner = options.owner;
    this.category = options.category;
    this.resources = options.resources;
    this.exclusive = options.exclusive;
    this.priority = options.priority;
    this.label = options.label;
    this.epoch = options.epoch;
    leaseStates.set(this, internals);
  }

  get signal(): AbortSignal {
    return leaseState(this).controller.signal;
  }

  get held(): boolean {
    return leaseState(this).held;
  }

  get ended(): boolean {
    return !leaseState(this).active;
  }

  get endReason(): ControlEndReason | undefined {
    return leaseState(this).endedReason;
  }

  check() {
    assertLeaseCurrent(this);
  }

  isCurrent() {
    try {
      assertLeaseCurrent(this);
      return true;
    } catch {
      return false;
    }
  }

  hold(reason?: string) {
    holdLease(this, reason);
  }

  resume() {
    resumeLease(this);
  }

  checkpoint() {
    return checkpointLease(this);
  }

  release() {
    return releaseLease(this);
  }
}

function leaseInfo(lease: ControlLease): ControlLeaseInfo {
  return {
    owner: lease.owner,
    category: lease.category,
    resources: lease.resources,
    exclusive: lease.exclusive,
    priority: lease.priority,
    label: lease.label,
    epoch: lease.epoch,
    held: lease.held,
  };
}

function snapshotSupervisor(supervisor: ControlSupervisor): ControlState {
  const state = supervisorState(supervisor);
  const holder = state.owners.get("bot");
  return {
    epoch: state.epoch,
    closed: state.closed,
    owner: holder?.owner,
    category: holder?.category,
    held: holder?.held ?? false,
    leases: [...state.leases].map(leaseInfo),
  };
}

function notify(supervisor: ControlSupervisor) {
  const state = supervisorState(supervisor);
  if (!state.subscribers.size) return;
  const snapshot = snapshotSupervisor(supervisor);
  for (const listener of [...state.subscribers]) {
    safeCall(() => listener(snapshot));
  }
}

function detachLease(supervisor: ControlSupervisor, lease: ControlLease) {
  const state = supervisorState(supervisor);
  if (!state.leases.delete(lease)) return false;
  const internals = leaseState(lease);
  for (const resource of internals.resources) {
    if (state.owners.get(resource) === lease) state.owners.delete(resource);
  }
  return true;
}

/** Mutates only the lease; the caller has already detached it from the
 * supervisor so reentrant callbacks observe the new ownership state. */
function finishLease(
  lease: ControlLease,
  reason: ControlEndReason,
  detail?: string,
) {
  const state = leaseState(lease);
  if (!state.active) return false;
  state.active = false;
  state.endedReason = reason;
  state.held = false;
  state.holdReason = undefined;
  if (state.timer !== undefined) {
    clearTimeout(state.timer);
    state.timer = undefined;
  }
  if (state.externalSignal && state.abortListener) {
    state.externalSignal.removeEventListener("abort", state.abortListener);
    state.externalSignal = undefined;
    state.abortListener = undefined;
  }
  const waiters = [...state.waiters];
  state.waiters.clear();
  const error = staleError(lease, state.supervisor, reason, detail);
  for (const waiter of waiters) waiter.reject(error);
  const cancel = state.cancel;
  const onPreempt = state.onPreempt;
  state.cancel = undefined;
  state.onPreempt = undefined;
  // The internal signal stops any async work tied to the lease even when the
  // owner released it voluntarily.
  state.controller.abort(error);
  if (reason !== "released") {
    const info: ControlEndInfo = {
      reason,
      detail,
      owner: lease.owner,
      category: lease.category,
      epoch: lease.epoch,
    };
    if (cancel) safeCall(() => cancel(info));
    if (onPreempt) safeCall(() => onPreempt(info));
  }
  return true;
}

function endLease(
  supervisor: ControlSupervisor,
  lease: ControlLease,
  reason: ControlEndReason,
  detail?: string,
) {
  if (!detachLease(supervisor, lease)) return false;
  finishLease(lease, reason, detail);
  notify(supervisor);
  return true;
}

function normalizeResources(
  options: ControlLeaseOptions,
  exclusive: boolean,
): readonly string[] {
  if (!exclusive) return Object.freeze([]);
  const raw =
    options.resources ??
    resourcesForCategory(options.category ?? "control");
  const resources = [
    ...new Set(
      raw
        .map((resource) => String(resource).trim())
        .filter((resource) => resource.length > 0),
    ),
  ];
  if (!resources.length)
    throw new TypeError("exclusive control lease requires a resource");
  return Object.freeze(resources);
}

function acquireLease(
  supervisor: ControlSupervisor,
  options: ControlLeaseOptions,
): ControlLease {
  const state = supervisorState(supervisor);
  if (state.closed)
    throw new ControlClosedError("control supervisor is closed", state.epoch);
  if (
    !options ||
    typeof options.owner !== "string" ||
    !options.owner.trim()
  )
    throw new TypeError("control lease requires an owner");
  if (
    options.timeoutMs !== undefined &&
    (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)
  )
    throw new RangeError("control timeoutMs must be a positive finite number");

  const owner = options.owner.trim();
  const category = String(options.category ?? "control");
  const exclusive = options.exclusive !== false;
  const resources = normalizeResources(options, exclusive);

  if (options.token !== undefined && !tokenIsCurrent(supervisor, options.token))
    throw new ControlStaleError(
      `control token for ${owner}/${category} is stale`,
      { epoch: state.epoch },
    );
  if (options.signal?.aborted)
    throw abortedError(options.signal, owner, state.epoch);

  if (exclusive) {
    const conflictResources: string[] = [];
    const conflicting = new Set<ControlLease>();
    for (const resource of resources) {
      const holder = state.owners.get(resource);
      if (holder) {
        conflicting.add(holder);
        conflictResources.push(resource);
      }
    }
    if (conflicting.size) {
      if (!options.preempt) {
        const holder = conflicting.values().next().value!;
        throw new ControlConflictError(holder.owner, conflictResources, state.epoch);
      }
      // Forced preemption invalidates the whole epoch: every lease from the
      // old epoch (including read-only observers) is cancelled and cleaned up.
      const epochBefore = state.epoch;
      state.epoch++;
      const previous = [...state.leases];
      for (const lease of previous) detachLease(supervisor, lease);
      for (const lease of previous)
        finishLease(
          lease,
          "preempted",
          `preempted by ${owner}/${category}`,
        );
      notify(supervisor);
      // Callbacks may have closed the supervisor, moved the epoch, aborted
      // our signal, or acquired a conflicting lease of their own. The caller's
      // own token stays valid when preemption is the only epoch change.
      if (state.closed)
        throw new ControlClosedError("control supervisor is closed", state.epoch);
      if (options.signal?.aborted)
        throw abortedError(options.signal, owner, state.epoch);
      if (
        options.token !== undefined &&
        state.epoch !== epochBefore + 1
      )
        throw new ControlStaleError(
          `control token for ${owner}/${category} is stale`,
          { epoch: state.epoch },
        );
      for (const resource of resources) {
        const holder = state.owners.get(resource);
        if (holder)
          throw new ControlConflictError(holder.owner, [resource], state.epoch);
      }
    }
  }

  const controller = new AbortController();
  const internals: LeaseInternals = {
    supervisor,
    controller,
    resources,
    exclusive,
    active: true,
    held: false,
    waiters: new Set(),
    cancel: options.cancel,
    onPreempt: options.onPreempt,
  };
  const lease = new Lease(
    {
      owner,
      category,
      resources,
      exclusive,
      priority: options.priority ?? 0,
      label: options.label,
      epoch: state.epoch,
    },
    internals,
  );
  state.leases.add(lease);
  if (exclusive) {
    for (const resource of resources) state.owners.set(resource, lease);
  }

  if (options.signal) {
    const signal = options.signal;
    const abortListener = () => {
      endLease(supervisor, lease, "aborted", abortDetail(signal));
    };
    signal.addEventListener("abort", abortListener, { once: true });
    internals.externalSignal = signal;
    internals.abortListener = abortListener;
  }

  if (options.timeoutMs !== undefined) {
    const timer = setTimeout(() => {
      if (!internals.active) return;
      endLease(
        supervisor,
        lease,
        "timeout",
        `timed out after ${options.timeoutMs}ms`,
      );
    }, options.timeoutMs);
    (timer as { unref?: () => void }).unref?.();
    internals.timer = timer;
  }

  notify(supervisor);
  return lease;
}

function invalidateSupervisor(
  supervisor: ControlSupervisor,
  reason: "halted" | "death" | "task-replaced",
  detail?: string,
) {
  const state = supervisorState(supervisor);
  if (state.closed) return false;
  state.epoch++;
  const previous = [...state.leases];
  for (const lease of previous) detachLease(supervisor, lease);
  for (const lease of previous) finishLease(lease, reason, detail);
  notify(supervisor);
  return previous.length > 0;
}

function closeSupervisor(supervisor: ControlSupervisor) {
  const state = supervisorState(supervisor);
  if (state.closed) return;
  state.closed = true;
  state.epoch++;
  const previous = [...state.leases];
  for (const lease of previous) detachLease(supervisor, lease);
  for (const lease of previous)
    finishLease(lease, "closed", "control supervisor closed");
  notify(supervisor);
  state.subscribers.clear();
  state.owners.clear();
}

function tokenIsCurrent(
  supervisor: ControlSupervisor,
  token: ControlToken,
): boolean {
  const state = supervisorState(supervisor);
  if (state.closed) return false;
  if (typeof token === "number") return token === state.epoch;
  if (!token || typeof token !== "object") return false;
  const internals = leaseStates.get(token as ControlLease);
  if (internals) {
    return (
      internals.supervisor === supervisor &&
      internals.active &&
      !internals.endedReason &&
      (token as ControlLease).epoch === state.epoch
    );
  }
  const epoch = (token as { epoch?: unknown }).epoch;
  return typeof epoch === "number" && epoch === state.epoch;
}

export class ControlSupervisor {
  constructor(options: { initialEpoch?: number } = {}) {
    const initialEpoch = options.initialEpoch ?? 0;
    if (!Number.isFinite(initialEpoch) || initialEpoch < 0)
      throw new RangeError("initialEpoch must be a non-negative finite number");
    supervisorStates.set(this, {
      epoch: initialEpoch,
      closed: false,
      leases: new Set(),
      owners: new Map(),
      subscribers: new Set(),
    });
  }

  get epoch() {
    return supervisorState(this).epoch;
  }

  get closed() {
    return supervisorState(this).closed;
  }

  get leases(): readonly ControlLease[] {
    return [...supervisorState(this).leases];
  }

  /** Current exclusive owner of a resource (the physical bot by default). */
  holder(resource = "bot") {
    return supervisorState(this).owners.get(resource);
  }

  acquire(options: ControlLeaseOptions): ControlLease {
    return acquireLease(this, options);
  }

  tryAcquire(options: ControlLeaseOptions): ControlLease | undefined {
    try {
      return acquireLease(this, options);
    } catch (error) {
      if (error instanceof ControlConflictError) return undefined;
      throw error;
    }
  }

  halt(detail?: string) {
    return invalidateSupervisor(this, "halted", detail);
  }

  death(detail?: string) {
    return invalidateSupervisor(this, "death", detail);
  }

  replaceTask(detail?: string) {
    return invalidateSupervisor(this, "task-replaced", detail);
  }

  invalidate(
    reason: "halted" | "death" | "task-replaced" = "halted",
    detail?: string,
  ) {
    return invalidateSupervisor(this, reason, detail);
  }

  close() {
    closeSupervisor(this);
  }

  snapshot(): ControlState {
    return snapshotSupervisor(this);
  }

  isCurrent(token: ControlToken): boolean {
    return tokenIsCurrent(this, token);
  }

  assertCurrent(token: ControlToken) {
    if (this.isCurrent(token)) return;
    const lease =
      typeof token === "object" &&
      token !== null &&
      leaseStates.has(token as ControlLease)
        ? (token as ControlLease)
        : undefined;
    const reason = lease ? leaseState(lease).endedReason : undefined;
    throw new ControlStaleError("control token is stale", {
      epoch: this.epoch,
      reason,
      lease,
    });
  }

  /** Run a synchronous update only if the token still names this epoch. */
  applyIfCurrent(token: ControlToken, action: () => void): boolean {
    if (!this.isCurrent(token)) return false;
    action();
    return true;
  }

  /** Observe ownership/epoch changes. Returns an idempotent unsubscribe. */
  subscribe(listener: (state: ControlState) => void): () => void {
    const state = supervisorState(this);
    if (state.closed) return () => {};
    state.subscribers.add(listener);
    return () => {
      state.subscribers.delete(listener);
    };
  }
}

/** Create an isolated supervisor; callers own its lifetime and should close it. */
export function createControlSupervisor(options?: {
  initialEpoch?: number;
}): ControlSupervisor {
  return new ControlSupervisor(options);
}
