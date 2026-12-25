import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import { Skills } from "../src/skills.ts";
import { HomesteadBot } from "../src/homestead.ts";
import {
  ControlConflictError,
  ControlStaleError,
  createControlSupervisor,
  type ControlSupervisor,
} from "../src/supervisor.ts";

const zone = {
  build: [-16, 0, -16, 16, 32, 16] as [number, number, number, number, number, number],
  mine: [-16, 0, -16, 16, 32, 16] as [number, number, number, number, number, number],
  travel: [-160, -13, -160, 160, 45, 160] as [number, number, number, number, number, number],
  home: [0, 12, 0] as [number, number, number],
  dimension: "overworld",
};

class FakeMovements {
  canDig = true;
  allow1by1towers = true;
  allowParkour = true;
  canOpenDoors = true;
  scafoldingBlocks: number[] = [];
  exclusionAreasStep: unknown[] = [];
  exclusionAreasBreak: unknown[] = [];
  exclusionAreasPlace: unknown[] = [];
  maxDropDown = 3;
  infiniteLiquidDropdownDistance = true;
  allowSprinting = true;
  blocksToAvoid = new Set<number>();
  constructor(_b: unknown) {}
  getBlock(p: unknown) {
    return {
      name: "air",
      position: p,
      boundingBox: "empty",
      getProperties: () => ({}),
    };
  }
  getNeighbors() {
    return [];
  }
}

const goal = () => new pf.goals.GoalBlock(0, 12, -1);

function moveFixture(options: {
  hold?: boolean;
  fail?: boolean;
  onPath?: (bot: FakeBot) => void;
} = {}) {
  const entity = {
    position: new Vec3(0.5, 12, 0.5),
    yaw: 0,
    onGround: true,
    velocity: new Vec3(0, 0, 0),
    isInWater: false,
  };
  const state = {
    forward: false,
    paths: 0,
    forwardCalls: 0,
    setCalls: 0,
    cleared: 0,
  };
  const wrapper = new FakeMovements(null);
  const bot = {
    entity,
    game: { dimension: "overworld", minY: -64, height: 384 },
    health: 20,
    food: 20,
    blockAt: (p: Vec3) => ({
      name: "air",
      position: p,
      boundingBox: "empty",
      type: 0,
      getProperties: () => ({}),
    }),
    world: { raycast: () => null },
    registry: {
      blocksByName: {
        air: { id: 0 },
        water: { id: 1 },
        lava: { id: 2 },
      },
      itemsByName: {},
    },
    inventory: {
      items: () => [],
      emptySlotCount: () => 36,
      slots: [],
    },
    pathfinder: {
      movements: wrapper,
      tickTimeout: 0,
      setMovements(m: FakeMovements) {
        this.movements = m;
      },
      bestHarvestTool: () => null,
      setGoal: () => {},
      *getPathFromTo() {
        state.paths++;
        options.onPath?.(bot as unknown as FakeBot);
        if (options.fail) throw Error("path boom");
        yield {
          result: {
            status: "success",
            path: [new Vec3(0.5, 12, -0.5)],
          },
        };
      },
      getPathTo() {
        state.paths++;
        options.onPath?.(bot as unknown as FakeBot);
        if (options.fail) throw Error("path boom");
        return {
          status: "success",
          path: [new Vec3(0.5, 12, -0.5)],
        };
      },
    },
    clearControlStates() {
      state.cleared++;
      state.forward = false;
    },
    setControlState(key: string, on: boolean) {
      state.setCalls++;
      if (key === "forward") {
        state.forward = on;
        if (on) {
          state.forwardCalls++;
          if (!options.hold)
            entity.position = new Vec3(0.5, 12, -0.5);
        }
      }
    },
    look(yaw: number) {
      entity.yaw = yaw;
      return Promise.resolve();
    },
    lookAt() {
      return Promise.resolve();
    },
  };
  return { bot, state };
}
type FakeBot = ReturnType<typeof moveFixture>["bot"];

async function waitFor(condition: () => boolean, ms = 1000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (condition()) return;
    await delay(5);
  }
  assert.fail("condition was not met in time");
}

test("Skills.go acquires one move lease and releases it on success", async () => {
  const supervisor = createControlSupervisor();
  let seen: ReturnType<ControlSupervisor["holder"]>;
  const { bot, state } = moveFixture({
    onPath: () => {
      seen = supervisor.holder("bot");
    },
  });
  const skills = new Skills(
    bot as unknown as Bot,
    zone,
    () => true,
    supervisor,
  );
  assert.equal(skills.supervisor, supervisor);
  await skills.go(goal());
  assert.equal(seen?.owner, "skills");
  assert.equal(seen?.category, "move");
  assert.equal(seen?.label, "move");
  assert.equal(seen?.exclusive, true);
  assert.equal(supervisor.holder("bot"), undefined);
  assert.equal(supervisor.leases.length, 0);
  assert.equal(state.forward, false);
  assert.ok(state.cleared >= 1);
  supervisor.close();
});

test("Skills.go releases the move lease on thrown errors", async () => {
  const supervisor = createControlSupervisor();
  const { bot } = moveFixture({ fail: true });
  const skills = new Skills(
    bot as unknown as Bot,
    zone,
    () => true,
    supervisor,
  );
  await assert.rejects(skills.go(goal()), /path boom/);
  assert.equal(supervisor.holder("bot"), undefined);
  assert.equal(supervisor.leases.length, 0);
  supervisor.close();
});

test("an attack-guard lease preempts movement and stops further controls", async () => {
  const supervisor = createControlSupervisor();
  const { bot, state } = moveFixture({ hold: true });
  const skills = new Skills(
    bot as unknown as Bot,
    zone,
    () => true,
    supervisor,
  );
  const outcome = skills.go(goal()).then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  await waitFor(
    () =>
      supervisor.holder("bot")?.owner === "skills" &&
      state.forwardCalls > 0,
  );
  const guard = supervisor.acquire({
    owner: "guard",
    category: "attack",
    label: "defense resolve",
    preempt: true,
  });
  const result = await outcome;
  assert.equal(result.ok, false);
  assert.ok(result.error instanceof ControlStaleError);
  assert.equal(result.error.reason, "preempted");
  assert.match(result.error.message, /movement stopped/);
  assert.match(result.error.message, /stale/);
  assert.equal(state.forward, false);
  assert.equal(supervisor.holder("bot"), guard);
  assert.equal(supervisor.leases.length, 1);
  const calls = state.forwardCalls;
  await delay(80);
  assert.equal(state.forwardCalls, calls);
  assert.equal(state.forward, false);
  guard.release();
  assert.equal(supervisor.leases.length, 0);
  supervisor.close();
});

test("halt, death and task replacement invalidate in-flight movement", async () => {
  for (const [method, reason] of [
    ["halt", "halted"],
    ["death", "death"],
    ["replaceTask", "task-replaced"],
  ] as const) {
    const supervisor = createControlSupervisor();
    const { bot, state } = moveFixture({ hold: true });
    const skills = new Skills(
      bot as unknown as Bot,
      zone,
      () => true,
      supervisor,
    );
    const outcome = skills.go(goal()).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await waitFor(
      () =>
        supervisor.holder("bot")?.owner === "skills" &&
        state.forwardCalls > 0,
    );
    supervisor[method](`test ${method}`);
    const result = await outcome;
    assert.equal(result.ok, false, method);
    assert.ok(result.error instanceof ControlStaleError, method);
    assert.equal(result.error.reason, reason, method);
    assert.equal(state.forward, false, method);
    assert.equal(supervisor.holder("bot"), undefined, method);
    assert.equal(supervisor.leases.length, 0, method);
    supervisor.close();
  }
});

test("ordinary movement does not steal a held guard lease and recovers later", async () => {
  const supervisor = createControlSupervisor();
  const { bot, state } = moveFixture();
  const skills = new Skills(
    bot as unknown as Bot,
    zone,
    () => true,
    supervisor,
  );
  const guard = supervisor.acquire({
    owner: "guard",
    category: "attack",
    label: "defense resolve",
  });
  await assert.rejects(skills.go(goal()), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /movement stopped/);
    assert.match(error.message, /control conflict/);
    assert.match(error.message, /guard/);
    assert.ok(error.cause instanceof ControlConflictError);
    return true;
  });
  assert.equal(state.paths, 0);
  assert.equal(supervisor.holder("bot"), guard);
  assert.equal(supervisor.leases.length, 1);
  guard.release();
  await skills.go(goal());
  assert.equal(state.paths, 1);
  assert.equal(supervisor.leases.length, 0);
  supervisor.close();
});

test("nested movement reuses the outer lease without leaking it", async () => {
  const supervisor = createControlSupervisor();
  const { bot } = moveFixture();
  const skills = new Skills(
    bot as unknown as Bot,
    zone,
    () => true,
    supervisor,
  );
  let outer: ReturnType<ControlSupervisor["holder"]>;
  await skills.withMove(async (lease) => {
    outer = lease;
    assert.equal(supervisor.holder("bot"), lease);
    await skills.go(goal());
    assert.equal(supervisor.holder("bot"), lease);
    assert.equal(supervisor.leases.length, 1);
  }, "outer");
  assert.equal(outer?.owner, "skills");
  assert.equal(supervisor.holder("bot"), undefined);
  assert.equal(supervisor.leases.length, 0);
  supervisor.close();
});

test("callers without a supervisor keep ordinary walking unchanged", async () => {
  const { bot, state } = moveFixture();
  const skills = new Skills(bot as unknown as Bot, zone, () => true);
  assert.equal(skills.supervisor, undefined);
  await skills.go(goal());
  assert.equal(state.paths, 1);
  assert.equal(state.forward, false);
  assert.ok(state.cleared >= 1);
});

test("HomesteadBot propagates its supervisor and leases walk()", async () => {
  const supervisor = createControlSupervisor();
  let seen: ReturnType<ControlSupervisor["holder"]>;
  const { bot } = moveFixture({
    onPath: () => {
      seen = supervisor.holder("bot");
    },
  });
  const home = new HomesteadBot(
    bot as unknown as Bot,
    () => true,
    undefined,
    zone,
  );
  home.supervisor = supervisor;
  const state = {
    site: { base: [0, 12, 0], marker: [0, 12, 0], wood: "oak", score: 0 },
    claimed: true,
    respawn: true,
    job: { id: 1, goal: "home", status: "done", failures: 0 },
  } as ReturnType<HomesteadBot["load"]>;
  const skills = home.skills(state);
  assert.equal(skills.supervisor, supervisor);
  await home.walk(skills, goal());
  assert.equal(seen?.owner, "skills");
  assert.equal(seen?.category, "move");
  assert.equal(seen?.label, "walk");
  assert.equal(supervisor.holder("bot"), undefined);
  assert.equal(supervisor.leases.length, 0);
  supervisor.close();
});

test("HomesteadBot.halt and supervisor close both cancel in-flight movement", async () => {
  {
    const supervisor = createControlSupervisor();
    const { bot, state } = moveFixture({ hold: true });
    const home = new HomesteadBot(
      bot as unknown as Bot,
      () => true,
      undefined,
      zone,
    );
    home.supervisor = supervisor;
    const homeState = {
      site: { base: [0, 12, 0], marker: [0, 12, 0], wood: "oak", score: 0 },
      claimed: true,
      respawn: true,
      job: { id: 1, goal: "home", status: "done", failures: 0 },
    } as ReturnType<HomesteadBot["load"]>;
    const skills = home.skills(homeState);
    const outcome = home.walk(skills, goal()).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await waitFor(
      () =>
        supervisor.holder("bot")?.owner === "skills" &&
        state.forwardCalls > 0,
    );
    home.halt();
    const result = await outcome;
    assert.equal(result.ok, false);
    assert.ok(result.error instanceof ControlStaleError);
    assert.equal(result.error.reason, "halted");
    assert.equal(state.forward, false);
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
  {
    const supervisor = createControlSupervisor();
    const { bot, state } = moveFixture({ hold: true });
    const skills = new Skills(
      bot as unknown as Bot,
      zone,
      () => true,
      supervisor,
    );
    const outcome = skills.go(goal()).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await waitFor(
      () =>
        supervisor.holder("bot")?.owner === "skills" &&
        state.forwardCalls > 0,
    );
    supervisor.close();
    const result = await outcome;
    assert.equal(result.ok, false);
    assert.ok(result.error instanceof ControlStaleError);
    assert.equal(result.error.reason, "closed");
    assert.equal(state.forward, false);
    assert.equal(supervisor.leases.length, 0);
  }
});

test("HomesteadBot.walk without a supervisor still works", async () => {
  const { bot, state: moveState } = moveFixture();
  const home = new HomesteadBot(
    bot as unknown as Bot,
    () => true,
    undefined,
    zone,
  );
  const state = {
    site: { base: [0, 12, 0], marker: [0, 12, 0], wood: "oak", score: 0 },
    claimed: true,
    respawn: true,
    job: { id: 1, goal: "home", status: "done", failures: 0 },
  } as ReturnType<HomesteadBot["load"]>;
  const skills = home.skills(state);
  await home.walk(skills, goal());
  assert.equal(moveState.paths, 1);
  assert.equal(moveState.forward, false);
});
