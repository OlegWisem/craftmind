import { test } from "node:test";
import assert from "node:assert/strict";
import { Life, choices, type Options } from "../src/life.ts";
import { Routine } from "../src/routine.ts";
import { goRequest, parseAdvice, type Advice } from "../src/brain.ts";
import type { HomesteadBot } from "../src/homestead.ts";

const state = (): Options => ({
  required: "mine",
  target: "iron_leggings",
  picks: 2,
  armor: [],
  building: false,
  rebuilt: false,
  situation: {
    night: false,
    deep: false,
    home: true,
    wood: "oak",
    slots: 10,
    lit: true,
    flowers: true,
    field: true,
    land: true,
    estate: false,
    forest: true,
    health: 20,
    food: 19,
    meals: 4,
    inventoryKnown: true,
    carry: { torch: 10 },
    bank: {},
  },
});
const advice: Advice = {
  action: "timber",
  amount: 5,
  message: "Запасти пять брёвен",
  reason: "",
  proposal: "",
};
test("a delayed goal can change the next task and counts items, not starts", async () => {
  const x = state(),
    life = new Life();
  let resolve!: (a: Advice) => void;
  assert.equal(
    life.choose(x, "a", () => new Promise((r) => (resolve = r))),
    "mine",
  );
  assert.ok(life.status().planning);
  resolve(advice);
  await Promise.resolve();
  assert.equal(life.choose(x, "b"), "timber");
  x.situation.carry.oak_log = 3;
  assert.equal(life.choose(x, "c"), "timber");
  assert.equal(life.status().completed, 0);
  x.situation.carry.oak_log = 6;
  assert.equal(life.choose(x, "d"), "mine");
  assert.equal(life.status().completed, 1);
  assert.equal(life.status().project, undefined);
});
test("no model response overrides hunger or production; night stays productive", async () => {
  for (const a of ["hungry", "forge"]) {
    const x = state(),
      life = new Life();
    life.choose(x, "a", async () => advice);
    await Promise.resolve();
    x.required = a;
    assert.equal(life.choose(x, "b"), a);
  }
  assert.ok(!choices(state()).includes("plan-house"));
  const x = state();
  x.situation.night = true;
  x.situation.lit = false;
  x.required = "shelter";
  const night = choices(x);
  assert.ok(!night.includes("shelter"));
  assert.ok(night.includes("lighting") || night.includes("timber"));
  assert.ok(night.includes("mine"));
});
test("after a blocked project another available task is chosen and light is rechecked", () => {
  let t = 1;
  const life = new Life(() => t),
    x = state();
  life.failed("mine");
  assert.notEqual(life.choose(x, "a"), "mine");
  life.danger();
  assert.ok(life.lightingDue());
  life.lightingChecked(false);
  assert.ok(!life.lightingDue());
  t += 31000;
  assert.ok(life.lightingDue());
  life.lightingChecked(true);
  t += 90000;
  assert.equal(life.choose(x, "b"), "mine");
  assert.ok(!life.lightingDue());
});
test("one routine serializes manual queue and auto work, halt prevents later slices", async () => {
  let task = true;
  const history: string[] = [];
  const home = {
    ready: () => true,
    halted: false,
    load: () => ({
      claimed: true,
      respawn: true,
      job: { status: "done" },
      tasks: task ? [{ status: "queued" }] : [],
    }),
    shift: async () => {
      history.push("queue");
      task = false;
    },
  } as unknown as HomesteadBot;
  const routine = new Routine();
  routine.start(home);
  await Promise.all([routine.tick(home), routine.tick(home)]);
  routine.start(home);
  await routine.tick(home, async (h, args) => {
    history.push(args[0]);
    h.halted = true;
  });
  await routine.tick(home);
  assert.deepEqual(history, ["queue", "auto"]);
  assert.equal(routine.status().slices, 2);
  assert.ok(!routine.enabled);
});
test("Go HTTP uses stable sessions, fixed host, no tools or secrets in body", async () => {
  let session: string | undefined;
  const fake: typeof fetch = async (url, init) => {
    assert.equal(url, "https://opencode.ai/zen/go/v1/chat/completions");
    const headers = new Headers(init!.headers);
    assert.equal(headers.get("authorization"), "Bearer example-key");
    const id = headers.get("x-opencode-session");
    assert.ok(id);
    session ??= id;
    assert.equal(id, session);
    assert.doesNotMatch(String(init?.body), /example-key|tools/);
    return Response.json({
      choices: [{ message: { content: JSON.stringify(advice) } }],
    });
  };
  for (let i = 0; i < 2; i++) {
    const r = await goRequest(
      "plan",
      "deepseek-v4.1-flash",
      "example-key",
      undefined,
      fake,
    );
    assert.deepEqual(parseAdvice(r.message), advice);
  }
  assert.throws(() => parseAdvice(JSON.stringify({ ...advice, amount: 17 })));
});

test("failed renovation yields to available supply and never bypasses its cooldown", () => {
  const x = state(),
    life = new Life();
  x.required = "rebuild";
  x.target = undefined;
  assert.equal(life.choose(x, "a"), "rebuild");
  life.failed("rebuild");
  assert.notEqual(life.choose(x, "a"), "rebuild");
  x.situation.food = 16;
  x.situation.health = 12;
  x.situation.meals = 0;
  assert.equal(life.choose(x, "b"), "hungry");
});

test("halt discards a late response from the previous routine", async () => {
  const x = state(),
    life = new Life();
  life.choose(x, "a", async () => advice);
  life.reset();
  await Promise.resolve();
  assert.equal(life.choose(x, "a"), "mine");
  assert.equal(life.status().goal, "");
});

test("full chest avoids mining, respects tool gates and keeps night productive", () => {
  const life = new Life(() => 1),
    x = state();
  x.situation.slots = 2;
  life.failed("store");
  const full = life.choose(x, "a");
  assert.notEqual(full, "shelter");
  assert.notEqual(full, "mine");
  x.situation.slots = 10;
  x.target = "diamond_pickaxe";
  x.required = "deep";
  x.canMineDiamond = false;
  assert.ok(!choices(x).includes("deep"));
  x.picks = 0;
  assert.ok(!choices(x).includes("mine"));
  x.situation.home = false;
  x.situation.night = true;
  const night = choices(x);
  assert.ok(!night.includes("shelter"));
  assert.ok(night.includes("timber") || night.includes("farm"));
});

test("old planner cannot overwrite a restarted session or release its pending request", async () => {
  const life = new Life(),
    x = state();
  let done!: (r: Advice) => void;
  life.choose(x, "x", async () => advice);
  life.mineMemory.caves.add("visited");
  life.reset();
  assert.equal(life.mineMemory.caves.size, 0);
  life.choose(x, "a", () => new Promise((r) => (done = r)));
  await new Promise((r) => setImmediate(r));
  assert.equal(life.status().planning, true);
  assert.equal(life.choose(x, "b"), "mine");
  done(advice);
  await new Promise((r) => setImmediate(r));
  assert.equal(life.choose(x, "c"), "timber");
});

test("failed production prompts useful work without leaking error text", () => {
  const x = state(),
    life = new Life();
  x.required = "forge";
  life.failed("forge", Error("missing fuel (private coordinates 12345)"));
  const next = life.choose(x, "x");
  assert.notEqual(next, "forge");
  assert.notEqual(next, "shelter");
  assert.ok(["farm", "timber", "lights", "audit"].includes(next));
  assert.equal(life.status().recent[0].reason, "fuel");
  assert.doesNotMatch(JSON.stringify(life.status()), /private|12345/);
  x.situation.night = true;
  const night = life.choose(x, "y");
  assert.notEqual(night, "shelter");
  x.situation.home = false;
  const away = life.choose(x, "z");
  assert.notEqual(away, "shelter");
});

test("empty pantry is cached and hunger does not loop after a failed search", () => {
  let t = 1;
  const x = state(),
    life = new Life(() => t);
  x.required = "hungry";
  x.situation.food = 17;
  x.situation.health = 6;
  x.situation.meals = 0;
  assert.equal(life.choose(x, "a"), "hungry");
  life.notePantryEmpty();
  x.situation.pantryEmpty = life.pantryKnownEmpty();
  assert.ok(x.situation.pantryEmpty);
  const next = life.choose(x, "b");
  assert.notEqual(next, "hungry");
  assert.notEqual(next, "shelter");
  t += 300001;
  assert.ok(!life.pantryKnownEmpty());
  x.situation.pantryEmpty = life.pantryKnownEmpty();
  assert.equal(life.choose(x, "c"), "hungry");
});

test("repeat escapes on the Amata approach cancel the project and force another job", async () => {
  let now = 100;
  const life = new Life(() => now);
  const x = state();
  Object.assign(x.situation, { home: false, deep: true, forest: false });
  life.choose(x, "a", async () => ({ ...advice, action: "mine" }));
  await Promise.resolve();
  life.choose(x, "b");
  assert.ok(life.status().project);
  const site = { x: -169, y: 23, z: 132 };
  assert.equal(life.mineEscape(site), 1);
  assert.equal(life.status().project, undefined);
  const near = { ...site, x: -171 };
  const safe = { ...site, x: -174 };
  assert.ok(!life.risk.canStep(safe, near));
  assert.ok(life.risk.canStep(site, near));
  assert.ok(!life.risk.dangerous({ ...site, y: 15 }));
  now += 45000;
  assert.equal(life.mineEscape(near), 2);
  assert.equal(life.choose(x, "b"), "store");
  now += 121000;
  assert.equal(life.choose(x, "c"), "mine");
  assert.ok(life.risk.dangerous(site));
  now += 600000;
  assert.equal(life.risk.status(), 0);
});

test("no-yield budget spans slices, probes other routes and resets on actual ore", () => {
  let now = 1;
  const life = new Life(() => now);
  const strategy = (n: number) => life.miningStrategy("raw_iron", n);
  assert.equal(strategy(3), "survey");
  life.cuts += 24;
  assert.equal(strategy(3), "branches");
  assert.equal(strategy(4), "survey");
  now += 180001;
  assert.equal(strategy(4), "branches");
  now += 420000;
  assert.equal(strategy(4), "resupply");
  assert.notEqual(life.choose(state(), "a"), "mine");
  life.reset();
  assert.equal(strategy(0), "survey");
  life.cuts += 160;
  assert.equal(strategy(0), "resupply");
});

test("the last blocked choice cannot bypass cooldown, and a finished kit yields to initiative", () => {
  let now = 10;
  const life = new Life(() => now),
    x = state();
  x.situation.slots = 1;
  life.failed("store");
  life.failed("audit");
  assert.equal(life.choose(x, "a"), "defer");
  assert.equal(life.status().deferredUntil, now + 90000);
  now += 90001;
  assert.equal(life.choose(x, "b"), "store");
  x.situation.slots = 10;
  x.required = "finish";
  x.target = undefined;
  assert.notEqual(life.choose(x, "c"), "finish");
});

test("an active project yields to production and counts logs in both stores", async () => {
  const x = state(),
    life = new Life();
  x.situation.carry.oak_log = 2;
  x.situation.bank.oak_log = 3;
  life.choose(x, "a", async () => advice);
  await Promise.resolve();
  assert.equal(life.choose(x, "b"), "timber");
  assert.equal(life.status().project?.target, 10);
  x.required = "forge";
  assert.equal(life.choose(x, "c"), "forge");
  assert.equal(life.status().project, undefined);
});

test("owner mining requests use the campaign instead of a surface quarry", async () => {
  const { localPlan } = await import("../src/brain.ts");
  const home = {
    ready: () => true,
    halted: false,
    load: () => ({
      claimed: true,
      respawn: true,
      job: { status: "done" },
      tasks: [{ status: "queued", plan: localPlan("добудь 2 железной руды") }],
    }),
    shift: async () => assert.fail("unexpected generic quarry"),
  } as unknown as HomesteadBot;
  const routine = new Routine();
  routine.start(home);
  let called = false;
  await routine.tick(home, async (_, args) => {
    called = args[0] === "auto";
  });
  assert.equal(called, true);
});

test("a cold pantry never sends a hungry miner on an expedition", () => {
  const x = state();
  Object.assign(x.situation, {
    food: 8,
    meals: 0,
    pantryEmpty: true,
    home: false,
    field: false,
  });
  assert.ok(!choices(x).includes("mine"));
  const life = new Life();
  life.notePantryEmpty();
  assert.equal(life.choose(x, "a"), "defer");
  assert.ok(life.status().deferredUntil > Date.now());
});
test("PvP danger survives respawn reset, allows retreat and expires", () => {
  let now = 100;
  const life = new Life(() => now);
  const site = { x: 0, y: 15, z: 0 };
  life.risk.playerAttack(site);
  life.reset();
  assert.ok(life.risk.recentAttack({ ...site, x: 4 }));
  assert.ok(!life.risk.canStep({ ...site, x: 13 }, { ...site, x: 12 }));
  assert.ok(life.risk.canStep(site, { ...site, x: 1 }));
  assert.ok(!life.risk.recentAttack({ ...site, y: 64 }));
  now += 600001;
  assert.ok(!life.risk.recentAttack(site));
});

test("late mining advice cannot divert the next equipment objective", async () => {
  const x = state(),
    life = new Life();
  life.choose(x, "a", async () => advice);
  await Promise.resolve();
  x.target = "iron_pickaxe";
  assert.equal(life.choose(x, "b"), "mine");
  assert.equal(life.status().project, undefined);
});

test("relocation preserves hazard cooldown and the yield budget across surveys", () => {
  const life = new Life(() => 100),
    x = state();
  for (let i = 0; i < 5; i++) assert.equal(life.choose(x, "a"), "mine");
  life.miningStrategy("raw_iron", 0);
  life.cuts += 160;
  const point = { x: 2, y: 15, z: 3 };
  life.mineEscape(point);
  life.mineEscape(point);
  assert.equal(life.miningStrategy("raw_iron", 0, "relocate"), "relocate");
  life.resetSearch();
  assert.equal(life.status().cooldowns.mine, 120100);
  assert.notEqual(life.choose(x, "b"), "mine");
});

test("an exhausted forest and discarded stacks stay on cooldown across slices", () => {
  let now = 5000;
  const life = new Life(() => now);
  life.failed("timber", Error("no isolated reachable tree in reviewed forest"));
  life.noteCleanup();
  assert.equal(life.cleanupDue(), false);
  now += 90001;
  assert.equal(life.cleanupDue(), true);
  assert.ok(life.status().cooldowns.timber > now);
  now += 600000;
  assert.equal(life.status().cooldowns.timber, undefined);
});

test("new armor objective drops stale forge advice without blocking the next recipe", async () => {
  const x = state(), life = new Life();
  x.required = "forge";
  x.target = "iron_pickaxe";
  const forgeAdvice: Advice = { ...advice, action: "forge", message: "Делаю кирку" };
  assert.equal(life.choose(x, "ready", async () => forgeAdvice), "forge");
  await Promise.resolve();
  assert.equal(life.choose(x, "crafting"), "forge");
  assert.equal(life.goal, forgeAdvice.message);
  x.target = "iron_chestplate";
  assert.equal(life.choose(x, "pick-complete"), "forge");
  assert.equal(life.goal, "");
  assert.equal(life.status().objective, "iron_chestplate");
});
