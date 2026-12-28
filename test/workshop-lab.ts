// Run only with an isolated flat server (see HANDOFF.md).
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { HomesteadBot } from "../src/homestead.ts";
import { noteDepleted } from "../src/survey-store.ts";
import { workshop as runWorkshop } from "../src/workshop.ts";
import { setTimeout as delay } from "node:timers/promises";
import { writeFileSync, statSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
const workshop = (home: HomesteadBot, args: string[]) =>
  runWorkshop(home, args, -64);
const dir = process.argv[2];
assert.match(dir, /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
process.chdir(dir);
assert.ok(statSync("console").isFIFO());
const properties = readFileSync("server.properties", "utf8");
assert.match(properties, /^server-ip=127\.0\.0\.1$/m);
assert.match(properties, /^server-port=256(?:79|80)$/m);
const b = mf.createBot({
  host: "127.0.0.1",
  port: Number(properties.match(/^server-port=(\d+)$/m)![1]),
  version: "26.1",
  username: "LabAtlas",
  auth: "offline",
});
b.loadPlugin(pf.pathfinder);
const cmd = async (s: string) => {
  writeFileSync("console", s + "\n");
  await delay(700);
};
const home = new HomesteadBot(b, () => b.health > 0);
home.load = () => ({
  site: { base: [0, -60, 0], marker: [-2, -60, 2], wood: "jungle", score: 0 },
  claimed: true,
  respawn: true,
  timber: true,
  job: { id: 1, goal: "lab", status: "done", failures: 0 },
});
try {
  await new Promise<void>((ok, fail) => {
    b.once("spawn", ok);
    b.once("error", fail);
  });
  await b.waitForChunksToLoad();
  const provisions = process.argv.includes("--provisions");
  const nightStock = process.argv.includes("--night-stock");
  if (process.argv.includes("--house-navigation")) {
    const { Skills } = await import("../src/skills.ts");
    const { walkHouse } = await import("../src/house-approach.ts");
    await cmd([
      "fill 14 -61 -1 28 -61 1 stone",
      "fill 14 -60 -1 28 -54 1 air",
      "fill 14 -60 -1 22 -57 -1 stone",
      "fill 14 -60 1 22 -57 1 stone",
      "setblock 17 -60 0 oak_door[facing=east,open=true,half=lower] strict",
      "setblock 17 -59 0 oak_door[facing=east,open=true,half=upper] strict",
      "setblock 19 -60 0 oak_trapdoor[facing=north,open=true] strict",
      "fill 25 -60 -1 25 -55 -1 stone",
      "fill 25 -60 0 25 -55 0 ladder[facing=south]",
      "setblock 26 -56 0 stone",
      "tp LabAtlas 15.5 -60 0.5",
    ].join("\n"));
    const corridor = [14,-61,0,22,-56,1] as const;
    const skills = new Skills(b,{home:[15,-60,0],build:[...corridor],mine:[...corridor],
      travel:[...corridor],dimension:b.game.dimension},()=>true);
    await skills.go(new pf.goals.GoalBlock(21,-60,0));
    assert.deepEqual(b.entity.position.floored().toArray(),[21,-60,0]);
    console.log("OPEN_PASSAGE_OK");
    await cmd("tp LabAtlas 25.5 -60 0.5");
    const area = [24,-61,-2,28,-52,2] as const;
    const climbing = new Skills(b,{home:[25,-60,0],build:[...area],mine:[...area],
      travel:[...area],dimension:b.game.dimension},()=>true);
    await walkHouse(climbing,[new Vec3(26,-55,0)],undefined,20000);
    assert.deepEqual(b.entity.position.floored().toArray(),[26,-55,0]);
    console.log("LADDER_OK");
  } else if (process.argv.includes("--house-probe")) {
    const { houseProbe } = await import("./house-probe.ts");
    await houseProbe(b, cmd);
  } else if (process.argv.some((a) => a.startsWith("--design-"))) {
    const { houseDesignLab } = await import("./house-design-lab.ts");
    await houseDesignLab(b, home, cmd, process.argv.find((a) => a.startsWith("--design-"))!.slice(9));
  } else if (process.argv.includes("--house-runtime")) {
    const { houseRuntimeLab } = await import("./house-runtime-lab.ts");
    await houseRuntimeLab(b, home, cmd);
  } else if (process.argv.includes("--survival-iron")) {
    const { Skills } = await import("../src/skills.ts");
    const { Survival } = await import("../src/survival.ts");
    const { Store } = await import("../src/store.ts");
    await cmd(
      [
        "time set noon",
        "difficulty peaceful",
        "clear LabAtlas",
        "tp LabAtlas 17.5 -60 -10.5",
        "fill 20 -60 -12 20 -60 -10 iron_ore",
        "setblock 15 -60 -11 crafting_table",
        "setblock 15 -60 -10 furnace",
        "give LabAtlas stick 2",
        "give LabAtlas bread 4",
        "give LabAtlas coal 3",
        "give LabAtlas stone_pickaxe",
      ].join("\n"),
    );
    const skills = new Skills(
      b,
      {
        home: [17, -60, -11],
        mine: [19, -61, -13, 22, -55, -9],
        build: [12, -61, -15, 18, -55, -6],
        travel: [10, -62, -20, 25, -50, -5],
        dimension: "overworld",
      },
      () => true,
    );
    const db = new Store(":memory:");
    const survival = new Survival(
      skills,
      {
        bench: [15, -60, -11],
        furnace: [15, -60, -10],
        chest: [14, -60, -10],
        shelter: [13, -60, -13],
        farm: [],
        quarry: [22, -60, -9],
      },
      db,
    );
    for (let i = 0; i < 7; i++) {
      assert.ok(await survival.ironWork(), JSON.stringify(db.recent(3)));
      console.log(
        "IRON_STEP",
        survival.action,
        skills.count("raw_iron"),
        skills.count("iron_ingot"),
      );
      if (i === 2) assert.equal(skills.count("raw_iron"), 3);
    }
    assert.equal(skills.count("iron_pickaxe"), 1);
    assert.equal(skills.count("iron_ingot"), 0);
    assert.equal(skills.count("raw_iron"), 0);
    for (let z = -12; z <= -10; z++)
      assert.equal(skills.read(new Vec3(20, -60, z)), "air");
    db.db.close();
    console.log("SURVIVAL_IRON_OK");
  } else if (process.argv.includes("--life") || nightStock || provisions) {
    const { Advisor } = await import("../src/advisor.ts");
    await cmd(
      [
        "difficulty peaceful",
        nightStock ? "time set midnight" : "time set noon",
        "clear LabAtlas",
        "fill 0 -59 0 4 -55 6 air",
        "fill 0 -60 0 4 -60 6 jungle_planks",
        "setblock 2 -59 0 jungle_door[half=lower]",
        "setblock 2 -58 0 jungle_door[half=upper]",
        "setblock 1 -59 2 crafting_table",
        "setblock 1 -59 3 furnace",
        "setblock 3 -59 3 furnace",
        "setblock 1 -59 5 chest",
        "setblock 3 -59 5 chest",
        "tp LabAtlas 2.5 -59 2.5",
        "give LabAtlas stick 2",
        ...(nightStock ? ["give LabAtlas wheat 3"] : []),
        ...(provisions
          ? [
              "give LabAtlas bread 1",
              "item replace block 3 -59 5 container.0 with carrot 3",
            ]
          : []),
        nightStock
          ? "item replace block 3 -59 5 container.0 with iron_ingot 11"
          : "give LabAtlas iron_ingot 11",
      ].join("\n"),
    );
    const count = (name: string) =>
      b.inventory
        .items()
        .filter((i) => i.name === name)
        .reduce((sum, i) => sum + i.count, 0);
    const torso = () =>
      b.inventory.slots[b.getEquipmentDestSlot("torso")]?.name;
    assert.equal(count("iron_ingot"), nightStock ? 0 : 11);
    assert.equal(count("iron_pickaxe"), 0);
    assert.equal(torso(), undefined);
    let disconnected = false;
    b.once("end", () => {
      disconnected = true;
    });
    const advice = "Сделаю кирку и нагрудник";
    const requests: { target: unknown; available: unknown }[] = [];
    home.ai = new Advisor();
    home.ai.campaign = async (data) => {
      requests.push({ target: data.target, available: data.available });
      return { action: "forge", message: advice, reason: "", proposal: "" };
    };
    // Finish at the second observed result, without leaving the server.
    const stop = setInterval(() => {
      if (torso() === "iron_chestplate") home.halted = true;
    }, 100);
    try {
      await workshop(home, ["auto", "30"]);
    } finally {
      clearInterval(stop);
    }
    assert.equal(disconnected, false);
    assert.equal(count("iron_pickaxe"), 1);
    assert.equal(torso(), "iron_chestplate");
    assert.equal(count("iron_ingot"), 0);
    assert.equal(count("stick"), 0);
    if (provisions) {
      assert.equal(count("bread"), 1);
      assert.equal(count("carrot"), 3);
      assert.equal(home.life.bank.carrot, 0);
      console.log("PROVISIONS_OK", b.food, count("bread"), count("carrot"));
    }
    if (nightStock) {
      assert.equal(count("bread"), 1);
      assert.equal(count("wheat"), 0);
      assert.ok(home.life.inventoryKnown);
      assert.equal(home.life.bank.iron_ingot, 0);
      assert.equal(b.time.timeOfDay >= 12000, true);
      console.log("NIGHT_STOCK_OK");
    } else {
      // A new objective clears the previous message, even if the adviser
      // has not yet replied. Check the actual two decisions before the stop.
      for (const target of ["iron_pickaxe", "iron_chestplate"]) {
        const request = requests.find((q) => q.target === target);
        assert.ok(request && Array.isArray(request.available));
        assert.equal(request.available[0], "forge");
      }
    }
    console.log("LIFE_OK", count("iron_pickaxe"), torso(), requests.length);
  } else if (process.argv.includes("--site-survey")) {
    // Survey two different surroundings with the real client view.
    const landFile = "state/default/land.json";
    const permissions = JSON.parse(readFileSync(landFile, "utf8"));
    const overlaps = (base: number[], box: number[]) =>
      base[0] - 2 <= box[3] && base[0] + 4 >= box[0] &&
      base[2] - 2 <= box[5] && base[2] + 8 >= box[2];
    await cmd(
      [
        "difficulty peaceful",
        "time set noon",
        "tp LabAtlas 20.5 -60 20.5",
      ].join("\n"),
    );
    await b.waitForChunksToLoad();
    // The flat fixture has no trees of its own here.
    await cmd("fill 34 -60 20 34 -56 20 oak_log");
    await b.waitForChunksToLoad();
    await delay(1500);
    // 1. Birch is wanted but does not grow here.
    home.preferredWood = "birch";
    const first = home.survey();
    assert.ok(first.chosen, JSON.stringify(first.rejected));
    assert.equal(first.palette.preferredUnavailable, "birch");
    assert.notEqual(first.palette.wood, "birch");
    assert.ok(first.palette.missing.includes("birch_log"));
    // Granite alone must not promise cobblestone.
    await cmd("fill 24 -60 8 24 -57 14 granite");
    const granite = home.survey();
    assert.ok(granite.resources.rock.count > 0);
    assert.equal(granite.palette.stone, undefined);
    // Protect the best site: it must be rejected and another one chosen.
    const [x, y, z] = first.chosen.base;
    const box = [x - 2, y - 2, z - 2, x + 6, y + 8, z + 9];
    writeFileSync(landFile, JSON.stringify({ ...permissions, protected: [box] }));
    const second = home.survey();
    assert.ok((second.rejected.protected?.count ?? 0) > 0);
    for (const c of second.candidates)
      assert.ok(!overlaps(c.base, box), "protected site offered " + c.base);
    // 2. Other terrain: a pond, a wall and a birch grove.
    await cmd(
      [
        "fill 12 -61 24 18 -61 30 water",
        "fill 24 -60 8 24 -57 14 stone",
        "fill 28 -60 26 28 -56 26 birch_log",
        "fill 30 -60 29 30 -56 29 birch_log",
      ].join("\n"),
    );
    await delay(1000);
    const third = home.survey();
    assert.equal(third.palette.wood, "birch");
    assert.equal(third.palette.preferredUnavailable, undefined);
    assert.equal(third.palette.stone, "cobblestone");
    assert.ok((third.rejected.water?.count ?? 0) > 0);
    // The survey looks for ground under each column, so a wall top is uneven ground.
    assert.ok((third.rejected["uneven-ground"]?.count ?? 0) > 0);
    for (const c of third.candidates) assert.ok(!overlaps(c.base, box));
    // 3. An acacia walled in on all sides is seen but cannot be walked to.
    await cmd(
      [
        "fill 10 -60 10 14 -57 10 bricks",
        "fill 10 -60 14 14 -57 14 bricks",
        "fill 10 -60 11 10 -57 13 bricks",
        "fill 14 -60 11 14 -57 13 bricks",
        "setblock 12 -60 12 acacia_log",
      ].join("\n"),
    );
    await delay(1000);
    home.preferredWood = "acacia";
    const active = b.pathfinder.movements,
      stood = b.entity.position.clone(),
      started = Date.now();
    const walled = await home.surveyRoutes();
    console.log("SITE_ROUTES", Date.now() - started, JSON.stringify(
      Object.entries(walled.resources).map(([n, r]) => [n, r.count, r.reachable])));
    assert.ok(Date.now() - started < 17000);
    assert.equal(b.pathfinder.movements, active);
    assert.ok(b.entity.position.distanceTo(stood) < 0.1);
    assert.equal(walled.resources.acacia_log.count, 1);
    assert.equal(walled.resources.acacia_log.reachable, false);
    assert.ok(walled.palette.unreachable?.includes("acacia_log"));
    assert.equal(walled.palette.preferredUnavailable, "acacia");
    assert.notEqual(walled.chosen!.wood, "acacia");
    assert.equal(walled.chosen!.reachable, true);
    home.preferredWood = "birch";
    const plan = await home.choose(0);
    const saved = JSON.parse(readFileSync("state/default/survey.json", "utf8"));
    assert.deepEqual(saved.chosen.base, plan.site.base);
    assert.equal(plan.site.wood, "birch");
    assert.equal(saved.resources.birch_log.reachable, true);
    assert.equal(saved.chosen.reachable, true);
    // An established home is never surveyed or chosen again.
    await assert.rejects(home.choose(0), /already exists/);
    // 4. The pond is drained: only a refresh near the centre may record it.
    const homeFile = readFileSync("state/default/home.json", "utf8");
    assert.ok(saved.resources.water.count > 0);
    assert.equal(home.refreshSurvey(), false);
    await cmd("fill 12 -61 24 18 -61 30 grass_block");
    await delay(1000);
    noteDepleted("dry-trip:clay", 60000);
    assert.equal(home.refreshSurvey(), true);
    const after = JSON.parse(readFileSync("state/default/survey.json", "utf8"));
    assert.equal(after.resources.water.count, 0);
    assert.ok(after.resources.water.checkedAt > saved.resources.water.checkedAt);
    assert.ok(after.palette.missing.includes("water"));
    assert.deepEqual(after.chosen, saved.chosen);
    assert.deepEqual(after.candidates, saved.candidates);
    assert.equal(after.palette.wood, saved.palette.wood);
    assert.equal(readFileSync("state/default/home.json", "utf8"), homeFile);
    await cmd("tp LabAtlas 120.5 -60 20.5");
    await delay(1000);
    assert.equal(home.refreshSurvey(true), false);
    writeFileSync("state/default/survey.json", "{broken");
    await cmd("tp LabAtlas 20.5 -60 20.5");
    await b.waitForChunksToLoad();
    await delay(1000);
    home.load = () => JSON.parse(homeFile);
    assert.equal(home.refreshSurvey(), true);
    console.log("SITE_SURVEY_OK", JSON.stringify(saved.palette));
  } else if (process.argv.includes("--plan-house")) {
    // The ordinary campaign designs a house from the survey, then fetches,
    // crafts and places the first of its materials.
    const { plannedHouse, plannedNeeds, plannedHouseEvidence } = await import("../src/house-plot.ts");
    const permissions = JSON.parse(readFileSync("state/default/land.json", "utf8"));
    const estate = [-40, -61, -40, 40, -44, 40];
    writeFileSync("state/default/land.json", JSON.stringify({ ...permissions, forest: [], estate: [estate] }));
    writeFileSync("state/default/survey.json", JSON.stringify({
      version: 1, at: Date.now(), refreshedAt: Date.now(), center: [0, -60, 0],
      resources: { oak_log: { count: 40 }, spruce_log: { count: 40 }, stone: { count: 9 }, sand: { count: 0 } },
      palette: { wood: "oak" },
    }));
    const slots = [...Array(4).fill("oak_log 64"), ...Array(4).fill("spruce_log 64"), ...Array(6).fill("cobblestone 64"), "coal 32"]
      .map((item, i) => `{Slot:${i}b,id:"minecraft:${item.split(" ")[0]}",count:${item.split(" ")[1]}}`);
    await cmd([
      "difficulty peaceful", "time set 1000", ...(process.env.PLAN_SECONDS ? ["gamerule minecraft:advance_time false"] : []), "clear LabAtlas",
      "fill 0 -59 0 4 -55 6 air", "fill 0 -60 0 4 -60 6 jungle_planks",
      "setblock 2 -59 0 jungle_door[half=lower]", "setblock 2 -58 0 jungle_door[half=upper]",
      "setblock 1 -59 2 crafting_table", "setblock 1 -59 3 furnace", "setblock 3 -59 3 furnace",
      `setblock 1 -59 5 chest{Items:[${slots.join(",")}]}`, "setblock 3 -59 5 chest",
      "setblock 3 -59 1 torch",
      "give LabAtlas stone_axe", "give LabAtlas iron_pickaxe 1", "give LabAtlas iron_sword", "give LabAtlas torch 16", "give LabAtlas bread 16",
      "item replace entity LabAtlas armor.head with iron_helmet", "item replace entity LabAtlas armor.chest with iron_chestplate",
      "item replace entity LabAtlas armor.legs with iron_leggings", "item replace entity LabAtlas armor.feet with iron_boots",
      "tp LabAtlas 2.5 -59 1.5",
    ].join("\n"));
    let offered = 0;
    home.goal = "Build a beautiful medieval survival house";
    home.ai = {
      design: async (data: { options: unknown[] }) => { offered = data.options.length; return { number: 1, reason: "lab" }; },
      campaign: async () => undefined, recover: async () => undefined, status: () => ({}),
    } as never;
    // Several orders in a row, each resuming the last one.
    const whole = Number(process.env.PLAN_SECONDS || 0), end = Date.now() + (whole || 100) * 1000;
    const placed = () => { const h = plannedHouse(); return h ? plannedNeeds(h, b, { ...permissions, estate: [estate] } as never).placed : 0; };
    do await workshop(home, ["house", whole ? "100" : "30"]);
    while (Date.now() < end && plannedHouse()?.status === "building" && (whole || !placed()));
    const house = plannedHouse();
    assert.ok(house, "no house was planned");
    assert.ok(offered > 1, "the model saw one option only");
    assert.ok(["oak", "spruce"].includes(house.brief.wood) && !house.brief.glass);
    assert.ok(statSync("state/default/house-design.png").size > 1000);
    assert.ok(statSync("state/default/house-design-layers.png").size > 1000);
    const work = plannedNeeds(house, b, { ...permissions, estate: [estate] } as never);
    assert.ok(work.placed > 0, "nothing was placed");
    const evidence = plannedHouseEvidence(house, b, { ...permissions, estate: [estate] } as never, {});
    assert.equal(evidence.placed, work.placed);
    assert.equal(evidence.total, work.total);
    if (house.status === "building") assert.ok(evidence.procurementTargets);
    if (Number(process.env.PLAN_SECONDS) > 600) assert.equal(house.status, "done");
    console.log("PLAN_HOUSE_OK", house.status, house.brief.style, work.placed + "/" + work.total);
  } else if (process.argv.includes("--night-home")) {
    // At night without a bed the bot may do home work but must not start a
    // mine, an exploration or another expedition away from its lit base.
    await cmd(
      [
        "difficulty peaceful",
        "time set midnight",
        "clear LabAtlas",
        "fill 0 -59 0 4 -55 6 air",
        "fill 0 -60 0 4 -60 6 jungle_planks",
        "setblock 2 -59 0 jungle_door[half=lower]",
        "setblock 2 -58 0 jungle_door[half=upper]",
        "setblock 1 -59 2 crafting_table",
        "setblock 1 -59 3 furnace",
        "setblock 3 -59 3 furnace",
        "setblock 1 -59 5 chest",
        "setblock 3 -59 5 chest",
        "tp LabAtlas 2.5 -59 2.5",
        "give LabAtlas stone_pickaxe",
        "give LabAtlas iron_pickaxe",
        "give LabAtlas torch 16",
        "give LabAtlas bread 8",
      ].join("\n"),
    );
    const base = new Vec3(2.5, -59, 2.5);
    let farthest = 0,
      lowest = b.entity.position.y;
    const watchPos = setInterval(() => {
      farthest = Math.max(farthest, b.entity.position.distanceTo(base));
      lowest = Math.min(lowest, b.entity.position.y);
    }, 100);
    try {
      await workshop(home, ["auto", "25"]);
    } finally {
      clearInterval(watchPos);
    }
    assert.ok(b.time.timeOfDay >= 12500, "still night");
    assert.ok(farthest <= 16, "left the base at night: " + farthest.toFixed(1));
    assert.ok(lowest >= -60, "went down a mine at night: " + lowest.toFixed(1));
    console.log("NIGHT_HOME_OK", farthest.toFixed(1), lowest.toFixed(1));
  } else if (process.argv.includes("--heal-hunt")) {
    // A wounded bot at its base with no food item must hunt for food instead
    // of waiting: natural regeneration needs food of at least 18.
    await cmd(
      [
        "difficulty easy",
        "time set noon",
        "clear LabAtlas",
        "tp LabAtlas 2.5 -59 2.5",
        "give LabAtlas iron_sword",
        "give LabAtlas stick 2",
        "summon minecraft:cow 6 -59 3",
        "summon minecraft:cow 7 -59 5",
        "effect give LabAtlas minecraft:hunger 20 60",
      ].join("\n"),
    );
    for (let i = 0; i < 300 && b.food > 16; i++) await delay(100);
    await cmd("effect clear LabAtlas minecraft:hunger\ndamage LabAtlas 8");
    for (let i = 0; i < 50 && b.health >= 14; i++) await delay(100);
    assert.ok(b.food >= 12 && b.food < 18, "food " + b.food);
    assert.ok(b.health < 14, "health " + b.health);
    const meat = () =>
      b.inventory
        .items()
        .filter((i) => /beef|porkchop/.test(i.name))
        .reduce((sum, i) => sum + i.count, 0);
    const stop = setInterval(() => {
      if (meat() || b.food >= 18) home.halted = true;
    }, 100);
    try {
      await workshop(home, ["auto", "60"]);
    } finally {
      clearInterval(stop);
    }
    assert.ok(meat() > 0 || b.food >= 18, "no hunt: food " + b.food);
    console.log("HEAL_HUNT_OK", b.food, meat());
  } else if (process.argv.includes("--diamond-priority")) {
    const old = home.load();
    old.site.base = [0, -25, 0];
    old.site.marker = [-2, -25, 2];
    old.job.goal = "Starter cabin";
    home.save(old);
    home.load = HomesteadBot.prototype.load.bind(home);
    // Diamond ore is remembered only for a profile with diamond progression.
    home.progression = "diamond";
    const ore = new Vec3(17, -40, -2);
    const iron = new Vec3(15, -40, -2);
    const count = (name: string) => b.inventory.items()
      .filter((i) => i.name === name).reduce((sum, i) => sum + i.count, 0);
    await cmd([
      "difficulty peaceful", "time set noon",
      "fill 11 -43 -8 26 -35 6 stone",
      "fill 14 -40 -5 23 -39 3 air",
      "setblock 17 -40 -2 deepslate_diamond_ore",
      "setblock 15 -40 -2 iron_ore",
      "clear LabAtlas", "give LabAtlas iron_pickaxe",
      "give LabAtlas bread 8", "give LabAtlas torch 20",
      "tp LabAtlas 16.5 -40 -1.5",
    ].join("\n"));
    let stop = setInterval(() => {
      if (count("diamond") || count("raw_iron")) home.halted = true;
    }, 50);
    try { await workshop(home, ["mine", "15"]); }
    catch (error) { if (!home.halted) throw error; }
    finally { clearInterval(stop); }
    assert.equal(count("diamond"), 1);
    assert.equal(count("raw_iron"), 0);
    assert.equal(home.read(iron), "iron_ore");
    console.log("DIAMOND_FIRST_OK");
    await cmd([
      "setblock 17 -40 -2 diamond_ore", "clear LabAtlas",
      "setblock 16 -40 -3 iron_ore", "setblock 18 -40 -2 iron_ore",
      "give LabAtlas stone_pickaxe",
      "give LabAtlas coal 3", "give LabAtlas jungle_planks 12",
      "give LabAtlas cobblestone 32", "give LabAtlas bread 8",
      "give LabAtlas torch 20", "tp LabAtlas 16.5 -40 -1.5",
    ].join("\n"));
    stop = setInterval(() => {
      if (home.load().diamondOre) home.halted = true;
    }, 50);
    try { await workshop(home, ["mine", "10"]); }
    finally { clearInterval(stop); }
    assert.deepEqual(home.load().diamondOre?.ore, [17, -40, -2]);
    assert.equal(home.read(ore), "diamond_ore");
    stop = setInterval(() => {
      if (count("diamond")) home.halted = true;
    }, 50);
    try { await workshop(home, ["auto", "100"]); }
    finally { clearInterval(stop); }
    assert.equal(count("iron_pickaxe"), 1);
    // The ores must be mined. The bot may then reuse a mined cell for a
    // field crafting table or furnace, so do not require air there.
    const mined = (p: Vec3) => assert.doesNotMatch(home.read(p) ?? "", /_ore$/);
    mined(iron);
    mined(new Vec3(16, -40, -3));
    mined(new Vec3(18, -40, -2));
    assert.equal(count("diamond"), 1);
    mined(ore);
    assert.equal(home.load().diamondOre, undefined);
    console.log("DIAMOND_RECOVERY_OK");
    await cmd("give LabAtlas diamond 12\ngive LabAtlas stick 4");
    stop = setInterval(() => {
      if (b.inventory.slots[b.getEquipmentDestSlot("torso")]?.name === "diamond_chestplate")
        home.halted = true;
    }, 50);
    try { await workshop(home, ["auto", "45"]); }
    finally { clearInterval(stop); }
    assert.equal(count("diamond_pickaxe"), 1);
    assert.equal(count("diamond_sword"), 1);
    assert.equal(b.inventory.slots[b.getEquipmentDestSlot("torso")]?.name, "diamond_chestplate");
    assert.equal(count("diamond"), 0);
    console.log("DIAMOND_GEAR_OK");
  } else if (process.argv.includes("--field-smelt")) {
    const old = home.load();
    // Keep the field station deep (base.y - 7 > feet) while opening a short
    // two-step exit route so the mine-exit proof can confirm a way out.
    const base: [number, number, number] = [0, -31, 0];
    const marker: [number, number, number] = [23, -34, -4];
    old.site.base = base;
    old.site.marker = marker;
    old.job.goal = "Starter cabin";
    old.job.status = "done";
    old.job.plan = {
      action: "build",
      item: "none",
      count: 1,
      wood: "jungle",
      width: 5,
      length: 7,
      roof: "stepped",
      site: 0,
      radius: 32,
      reason: "Starter cabin",
      proposal: "",
      message: "",
    };
    old.rebuilt = false;
    old.claimed = true;
    old.respawn = true;
    old.timber = true;
    home.save(old);
    home.load = HomesteadBot.prototype.load.bind(home);
    await cmd(
      [
        "difficulty peaceful",
        "time set noon",
        "fill 11 -43 -8 26 -35 6 stone",
        "fill 14 -40 -5 23 -39 3 air",
        "setblock 22 -40 -4 stone",
        "setblock 23 -39 -4 stone",
        "fill 20 -38 -5 23 -36 -2 air",
        "setblock 17 -40 -2 iron_ore",
        "setblock 19 -40 -3 iron_ore",
        "setblock 21 -40 1 iron_ore",
        "setblock 15 -40 1 iron_ore",
        "setblock 22 -40 0 coal_ore",
        "clear LabAtlas",
        // Leave only the iron shovel missing so the field cycle is quick
        // and deterministic while still needing a furnace and a bench.
        "give LabAtlas iron_pickaxe",
        "give LabAtlas iron_chestplate",
        "give LabAtlas iron_leggings",
        "give LabAtlas iron_boots",
        "give LabAtlas iron_helmet",
        "give LabAtlas iron_axe",
        "give LabAtlas bread 4",
        "give LabAtlas torch 16",
        "give LabAtlas cobblestone 32",
        "give LabAtlas jungle_planks 8",
        "give LabAtlas coal 3",
        "give LabAtlas raw_iron 1",
        "tp LabAtlas 16.5 -40 -1.5",
      ].join("\n"),
    );
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
      originalLog(...args);
    };
    let maxY = -100;
    const track = () => {
      maxY = Math.max(maxY, b.entity.position.y);
    };
    b.on("move", track);
    const stop = setInterval(() => {
      if (b.inventory.items().some((i) => i.name === "iron_shovel"))
        home.halted = true;
    }, 100);
    try {
      await workshop(home, ["auto", "70"]);
    } finally {
      clearInterval(stop);
      b.off("move", track);
      console.log = originalLog;
    }
    assert.ok(
      logs.some((l) => l.startsWith("FIELD_SMELT_START")),
      "field smelt did not start",
    );
    assert.ok(
      logs.some((l) => l.startsWith("FIELD_PLACED crafting_table")),
      "field bench was not placed",
    );
    assert.ok(
      logs.some((l) => l.startsWith("FIELD_PLACED furnace")),
      "field furnace was not placed",
    );
    assert.ok(
      logs.some((l) => l.startsWith("FIELD_SMELT_DONE")),
      "field smelt did not finish",
    );
    const startIdx = logs.findIndex((l) => l.startsWith("FIELD_SMELT_START"));
    const doneIdx = logs.findIndex((l) => l.startsWith("FIELD_SMELT_DONE"));
    assert.ok(
      logs.slice(startIdx, doneIdx).some((l) => l.startsWith("CUT ")),
      "bot did not keep mining while the furnace was working",
    );
    assert.ok(
      logs.some((l) => l.startsWith("FIELD_CRAFT iron_shovel")),
      "field craft did not happen",
    );
    assert.ok(
      b.inventory.items().some((i) => i.name === "iron_shovel"),
      "iron shovel missing after field craft",
    );
    assert.ok(maxY <= -39, "bot left the mine during the field cycle: " + maxY);
    assert.equal(home.read(new Vec3(17, -40, -2)), "air");
    console.log("FIELD_SMELT_OK", logs.length, maxY);
    home.halted = false;
  } else if (process.argv.includes("--lighting")) {
    const old = home.load();
    old.site.base = [20, -60, 20];
    old.site.marker = [18, -60, 22];
    home.load = () => old;
    await cmd(
      "clear LabAtlas\n" +
        "give LabAtlas torch 16\n" +
        "tp LabAtlas 20.5 -60 20.5",
    );
    const before = b.inventory
      .items()
      .filter((i) => i.name === "torch")
      .reduce((n, i) => n + i.count, 0);
    await workshop(home, ["light-home"]);
    const after = b.inventory
      .items()
      .filter((i) => i.name === "torch")
      .reduce((n, i) => n + i.count, 0);
    const torchId = b.registry.blocksByName.torch.id;
    const torches = b.findBlocks({
      point: new Vec3(20, -60, 20),
      matching: torchId,
      maxDistance: 24,
      count: 50,
    });
    assert.ok(
      torches.length >= 3,
      "expected several perimeter torches, got " + torches.length,
    );
    assert.ok(after <= before);
    for (let i = 0; i < torches.length; i++)
      for (let j = i + 1; j < torches.length; j++)
        assert.ok(
          torches[i].distanceTo(torches[j]) >= 5.5,
          "torches clustered: " +
            torches[i].toString() +
            " " +
            torches[j].toString(),
        );
    await workshop(home, ["light-home"]);
    const again = b.inventory
      .items()
      .filter((i) => i.name === "torch")
      .reduce((n, i) => n + i.count, 0);
    assert.equal(again, after, "light-home is not idempotent");
    console.log("LIGHT_OK", torches.length);
  } else if (process.argv.includes("--flee")) {
    const { guard } = await import("../src/defense.ts");
    await cmd(
      "difficulty normal\nclear LabAtlas\n" +
        "tp LabAtlas 20.5 -60 20.5\n" +
        "give LabAtlas iron_sword\n" +
        "summon creeper 26.5 -60 20.5 {NoAI:1b}",
    );
    let retreats = 0;
    const watch = guard(
      b,
      () => true,
      () => {
        retreats++;
      },
      () => true,
    );
    try {
      await delay(500);
      const creep = b.nearestEntity((e) => e.name === "creeper");
      assert.ok(creep);
      const before = b.entity.position.distanceTo(creep.position);
      watch.tick();
      assert.ok(!watch.ok());
      await watch.resolve();
      const after = creep.isValid
        ? b.entity.position.distanceTo(creep.position)
        : 99;
      assert.ok(
        !watch.escaped(),
        "ordinary creeper must not teleport to spawn",
      );
      assert.equal(retreats, 0);
      assert.ok(after > before, `fled distance ${before} -> ${after}`);
      console.log("FLEE_OK", Math.round(before), Math.round(after));
    } finally {
      watch.close();
      await cmd("kill @e[type=creeper]");
    }
  } else if (process.argv.includes("--timber")) {
    writeFileSync("state/default/land.json", JSON.stringify({
      protected: [],
      forest: [[9, -61, -20, 35, -53, 10]],
      quarry: [],
      estate: [[-24, -61, -6, -12, -51, 12]],
    }));
    await cmd([
      "difficulty peaceful",
      "time set noon",
      "clear LabAtlas",
      "fill 8 -61 -5 16 -61 5 grass_block",
      ...[27,-14,-9,-4,1].flatMap((z) => [
        `fill 27 -60 ${z} 27 -56 ${z} oak_log`,
        `fill 25 -55 ${z-2} 29 -55 ${z+2} oak_leaves`,
        `fill 25 -56 ${z-2} 29 -56 ${z+2} oak_leaves`,
        `setblock 27 -56 ${z} oak_log`,
      ]),
      "tp LabAtlas 26.5 -60 -3.5",
    ].join("\n"));
    let returned = 0;
    home.returnHome = async () => { returned++; throw Error("Timber must stay out in the forest"); };
    for (let i = 0; i < 4; i++) await workshop(home, ["timber", "30"]);
    const stock = b.inventory.items();
    const units = (stock.find((i) => i.name === "oak_log")?.count ?? 0) * 4 +
      (stock.find((i) => i.name === "oak_planks")?.count ?? 0);
    assert.equal(units, 80, "all twenty logs from four canopy trees must be collected");
    assert.equal(returned, 0);
    console.log("TIMBER_OK", stock.map((i) => [i.name, i.count]));
  } else if (process.argv.includes("--route")) {
    // At Y32 a long path to the dry hub starts outside the work strip.
    // The order must finish at the wall on the way, without digging stone.
    const { localPlan } = await import("../src/brain.ts");
    const old = home.load();
    old.site.base = [0, 80, 0];
    old.site.marker = [-2, 80, 2];
    const goal = "добудь 2 железной руды";
    old.tasks = [
      { id: 2, goal, plan: localPlan(goal), failures: 0, status: "queued" },
    ];
    home.save(old);
    home.load = HomesteadBot.prototype.load.bind(home);
    await cmd(
      [
        "difficulty peaceful",
        "fill -18 29 1 4 36 16 stone",
        "fill 0 32 5 0 33 13 air",
        "fill -15 32 5 0 33 5 air",
        "setblock 1 33 11 coal_ore",
        "setblock -1 33 9 gold_ore",
        "setblock 1 33 8 copper_ore",
        "setblock -5 33 4 iron_ore",
        "setblock -6 34 5 deepslate_iron_ore",
        "clear LabAtlas",
        "give LabAtlas iron_pickaxe",
        "give LabAtlas torch 20",
        "give LabAtlas bread 4",
        "tp LabAtlas 0.5 32 13.5",
      ].join("\n"),
    );
    let minX = 0;
    const track = () => {
      minX = Math.min(minX, b.entity.position.x);
    };
    b.on("move", track);
    try {
      await workshop(home, ["auto", "30"]);
    } finally {
      b.off("move", track);
    }
    assert.equal(home.load().tasks?.[0].status, "done");
    assert.equal(
      b.inventory.items().find((i) => i.name === "raw_iron")?.count,
      2,
    );
    assert.ok(minX > -10, "passed the vein before mining: " + minX);
    assert.ok(b.inventory.items().some((i) => i.name === "coal"));
    assert.ok(b.inventory.items().some((i) => i.name === "raw_gold"));
    assert.equal(b.blockAt(new Vec3(1, 33, 8))?.name, "copper_ore");
    assert.equal(home.life.cuts, 4);
    console.log("ROUTE_OK", minX, home.life.cuts);
  } else if (process.argv.includes("--order-bootstrap")) {
    const { localPlan } = await import("../src/brain.ts");
    const state = home.load();
    state.site.base = [0, -30, 0];
    state.site.marker = [-2, -30, 2];
    state.site.wood = "oak";
    const descent = Array.from({ length: 12 }, (_, index): [number, number, number] =>
      [10 + index, -29 - index, -3]);
    state.freshMine = { tier: "iron", path: [...descent, [22, -40, -3]] };
    const goal = "добудь 3 железной руды";
    state.tasks = [
      { id: 2, goal, plan: localPlan(goal), failures: 0, status: "queued" },
    ];
    home.save(state);
    home.load = HomesteadBot.prototype.load.bind(home);
    await cmd([
      "time set noon",
      "fill -10 -44 -9 29 -30 11 stone",
      "fill -10 -29 -9 29 -24 11 air",
      "setblock 1 -29 2 crafting_table",
      "setblock 2 -29 0 oak_door[half=lower] strict",
      "setblock 2 -28 0 oak_door[half=upper] strict",
      // Reuse a known dry descent into a gallery with exposed stone and ore.
      ...descent.map(([x, y]) => `fill ${x} ${y} -3 ${x} ${y + 3} -2 air`),
      "fill 22 -40 -3 27 -38 -2 air",
      "fill 24 -40 -1 26 -40 -1 iron_ore",
      "clear LabAtlas",
      "give LabAtlas oak_planks 16",
      "give LabAtlas bread 3",
      "tp LabAtlas 2.5 -29 2.5",
    ].join("\n"));
    assert.ok(!b.inventory.items().some((i) => /pickaxe|torch|raw_iron|cobblestone/.test(i.name)));
    for (let attempt = 0; attempt < 4; attempt++) {
      const task = home.load().tasks?.[0];
      if (task?.status === "done" || task?.status === "blocked") break;
      await workshop(home, ["auto", "40"]);
    }
    const task = home.load().tasks?.[0];
    assert.equal(task?.target, 3);
    assert.equal(task?.status, "done", JSON.stringify(task));
    assert.equal(b.inventory.items().find((i) => i.name === "raw_iron")?.count, 3);
    assert.ok(b.inventory.items().some((i) => i.name === "stone_pickaxe"));
    for (let x = 24; x <= 26; x++) assert.equal(home.read(new Vec3(x, -40, -1)), "air");
    console.log("ORDER_BOOTSTRAP_OK", task.progress);
    assert.ok(b.entity.position.y < state.site.base[1] - 7, "expected the receipt underground");
    await workshop(home, ["farm", "20"]);
    assert.ok(b.entity.position.distanceTo(new Vec3(...state.site.base)) <= 12, "farm work did not return to the homestead");
    assert.equal(b.inventory.items().find((i) => i.name === "raw_iron")?.count, 3);
    console.log("ORDER_RETURN_OK");
  } else if (process.argv.includes("--order")) {
    const { localPlan } = await import("../src/brain.ts");
    const old = home.load();
    old.site.base = [0, -25, 0];
    old.site.marker = [-2, -25, 2];
    const goal = "добудь 2 железной руды";
    old.tasks = [
      { id: 2, goal, plan: localPlan(goal), failures: 0, status: "queued" },
    ];
    home.save(old);
    // Use the real checkpoint loader after creating this isolated home.
    home.load = HomesteadBot.prototype.load.bind(home);
    await cmd(
      [
        "difficulty peaceful",
        "fill -6 -43 -4 10 -36 4 stone",
        "fill 0 -40 0 6 -39 0 air",
        "setblock 3 -40 -1 iron_ore",
        "setblock 5 -40 1 iron_ore",
        "clear LabAtlas",
        "give LabAtlas stone_pickaxe",
        "give LabAtlas torch 10",
        "give LabAtlas bread 4",
        "give LabAtlas raw_iron 1",
        "tp LabAtlas 0.5 -40 0.5",
      ].join("\n"),
    );
    // Under load the client can still show the terrain from before the fill.
    for (let i = 0; i < 100 && !(b.entity.onGround && home.read(new Vec3(3, -40, -1)) === "iron_ore" &&
      home.read(new Vec3(5, -40, 1)) === "iron_ore" && home.read(new Vec3(0, -41, 0)) === "stone"); i++) await delay(100);
    await workshop(home, ["auto", "45"]);
    const job = home.load().tasks?.[0];
    assert.equal(job?.target, 3);
    assert.equal(job?.status, "done");
    assert.equal(
      b.inventory.items().find((i) => i.name === "raw_iron")?.count,
      3,
    );
    assert.equal(home.read(new Vec3(3, -40, -1)), "air");
    assert.equal(home.read(new Vec3(5, -40, 1)), "air");
    console.log("ORDER_OK", job.progress);
  } else if (process.argv.includes("--survey")) {
    const old = home.load();
    old.site.base = [0, -25, 0];
    old.site.marker = [-2, -25, 2];
    home.load = () => old;
    await cmd(
      "fill -6 -43 -4 10 -36 4 stone\n" +
        "fill 0 -40 0 6 -39 0 air\n" +
        "fill 7 -40 -2 9 -39 2 cave_air\n" +
        "fill 6 -40 0 7 -40 0 air\n" +
        "setblock 3 -40 -1 iron_ore\n" +
        "setblock 8 -40 2 iron_ore\n" +
        "clear LabAtlas\n" +
        "give LabAtlas iron_pickaxe\n" +
        "give LabAtlas torch 8\n" +
        "tp LabAtlas 0.5 -40 0.5",
    );
    // Check exploration separately from the two ore acquisitions.
    let explored = false;
    const stop = setInterval(() => {
      if (
        b.entity.position.x >= 7 &&
        b.entity.position.z < 0 &&
        b.inventory.items().some((i) => i.name === "raw_iron" && i.count >= 2)
      )
        explored = true;
    }, 50);
    try {
      await workshop(home, ["mine", "30"]);
    } finally {
      clearInterval(stop);
    }
    assert.ok(
      explored || (b.entity.position.x >= 7 && b.entity.position.z < 0),
      "did not inspect the empty side of the cave",
    );
    const iron = b.inventory
      .items()
      .filter((i) => i.name === "raw_iron")
      .reduce((n, i) => n + i.count, 0);
    assert.ok(iron >= 2, "survey should mine both exposed ores, got " + iron);
    console.log("SURVEY_OK", iron);
  } else if (process.argv.includes("--cave")) {
    const old = home.load();
    old.site.base = [0, -25, 0];
    old.site.marker = [-2, -25, 2];
    home.load = () => old;
    await cmd(
      "fill -5 -44 -4 12 -36 4 stone\nfill -1 -40 -1 8 -38 1 cave_air\nsetblock 8 -40 0 deepslate_diamond_ore\nclear LabAtlas\ngive LabAtlas iron_pickaxe\ngive LabAtlas torch 10\ntp LabAtlas 0.5 -40 0.5",
    );
    await workshop(home, ["cave", "10"]);
    assert.ok(b.inventory.items().some((i) => i.name === "diamond"));
    console.log("CAVE_OK");
  } else if (process.argv.includes("--field")) {
    const { guard } = await import("../src/defense.ts");
    await cmd(
      "difficulty normal\nclear LabAtlas\ntp LabAtlas -12.5 -60 0.5\ngive LabAtlas iron_sword\nsummon husk -10.5 -60 0.5 {NoAI:1b,Health:3.0f}",
    );
    const watch = guard(b, () => true);
    try {
      await delay(400);
      watch.tick();
      assert.ok(!watch.ok());
      assert.ok(b.nearestEntity((e) => e.name === "husk"));
      await cmd(
        "damage LabAtlas 1 minecraft:mob_attack by @e[type=husk,limit=1]",
      );
      await watch.resolve();
      assert.ok(!watch.escaped());
      await delay(1200);
      assert.ok(!b.nearestEntity((e) => e.name === "husk"));
      console.log("DEFENSE_OK");
    } finally {
      watch.close();
      await cmd("difficulty peaceful");
    }
    await cmd(
      "give LabAtlas jungle_log 32\ngive LabAtlas cobblestone 64\ntp LabAtlas -21.5 -60 -1.5",
    );
    await workshop(home, ["estate-plan", "-18", "-60", "0"]);
    await workshop(home, ["estate", "12"]);
    const report = JSON.parse(readFileSync("state/default/estate.json", "utf8"));
    assert.ok(report.placed >= 3);
    await cmd("setblock -18 -60 5 crafting_table");
    await assert.rejects(workshop(home, ["estate", "5"]), /estate conflict/);
    assert.equal(home.read(new Vec3(-18, -60, 5)), "crafting_table");
    console.log("ESTATE_OK", report.placed);
  } else {
    await cmd(
      "clear LabAtlas\ntp LabAtlas 9.5 -60 0.5\ngive LabAtlas stone_axe",
    );
    await cmd(
      "fill 0 -60 0 4 -60 6 jungle_planks\nsetblock 2 -59 0 jungle_door[half=lower]\nsetblock 2 -58 0 jungle_door[half=upper]\nsetblock 1 -59 2 crafting_table\nsetblock 1 -59 3 furnace\nsetblock 3 -59 3 furnace\nsetblock 1 -59 5 chest\nsetblock 3 -59 5 chest\nfill 11 -60 0 11 -57 0 jungle_log\nfill 10 -56 -1 12 -56 1 jungle_leaves[persistent=false,distance=1]",
    );
    await workshop(home, ["timber"]);
    for (let i = 0; i < 4; i++)
      assert.equal(home.read(new Vec3(11, -60 + i, 0)), "air");
    await cmd(
      "tp LabAtlas 2.5 -59 2.5\ngive LabAtlas stick 8\ngive LabAtlas iron_ingot 27\ngive LabAtlas gold_nugget 4",
    );
    if (process.argv.includes("--diamond")) {
      // Equipment targets depend on the profile progression.
      home.progression = "diamond";
      await cmd(
        "give LabAtlas iron_axe\ngive LabAtlas iron_hoe\ngive LabAtlas iron_shovel\ngive LabAtlas iron_sword\ngive LabAtlas stick 22\ngive LabAtlas diamond 35\ngive LabAtlas bread 8\ngive LabAtlas iron_pickaxe\ngive LabAtlas iron_chestplate\ngive LabAtlas iron_boots\ngive LabAtlas iron_helmet\ngive LabAtlas iron_leggings",
      );
      await workshop(home, ["kit", "90"]);
    } else
      await workshop(home, ["forge", "60"]).catch((e) => {
        if (!String(e).includes("mine more iron")) throw e;
      });
    for (const slot of ["head", "torso", "legs", "feet"] as const)
      assert.match(
        b.inventory.slots[b.getEquipmentDestSlot(slot)]?.name ?? "",
        process.argv.includes("--diamond") ? /^diamond_/ : /^iron_/,
      );
    await workshop(home, ["store"]);
    assert.ok(!b.inventory.items().some((i) => i.name === "gold_nugget"));
    console.log("LAB_OK");
  }
} finally {
  b.quit();
}
