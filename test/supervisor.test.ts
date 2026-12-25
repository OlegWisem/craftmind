import { test } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import {
  ControlAbortedError,
  ControlClosedError,
  ControlConflictError,
  ControlStaleError,
  ControlSupervisor,
  createControlSupervisor,
} from "../src/supervisor.ts";

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

test("exclusive control leases conflict per resource and allow shared observers", () => {
  const supervisor = new ControlSupervisor();
  const move = supervisor.acquire({ owner: "runner", category: "move" });
  assert.equal(supervisor.holder("bot"), move);
  assert.equal(supervisor.holder("model"), undefined);

  assert.throws(
    () => supervisor.acquire({ owner: "guard", category: "dig" }),
    (error: unknown) => {
      assert.ok(error instanceof ControlConflictError);
      assert.equal(error.code, "conflict");
      assert.equal(error.holder, "runner");
      assert.deepEqual(error.resources, ["bot"]);
      return true;
    },
  );
  assert.equal(supervisor.tryAcquire({ owner: "guard", category: "attack" }), undefined);
  assert.equal(supervisor.leases.length, 1);
  assert.equal(supervisor.holder("bot"), move);

  // Non-conflicting categories own separate resources.
  const model = supervisor.acquire({ owner: "advisor", category: "model" });
  const chat = supervisor.acquire({ owner: "courtesy", category: "chat" });
  assert.equal(supervisor.holder("model"), model);
  assert.equal(supervisor.holder("chat"), chat);
  assert.equal(supervisor.holder("bot"), move);

  // Read-only observers claim no resources and never block another owner.
  const observer = supervisor.acquire({
    owner: "viewer",
    category: "model",
    exclusive: false,
  });
  assert.deepEqual(observer.resources, []);
  assert.equal(supervisor.holder("model"), model);
  assert.equal(supervisor.isCurrent(observer), true);

  move.release();
  assert.equal(move.ended, true);
  assert.equal(move.release(), false);
  assert.equal(supervisor.holder("bot"), undefined);
  const next = supervisor.acquire({ owner: "guard", category: "dig" });
  assert.equal(supervisor.holder("bot"), next);
  assert.equal(supervisor.snapshot().owner, "guard");
  assert.equal(supervisor.isCurrent(observer), true);

  // Explicit resource sets control exactly what conflicts.
  const custom = createControlSupervisor();
  const a = custom.acquire({ owner: "a", resources: ["alpha"] });
  custom.acquire({ owner: "b", resources: ["beta"] });
  assert.equal(custom.holder("alpha"), a);
  assert.throws(
    () => custom.acquire({ owner: "c", resources: ["alpha", "beta"] }),
    ControlConflictError,
  );
  assert.equal(custom.tryAcquire({ owner: "c", resources: ["alpha"] }), undefined);
  custom.close();
  supervisor.close();
});

test("preemption cancels the old lease synchronously and advances the epoch", () => {
  const supervisor = new ControlSupervisor();
  const calls: string[] = [];
  let signalAborted = false;
  const old = supervisor.acquire({
    owner: "walk",
    category: "move",
    priority: 1,
    cancel: (info) => calls.push(`cancel:${info.reason}:${info.epoch}`),
    onPreempt: (info) => calls.push(`preempt:${info.reason}`),
  });
  old.signal.addEventListener("abort", () => {
    signalAborted = true;
    calls.push("signal");
  });
  const epoch = supervisor.epoch;
  const owner = supervisor.acquire({
    owner: "guard",
    category: "attack",
    preempt: true,
  });

  // Callbacks and the abort signal run synchronously before acquire returns.
  assert.equal(signalAborted, true);
  assert.equal(old.signal.aborted, true);
  assert.equal(old.ended, true);
  assert.equal(old.endReason, "preempted");
  assert.equal(supervisor.epoch, epoch + 1);
  assert.equal(supervisor.holder("bot"), owner);
  assert.deepEqual(
    calls.filter((call) => call !== "signal"),
    ["cancel:preempted:0", "preempt:preempted"],
  );

  assert.throws(
    () => old.check(),
    (error: unknown) =>
      error instanceof ControlStaleError && error.reason === "preempted",
  );
  // A stale lease cannot release, reacquire or mutate the new owner.
  assert.equal(old.release(), false);
  assert.equal(supervisor.holder("bot"), owner);
  assert.throws(() => old.hold(), ControlStaleError);
  assert.throws(() => old.resume(), ControlStaleError);
  assert.throws(
    () => supervisor.acquire({ owner: "walk", category: "move", token: old }),
    ControlStaleError,
  );
  assert.throws(
    () => supervisor.acquire({ owner: "walk", category: "move", token: epoch }),
    ControlStaleError,
  );
  assert.equal(supervisor.holder("bot"), owner);
  supervisor.close();
});

test("a current token may authorize preemption, but a stale token cannot", () => {
  const supervisor = new ControlSupervisor();
  const first = supervisor.acquire({ owner: "walk", category: "move" });
  const token = supervisor.snapshot();
  const second = supervisor.acquire({
    owner: "guard",
    category: "attack",
    preempt: true,
    token,
  });
  assert.equal(first.ended, true);
  assert.equal(supervisor.holder("bot"), second);
  assert.equal(supervisor.epoch, token.epoch + 1);

  supervisor.halt();
  const staleToken = supervisor.snapshot();
  supervisor.halt();
  assert.throws(
    () =>
      supervisor.acquire({
        owner: "walk",
        category: "move",
        preempt: true,
        token: staleToken,
      }),
    ControlStaleError,
  );
  assert.equal(supervisor.holder("bot"), undefined);
  assert.equal(supervisor.epoch, staleToken.epoch + 1);
  supervisor.close();
});

test("timeout cancels an idle lease and release clears its timer", async () => {
  const supervisor = new ControlSupervisor();
  const calls: string[] = [];
  const timed = supervisor.acquire({
    owner: "dig",
    category: "dig",
    timeoutMs: 20,
    cancel: (info) => calls.push(info.reason),
    onPreempt: (info) => calls.push("preempt:" + info.reason),
  });
  await tick(60);
  assert.equal(timed.ended, true);
  assert.equal(timed.endReason, "timeout");
  assert.equal(timed.signal.aborted, true);
  assert.deepEqual(calls, ["timeout", "preempt:timeout"]);
  assert.equal(supervisor.holder("bot"), undefined);

  const released = supervisor.acquire({
    owner: "dig",
    category: "dig",
    timeoutMs: 20,
    cancel: () => calls.push("late"),
  });
  assert.equal(released.release(), true);
  assert.equal(released.endReason, "released");
  assert.equal(released.signal.aborted, true);
  await tick(50);
  assert.equal(calls.includes("late"), false);
  supervisor.close();
});

test("external AbortSignal cancels a lease and removes its listener", () => {
  const supervisor = createControlSupervisor();
  const controller = new AbortController();
  const calls: string[] = [];
  const lease = supervisor.acquire({
    owner: "model",
    category: "model",
    signal: controller.signal,
    cancel: (info) => calls.push(info.reason),
    onPreempt: (info) => calls.push("pre:" + info.reason),
  });
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  controller.abort("task stopped");
  assert.equal(lease.ended, true);
  assert.equal(lease.endReason, "aborted");
  assert.equal(lease.signal.aborted, true);
  assert.deepEqual(calls, ["aborted", "pre:aborted"]);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  assert.equal(supervisor.holder("model"), undefined);

  // A pre-aborted signal rejects without registering ownership.
  const dead = new AbortController();
  dead.abort();
  const epoch = supervisor.epoch;
  assert.throws(
    () => supervisor.acquire({ owner: "late", category: "model", signal: dead.signal }),
    ControlAbortedError,
  );
  assert.equal(supervisor.leases.length, 0);
  assert.equal(supervisor.epoch, epoch);

  // Voluntary release also unregisters the external abort listener.
  const live = new AbortController();
  const released = supervisor.acquire({
    owner: "chat",
    category: "chat",
    signal: live.signal,
  });
  assert.equal(getEventListeners(live.signal, "abort").length, 1);
  released.release();
  assert.equal(getEventListeners(live.signal, "abort").length, 0);
  live.abort();
  assert.equal(released.endReason, "released");
  supervisor.close();
});

test("halt, death and task replacement advance the epoch and reject stale advice", () => {
  const actions = [
    ["halt", "halted"],
    ["death", "death"],
    ["replaceTask", "task-replaced"],
  ] as const;
  for (const [method, reason] of actions) {
    const supervisor = new ControlSupervisor();
    const calls: string[] = [];
    const old = supervisor.acquire({
      owner: "walk",
      category: "move",
      cancel: (info) => calls.push(info.reason),
    });
    const advice = supervisor.snapshot();
    const epoch = supervisor.epoch;
    let applied = 0;
    assert.equal(supervisor.isCurrent(advice), true);
    assert.equal(supervisor.applyIfCurrent(advice, () => applied++), true);
    assert.equal(applied, 1);

    const run = supervisor as unknown as Record<string, () => boolean>;
    run[method]();
    assert.equal(supervisor.epoch, epoch + 1);
    assert.equal(old.ended, true);
    assert.equal(old.endReason, reason);
    assert.deepEqual(calls, [reason]);
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.isCurrent(advice), false);
    assert.equal(supervisor.isCurrent(old), false);
    assert.equal(supervisor.isCurrent(epoch), false);
    assert.throws(() => supervisor.assertCurrent(advice), ControlStaleError);
    assert.equal(supervisor.applyIfCurrent(advice, () => applied++), false);
    assert.equal(applied, 1);
    assert.throws(
      () => supervisor.acquire({ owner: "late", category: "move", token: advice }),
      ControlStaleError,
    );
    assert.equal(supervisor.holder("bot"), undefined);

    const current = supervisor.acquire({ owner: "walk", category: "move" });
    assert.equal(current.epoch, epoch + 1);
    assert.equal(supervisor.isCurrent(current), true);
    supervisor.close();
  }

  // Even without an active lease the epoch moves, invalidating old advice.
  const empty = new ControlSupervisor();
  const before = empty.snapshot();
  empty.halt();
  assert.equal(empty.epoch, 1);
  assert.equal(empty.isCurrent(before), false);
  empty.close();
});

test("hold pauses checkpoints, resume wakes them, and invalidation rejects held waiters", async () => {
  const supervisor = new ControlSupervisor();
  const lease = supervisor.acquire({ owner: "walk", category: "move" });
  await lease.checkpoint();
  lease.hold("chat");
  assert.equal(lease.held, true);
  assert.equal(supervisor.snapshot().held, true);

  let settled = false;
  const waiting = lease.checkpoint().then(() => {
    settled = true;
  });
  const second = lease.checkpoint();
  await tick(15);
  assert.equal(settled, false);
  lease.resume();
  await waiting;
  await second;
  assert.equal(settled, true);
  assert.equal(lease.held, false);
  assert.equal(supervisor.snapshot().held, false);

  // Holding never blocks preemption; pending checkpoints reject as stale.
  lease.hold("window");
  const pending = lease.checkpoint().then(
    () => "resolved",
    (error) => error,
  );
  const next = supervisor.acquire({
    owner: "guard",
    category: "attack",
    preempt: true,
  });
  const result = await pending;
  assert.ok(result instanceof ControlStaleError);
  assert.equal(result.reason, "preempted");
  assert.equal(lease.ended, true);
  assert.equal(lease.held, false);
  assert.equal(supervisor.holder("bot"), next);
  assert.throws(() => lease.resume(), ControlStaleError);
  assert.throws(() => lease.checkpoint(), ControlStaleError);
  supervisor.close();
});

test("close cancels leases, rejects checkpoints, clears listeners and is idempotent", async () => {
  const supervisor = new ControlSupervisor();
  const controller = new AbortController();
  const calls: string[] = [];
  const states: boolean[] = [];
  let notifications = 0;
  const unsubscribe = supervisor.subscribe((state) => {
    notifications++;
    states.push(state.closed);
  });
  const lease = supervisor.acquire({
    owner: "runner",
    category: "move",
    signal: controller.signal,
    timeoutMs: 20,
    cancel: (info) => calls.push(info.reason),
    onPreempt: (info) => calls.push("pre:" + info.reason),
  });
  lease.hold("window");
  const pending = lease.checkpoint().then(
    () => "resolved",
    (error) => error,
  );
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  const epoch = supervisor.epoch;

  supervisor.close();
  const result = await pending;
  assert.ok(result instanceof ControlStaleError);
  assert.equal(result.reason, "closed");
  assert.equal(supervisor.closed, true);
  assert.equal(supervisor.epoch, epoch + 1);
  assert.equal(lease.ended, true);
  assert.equal(lease.endReason, "closed");
  assert.equal(lease.signal.aborted, true);
  assert.deepEqual(calls, ["closed", "pre:closed"]);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  assert.equal(supervisor.leases.length, 0);
  assert.ok(states.includes(true));

  const before = notifications;
  assert.throws(
    () => supervisor.acquire({ owner: "late", category: "move" }),
    ControlClosedError,
  );
  assert.throws(() => lease.hold(), ControlStaleError);
  assert.equal(lease.release(), false);
  unsubscribe();
  supervisor.close();
  assert.equal(supervisor.closed, true);
  assert.equal(notifications, before);
  await tick(40);
  assert.deepEqual(calls, ["closed", "pre:closed"]);
  assert.equal(supervisor.isCurrent(supervisor.snapshot()), false);

  // Subscribing after close must not retain a listener.
  const late = supervisor.subscribe(() => assert.fail("late listener called"));
  late();
});
