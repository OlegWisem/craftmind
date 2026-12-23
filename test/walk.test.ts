import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { walkGoal, pathStartNode, passagePosition } from "../src/walk.ts";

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
