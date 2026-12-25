import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import {
  walkGoal,
  pathStartNode,
  passagePosition,
  farmSafeStep,
  steeringYaw,
  isHazardousBlock,
  groundStep,
} from "../src/walk.ts";
import {
  ControlStaleError,
  ControlSupervisor,
} from "../src/supervisor.ts";

function fixture(status: string) {
  const calls = { paths: 0, movements: 0, cleared: 0 };
  const b = {
    entity: { position: new Vec3(0.5, 12, 0.5), yaw: 0 },
    pathfinder: {
      getPathTo() {
        calls.paths++;
        return { status, path: [new Vec3(0.5, 12, -0.5)] };
      },
    },
    setControlState() {
      calls.movements++;
      throw Error("unexpected movement");
    },
    clearControlStates() {
      calls.cleared++;
    },
    blockAt: () => ({ name: "air" }),
  } as unknown as Bot;
  return { b, calls, goal: new pf.goals.GoalBlock(0, 12, -1) };
}

test("unreachable goal never follows the best-effort noPath prefix", async () => {
  const { b, calls, goal } = fixture("noPath");
  await assert.rejects(
    walkGoal(b, goal, () => {}),
    /path noPath/,
  );
  assert.deepEqual(calls, { paths: 1, movements: 0, cleared: 1 });
});

test("strict routes reject partial paths and unsafe steps before moving", async () => {
  for (const status of ["partial", "timeout", "success"]) {
    const { b, calls, goal } = fixture(status);
    await assert.rejects(
      walkGoal(b, goal, () => {}, {
        acceptPath: (steps) => steps.every((p) => p.z >= 0),
      }),
      status === "success" ? /path rejected/ : new RegExp("path " + status),
    );
    assert.deepEqual(calls, { paths: 1, movements: 0, cleared: 1 });
  }
});

test("an abort during movement does not trigger a retry", async () => {
  const { b, calls, goal } = fixture("success");
  let checks = 0;
  await assert.rejects(
    walkGoal(b, goal, () => {
      if (++checks === 2) throw Error("threat");
    }),
    /threat/,
  );
  assert.equal(checks, 2);
  assert.deepEqual(calls, { paths: 1, movements: 0, cleared: 1 });
});

import { walkPauses } from "../src/walk.ts";
test("conversation owns controls before walking resumes, emergency routes bypass it", async () => {
  for (const urgent of [false, true]) {
    const { b, calls, goal } = fixture("success");
    Object.assign(b, { controlState: { sneak: false } });
    b.entity.onGround = true;
    let paused = false;
    walkPauses.set(b, () => async () => {
      assert.ok(calls.cleared);
      assert.equal(calls.movements, 0);
      paused = true;
    });
    await assert.rejects(
      walkGoal(
        b,
        goal,
        () => {
          if (paused) throw Error("cancelled after chat");
        },
        { urgent },
      ),
      urgent ? /unexpected movement/ : /cancelled after chat/,
    );
    assert.equal(paused, !urgent);
  }
});

test("strict route waits for complete search before validating any movement", async () => {
  const { b, goal, calls } = fixture("partial");
  let slices = 0;
  Object.assign(b.pathfinder, {
    *getPathFromTo() {
      for (const status of ["partial", "partial", "success"]) {
        slices++;
        yield { result: { status, path: [new Vec3(0, 12, -1)] } };
      }
    },
  });
  await assert.rejects(
    walkGoal(b, goal, () => {}, {
      acceptPath: () => {
        assert.equal(slices, 3);
        return false;
      },
    }),
    /path rejected/,
  );
  assert.equal(slices, 3);
  assert.equal(calls.movements, 0);
});
test("danger stops a partial search immediately", async () => {
  const { b, goal, calls } = fixture("partial");
  let started = false;
  Object.assign(b.pathfinder, {
    *getPathFromTo() {
      started = true;
      yield { result: { status: "partial", path: [] } };
      assert.fail("resumed despite threat");
    },
  });
  await assert.rejects(
    walkGoal(
      b,
      goal,
      () => {
        if (started) throw Error("threat");
      },
      { acceptPath: () => true },
    ),
    /threat/,
  );
  assert.equal(calls.movements, 0);
});

test("empty success on a partial-height block is accepted only while grounded at the goal", async () => {
  const { b, goal } = fixture("success");
  b.entity.position = new Vec3(0.5, 11.9375, 0.5);
  Object.assign(b.entity, { onGround: true });
  let block = { name: "farmland", type: 208, boundingBox: "block" };
  b.blockAt = () => block as never;
  Object.assign(b.pathfinder, {
    movements: { emptyBlocks: new Set<number>([0]) },
    getPathTo: () => ({ status: "success", path: [] }),
  });
  goal.x = 0;
  goal.y = 12;
  goal.z = 0;
  assert.deepEqual(pathStartNode(b).toArray(), [0, 12, 0]);
  await walkGoal(b, goal, () => {});
  (b.entity as unknown as { onGround: boolean }).onGround = false;
  await assert.rejects(walkGoal(b, goal, () => {}), /path success/);
  (b.entity as unknown as { onGround: boolean }).onGround = true;
  block = { name: "air", type: 0, boundingBox: "empty" };
  await assert.rejects(walkGoal(b, goal, () => {}), /path success/);
});

test("ordinary farm walks finish an empty first slice and never follow a timeout prefix", async () => {
  for (const final of ["success", "timeout"]) {
    const { b, calls, goal } = fixture("partial");
    let slices = 0;
    Object.assign(b.pathfinder, {
      *getPathFromTo() {
        slices++;
        yield { result: { status: "partial", path: [] } };
        slices++;
        yield { result: { status: final, path: [new Vec3(0.5, 12, -0.5)] } };
      },
    });
    await assert.rejects(walkGoal(b, goal, () => {}),
      final === "success" ? /unexpected movement/ : /path timeout/);
    assert.equal(slices, 2);
    assert.equal(calls.movements, final === "success" ? 1 : 0);
  }
});

test("ascending a ladder holds jump instead of rotating towards a wall", async () => {
  const { b } = fixture("success");
  b.entity.position = new Vec3(0.5, 12, 0.5);
  b.blockAt = (p) => ({
    name: p.x === 0 && p.z === 0 && p.y >= 12 ? "ladder" : "air",
    getProperties: () => ({ facing: "east" }),
  }) as never;
  Object.assign(b.pathfinder, {
    getPathTo: () => ({ status: "success", path: [new Vec3(0.3, 13, 0.5)] }),
  });
  let jumps = 0;
  b.look = async () => { assert.fail("rotated while climbing"); };
  b.setControlState = (key, enabled) => {
    if (key === "jump" && enabled) {
      jumps++;
      b.entity.position.y += 0.25;
    }
  };
  await walkGoal(b, new pf.goals.GoalBlock(0, 13, 0), () => {});
  assert.equal(jumps, 4);
});

test("farmland blocks jumps and falls but allows flat walking", () => {
  const blocks = new Map([
    [new Vec3(0, 9, 0).toString(), "farmland"],
    [new Vec3(1, 9, 0).toString(), "dirt"],
    [new Vec3(2, 10, 0).toString(), "farmland"],
    [new Vec3(2, 8, 0).toString(), "farmland"],
  ]);
  const b = {
    blockAt: (p: Vec3) => ({
      name: blocks.get(p.toString()) ?? "air",
      boundingBox: "block",
    }),
  } as unknown as Bot;
  // Flat walking between a plot and normal ground is harmless.
  assert.equal(farmSafeStep(b, { x: 0, y: 10, z: 0 }, { x: 1, y: 10, z: 0 }), true);
  assert.equal(farmSafeStep(b, { x: 1, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }), true);
  // Jumping onto a plot, jumping off it, and dropping onto it are rejected.
  assert.equal(farmSafeStep(b, { x: 1, y: 10, z: 0 }, { x: 2, y: 11, z: 0 }), false);
  assert.equal(farmSafeStep(b, { x: 0, y: 10, z: 0 }, { x: 1, y: 11, z: 0 }), false);
  assert.equal(farmSafeStep(b, { x: 1, y: 10, z: 0 }, { x: 2, y: 9, z: 0 }), false);
  // Stepping off a plot onto lower normal ground is safe.
  assert.equal(farmSafeStep(b, { x: 0, y: 10, z: 0 }, { x: 1, y: 9, z: 0 }), true);
});

test("a node directly below keeps the lookahead heading instead of spinning", () => {
  const p = { x: 0.5, z: 0.5 };
  assert.equal(steeringYaw(p, { x: 0.5, z: 0.5 }), undefined);
  assert.ok(
    Math.abs(
      steeringYaw(p, { x: 0.5, z: 0.5 }, { x: 1.5, z: 0.5 })! +
        Math.PI / 2,
    ) < 1e-9,
  );
  assert.ok(
    Math.abs(
      steeringYaw(p, { x: 0.5, z: -0.5 })! - Math.atan2(-0, 1),
    ) < 1e-9,
  );
});

test("descending waits for landing and does not turn in mid-air", async () => {
  const self = {
    position: new Vec3(0.5, 12, 0.5),
    yaw: -Math.PI / 2,
    onGround: true,
    isInWater: false,
  };
  let forward = false,
    sneak = false;
  const blocks = new Map([
    [new Vec3(0, 11, 0).toString(), "dirt"],
    [new Vec3(1, 10, 0).toString(), "dirt"],
  ]);
  const looks: number[] = [];
  const b = {
    entity: self,
    pathfinder: {
      getPathTo: () => ({
        status: "success",
        path: [new Vec3(1.5, 11, 0.5)],
      }),
    },
    blockAt: (p: Vec3) => {
      const name = blocks.get(p.floored().toString()) ?? "air";
      return {
        name,
        type: name === "air" ? 0 : 1,
        boundingBox: name === "air" ? "empty" : "block",
      };
    },
    clearControlStates() {
      forward = false;
      sneak = false;
    },
    setControlState(key: string, on: boolean) {
      if (key === "forward") forward = on;
      if (key === "sneak") sneak = on;
    },
    look(yaw: number) {
      looks.push(yaw);
      self.yaw = yaw;
      return Promise.resolve();
    },
  };
  const physics = setInterval(() => {
    const p = self.position;
    if (self.onGround) {
      if (!forward) return;
      const step = sneak ? 0.02 : 0.05;
      const nx = p.x + step;
      const support =
        (blocks.get(new Vec3(Math.floor(nx), Math.floor(p.y - 0.05), 0).toString()) ?? "air") !==
        "air";
      if (!sneak || support) p.x = nx;
      if (!support) self.onGround = false;
    } else {
      if (forward) p.x += 0.005;
      p.y = Math.max(11, p.y - 0.08);
      if (p.y <= 11.001) self.onGround = true;
    }
  }, 4);
  try {
    await walkGoal(
      b as unknown as Bot,
      new pf.goals.GoalBlock(1, 11, 0),
      () => {},
      { timeoutMs: 5000 },
    );
  } finally {
    clearInterval(physics);
  }
  assert.equal(self.onGround, true);
  assert.ok(Math.abs(self.position.y - 11) < 0.01);
  assert.deepEqual(looks, []);
});

test("replanning waits to land so a mid-air start cannot invent a climb", async () => {
  const self = {
    position: new Vec3(0.5, 13.16610926093821, 0.5),
    yaw: 0,
    onGround: false,
    velocity: new Vec3(0, -0.2, 0),
  };
  const starts: number[] = [];
  let cleared = 0;
  const b = {
    entity: self,
    setControlState() {
      throw Error("unexpected movement");
    },
    clearControlStates() {
      cleared++;
    },
    blockAt: () => ({ name: "air", boundingBox: "empty" }),
    pathfinder: {
      movements: {},
      *getPathFromTo(_m: unknown, start: Vec3) {
        starts.push(start.y);
        yield { result: { status: "success", path: [] } };
      },
    },
  } as unknown as Bot;
  const landing = setInterval(() => {
    if (self.onGround) return;
    self.position.y = Math.max(12, self.position.y - 0.0835);
    if (self.position.y <= 12.001) {
      self.position.y = 12;
      self.onGround = true;
      self.velocity.y = 0;
    }
  }, 5);
  try {
    await walkGoal(b, new pf.goals.GoalBlock(0, 12, 0), () => {}, {
      timeoutMs: 2000,
    });
  } finally {
    clearInterval(landing);
  }
  assert.deepEqual(starts, [12]);
  assert.ok(cleared >= 1);
});

test("a start moved during a sliced search is re-planned, not failed", async () => {
  const self = {
    position: new Vec3(0.5, 12, 0.5),
    onGround: true,
    velocity: new Vec3(0, 0, 0),
  };
  const starts: string[] = [];
  let calls = 0;
  let arrived = false;
  const b = {
    entity: self,
    clearControlStates() {},
    blockAt: () => ({ name: "air", boundingBox: "empty" }),
    pathfinder: {
      movements: {},
      *getPathFromTo(_m: unknown, start: Vec3) {
        starts.push(start.toString());
        if (++calls === 1) {
          // Water or a shove moves the bot after the first search slice.
          self.position = new Vec3(1.5, 12, 0.5);
          yield { result: { status: "partial", path: [] } };
          return;
        }
        arrived = true;
        yield { result: { status: "success", path: [] } };
      },
    },
  } as unknown as Bot;
  const goal = {
    isEnd: (p: Vec3) => arrived && p.x === 1 && p.y === 12 && p.z === 0,
  } as unknown as pf.goals.Goal;
  await walkGoal(b, goal, () => {}, { timeoutMs: 2000 });
  assert.equal(calls, 2);
  assert.deepEqual(starts, ["(0.5, 12, 0.5)", "(1.5, 12, 0.5)"]);
});

test("open passage nodes sit on the ground instead of on a vertical plate", () => {
  const { b } = fixture("success");
  let open = true;
  b.blockAt = (p) => ({
    name: p.y === 12 ? "oak_trapdoor" : "air",
    getProperties: () => ({ open }),
  }) as never;
  const node = { x: 1.5, y: 13, z: 0.7 } as pf.Move;
  assert.deepEqual(passagePosition(b, node), { x: 1.5, y: 12, z: 0.5 });
  open = false;
  assert.equal(passagePosition(b, node), node);
});

test("shared hazard predicate classifies damaging blocks and groundStep rejects them", () => {
  for (const name of [
    "water",
    "flowing_water",
    "lava",
    "bubble_column",
    "powder_snow",
    "magma_block",
    "cactus",
    "sweet_berry_bush",
    "fire",
    "soul_fire",
    "campfire",
    "soul_campfire",
  ])
    assert.equal(isHazardousBlock(name), true, name);
  for (const name of [
    "air",
    "cave_air",
    "grass_block",
    "dirt",
    "stone",
    "farmland",
    "oak_log",
    "short_grass",
    "firefly_bush",
  ])
    assert.equal(isHazardousBlock(name), false, name);
  assert.equal(isHazardousBlock({ name: "soul_campfire" }), true);
  assert.equal(isHazardousBlock(null), false);

  const hazards = new Map<string, string>();
  const b = {
    blockAt(p: Vec3) {
      const hazard = hazards.get(p.toString());
      if (hazard) return { name: hazard, boundingBox: "empty" };
      if (p.y <= 11) return { name: "grass_block", boundingBox: "block" };
      return { name: "air", boundingBox: "empty" };
    },
  } as unknown as Bot;
  const step = groundStep(b);
  const move = (x: number, y: number, z: number) =>
    ({
      x: x + 0.5,
      y,
      z: z + 0.5,
      toBreak: [],
      toPlace: [],
    }) as unknown as pf.Move;
  assert.equal(step(move(0, 12, 0), move(1, 12, 0)), true);

  let x = 4;
  for (const name of [
    "cactus",
    "sweet_berry_bush",
    "soul_fire",
    "soul_campfire",
    "bubble_column",
    "powder_snow",
    "magma_block",
    "fire",
    "campfire",
    "lava",
    "water",
  ]) {
    const target = move(x++, 12, 0);
    hazards.set(new Vec3(Math.floor(target.x), 11, 0).toString(), name);
    assert.equal(step(move(0, 12, 0), target), false, name);
  }
  const feet = move(x++, 12, 0);
  hazards.set(new Vec3(Math.floor(feet.x), 12, 0).toString(), "soul_campfire");
  assert.equal(step(move(0, 12, 0), feet), false, "feet hazard");
});

function walkingFixture() {
  const self = {
    position: new Vec3(0.5, 12, 0.5),
    yaw: 0,
    onGround: true,
    isInWater: false,
  };
  const state = { cleared: 0, forward: false };
  const b = Object.assign(new EventEmitter(), {
    entity: self,
    food: 20,
    pathfinder: {
      movements: {},
      getPathTo: () => ({
        status: "success",
        path: [new Vec3(0.5, 12, -5.5)],
      }),
    },
    blockAt: () => ({ name: "air", boundingBox: "empty" }),
    clearControlStates() {
      state.cleared++;
      state.forward = false;
    },
    setControlState(key: string, on: boolean) {
      if (key === "forward") state.forward = on;
    },
    look: async () => {},
  }) as unknown as Bot;
  return { b, state, goal: new pf.goals.GoalBlock(0, 12, -5) };
}

async function waitFor(condition: () => boolean, ms = 1000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("condition was not met in time");
}

test("a pre-aborted signal stops before pathfinding and clears controls", async () => {
  const { b, calls, goal } = fixture("success");
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    walkGoal(b, goal, () => {}, { signal: controller.signal }),
    /abort/i,
  );
  assert.equal(calls.paths, 0);
  assert.equal(calls.movements, 0);
  assert.equal(calls.cleared, 1);
});

test("AbortSignal stops an active walk promptly and clears movement controls", async () => {
  const { b, state, goal } = walkingFixture();
  const controller = new AbortController();
  const result = walkGoal(b, goal, () => {}, {
    urgent: true,
    timeoutMs: 5000,
    signal: controller.signal,
  }).then(
    () => "resolved",
    (error: unknown) => error,
  );
  await waitFor(() => state.forward);
  const abortedAt = Date.now();
  controller.abort();
  const error = await result;
  assert.match(String(error), /abort/i);
  assert.ok(Date.now() - abortedAt < 500, "walk did not stop promptly");
  assert.equal(state.forward, false);
  assert.ok(state.cleared >= 1);
  assert.equal(b.listenerCount("blockUpdate"), 0);
});

test("a held lease pauses walking and a stale lease stops it", async () => {
  const { b, state, goal } = walkingFixture();
  const supervisor = new ControlSupervisor();
  const lease = supervisor.acquire({ owner: "runner", category: "move" });
  let hookCalls = 0;
  try {
    const result = walkGoal(b, goal, () => {}, {
      urgent: true,
      timeoutMs: 5000,
      lease,
      check: () => {
        hookCalls++;
      },
    }).then(
      () => "resolved",
      (error: unknown) => error,
    );
    await waitFor(() => state.forward);
    assert.ok(hookCalls > 0);
    lease.hold("chat");
    await waitFor(() => !state.forward);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(state.forward, false);
    lease.resume();
    await waitFor(() => state.forward);
    supervisor.halt();
    const error = await result;
    assert.ok(error instanceof ControlStaleError);
    assert.equal(error.reason, "halted");
    assert.equal(state.forward, false);
    assert.ok(state.cleared >= 2);
    assert.equal(b.listenerCount("blockUpdate"), 0);
  } finally {
    supervisor.close();
  }
});

test("a block update on the next path node triggers a replan and listener cleanup", async () => {
  let paths = 0;
  let cleared = 0;
  let emitted = false;
  const self = {
    position: new Vec3(0.5, 12, 0.5),
    yaw: 0,
    onGround: true,
    isInWater: false,
  };
  const b = Object.assign(new EventEmitter(), {
    entity: self,
    food: 20,
    blockAt: () => ({ name: "air", boundingBox: "empty" }),
    clearControlStates() {
      cleared++;
    },
    setControlState(key: string, on: boolean) {
      if (key === "forward" && on && !emitted) {
        emitted = true;
        b.emit(
          "blockUpdate",
          { name: "air", position: new Vec3(0, 12, -2) } as never,
          { name: "stone", position: new Vec3(0, 12, -2) } as never,
        );
      }
    },
    look: async () => {},
    pathfinder: {
      movements: {},
      getPathTo() {
        paths++;
        return {
          status: "success",
          path: [
            paths === 1
              ? new Vec3(0.5, 12, -1.5)
              : new Vec3(0.5, 12, 0.5),
          ],
        };
      },
    },
  }) as unknown as Bot;
  const goal = {
    isEnd: (p: Vec3) => paths === 2 && p.x === 0 && p.y === 12 && p.z === 0,
  } as unknown as pf.goals.Goal;
  const logs: unknown[][] = [];
  await walkGoal(b, goal, () => {}, {
    urgent: true,
    timeoutMs: 2000,
    log: (...args) => logs.push(args),
  });
  assert.equal(paths, 2);
  assert.ok(logs.some((args) => args[0] === "REPLAN"));
  assert.ok(cleared >= 2);
  assert.equal(b.listenerCount("blockUpdate"), 0);
});
