import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import type { Skills } from "../src/skills.ts";
import {
  CROPS,
  CROP_LIST,
  chooseFoodCrop,
  tendCrop,
  tendWheat,
  type CropName,
} from "../src/survival.ts";
import { harvestHomeCrop, harvestHomeWheat } from "../src/house-farm.ts";

const v = (x: number, y: number, z: number) => new Vec3(x, y, z);
const up = v(0, 1, 0);

type BlockState = { name: string; age?: number };
type Drop = { name: string; count: number };
type PlotSpec = { at: Vec3; block?: string; age?: number };
type RigOptions = {
  plots: PlotSpec[];
  counts?: Record<string, number>;
  unreachable?: Vec3[];
  spawnDrops?: boolean;
  drops?: Record<string, Drop[]>;
  position?: Vec3;
};

const defaultDrops: Record<string, Drop[]> = {
  wheat: [
    { name: "wheat", count: 1 },
    { name: "wheat_seeds", count: 2 },
  ],
  carrots: [{ name: "carrot", count: 2 }],
  potatoes: [{ name: "potato", count: 2 }],
  beetroots: [
    { name: "beetroot", count: 1 },
    { name: "beetroot_seeds", count: 2 },
  ],
};
const heldBlock: Record<string, string> = {
  wheat_seeds: "wheat",
  carrot: "carrots",
  potato: "potatoes",
  beetroot_seeds: "beetroots",
};

function makeRig(options: RigOptions) {
  const blocks = new Map<string, BlockState>();
  const counts: Record<string, number> = { ...(options.counts ?? {}) };
  const unreachable = new Set((options.unreachable ?? []).map(String));
  const entities: any[] = [];
  const sowed: { at: Vec3; name: string }[] = [];
  let entityId = 0;
  let held = "";
  const change = (name: string, delta: number) => {
    counts[name] = (counts[name] ?? 0) + delta;
  };
  for (const plot of options.plots) {
    blocks.set(plot.at.minus(up).toString(), { name: "farmland" });
    blocks.set(plot.at.toString(), {
      name: plot.block ?? "air",
      age: plot.age ?? 0,
    });
  }
  const blockAt = (position: Vec3) => {
    const state = blocks.get(position.toString()) ?? { name: "air", age: 0 };
    const solid =
      state.name === "farmland" || state.name === "stone" || state.name === "dirt";
    return {
      name: state.name,
      position,
      boundingBox: solid ? "block" : state.name === "air" ? "empty" : "empty",
      getProperties: () => ({ age: String(state.age ?? 0) }),
    };
  };
  const dropFor = (name: string) =>
    options.drops && Object.hasOwn(options.drops, name)
      ? options.drops[name]
      : defaultDrops[name] ?? [];
  const bot: any = {
    entity: {
      position: options.position ?? v(0, 10, 2),
      isInWater: false,
      onGround: true,
      velocity: { x: 0, y: 0, z: 0 },
    },
    health: 20,
    food: 20,
    inventory: {
      items: () =>
        Object.entries(counts)
          .filter(([, count]) => count > 0)
          .map(([name, count]) => ({ name, count })),
      emptySlotCount: () => 27,
    },
    blockAt,
    canDigBlock: (block: { position: Vec3; name: string }) =>
      !unreachable.has(block.position.toString()) && block.name !== "air",
    equip: async (item: { name: string }) => {
      held = item.name;
    },
    dig: async (block: { position: Vec3; name?: string }) => {
      const key = block.position.toString();
      const state = blocks.get(key);
      if (!state) throw Error("missing block");
      blocks.set(key, { name: "air", age: 0 });
      const drops = dropFor(state.name);
      if (options.spawnDrops) {
        for (const drop of drops)
          entities.push({
            name: "item",
            id: ++entityId,
            isValid: true,
            position: block.position.offset(0.5, 0.15, 0.5),
            getDroppedItem: () => drop,
          });
      } else {
        for (const drop of drops) change(drop.name, drop.count);
      }
    },
    activateBlock: async (block: { position: Vec3; name: string }) => {
      if (held.endsWith("_hoe")) {
        blocks.set(block.position.toString(), { name: "farmland" });
        return;
      }
      const cropBlock = heldBlock[held];
      if (!cropBlock) throw Error("not a seed: " + held);
      change(held, -1);
      const cropPos = block.position.offset(0, 1, 0);
      blocks.set(cropPos.toString(), { name: cropBlock, age: 0 });
      sowed.push({ at: cropPos, name: held });
    },
    placeBlock: async (block: { position: Vec3 }, face: Vec3) => {
      const cropBlock = heldBlock[held];
      if (!cropBlock) throw Error("not a seed: " + held);
      change(held, -1);
      const cropPos = block.position.plus(face);
      blocks.set(cropPos.toString(), { name: cropBlock, age: 0 });
      sowed.push({ at: cropPos, name: held });
    },
    nearestEntity: (filter: (entity: any) => boolean) =>
      entities.find((entity) => entity.isValid && filter(entity)) ?? null,
    clearControlStates: () => {},
  };
  const skills: any = {
    b: bot,
    z: {
      build: [-20, 0, -20, 20, 40, 20],
      travel: [-30, -10, -30, 30, 80, 30],
      mine: [-20, 0, -20, 20, 40, 20],
      home: [0, 10, 0],
      dimension: "overworld",
    },
    read: (p: Vec3) => blocks.get(p.toString())?.name ?? "air",
    count: (name: string) => counts[name] ?? 0,
    check: () => {},
    threat: () => false,
    approach: async () => {},
    craft: async (item: string) => {
      if (item === "bread") {
        if ((counts.wheat ?? 0) < 3) throw Error("missing wheat");
        change("wheat", -3);
        change("bread", 1);
      } else if (item.endsWith("_hoe")) throw Error("unexpected hoe craft");
      else throw Error("unexpected craft " + item);
    },
    go: async (goal: any) => {
      if (
        typeof goal?.x === "number" &&
        typeof goal?.y === "number" &&
        typeof goal?.z === "number"
      )
        bot.entity.position = v(goal.x + 0.5, goal.y, goal.z + 0.5);
      for (const entity of entities) {
        if (
          entity.isValid &&
          entity.position.distanceTo(bot.entity.position) < 2
        ) {
          const drop = entity.getDroppedItem();
          change(drop.name, drop.count ?? 1);
          entity.isValid = false;
        }
      }
    },
  };
  return { bot, skills: skills as Skills, blocks, counts, entities, sowed, botRaw: bot };
}

test("typed crop definitions cover wheat, carrots, potatoes and beetroot", () => {
  assert.deepEqual(
    CROP_LIST.map((crop) => ({
      name: crop.name,
      block: crop.block,
      seed: crop.seed,
      produce: crop.produce,
      replant: crop.replant,
      age: crop.age,
    })),
    [
      { name: "wheat", block: "wheat", seed: "wheat_seeds", produce: "wheat", replant: "wheat_seeds", age: 7 },
      { name: "carrot", block: "carrots", seed: "carrot", produce: "carrot", replant: "carrot", age: 7 },
      { name: "potato", block: "potatoes", seed: "potato", produce: "potato", replant: "potato", age: 7 },
      { name: "beetroot", block: "beetroots", seed: "beetroot_seeds", produce: "beetroot", replant: "beetroot_seeds", age: 7 },
    ],
  );
  assert.equal(CROPS.wheat.seedDrop, "wheat_seeds");
  assert.equal(CROPS.beetroot.seedDrop, "beetroot_seeds");
});

test("chooseFoodCrop prefers existing crops, then root seeds, then wheat and keeps a reserve", () => {
  const existing = chooseFoodCrop({
    availableSeeds: { carrot: 4, potato: 3, wheat_seeds: 8 },
    existingCrops: { carrot: 2 },
    foodStock: 5,
    plots: 3,
  })!;
  assert.equal(existing.name, "carrot");
  assert.equal(existing.reason, "existing");
  assert.equal(existing.available, 4);
  assert.equal(existing.reserve, 1);
  assert.equal(existing.reserves.carrot, 1);
  assert.equal(existing.plantable, 3);
  assert.equal(existing.sow, 3);
  assert.equal(existing.existing, 2);

  const root = chooseFoodCrop({
    availableSeeds: { carrot: 3, wheat_seeds: 8 },
    existingCrops: {},
    foodStock: 0,
    plots: 4,
  })!;
  assert.equal(root.name, "carrot");
  assert.equal(root.reason, "root-seed");

  const potato = chooseFoodCrop({
    availableSeeds: { potato: 3, carrot: 4, wheat_seeds: 8 },
    existingCrops: [],
    plots: 2,
  })!;
  assert.equal(potato.name, "potato");

  const wheat = chooseFoodCrop({
    availableSeeds: { wheat_seeds: 5 },
    existingCrops: {},
    plots: 10,
  })!;
  assert.equal(wheat.name, "wheat");
  assert.equal(wheat.reason, "wheat-seed");
  assert.equal(wheat.plantable, 4);
  assert.equal(wheat.sow, 4);

  // Existing wheat does not keep wheat selected when its seed stock is gone
  // and a root crop can be planted safely.
  const rotated = chooseFoodCrop({
    availableSeeds: { carrot: 3 },
    existingCrops: { wheat: 4 },
    foodStock: { wheat: 0, bread: 0 },
    plots: 2,
  })!;
  assert.equal(rotated.name, "carrot");
  assert.equal(rotated.reason, "root-seed");

  const existingWheat = chooseFoodCrop({
    availableSeeds: { wheat_seeds: 4, carrot: 3 },
    existingCrops: { wheat: 4 },
    plots: 2,
  })!;
  assert.equal(existingWheat.name, "wheat");
  assert.equal(existingWheat.reason, "existing");
});

test("chooseFoodCrop never consumes the last seed or produce", () => {
  const lastCarrot = chooseFoodCrop({
    availableSeeds: { carrot: 1 },
    existingCrops: {},
    plots: 4,
  })!;
  assert.equal(lastCarrot.name, "carrot");
  assert.equal(lastCarrot.reason, "reserve");
  assert.equal(lastCarrot.available, 1);
  assert.equal(lastCarrot.plantable, 0);
  assert.equal(lastCarrot.sow, 0);

  const lastWheat = chooseFoodCrop({
    availableSeeds: { wheat_seeds: 1 },
    plots: 3,
  })!;
  assert.equal(lastWheat.name, "wheat");
  assert.equal(lastWheat.plantable, 0);
  assert.equal(lastWheat.sow, 0);

  const twoBeetrootSeeds = chooseFoodCrop({
    availableSeeds: { beetroot_seeds: 2 },
    plots: 5,
  })!;
  assert.equal(twoBeetrootSeeds.name, "beetroot");
  assert.equal(twoBeetrootSeeds.plantable, 1);
  assert.equal(twoBeetrootSeeds.sow, 1);

  assert.equal(
    chooseFoodCrop({ availableSeeds: {}, existingCrops: {}, plots: 3 }),
    null,
  );
});

test("tendCrop harvests and replants carrots, potatoes and beetroot with exact deltas", async () => {
  const cases: {
    block: string;
    crop: CropName;
    produce: string;
    seed: string;
    before: Record<string, number>;
    after: Record<string, number>;
  }[] = [
    {
      block: "carrots",
      crop: "carrot",
      produce: "carrot",
      seed: "carrot",
      before: { carrot: 2 },
      after: { carrot: 3 },
    },
    {
      block: "potatoes",
      crop: "potato",
      produce: "potato",
      seed: "potato",
      before: { potato: 0 },
      after: { potato: 1 },
    },
    {
      block: "beetroots",
      crop: "beetroot",
      produce: "beetroot",
      seed: "beetroot_seeds",
      before: { beetroot: 0, beetroot_seeds: 0 },
      after: { beetroot: 1, beetroot_seeds: 1 },
    },
  ];
  for (const scenario of cases) {
    const plot = v(0, 10, 0);
    const rig = makeRig({
      plots: [{ at: plot, block: scenario.block, age: 7 }],
      counts: { ...scenario.before },
      position: v(0, 10, 2),
    });
    const result = await tendCrop(rig.skills, [plot], scenario.crop, {
      reserve: 1,
      clearPlant: async () => {},
    });
    assert.equal(result.harvested, 1, scenario.crop);
    assert.equal(result.replanted, 1, scenario.crop);
    assert.equal(result.skipped, 0, scenario.crop);
    assert.equal(result.gained, 1, scenario.crop);
    assert.equal(result.changed, true);
    assert.equal(rig.skills.read(plot), scenario.block);
    assert.equal(rig.bot.blockAt(plot).getProperties().age, "0");
    for (const [item, count] of Object.entries(scenario.after))
      assert.equal(rig.skills.count(item), count, `${scenario.crop} ${item}`);
    const expectedDeltas: Record<string, number> = {};
    for (const item of new Set([scenario.produce, scenario.seed])) {
      const delta =
        (scenario.after[item] ?? 0) - (scenario.before[item] ?? 0);
      if (delta !== 0) expectedDeltas[item] = delta;
    }
    assert.deepEqual(result.deltas, expectedDeltas);
    assert.equal(result.byCrop[scenario.crop].harvested, 1);
    assert.equal(result.byCrop[scenario.crop].replanted, 1);
    assert.equal(result.byCrop[scenario.crop].gained, 1);
  }
});

test("tendCrop plants only stock above the reserve and skips empty plots without seeds", async () => {
  const plots = [v(0, 10, 0), v(0, 10, 2), v(0, 10, 4)];
  const reserveRig = makeRig({
    plots: plots.map((at) => ({ at })),
    counts: { carrot: 2 },
    position: v(0, 10, -2),
  });
  const reserved = await tendCrop(reserveRig.skills, plots, "carrot", {
    reserve: 1,
  });
  assert.equal(reserved.replanted, 1);
  assert.equal(reserved.skipped, 2);
  assert.equal(reserved.harvested, 0);
  assert.equal(reserved.gained, 0);
  assert.deepEqual(reserved.deltas, { carrot: -1 });
  assert.equal(reserveRig.skills.count("carrot"), 1);
  assert.equal(reserveRig.skills.read(plots[0]), "carrots");
  assert.equal(reserveRig.skills.read(plots[1]), "air");
  assert.equal(reserveRig.skills.read(plots[2]), "air");

  const noSeedPlot = v(0, 10, 0);
  const noSeeds = makeRig({ plots: [{ at: noSeedPlot }], counts: {} });
  const skipped = await tendCrop(noSeeds.skills, [noSeedPlot], "potato");
  assert.equal(skipped.replanted, 0);
  assert.equal(skipped.skipped, 1);
  assert.equal(skipped.changed, false);
  assert.equal(noSeeds.skills.read(noSeedPlot), "air");
});

test("mixed planting rotates from root seeds to wheat while preserving both reserves", async () => {
  const plots = [v(0, 10, 0), v(0, 10, 2), v(0, 10, 4)];
  const rig = makeRig({
    plots: plots.map((at) => ({ at })),
    counts: { carrot: 2, wheat_seeds: 2 },
    position: v(0, 10, -2),
  });
  const result = await tendCrop(rig.skills, plots, { crop: "mixed", reserve: 1 });
  assert.equal(result.replanted, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.byCrop.carrot.replanted, 1);
  assert.equal(result.byCrop.wheat.replanted, 1);
  assert.equal(rig.skills.read(plots[0]), "carrots");
  assert.equal(rig.skills.read(plots[1]), "wheat");
  assert.equal(rig.skills.read(plots[2]), "air");
  assert.equal(rig.skills.count("carrot"), 1);
  assert.equal(rig.skills.count("wheat_seeds"), 1);
  assert.equal(result.gained, 0);
  assert.deepEqual(result.deltas, { carrot: -1, wheat_seeds: -1 });
});

test("tendCrop skips immature and unreachable plots and harvests every mature crop", async () => {
  const ripe = v(0, 10, 0);
  const immature = v(0, 10, 2);
  const unreachable = v(0, 10, 4);
  const rig = makeRig({
    plots: [
      { at: ripe, block: "potatoes", age: 7 },
      { at: immature, block: "potatoes", age: 4 },
      { at: unreachable, block: "carrots", age: 7 },
    ],
    counts: {},
    unreachable: [unreachable],
  });
  const result = await tendCrop(rig.skills, [ripe, immature, unreachable], {
    reserve: 1,
  });
  assert.equal(result.harvested, 1);
  assert.equal(result.replanted, 1);
  assert.equal(result.skipped, 2);
  assert.equal(result.gained, 1);
  assert.equal(rig.skills.read(ripe), "potatoes");
  assert.equal(rig.bot.blockAt(ripe).getProperties().age, "0");
  assert.equal(rig.skills.read(immature), "potatoes");
  assert.equal(rig.bot.blockAt(immature).getProperties().age, "4");
  assert.equal(rig.skills.read(unreachable), "carrots");
  assert.equal(rig.skills.count("potato"), 1);
  assert.equal(rig.skills.count("carrot"), 0);
  assert.equal(result.byCrop.potato.skipped, 1);
  assert.equal(result.byCrop.carrot.skipped, 1);
});

test("mixed crop field harvests wheat, carrots and potatoes and skips immature beetroot", async () => {
  const plots = {
    wheat: v(0, 10, 0),
    carrot: v(0, 10, 2),
    potato: v(0, 10, 4),
    beetroot: v(0, 10, 6),
  };
  const rig = makeRig({
    plots: [
      { at: plots.wheat, block: "wheat", age: 7 },
      { at: plots.carrot, block: "carrots", age: 7 },
      { at: plots.potato, block: "potatoes", age: 7 },
      { at: plots.beetroot, block: "beetroots", age: 2 },
    ],
    counts: {},
  });
  const result = await tendCrop(rig.skills, Object.values(plots), {
    crop: "mixed",
    reserve: 1,
  });
  assert.equal(result.harvested, 3);
  assert.equal(result.replanted, 3);
  assert.equal(result.skipped, 1);
  assert.equal(result.gained, 3);
  assert.deepEqual(result.deltas, {
    wheat: 1,
    wheat_seeds: 1,
    carrot: 1,
    potato: 1,
  });
  assert.equal(rig.skills.read(plots.wheat), "wheat");
  assert.equal(rig.skills.read(plots.carrot), "carrots");
  assert.equal(rig.skills.read(plots.potato), "potatoes");
  assert.equal(rig.skills.read(plots.beetroot), "beetroots");
  assert.equal(rig.skills.count("wheat"), 1);
  assert.equal(rig.skills.count("wheat_seeds"), 1);
  assert.equal(rig.skills.count("carrot"), 1);
  assert.equal(rig.skills.count("potato"), 1);
  assert.equal(rig.skills.count("beetroot"), 0);
  assert.equal(rig.skills.count("beetroot_seeds"), 0);
  for (const crop of ["wheat", "carrot", "potato"] as const) {
    assert.equal(result.byCrop[crop].harvested, 1);
    assert.equal(result.byCrop[crop].replanted, 1);
    assert.equal(result.byCrop[crop].gained, 1);
  }
  assert.equal(result.byCrop.beetroot.skipped, 1);
});

test("tendCrop collects real dropped items before replanting", async () => {
  const plot = v(0, 10, 0);
  const rig = makeRig({
    plots: [{ at: plot, block: "carrots", age: 7 }],
    counts: {},
    spawnDrops: true,
    position: v(0, 10, 2),
  });
  const result = await tendCrop(rig.skills, [plot], "carrot");
  assert.equal(result.harvested, 1);
  assert.equal(result.replanted, 1);
  assert.equal(result.gained, 1);
  assert.equal(rig.skills.count("carrot"), 1);
  assert.equal(rig.skills.read(plot), "carrots");
  assert.ok(rig.entities.every((entity) => !entity.isValid));
});

test("beetroot without seeds is harvested but not replanted from its produce", async () => {
  const plot = v(0, 10, 0);
  const rig = makeRig({
    plots: [{ at: plot, block: "beetroots", age: 7 }],
    counts: {},
    drops: { beetroots: [{ name: "beetroot", count: 1 }] },
  });
  const result = await tendCrop(rig.skills, [plot], "beetroot");
  assert.equal(result.harvested, 1);
  assert.equal(result.replanted, 0);
  assert.equal(result.unplanted, 1);
  assert.equal(result.skipped, 0);
  assert.equal(result.gained, 1);
  assert.equal(rig.skills.read(plot), "air");
  assert.equal(rig.skills.count("beetroot"), 1);
  assert.equal(rig.skills.count("beetroot_seeds"), 0);
});

test("legacy tendWheat keeps its harvest, replant and bread sequence", async () => {
  const plot = v(0, 10, 0);
  const rig = makeRig({
    plots: [{ at: plot, block: "wheat", age: 7 }],
    counts: { wheat: 2, wheat_seeds: 0 },
    position: v(0, 10, 2),
  });
  const events: string[] = [];
  const work = () =>
    tendWheat(
      rig.skills,
      [plot],
      0,
      async () => {},
      (kind) => events.push(kind),
    );
  assert.equal(await work(), true);
  assert.equal(rig.skills.read(plot), "wheat");
  assert.equal(rig.bot.blockAt(plot).getProperties().age, "0");
  assert.equal(rig.skills.count("wheat"), 3);
  assert.equal(rig.skills.count("wheat_seeds"), 1);
  assert.equal(await work(), true);
  assert.equal(rig.skills.count("bread"), 1);
  assert.equal(rig.skills.count("wheat"), 0);
  assert.equal(await work(), false);
  assert.deepEqual(events, ["harvest", "sow", "bread"]);
  // Legacy wheat can still plant the only seed on an empty plot.
  const empty = v(0, 10, 2);
  const single = makeRig({
    plots: [{ at: empty }],
    counts: { wheat_seeds: 2 },
  });
  assert.equal(
    await tendWheat(single.skills, [empty], 10, async () => {}, () => {}),
    true,
  );
  assert.equal(single.skills.count("wheat_seeds"), 1);
});

test("harvestHomeCrop harvests and replants home plots and harvestHomeWheat keeps its result shape", async () => {
  const plot = v(0, 10, 0);
  const standFloor = v(1, 9, 0);
  const carrot = makeRig({
    plots: [{ at: plot, block: "carrots", age: 7 }],
    counts: {},
    position: v(1.5, 10, 0.5),
  });
  carrot.blocks.set(standFloor.toString(), { name: "stone" });
  const cooldowns = new Map<string, number>();
  const result = await harvestHomeCrop({
    skills: carrot.skills,
    plots: [[0, 10, 0]],
    allowed: () => true,
    cooldowns,
    limit: 5,
    deadline: Date.now() + 5000,
    halted: () => false,
    origin: plot,
    radius: 8,
    reserve: 1,
  });
  assert.equal(result.harvested, 1);
  assert.equal(result.replanted, 1);
  assert.equal(result.skipped, 0);
  assert.equal(result.cleared, 0);
  assert.equal(result.gained, 1);
  assert.deepEqual(result.deltas, { carrot: 1 });
  assert.equal(carrot.skills.read(plot), "carrots");
  assert.equal(carrot.bot.blockAt(plot).getProperties().age, "0");
  assert.equal(carrot.skills.count("carrot"), 1);

  const wheat = makeRig({
    plots: [{ at: plot, block: "wheat", age: 7 }],
    counts: { wheat: 0, wheat_seeds: 1 },
    position: v(1.5, 10, 0.5),
  });
  wheat.blocks.set(standFloor.toString(), { name: "stone" });
  const legacy = await harvestHomeWheat({
    skills: wheat.skills,
    plots: [[0, 10, 0]],
    allowed: () => true,
    cooldowns: new Map(),
    limit: 5,
    deadline: Date.now() + 5000,
    halted: () => false,
    origin: plot,
    radius: 8,
  });
  assert.deepEqual(Object.keys(legacy).sort(), [
    "cleared",
    "gained",
    "harvested",
    "replanted",
    "skipped",
  ]);
  assert.deepEqual(legacy, {
    harvested: 1,
    cleared: 0,
    replanted: 1,
    skipped: 0,
    gained: 1,
  });
  assert.equal(wheat.skills.count("wheat_seeds"), 2);
  assert.equal(wheat.skills.count("wheat"), 1);
  assert.equal(wheat.skills.read(plot), "wheat");
});

test("harvestHomeCrop clears footprint crops without replanting and skips immature plots", async () => {
  const mature = v(0, 10, 0);
  const immature = v(0, 10, 2);
  const rig = makeRig({
    plots: [
      { at: mature, block: "carrots", age: 7 },
      { at: immature, block: "potatoes", age: 3 },
    ],
    counts: {},
    position: v(1.5, 10, 0.5),
  });
  rig.blocks.set(v(1, 9, 0).toString(), { name: "stone" });
  const result = await harvestHomeCrop({
    skills: rig.skills,
    plots: [
      [0, 10, 0],
      [0, 10, 2],
    ],
    allowed: () => true,
    cooldowns: new Map(),
    deadline: Date.now() + 5000,
    halted: () => false,
    origin: mature,
    radius: 8,
    clear: (p) => p.equals(mature),
  });
  assert.equal(result.harvested, 1);
  assert.equal(result.cleared, 0);
  assert.equal(result.replanted, 0);
  assert.equal(result.skipped, 1);
  assert.equal(result.gained, 2);
  assert.deepEqual(result.deltas, { carrot: 2 });
  assert.equal(rig.skills.count("carrot"), 2);
  assert.equal(rig.skills.read(mature), "air");
  assert.equal(rig.skills.read(immature), "potatoes");
  assert.equal(result.byCrop.carrot.harvested, 1);
  assert.equal(result.byCrop.potato.skipped, 1);
});
