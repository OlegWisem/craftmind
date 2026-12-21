import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  adviceActions,
  line,
  models,
  parse,
  parseAdvice,
} from "../src/brain.ts";
import {
  type Config,
  check,
  pos,
  inside,
  house,
  stairs,
  sites,
  diff,
  materials,
  buildStage,
} from "../src/world.ts";
import { Store } from "../src/store.ts";
const c: Config = JSON.parse(readFileSync("test/fixtures/lab.json", "utf8")),
  z = c.zone!;
const d = parse(
  JSON.stringify({
    action: "build",
    count: 1,
    item: "none",
    width: 5,
    length: 5,
    roof: "flat",
    wood: "oak",
    radius: 16,
    site: 0,
    message: "",
    proposal: "",
    reason: "дом",
  }),
);
test("only whitelisted actions, materials and sizes", () => {
  for (const patch of [
    { action: "shell" },
    { width: 6 },
    { cmd: "unsafe" },
    { item: "lava_bucket" },
    { count: -1 },
    { radius: 100 },
    { wood: "bad" },
  ])
    assert.throws(() => parse(JSON.stringify({ ...d, ...patch })));
});
test("fast model is default and advice parser is strict", () => {
  assert.equal(models[0], "deepseek-v4.1-flash-fast");
  assert.equal(JSON.parse(readFileSync("test/fixtures/config.json", "utf8")).model, models[0]);
  assert.equal(
    parseAdvice(
      JSON.stringify({
        action: "mine",
        reason: "нужно железо",
        proposal: "",
        message: "",
      }),
    ).action,
    "mine",
  );
  assert.equal(
    adviceActions.includes(
      parseAdvice(
        JSON.stringify({
          action: "keep",
          reason: "",
          proposal: "",
          message: "",
        }),
      ).action,
    ),
    true,
  );
  assert.throws(() =>
    parseAdvice(
      JSON.stringify({
        action: "arbitrary code",
        reason: "",
        proposal: "",
        message: "",
      }),
    ),
  );
});
test("outgoing chat guard rejects command lines and formatting", () => {
  for (const s of [
    " /op me",
    "a\n/kick",
    "§1text",
    "!stop",
    "\u200b/foo",
    "https://example.org",
    "1234",
  ])
    assert.equal(line(s), "");
  assert.equal(line(" Привет, сосед! "), "Привет, сосед!");
});
test("zone is bounded and mining cannot overlap building", () => {
  check(c);
  assert.equal(inside(z.mine, pos([-1, -60, 2])), false);
  assert.equal(inside(z.mine, pos([-2, -60, 2])), true);
  assert.throws(() => check({ ...c, zone: { ...z, build: z.mine } }));
  assert.throws(() => check({ ...c, zone: { ...z, home: [35, 0, 0] } }));
});
test("site selection rejects unknown, uneven and occupied terrain", () => {
  const center = pos(z.home);
  assert.equal(sites(z, center, 5, 5, () => undefined).length, 0);
  assert.equal(
    sites(z, center, 5, 5, (v) =>
      v.y === -61 ? "stone" : v.y === -60 ? "chest" : "air",
    ).length,
    0,
  );
  const found = sites(z, center, 5, 5, (v) =>
    v.y === -61 ? "grass_block" : "air",
  );
  assert.ok(found.length);
  for (const site of found) {
    assert.ok(
      [...house(site.at, d), ...stairs(site.at, d)].every((cell) =>
        inside(z.build, pos(cell.at)),
      ),
    );
  }
});
test("design inventory includes accessible doorway, supports and stair cleanup", () => {
  const cells = house([3, -60, 0], d);
  assert.deepEqual(materials(cells), {
    cobblestone: 25,
    oak_log: 12,
    oak_planks: 59,
  });
  assert.deepEqual(materials(stairs([3, -60, 0], d)), { cobblestone: 10 });
  assert.equal(
    cells.some((b) => b.at.join() === "5,-59,0"),
    false,
  );
  assert.equal(
    cells.some((b) => b.at.join() === "5,-58,0"),
    false,
  );
  const built = new Map(cells.map((c) => [c.at.join(), c.name]));
  assert.equal(built.size, 96);
  const read = (v: ReturnType<typeof pos>) => built.get([v.x, v.y, v.z].join());
  assert.deepEqual(diff(cells, read), { todo: [], conflict: [], unknown: [] });
  built.set("3,-60,0", "chest");
  built.delete("4,-60,0");
  built.set("5,-60,0", "air");
  const delta = diff(cells, read);
  assert.equal(delta.conflict.length, 1);
  assert.equal(delta.unknown.length, 1);
  assert.equal(delta.todo.length, 1);
});
test("queue, target and daily usage survive reopening database", () => {
  const path = join(mkdtempSync(join(tmpdir(), "craftmind-test-")), "db");
  let store = new Store(path);
  const job = store.enqueue("first");
  store.enqueue("second");
  job.plan = d;
  job.status = "running";
  job.target = 42;
  store.save(job);
  store.log("codex", "task");
  store.db.close();
  store = new Store(path);
  assert.deepEqual(store.next(), job);
  assert.equal(store.calls(), 1);
  job.status = "blocked";
  store.save(job);
  assert.equal(store.next()?.goal, "second");
  store.db.close();
});
import { audit } from "../src/audit.ts";
test("monitoring includes idle gaps and does not infer a passed run from uptime", () => {
  const db = new Store(":memory:"),
    now = Date.now();
  db.log("snapshot", JSON.stringify({ hp: 18, food: 12, activity: "idle" }));
  db.log("disconnect", "lost");
  db.db.prepare("UPDATE log SET t=?").run(now);
  const data = audit(db, now - 7200000, 2, now + 1);
  assert.equal(data.samples, 1);
  assert.equal(data.largestGapSeconds, 7200);
  assert.equal(data.disconnects, 1);
  assert.equal(data.activeSamples, 0);
  assert.equal(data.minFood, 12);
  assert.equal(audit(db, now, 24).finished, false);
  db.db.close();
});
test("a house next door cannot block the working strip behind the staircase", () => {
  const first = house([3, -60, 0], d);
  const names = new Map(first.map((cell) => [cell.at.join(), cell.name]));
  const choices = sites(z, pos(z.home), 5, 5, (v) =>
    v.y === -61 ? "grass_block" : (names.get([v.x, v.y, v.z].join()) ?? "air"),
  );
  assert.ok(choices.length);
  for (const {
    at: [x, y, z],
  } of choices) {
    for (let i = 0; i < 4; i++)
      assert.equal(names.has([x + i, y, z + 6].join()), false);
  }
});
import { localPlan, usageFrom } from "../src/brain.ts";
import { checkHomestead, quarrySteps, shelterCells } from "../src/survival.ts";
import { isNight, durable } from "../src/survival-policy.ts";

test("simple goals use no model and compound requests keep full intent", () => {
  assert.equal(localPlan("Вернись домой.")?.action, "home");
  assert.equal(localPlan("Добудь ещё 6 дубовых брёвен.")?.item, "oak_log");
  assert.equal(localPlan("Добудь ещё 6 дубовых брёвен.")?.count, 6);
  assert.equal(
    localPlan("Добудь ещё 6 дубовых брёвен и сделай топор"),
    undefined,
  );
  assert.equal(localPlan("Добудь 999 дубовых брёвен"), undefined);
  assert.deepEqual(
    usageFrom(
      '{"type":"text","part":{"text":"{\\"action\\":\\"home\\"}"}}\n{"type":"step_finish","part":{"tokens":{"input":7,"output":2,"reasoning":0,"cache":{"read":3,"write":1}}}}',
    ),
    {
      message: '{"action":"home"}',
      usage: { input_tokens: 11, cached_input_tokens: 3, output_tokens: 2 },
    },
  );
});

test("survival site stays inside zones and quarry advances away from the previous tread", () => {
  const profile = JSON.parse(readFileSync("test/fixtures/survival.json", "utf8"));
  check(profile);
  checkHomestead(profile.homestead, profile.zone);
  const steps = quarrySteps(profile.homestead.quarry);
  assert.equal(steps.length, 14);
  for (let i = 1; i < steps.length; i++) {
    assert.equal(steps[i][0].y, steps[i - 1][0].y - 1);
    assert.equal(steps[i][0].z, steps[i - 1][0].z - 1);
  }
  assert.equal(shelterCells(profile.homestead.shelter).length, 23);
  assert.throws(() =>
    checkHomestead(
      {
        ...profile.homestead,
        farm: [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
        ],
      },
      profile.zone,
    ),
  );
  assert.equal(isNight(11999), false);
  assert.equal(isNight(12000), true);
  assert.equal(isNight(0), true);
  assert.equal(isNight(1000), false);
  assert.equal(durable({ maxDurability: 131, durabilityUsed: 124 }), false);
});

test("timber cabin retains geometry and accepts a partially built floor", () => {
  const base: [number, number, number] = [-142, 63, 132];
  const design = { ...d, wood: "jungle", length: 7, roof: "stepped" as const };
  const cells = house(base, design, true);
  assert.equal(cells.length, 143);
  assert.equal(
    cells.filter((c) => c.at[1] === 63 && c.name === "jungle_planks").length,
    35,
  );
  assert.equal(materials(stairs(base, design, true)).jungle_planks, 10);
  assert.equal(materials(house(base, design)).cobblestone, 35);
  const built = new Map(
    cells
      .filter(
        (c) => c.at[1] === 63 || (c.name === "jungle_log" && c.at[1] <= 65),
      )
      .map((c) => [c.at.join(","), c.name]),
  );
  const pending = diff(
    cells,
    (v) => built.get([v.x, v.y, v.z].join(",")) ?? "air",
  );
  assert.equal(pending.todo.length, 100);
  const stage = buildStage(
    pending.todo,
    stairs(base, design, true),
    base[1],
    true,
  );
  assert.deepEqual(materials(stage), { jungle_planks: 25 });
  assert.equal(
    buildStage([], stairs(base, design, true), base[1], true).length,
    0,
  );
  assert.deepEqual(pending.conflict, []);
});

import pf from "mineflayer-pathfinder";
import { Skills, canMine, requiredPickaxe } from "../src/skills.ts";
import { publicMessage } from "../src/courtesy.ts";
test("resource plans respect required tools and quantities", () => {
  assert.equal(requiredPickaxe("diamond"), "iron_pickaxe");
  assert.equal(canMine("diamond", "stone_pickaxe"), false);
  assert.equal(canMine("raw_iron", "wooden_pickaxe"), false);
  assert.equal(canMine("raw_gold", "golden_pickaxe"), false);
  assert.equal(canMine("redstone", "diamond_pickaxe"), true);
  assert.equal(localPlan("Сделай железную кирку")?.item, "iron_pickaxe");
  assert.equal(localPlan("Добудь 3 алмаза")?.count, 3);
  assert.equal(localPlan("Добудь 300 алмазов"), undefined);
  assert.equal(localPlan("Выплави камень")?.action, "craft");
});
test("Amata chat accepts plain names and clan tags, excludes self and system messages", () => {
 assert.deepEqual(publicMessage("12:31 [Амата]  Steve: привет"),{name:"Steve",text:"привет"});
 assert.deepEqual(publicMessage("12:47 [Амата]  [Nsk] ExampleGuest: сколько дней"),{name:"ExampleGuest",text:"сколько дней"});
 assert.equal(publicMessage("[Амата] [туса века] Humanitys0: ?")?.text,"?");
 assert.equal(publicMessage("[Амата] [Ice dragon] DayEight9216: да")?.name,"DayEight9216");
 assert.equal(publicMessage("[Амата] atlas: Atlas hello", "atlas"), undefined);
 assert.equal(publicMessage("atlas был убит ExampleGuest"),undefined);
});

import { quarrySupports } from "../src/survival.ts";
test("quarry fallback cannot remove the step needed to reach daylight", () => {
  const protectedBlocks = quarrySupports([430, 65, -150]);
  assert.equal(protectedBlocks.size, 14);
  assert.equal(protectedBlocks.has(pos([430, 53, -161]).toString()), true);
  assert.equal(protectedBlocks.has(pos([431, 53, -161]).toString()), false);
});
test("local wood requests keep the explicitly requested species", () => {
  assert.equal(localPlan("Добудь ещё 3 бревна акации")?.item, "acacia_log");
  assert.equal(
    localPlan("Добудь 8 брёвен тропического дерева")?.item,
    "jungle_log",
  );
});

test("a partial path is not a reachable tree and dry routes exclude water", async () => {
  const skill = Object.create(Skills.prototype) as Skills;
  const node = pos([431, 65, -162]);
  let complete = false;
  skill.b = {
    entity: { position: node },
    pathfinder: {
      *getPathFromTo() {
        yield { result: { status: "partial", path: [node] } };
        yield {
          result: { status: complete ? "success" : "noPath", path: [node] },
        };
      },
    },
  } as unknown as Skills["b"];
  skill.check = () => {};
  skill.read = () => "water";
  const goal = new pf.goals.GoalBlock(node.x, node.y, node.z);
  assert.equal(await skill.reachable(goal), false);
  complete = true;
  assert.equal(await skill.reachable(goal), true);
  assert.equal(await skill.reachable(goal, true), false);
  skill.read = () => "air";
  assert.equal(await skill.reachable(goal, true), true);
});

test("crafting a chest gathers the missing planks before travelling to the bench", async () => {
  const skill = Object.create(Skills.prototype) as Skills;
  skill.wood = "oak";
  skill.workbench = pos([433, 65, -139]);
  skill.read = () => "crafting_table";
  skill.count = () => 0;
  skill.choosePlanks = () => "acacia_planks";
  skill.b = {
    registry: { itemsByName: { chest: { id: 1 }, acacia_planks: { id: 2 } } },
    blockAt: () => ({ name: "crafting_table" }),
    recipesFor: () => [],
  } as unknown as Skills["b"];
  skill.approach = async () => assert.fail("premature trip");
  const requested: string[] = [];
  skill.collect = async (name) => {
    requested.push(name);
  };
  await skill.craft("chest");
  assert.deepEqual(requested, ["acacia_log"]);
});

import { stationSites } from "../src/homestead.ts";
test("Amata workstations avoid the obstructed marker row and survive reloading", () => {
  const marker = pos([-144, 63, 134]);
  const read = (p: typeof marker) =>
    p.y === 62 ? "grass_block" : p.x === marker.x ? "stone" : "air";
  const { bench, furnace } = stationSites(marker, read);
  assert.ok(bench && furnace);
  assert.equal(bench.x, -143);
  assert.ok(!bench.equals(furnace));
  const reload = stationSites(marker, (p) =>
    p.equals(bench) ? "crafting_table" : read(p),
  );
  assert.deepEqual(reload, { bench, furnace });
  assert.deepEqual(
    stationSites(marker, () => "stone"),
    { bench: undefined, furnace: undefined },
  );
});
