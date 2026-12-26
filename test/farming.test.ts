import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import {
  FarmingError,
  breedAnimals,
  fishBatch,
  fishOnce,
  harvestStalkCrop,
  harvestSweetBerryBush,
  plantSapling,
  plantStalkCrop,
  plantSweetBerries,
  planRenewableFarms,
  planTimberCycle,
  replantSaplings,
  shearSheep,
  type RenewableFarmInput,
} from "../src/farming.ts";

const v = (x: number, y: number, z: number) => new Vec3(x, y, z);
const up = v(0, 1, 0);

type BlockState = {
  name: string;
  age?: number;
  metadata?: number;
  light?: number;
  skyLight?: number;
  boundingBox?: string;
  waterlogged?: boolean;
  persistent?: boolean;
  properties?: Record<string, unknown>;
  [key: string]: any;
};

type EnvOptions = {
  counts?: Record<string, number>;
  groundY?: number;
  groundName?: string;
  position?: Vec3;
  fullInventory?: boolean;
  heldName?: string | null;
  durability?: Record<
    string,
    { maxDurability?: number; durabilityUsed?: number }
  >;
  onApproach?: (env: Env, point: Vec3, reach?: number) => unknown;
  onCheck?: (env: Env) => unknown;
};

type Env = {
  bot: any;
  skills: any;
  counts: Record<string, number>;
  entities: Record<string, any>;
  add(name: string, count?: number): void;
  remove(name: string, count?: number): void;
  setBlock(
    point: Vec3,
    nameOrState: string | BlockState,
    extra?: Partial<BlockState>,
  ): BlockState;
  blockState(point: Vec3): BlockState;
  blockName(point: Vec3): string | undefined;
  addEntity(entity: any): any;
  heldName(): string | undefined;
  calls: {
    equip: { name?: string; dest?: string }[];
    activateItem: number;
    deactivate: number;
    clearStates: number;
    activateEntity: any[];
    activateBlock: any[];
    placeBlock: any[];
    dig: any[];
    approach: Vec3[];
    checks: number;
    place: any[];
    findBlocks: any[];
  };
};

const AIR = new Set(["air", "cave_air", "void_air"]);
const EMPTY_BOX = new Set([
  "air",
  "cave_air",
  "void_air",
  "water",
  "flowing_water",
  "lava",
  "flowing_lava",
  "fire",
  "soul_fire",
  "short_grass",
  "tall_grass",
  "fern",
  "large_fern",
  "dead_bush",
  "snow",
  "sweet_berry_bush",
  "sugar_cane",
  "bamboo",
  "bamboo_sapling",
  "wheat",
  "carrots",
  "potatoes",
  "beetroots",
  "melon_stem",
  "pumpkin_stem",
  "brown_mushroom",
  "red_mushroom",
  "dandelion",
  "poppy",
]);

const keyOf = (p: Vec3) =>
  `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

function createEnv(options: EnvOptions = {}): Env {
  const counts: Record<string, number> = { ...(options.counts ?? {}) };
  const states = new Map<string, BlockState>();
  const entities: Record<string, any> = {};
  let nextEntityId = 100;
  let heldNameValue: string | null = options.heldName ?? null;
  const groundY = options.groundY;
  const groundName = options.groundName ?? "grass_block";
  const calls: Env["calls"] = {
    equip: [],
    activateItem: 0,
    deactivate: 0,
    clearStates: 0,
    activateEntity: [],
    activateBlock: [],
    placeBlock: [],
    dig: [],
    approach: [],
    checks: 0,
    place: [],
    findBlocks: [],
  };

  const ids = new Map<string, number>();
  let nextId = 1000;
  function hashId(kind: string, name: string) {
    const key = `${kind}:${name}`;
    if (!ids.has(key)) ids.set(key, nextId++);
    return ids.get(key)!;
  }

  const blockState = (point: Vec3): BlockState => {
    const pos = new Vec3(
      Math.floor(point.x),
      Math.floor(point.y),
      Math.floor(point.z),
    );
    const stored = states.get(keyOf(pos));
    if (stored) return stored;
    if (groundY !== undefined && pos.y < groundY)
      return {
        name: groundName,
        light: 0,
        skyLight: 15,
        boundingBox: "block",
      };
    return { name: "air", light: 0, skyLight: 15, boundingBox: "empty" };
  };

  const makeBlock = (point: Vec3) => {
    const pos = new Vec3(
      Math.floor(point.x),
      Math.floor(point.y),
      Math.floor(point.z),
    );
    const state = blockState(pos);
    const box =
      state.boundingBox ??
      (EMPTY_BOX.has(state.name) ? "empty" : "block");
    return {
      name: state.name,
      position: pos,
      boundingBox: box,
      metadata: state.metadata ?? 0,
      light: state.light ?? 0,
      skyLight: state.skyLight ?? 15,
      getProperties: () => {
        const props: Record<string, any> = {
          ...(state.properties ?? {}),
        };
        if (state.age !== undefined) props.age = String(state.age);
        if (state.waterlogged !== undefined)
          props.waterlogged = String(state.waterlogged);
        if (state.persistent !== undefined)
          props.persistent = state.persistent;
        return props;
      },
    };
  };

  const items = () => {
    const out: any[] = [];
    let slot = 0;
    for (const [name, count] of Object.entries(counts)) {
      if (count <= 0) continue;
      const durability = options.durability?.[name];
      out.push({
        name,
        count,
        type: hashId("item", name),
        slot,
        stackSize:
          name === "fishing_rod" || name === "shears" || name === "bucket"
            ? 1
            : 64,
        ...(durability ?? {}),
      });
      slot++;
    }
    return out;
  };

  const registryMap = (kind: string) =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== "string") return undefined;
          return { id: hashId(kind, prop), name: prop };
        },
        has() {
          return true;
        },
        getOwnPropertyDescriptor(_target, prop) {
          if (typeof prop !== "string") return undefined;
          return {
            enumerable: true,
            configurable: true,
            value: { id: hashId(kind, prop), name: prop },
          };
        },
      },
    );

  const env = {
    counts,
    entities,
    calls,
    add(name: string, count = 1) {
      counts[name] = (counts[name] ?? 0) + count;
    },
    remove(name: string, count = 1) {
      const next = (counts[name] ?? 0) - count;
      if (next <= 0) delete counts[name];
      else counts[name] = next;
    },
    setBlock(
      point: Vec3,
      nameOrState: string | BlockState,
      extra: Partial<BlockState> = {},
    ) {
      const state: BlockState =
        typeof nameOrState === "string"
          ? { name: nameOrState, ...extra }
          : { ...nameOrState, ...extra };
      states.set(keyOf(point), state);
      return state;
    },
    blockState,
    blockName(point: Vec3) {
      const name = blockState(point).name;
      return name || undefined;
    },
    addEntity(entity: any) {
      if (entity.id === undefined) entity.id = nextEntityId++;
      entities[entity.id] = entity;
      return entity;
    },
    heldName() {
      return heldNameValue ?? undefined;
    },
  } as Env;

  const bot: any = new EventEmitter();
  Object.assign(bot, {
    entity: { position: options.position ?? v(0, 64, 0), isInWater: false },
    game: { dimension: "overworld" },
    version: "26.1",
    health: 20,
    food: 20,
    time: { timeOfDay: 1000 },
    experience: { points: 0, level: 0, progress: 0 },
    entities,
    registry: {
      itemsByName: registryMap("item"),
      blocksByName: registryMap("block"),
    },
    inventory: {
      items,
      emptySlotCount: () => (options.fullInventory ? 0 : 27),
      slots: [],
    },
    blockAt: (point: Vec3) => makeBlock(point),
    dig: async (block: any) => {
      calls.dig.push(block);
    },
    canDigBlock: () => true,
    equip: async (item: any, dest?: string) => {
      calls.equip.push({ name: item?.name, dest });
      heldNameValue = item?.name ?? null;
      return true;
    },
    activateItem: async () => {
      calls.activateItem++;
    },
    deactivateItem: () => {
      calls.deactivate++;
    },
    clearControlStates: () => {
      calls.clearStates++;
    },
    activateEntity: async (entity: any) => {
      calls.activateEntity.push(entity);
    },
    activateBlock: async (block: any, face: any) => {
      calls.activateBlock.push({ block, face });
    },
    placeBlock: async (block: any, face: any) => {
      calls.placeBlock.push({ block, face });
    },
    nearestEntity: (filter: (entity: any) => boolean) => {
      for (const entity of Object.values(entities)) {
        if (entity?.isValid === false) continue;
        try {
          if (filter(entity)) return entity;
        } catch {
          // ignore predicate errors in the fake
        }
      }
      return null;
    },
    findBlocks: (query: any) => {
      calls.findBlocks.push(query);
      const matching = query?.matching;
      const maxDistance = Number(query?.maxDistance ?? 32);
      const limit = Number(query?.count ?? 64);
      const out: Vec3[] = [];
      for (const [key, state] of states) {
        const [x, y, z] = key.split(",").map(Number);
        const point = new Vec3(x, y, z);
        if (
          bot.entity.position.distanceTo(point) > maxDistance
        )
          continue;
        const block = makeBlock(point);
        let matches = false;
        if (typeof matching === "function") matches = !!matching(block);
        else {
          const list = Array.isArray(matching) ? matching : [matching];
          matches = list.includes(hashId("block", state.name));
        }
        if (!matches) continue;
        if (
          typeof query?.useExtraInfo === "function" &&
          !query.useExtraInfo(block)
        )
          continue;
        out.push(point);
        if (out.length >= limit) break;
      }
      return out;
    },
  });
  Object.defineProperty(bot, "heldItem", {
    configurable: true,
    get() {
      if (!heldNameValue) return null;
      return {
        name: heldNameValue,
        count: counts[heldNameValue] ?? 1,
        type: hashId("item", heldNameValue),
        slot: 0,
        stackSize:
          heldNameValue === "fishing_rod" ||
          heldNameValue === "shears" ||
          heldNameValue === "bucket"
            ? 1
            : 64,
      };
    },
  });

  const skills: any = {
    b: bot,
    check: () => {
      calls.checks++;
      return options.onCheck?.(env);
    },
    count: (name: string) => counts[name] ?? 0,
    read: (point: Vec3) => blockState(point).name,
    approach: async (point: Vec3, reach?: number) => {
      calls.approach.push(point);
      return options.onApproach?.(env, point, reach);
    },
  };
  env.bot = bot;
  env.skills = skills;
  return env;
}

function appendColumn(
  env: Env,
  base: Vec3,
  names: readonly string[],
) {
  for (let i = 0; i < names.length; i++)
    env.setBlock(base.offset(0, i, 0), names[i]);
}

async function expectFarmingError(
  promise: Promise<unknown>,
  code: string,
  pattern?: RegExp,
) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(
      error instanceof FarmingError,
      `expected FarmingError, got ${String(error)}`,
    );
    assert.equal(error.code, code, error.message);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

function expectSyncFarmingError(fn: () => unknown, code: string) {
  assert.throws(fn, (error: unknown) => {
    assert.ok(
      error instanceof FarmingError,
      `expected FarmingError, got ${String(error)}`,
    );
    assert.equal(error.code, code, error.message);
    return true;
  });
}

function fishingEnv(extra: Partial<EnvOptions> = {}) {
  const env = createEnv({
    groundY: 64,
    counts: { fishing_rod: 1, sword: 1, ...(extra.counts ?? {}) },
    heldName: extra.heldName ?? "sword",
    ...extra,
  });
  env.setBlock(v(3, 63, 0), "water");
  return {
    env,
    water: [v(3, 63, 0)],
    stand: [v(0, 64, 0)],
  };
}

// ---------------------------------------------------------------------------
// Fishing
// ---------------------------------------------------------------------------

test("fishOnce uses native fish() and verifies inventory gain, cleanup and held restoration", async () => {
  const { env, water, stand } = fishingEnv();
  env.bot.fish = async () => {
    env.add("cod", 1);
    return { name: "cod" };
  };
  const receipt = await fishOnce(env.skills, {
    water,
    stand,
    pollMs: 1,
    castTimeoutMs: 50,
    settleMs: 20,
  });
  assert.equal(receipt.casts, 1);
  assert.deepEqual(receipt.caught, { cod: 1 });
  assert.deepEqual(receipt.delta, { cod: 1 });
  assert.ok(receipt.elapsedMs >= 0);
  assert.equal(
    env.calls.equip.some((call) => call.name === "fishing_rod"),
    true,
  );
  assert.equal(env.heldName(), "sword");
  assert.ok(env.calls.deactivate >= 1);
  assert.ok(env.calls.clearStates >= 1);
});

test("fishOnce manual cast/reel waits for observeBite and verifies catch", async () => {
  const { env, water, stand } = fishingEnv();
  env.bot.activateItem = async () => {
    env.calls.activateItem++;
    if (env.calls.activateItem === 2) env.add("salmon", 1);
  };
  env.addEntity({
    id: 77,
    name: "fishing_bobber",
    isValid: true,
    position: v(3.5, 63.5, 0.5),
  });
  let seenBobber: number | undefined;
  const receipt = await fishOnce(env.skills, {
    water,
    stand,
    pollMs: 1,
    castTimeoutMs: 50,
    settleMs: 20,
    observeBite: ({ bobber }) => {
      seenBobber = bobber?.id;
      return true;
    },
  });
  assert.equal(seenBobber, 77);
  assert.equal(env.calls.activateItem, 2);
  assert.deepEqual(receipt.caught, { salmon: 1 });
  assert.deepEqual(receipt.delta, { salmon: 1 });
  assert.ok(env.calls.deactivate >= 1);
});

test("fishOnce manual observes bobber biting metadata and reels", async () => {
  const { env, water, stand } = fishingEnv();
  env.bot.activateItem = async () => {
    env.calls.activateItem++;
    if (env.calls.activateItem === 1) {
      env.addEntity({
        id: 78,
        name: "fishing_bobber",
        isValid: true,
        position: v(3.5, 63.5, 0.5),
        metadata: { biting: true },
      });
    } else env.add("cod", 1);
  };
  const receipt = await fishOnce(env.skills, {
    water,
    stand,
    pollMs: 1,
    castTimeoutMs: 20,
    settleMs: 20,
  });
  assert.equal(env.calls.activateItem, 2);
  assert.deepEqual(receipt.caught, { cod: 1 });
});

test("fishOnce finds water through findBlocks and derives a safe shore stand", async () => {
  const env = createEnv({
    groundY: 64,
    counts: { fishing_rod: 1, sword: 1 },
    heldName: "sword",
  });
  env.setBlock(v(3, 63, 0), "water");
  env.bot.fish = async () => {
    env.add("cod", 1);
    return { name: "cod" };
  };
  const receipt = await fishOnce(env.bot, {
    pollMs: 1,
    castTimeoutMs: 50,
    settleMs: 20,
  });
  assert.deepEqual(receipt.caught, { cod: 1 });
  assert.ok(env.calls.findBlocks.length >= 1);
  assert.equal(env.heldName(), "sword");
});

test("fishOnce reports missing rod, no water, full inventory, unsafe and unauthorized preconditions", async () => {
  {
    const env = createEnv({
      groundY: 64,
      counts: { fishing_rod: 0 },
    });
    env.setBlock(v(3, 63, 0), "water");
    await expectFarmingError(
      fishOnce(env.skills, {
        water: [v(3, 63, 0)],
        stand: [v(0, 64, 0)],
        pollMs: 1,
      }),
      "missing_rod",
    );
  }
  {
    const env = createEnv({
      groundY: 64,
      counts: { fishing_rod: 1 },
    });
    await expectFarmingError(
      fishOnce(env.skills, {
        water: [],
        pollMs: 1,
      }),
      "no_water",
    );
  }
  {
    const { env } = fishingEnv({ fullInventory: true });
    let cast = 0;
    env.bot.fish = async () => {
      cast++;
      env.add("cod", 1);
      return { name: "cod" };
    };
    await expectFarmingError(
      fishOnce(env.skills, {
        water: [v(3, 63, 0)],
        stand: [v(0, 64, 0)],
        pollMs: 1,
      }),
      "inventory_full",
    );
    assert.equal(cast, 0);
  }
  {
    const { env } = fishingEnv();
    env.setBlock(v(0, 63, 0), "lava");
    await expectFarmingError(
      fishOnce(env.skills, {
        water: [v(3, 63, 0)],
        stand: [v(0, 64, 0)],
        pollMs: 1,
      }),
      "unsafe",
    );
  }
  {
    const { env, stand } = fishingEnv();
    await expectFarmingError(
      fishOnce(env.skills, {
        water: [v(10, 63, 0)],
        stand,
        zone: [-1, 60, -1, 1, 80, 1],
        pollMs: 1,
      }),
      "unauthorized",
    );
  }
});

test("fishOnce timeout and signal cancellation deactivate the rod and restore held item", async () => {
  {
    const { env, water, stand } = fishingEnv();
    env.bot.fish = () => new Promise(() => {});
    await expectFarmingError(
      fishOnce(env.skills, {
        water,
        stand,
        pollMs: 1,
        castTimeoutMs: 5,
        settleMs: 5,
      }),
      "timeout",
    );
    assert.ok(env.calls.deactivate >= 1);
    assert.equal(env.heldName(), "sword");
  }
  {
    const { env, water, stand } = fishingEnv();
    env.bot.activateItem = async () => {
      env.calls.activateItem++;
    };
    const controller = new AbortController();
    let polls = 0;
    await expectFarmingError(
      fishOnce(env.skills, {
        water,
        stand,
        signal: controller.signal,
        pollMs: 1,
        castTimeoutMs: 100,
        observeBite: () => {
          polls++;
          if (polls === 1) controller.abort();
          return false;
        },
      }),
      "cancelled",
    );
    assert.ok(env.calls.deactivate >= 1);
    assert.equal(env.heldName(), "sword");
  }
});

test("fishOnce lease check cancellation and failed verification never report success", async () => {
  {
    const { env, water, stand } = fishingEnv();
    env.bot.activateItem = async () => {
      env.calls.activateItem++;
    };
    let leased = true;
    let leaseChecks = 0;
    await expectFarmingError(
      fishOnce(env.skills, {
        water,
        stand,
        pollMs: 1,
        castTimeoutMs: 50,
        lease: {
          check() {
            leaseChecks++;
            if (!leased) throw new Error("lease lost");
          },
        },
        observeBite: () => {
          leased = false;
          return false;
        },
      }),
      "cancelled",
    );
    assert.ok(leaseChecks >= 2);
    assert.ok(env.calls.deactivate >= 1);
    assert.equal(env.heldName(), "sword");
  }
  {
    const { env, water, stand } = fishingEnv();
    env.bot.fish = async () => ({ name: "cod" });
    await expectFarmingError(
      fishOnce(env.skills, {
        water,
        stand,
        pollMs: 1,
        castTimeoutMs: 20,
        settleMs: 5,
      }),
      "unverified",
    );
    assert.ok(env.calls.deactivate >= 1);
    assert.equal(env.heldName(), "sword");
  }
});

test("fishing actors accept Bot, Skills-like and wrapper shapes while preserving check receivers", async () => {
  const env = createEnv({
    groundY: 64,
    counts: { fishing_rod: 1 },
  });
  env.setBlock(v(3, 63, 0), "water");
  env.bot.fish = async () => {
    env.add("cod", 1);
    return { name: "cod" };
  };
  let skillsChecks = 0;
  let wrapperChecks = 0;
  let leaseChecks = 0;
  const skills = {
    b: env.bot,
    check() {
      assert.equal(this, skills);
      skillsChecks++;
    },
    approach: async () => {},
    count: (name: string) => env.counts[name] ?? 0,
    read: (point: Vec3) => env.blockState(point).name,
  };
  const actor = {
    bot: env.bot,
    skills,
    check() {
      assert.equal(this, actor);
      wrapperChecks++;
    },
  };
  const lease = {
    check() {
      assert.equal(this, lease);
      leaseChecks++;
    },
  };
  const receipt = await fishOnce(actor as any, {
    water: [v(3, 63, 0)],
    stand: [v(0, 64, 0)],
    lease,
    pollMs: 1,
    castTimeoutMs: 20,
    settleMs: 20,
  });
  assert.deepEqual(receipt.caught, { cod: 1 });
  assert.ok(skillsChecks > 0);
  assert.ok(wrapperChecks > 0);
  assert.ok(leaseChecks > 0);
  env.bot.fish = async () => {
    env.add("cod", 1);
    return { name: "cod" };
  };
  const direct = await fishOnce(env.bot, {
    water: [v(3, 63, 0)],
    stand: [v(0, 64, 0)],
    pollMs: 1,
    castTimeoutMs: 20,
    settleMs: 20,
  });
  assert.deepEqual(direct.caught, { cod: 1 });
});

test("fishBatch accumulates verified casts and rejects invalid counts", async () => {
  const { env, water, stand } = fishingEnv();
  env.bot.fish = async () => {
    env.add("cod", 1);
    return { name: "cod" };
  };
  const receipt = await fishBatch(env.skills, 2, {
    water,
    stand,
    pollMs: 1,
    castTimeoutMs: 50,
    settleMs: 20,
  });
  assert.equal(receipt.casts, 2);
  assert.deepEqual(receipt.caught, { cod: 2 });
  assert.deepEqual(receipt.delta, { cod: 2 });
  await expectFarmingError(
    fishBatch(env.skills, 0, { water, stand }),
    "invalid_request",
  );
});

// ---------------------------------------------------------------------------
// Animal breeding and shearing
// ---------------------------------------------------------------------------

function addAnimal(
  env: Env,
  name: string,
  id: number,
  position: Vec3,
  extra: Record<string, unknown> = {},
) {
  return env.addEntity({
    id,
    name,
    position,
    isValid: true,
    ...extra,
  });
}

test("breedAnimals confirms food consumption, offspring entity, cleanup and held restore", async () => {
  const env = createEnv({
    groundY: 64,
    counts: { wheat: 2, bread: 1 },
    heldName: "bread",
  });
  addAnimal(env, "cow", 11, v(2, 64, 0));
  addAnimal(env, "cow", 12, v(2, 64, 2));
  let feeds = 0;
  env.bot.activateEntity = async (entity: any) => {
    env.calls.activateEntity.push(entity);
    env.remove("wheat", 1);
    feeds++;
    if (feeds === 2)
      addAnimal(env, "cow", 99, v(2, 64, 1), { isBaby: true });
  };
  const receipt = await breedAnimals(env.skills, {
    pollMs: 1,
    feedTimeoutMs: 20,
    birthTimeoutMs: 20,
    minHealth: 10,
    minFood: 10,
  });
  assert.equal(receipt.species, "cow");
  assert.deepEqual(receipt.consumed, { wheat: 2 });
  assert.equal(receipt.offspringId, 99);
  assert.deepEqual(receipt.parentIds, [11, 12]);
  assert.equal(receipt.verified, true);
  assert.deepEqual(receipt.evidence, ["food_consumed", "offspring_entity"]);
  assert.equal(env.calls.activateEntity.length, 2);
  assert.ok(env.calls.deactivate >= 1);
  assert.equal(env.heldName(), "bread");
});

test("breedAnimals accepts species-specific food, love metadata, XP events and configured species", async () => {
  {
    const env = createEnv({ groundY: 64, counts: { potato: 2 } });
    addAnimal(env, "pig", 21, v(2, 64, 0));
    addAnimal(env, "pig", 22, v(2, 64, 2));
    env.bot.activateEntity = async (entity: any) => {
      env.calls.activateEntity.push(entity);
      env.remove("potato", 1);
      entity.metadata = { in_love: true };
    };
    const receipt = await breedAnimals(env.skills, {
      species: ["pig"],
      pollMs: 1,
      feedTimeoutMs: 20,
      birthTimeoutMs: 20,
    });
    assert.equal(receipt.species, "pig");
    assert.deepEqual(receipt.consumed, { potato: 2 });
    assert.equal(receipt.offspringId, undefined);
    assert.ok(receipt.evidence.includes("love_metadata"));
    assert.equal(receipt.verified, true);
  }
  {
    const env = createEnv({ groundY: 64, counts: { dandelion: 2 } });
    addAnimal(env, "rabbit", 31, v(2, 64, 0));
    addAnimal(env, "rabbit", 32, v(2, 64, 2));
    env.bot.activateEntity = async (entity: any) => {
      env.calls.activateEntity.push(entity);
      env.remove("dandelion", 1);
      if (env.calls.activateEntity.length === 2) {
        env.bot.experience.points += 1;
        env.bot.emit("experience");
      }
    };
    const receipt = await breedAnimals(env.skills, {
      species: "rabbit",
      pollMs: 1,
      feedTimeoutMs: 20,
      birthTimeoutMs: 20,
    });
    assert.equal(receipt.species, "rabbit");
    assert.deepEqual(receipt.consumed, { dandelion: 2 });
    assert.ok(receipt.evidence.includes("xp_event"));
    assert.equal(receipt.verified, true);
  }
});

test("breedAnimals ignores babies and cooldown animals when selecting a pair", async () => {
  const env = createEnv({ groundY: 64, counts: { wheat: 4 } });
  addAnimal(env, "cow", 1, v(2, 64, 0));
  addAnimal(env, "cow", 2, v(3, 64, 0), { isBaby: true });
  addAnimal(env, "cow", 3, v(4, 64, 0), {
    breedingCooldownUntil: Date.now() + 60_000,
  });
  await expectFarmingError(
    breedAnimals(env.skills, {
      pollMs: 1,
      feedTimeoutMs: 10,
      birthTimeoutMs: 10,
    }),
    "missing_animal",
  );
  assert.equal(env.calls.activateEntity.length, 0);

  addAnimal(env, "cow", 4, v(2, 64, 2));
  env.bot.activateEntity = async (entity: any) => {
    env.calls.activateEntity.push(entity);
    env.remove("wheat", 1);
    entity.inLove = true;
  };
  const receipt = await breedAnimals(env.skills, {
    pollMs: 1,
    feedTimeoutMs: 20,
    birthTimeoutMs: 20,
  });
  assert.deepEqual(receipt.parentIds, [1, 4]);
  assert.equal(receipt.species, "cow");
});

test("breedAnimals fails honestly on missing food, unsafe context, unauthorized area and unverified result", async () => {
  {
    const env = createEnv({ groundY: 64, counts: { carrot: 5 } });
    addAnimal(env, "cow", 1, v(2, 64, 0));
    addAnimal(env, "cow", 2, v(2, 64, 2));
    await expectFarmingError(
      breedAnimals(env.skills, {
        pollMs: 1,
        feedTimeoutMs: 10,
        birthTimeoutMs: 10,
      }),
      "missing_food",
    );
  }
  {
    const env = createEnv({ groundY: 64, counts: { wheat: 2 } });
    addAnimal(env, "cow", 1, v(2, 64, 0));
    addAnimal(env, "cow", 2, v(3, 64, 0));
    await expectFarmingError(
      breedAnimals(env.skills, {
        species: ["pig"],
        pollMs: 1,
      }),
      "missing_animal",
    );
    await expectFarmingError(
      breedAnimals(env.skills, {
        species: ["cow"],
        zone: [8, 60, 8, 10, 80, 10],
        pollMs: 1,
      }),
      "unauthorized",
    );
    await expectFarmingError(
      breedAnimals(env.skills, {
        species: ["cow"],
        isSafe: (point, role) => role !== "animal",
        pollMs: 1,
      }),
      "unsafe",
    );
  }
  {
    const env = createEnv({ groundY: 64, counts: { wheat: 2 } });
    env.bot.health = 5;
    env.bot.food = 5;
    addAnimal(env, "cow", 1, v(2, 64, 0));
    addAnimal(env, "cow", 2, v(2, 64, 2));
    await expectFarmingError(
      breedAnimals(env.skills, {
        species: ["cow"],
        minHealth: 12,
        pollMs: 1,
      }),
      "unsafe",
    );
    env.bot.health = 20;
    await expectFarmingError(
      breedAnimals(env.skills, {
        species: ["cow"],
        minFood: 10,
        pollMs: 1,
      }),
      "unsafe",
    );
    env.bot.food = 20;
    await expectFarmingError(
      breedAnimals(env.skills, {
        species: ["cow"],
        isThreat: () => true,
        pollMs: 1,
      }),
      "unsafe",
    );
  }
  {
    const env = createEnv({
      groundY: 64,
      counts: { wheat: 2, bread: 1 },
      heldName: "bread",
    });
    addAnimal(env, "cow", 1, v(2, 64, 0));
    addAnimal(env, "cow", 2, v(2, 64, 2));
    env.bot.activateEntity = async (entity: any) => {
      env.calls.activateEntity.push(entity);
      env.remove("wheat", 1);
    };
    await expectFarmingError(
      breedAnimals(env.skills, {
        species: ["cow"],
        pollMs: 1,
        feedTimeoutMs: 20,
        birthTimeoutMs: 5,
      }),
      "unverified",
    );
    assert.ok(env.calls.deactivate >= 1);
    assert.equal(env.heldName(), "bread");
  }
  {
    const env = createEnv({ groundY: 64, counts: { wheat: 2 } });
    addAnimal(env, "cow", 1, v(2, 64, 0));
    addAnimal(env, "cow", 2, v(2, 64, 2));
    env.bot.activateEntity = async (entity: any) => {
      env.calls.activateEntity.push(entity);
      // Clicked but nothing consumed: must not be reported as success.
    };
    await expectFarmingError(
      breedAnimals(env.skills, {
        species: ["cow"],
        pollMs: 1,
        feedTimeoutMs: 5,
        birthTimeoutMs: 5,
      }),
      "unverified",
    );
  }
});

test("breedAnimals cancellation after first feeding cleans up and preserves inventory", async () => {
  const env = createEnv({ groundY: 64, counts: { wheat: 2 } });
  addAnimal(env, "cow", 1, v(2, 64, 0));
  addAnimal(env, "cow", 2, v(2, 64, 2));
  const controller = new AbortController();
  env.bot.activateEntity = async (entity: any) => {
    env.calls.activateEntity.push(entity);
    env.remove("wheat", 1);
    controller.abort();
  };
  await expectFarmingError(
    breedAnimals(env.skills, {
      species: ["cow"],
      signal: controller.signal,
      pollMs: 1,
      feedTimeoutMs: 20,
      birthTimeoutMs: 20,
    }),
    "cancelled",
  );
  assert.equal(env.calls.activateEntity.length, 1);
  assert.equal(env.counts.wheat, 1);
  assert.ok(env.calls.deactivate >= 1);
});

test("shearSheep verifies wool delta and sheared metadata, preserves shears and restores held item", async () => {
  const env = createEnv({
    groundY: 64,
    counts: { shears: 2, sword: 1 },
    heldName: "sword",
    durability: {
      shears: { maxDurability: 238, durabilityUsed: 10 },
    },
  });
  const sheep = addAnimal(env, "sheep", 41, v(2, 64, 0));
  env.bot.activateEntity = async (entity: any) => {
    env.calls.activateEntity.push(entity);
    entity.sheared = true;
    env.add("white_wool", 1);
  };
  const receipt = await shearSheep(env.skills, {
    pollMs: 1,
    settleTimeoutMs: 20,
  });
  assert.equal(receipt.sheepId, 41);
  assert.equal(receipt.sheared, 1);
  assert.deepEqual(receipt.wool, { white_wool: 1 });
  assert.deepEqual(receipt.delta, { white_wool: 1 });
  assert.equal(receipt.verified, true);
  assert.ok(receipt.evidence.includes("wool_inventory_delta"));
  assert.ok(receipt.evidence.includes("sheared_metadata"));
  assert.equal(env.counts.shears, 2);
  assert.equal(env.heldName(), "sword");
  assert.ok(env.calls.deactivate >= 1);
  assert.equal(sheep.sheared, true);
});

test("shearSheep accepts sheared metadata alone, rejects missing tools/animals/sheared sheep and unsafe areas", async () => {
  {
    const env = createEnv({ groundY: 64, counts: { shears: 1 } });
    const sheep = addAnimal(env, "sheep", 51, v(2, 64, 0));
    env.bot.activateEntity = async (entity: any) => {
      env.calls.activateEntity.push(entity);
      entity.sheared = true;
    };
    const receipt = await shearSheep(env.skills, {
      pollMs: 1,
      settleTimeoutMs: 20,
    });
    assert.equal(receipt.sheepId, 51);
    assert.deepEqual(receipt.wool, {});
    assert.deepEqual(receipt.evidence, ["sheared_metadata"]);
    assert.equal(receipt.verified, true);
    assert.equal(sheep.sheared, true);
  }
  {
    const env = createEnv({ groundY: 64, counts: {} });
    addAnimal(env, "sheep", 52, v(2, 64, 0));
    await expectFarmingError(
      shearSheep(env.skills, { pollMs: 1 }),
      "missing_tool",
    );
  }
  {
    const env = createEnv({
      groundY: 64,
      counts: { shears: 1 },
      durability: {
        shears: { maxDurability: 10, durabilityUsed: 10 },
      },
    });
    addAnimal(env, "sheep", 53, v(2, 64, 0));
    await expectFarmingError(
      shearSheep(env.skills, { pollMs: 1 }),
      "missing_tool",
    );
  }
  {
    const env = createEnv({ groundY: 64, counts: { shears: 1 } });
    await expectFarmingError(
      shearSheep(env.skills, { pollMs: 1 }),
      "missing_animal",
    );
    addAnimal(env, "sheep", 54, v(2, 64, 0), { sheared: true });
    await expectFarmingError(
      shearSheep(env.skills, { pollMs: 1 }),
      "missing_animal",
    );
  }
  {
    const env = createEnv({ groundY: 64, counts: { shears: 1 } });
    addAnimal(env, "sheep", 55, v(2, 64, 0));
    await expectFarmingError(
      shearSheep(env.skills, {
        zone: [8, 60, 8, 10, 80, 10],
        pollMs: 1,
      }),
      "unauthorized",
    );
    await expectFarmingError(
      shearSheep(env.skills, {
        isSafe: (point, role) => role !== "animal",
        pollMs: 1,
      }),
      "unsafe",
    );
  }
});

test("shearSheep fails unverified/full inventory without false receipts and cleans up", async () => {
  {
    const env = createEnv({
      groundY: 64,
      counts: { shears: 1, sword: 1 },
      heldName: "sword",
    });
    addAnimal(env, "sheep", 61, v(2, 64, 0));
    env.bot.activateEntity = async (entity: any) => {
      env.calls.activateEntity.push(entity);
    };
    await expectFarmingError(
      shearSheep(env.skills, {
        pollMs: 1,
        settleTimeoutMs: 5,
      }),
      "unverified",
    );
    assert.ok(env.calls.deactivate >= 1);
    assert.equal(env.heldName(), "sword");
  }
  {
    const env = createEnv({
      groundY: 64,
      counts: { shears: 1 },
      fullInventory: true,
    });
    addAnimal(env, "sheep", 62, v(2, 64, 0));
    env.bot.activateEntity = async (entity: any) => {
      env.calls.activateEntity.push(entity);
    };
    await expectFarmingError(
      shearSheep(env.skills, {
        pollMs: 1,
        settleTimeoutMs: 5,
      }),
      "inventory_full",
    );
    assert.ok(env.calls.deactivate >= 1);
  }
});

// ---------------------------------------------------------------------------
// Sapling and timber cycle
// ---------------------------------------------------------------------------

test("plantSapling plants via equip+activateBlock and verifies reserve, block and inventory delta", async () => {
  const env = createEnv({
    groundY: 64,
    counts: { oak_sapling: 3, sword: 1 },
    heldName: "sword",
  });
  const spot = v(2, 64, 0);
  env.bot.activateBlock = async (block: any, face: any) => {
    env.calls.activateBlock.push({ block, face });
    assert.equal(block.name, "grass_block");
    assert.equal(face.toString(), up.toString());
    const held = env.heldName();
    assert.equal(held, "oak_sapling");
    env.remove("oak_sapling", 1);
    env.setBlock(spot, "oak_sapling");
  };
  const receipt = await plantSapling(env.skills, "oak", {
    spot,
    reserve: 1,
    pollMs: 1,
    placeTimeoutMs: 20,
  });
  assert.equal(receipt.species, "oak");
  assert.equal(receipt.sapling, "oak_sapling");
  assert.equal(receipt.planted, 1);
  assert.deepEqual(receipt.spot, [2, 64, 0]);
  assert.deepEqual(receipt.consumed, { oak_sapling: 1 });
  assert.deepEqual(receipt.delta, { oak_sapling: -1 });
  assert.equal(receipt.block, "oak_sapling");
  assert.equal(receipt.verified, true);
  assert.deepEqual(receipt.evidence, [
    "block_placed",
    "inventory_consumed",
  ]);
  assert.equal(env.counts.oak_sapling, 2);
  assert.equal(env.heldName(), "sword");
  assert.ok(env.calls.deactivate >= 1);
});

test("plantSapling respects reserve and validates soil, air, headroom, light, authorization and safety", async () => {
  {
    const env = createEnv({ groundY: 64, counts: { oak_sapling: 1 } });
    let activated = 0;
    env.bot.activateBlock = async () => {
      activated++;
    };
    await expectFarmingError(
      plantSapling(env.skills, "oak", {
        spot: v(2, 64, 0),
        reserve: 1,
        pollMs: 1,
      }),
      "missing_sapling",
    );
    assert.equal(activated, 0);
    await expectFarmingError(
      plantSapling(env.skills, "oak", {
        spot: v(2, 64, 0),
        reserve: 1,
        zone: [-1, 60, -1, 1, 80, 1],
        pollMs: 1,
      }),
      "missing_sapling",
    );
  }
  {
    const env = createEnv({ groundY: 64, counts: { oak_sapling: 3 } });
    env.bot.activateBlock = async (block: any, face: any) => {
      const target = block.position.plus(face);
      const item = env.heldName();
      assert.equal(item, "oak_sapling");
      env.remove("oak_sapling", 1);
      env.setBlock(target, "oak_sapling");
    };
    // Reserve 0 allows planting the last sapling.
    const receipt = await plantSapling(env.skills, "oak", {
      spot: v(2, 64, 0),
      reserve: 0,
      pollMs: 1,
      placeTimeoutMs: 20,
    });
    assert.equal(receipt.verified, true);
  }
  {
    const env = createEnv({ groundY: 64, counts: { oak_sapling: 4 } });
    // Bad soil.
    const badSoil = v(2, 64, 1);
    env.setBlock(v(2, 63, 1), "stone");
    await expectFarmingError(
      plantSapling(env.skills, "oak", {
        spot: badSoil,
        reserve: 1,
        pollMs: 1,
      }),
      "no_spot",
    );
    // Occupied spot.
    const occupied = v(3, 64, 0);
    env.setBlock(occupied, "stone");
    await expectFarmingError(
      plantSapling(env.skills, "oak", {
        spot: occupied,
        reserve: 1,
        pollMs: 1,
      }),
      "no_spot",
    );
    // Insufficient headroom.
    const lowRoof = v(4, 64, 0);
    env.setBlock(lowRoof.plus(up), "stone");
    await expectFarmingError(
      plantSapling(env.skills, "oak", {
        spot: lowRoof,
        reserve: 1,
        pollMs: 1,
      }),
      "no_spot",
    );
    // Dark spot.
    const dark = v(5, 64, 0);
    env.setBlock(dark, {
      name: "air",
      light: 0,
      skyLight: 2,
      boundingBox: "empty",
    });
    await expectFarmingError(
      plantSapling(env.skills, "oak", {
        spot: dark,
        reserve: 1,
        pollMs: 1,
      }),
      "no_spot",
    );
    // Unauthorized zone.
    await expectFarmingError(
      plantSapling(env.skills, "oak", {
        spot: v(2, 64, 0),
        reserve: 1,
        zone: [-1, 60, -1, 1, 80, 1],
        pollMs: 1,
      }),
      "unauthorized",
    );
    // Safety callback rejects spot.
    await expectFarmingError(
      plantSapling(env.skills, "oak", {
        spot: v(2, 64, 0),
        reserve: 1,
        isSafe: (_point, role) => role !== "spot",
        pollMs: 1,
      }),
      "unsafe",
    );
  }
});

test("plantSapling uses Skills.place when available", async () => {
  const env = createEnv({ groundY: 64, counts: { oak_sapling: 2 } });
  env.skills.place = async (spot: Vec3, name: string, expected?: string) => {
    env.calls.place.push({ spot, name, expected });
    env.remove(name, 1);
    env.setBlock(spot, expected ?? name);
  };
  const receipt = await plantSapling(env.skills, "oak", {
    spot: v(2, 64, 0),
    reserve: 1,
    pollMs: 1,
    placeTimeoutMs: 20,
  });
  assert.equal(env.calls.place.length, 1);
  assert.equal(env.calls.place[0].name, "oak_sapling");
  assert.equal(env.calls.place[0].expected, "oak_sapling");
  assert.equal(receipt.block, "oak_sapling");
  assert.equal(receipt.verified, true);
  assert.equal(env.counts.oak_sapling, 1);
});

test("replantSaplings batches species while preserving per-species reserve", async () => {
  const env = createEnv({
    groundY: 64,
    counts: { oak_sapling: 3, birch_sapling: 2, sword: 1 },
    heldName: "sword",
  });
  env.bot.activateBlock = async (block: any, face: any) => {
    const target = block.position.plus(face);
    const item = env.heldName();
    assert.ok(item && item.endsWith("_sapling"));
    env.remove(item, 1);
    env.setBlock(target, item);
  };
  const spots = [v(2, 64, 0), v(3, 64, 0), v(4, 64, 0), v(2, 64, 2)];
  const receipt = await replantSaplings(env.skills, {
    spots,
    reserve: 1,
    count: 10,
    pollMs: 1,
    placeTimeoutMs: 20,
  });
  assert.equal(receipt.planted, 3);
  assert.deepEqual(receipt.bySpecies, { oak: 2, birch: 1 });
  assert.deepEqual(receipt.consumed, {
    oak_sapling: 2,
    birch_sapling: 1,
  });
  assert.equal(receipt.spots.length, 3);
  assert.equal(receipt.receipts.length, 3);
  assert.equal(receipt.verified, true);
  assert.equal(env.counts.oak_sapling, 1);
  assert.equal(env.counts.birch_sapling, 1);
  assert.equal(env.heldName(), "sword");
  await expectFarmingError(
    replantSaplings(env.skills, {
      spots: [v(6, 64, 0)],
      reserve: 1,
      pollMs: 1,
    }),
    "missing_sapling",
  );
});

test("planTimberCycle computes reserve, harvest and plant counts deterministically", () => {
  const plan = planTimberCycle(
    { oak_sapling: 3, birch_sapling: 1 },
    {
      trees: { oak: 2, birch: 1, spruce: 1 },
      planted: { birch: 1 },
      plantSites: 2,
    },
  );
  assert.equal(plan.reserve.oak, 1);
  assert.equal(plan.saplings.oak, 3);
  assert.equal(plan.plantable.oak, 2);
  assert.equal(plan.harvest.oak, 2);
  assert.equal(plan.plant.oak, 2);
  assert.equal(plan.harvest.birch, 1);
  assert.equal(plan.plant.birch, 0);
  assert.equal(plan.harvest.spruce, 0);
  assert.equal(plan.harvestTotal, 3);
  assert.equal(plan.plantTotal, 2);
  assert.equal(plan.feasible, true);
  assert.ok(
    plan.reasons.some((reason) => reason.includes("preserve spruce")),
  );
  assert.ok(
    plan.actions.some(
      (action) =>
        action.kind === "acquire_sapling" && action.species === "spruce",
    ),
  );
  assert.deepEqual(
    planTimberCycle(
      { oak_sapling: 3, birch_sapling: 1 },
      {
        trees: { oak: 2, birch: 1, spruce: 1 },
        planted: { birch: 1 },
        plantSites: 2,
      },
    ),
    plan,
  );

  const reserved = planTimberCycle(
    { oak_sapling: 1 },
    { plantSites: 4 },
  );
  assert.equal(reserved.plant.oak, 0);
  assert.equal(reserved.feasible, false);
  assert.ok(reserved.reasons.includes("sapling stock is fully reserved"));

  const noSites = planTimberCycle(
    { oak_sapling: 3 },
    { trees: { oak: 1 } },
  );
  assert.equal(noSites.plant.oak, 0);
  assert.equal(noSites.harvest.oak, 1);
  assert.ok(noSites.reasons.includes("plant_sites_not_surveyed"));
});

// ---------------------------------------------------------------------------
// Sweet berries, sugar cane and bamboo executors
// ---------------------------------------------------------------------------

test("plantSweetBerries and harvestSweetBerryBush provide verified receipts", async () => {
  {
    const env = createEnv({
      groundY: 64,
      counts: { sweet_berries: 2 },
    });
    const spot = v(2, 64, 0);
    env.bot.activateBlock = async (block: any, face: any) => {
      const item = env.heldName();
      assert.equal(item, "sweet_berries");
      env.remove("sweet_berries", 1);
      env.setBlock(block.position.plus(face), "sweet_berry_bush", {
        age: 0,
      });
    };
    const receipt = await plantSweetBerries(env.skills, {
      spot,
      reserve: 1,
      pollMs: 1,
      placeTimeoutMs: 20,
    });
    assert.equal(receipt.planted, 1);
    assert.equal(receipt.item, "sweet_berries");
    assert.equal(receipt.block, "sweet_berry_bush");
    assert.deepEqual(receipt.consumed, { sweet_berries: 1 });
    assert.equal(receipt.verified, true);
    assert.equal(env.blockName(spot), "sweet_berry_bush");
    await expectFarmingError(
      plantSweetBerries(env.skills, {
        spot: v(3, 64, 0),
        reserve: 1,
        pollMs: 1,
      }),
      "missing_seed",
    );
  }
  {
    const env = createEnv({ groundY: 64, counts: {} });
    const bush = env.setBlock(v(2, 64, 0), "sweet_berry_bush", {
      age: 3,
    });
    env.bot.activateBlock = async (block: any) => {
      assert.equal(block.name, "sweet_berry_bush");
      bush.age = 1;
      env.add("sweet_berries", 2);
    };
    const receipt = await harvestSweetBerryBush(env.skills, {
      spots: [v(2, 64, 0)],
      minAge: 2,
      pollMs: 1,
      settleTimeoutMs: 20,
    });
    assert.equal(receipt.harvested, 1);
    assert.equal(receipt.berries, 2);
    assert.deepEqual(receipt.delta, { sweet_berries: 2 });
    assert.deepEqual(receipt.bushes, [
      { spot: [2, 64, 0], berries: 2, ageBefore: 3, ageAfter: 1 },
    ]);
    assert.equal(receipt.verified, true);
    assert.ok(receipt.evidence.includes("inventory_delta"));
    assert.ok(receipt.evidence.includes("bush_age_reset"));
    assert.ok(env.calls.deactivate >= 1);
  }
});

test("harvestSweetBerryBush rejects immature, unsafe, unauthorized, full inventory and unverifiable harvests", async () => {
  {
    const env = createEnv({ groundY: 64 });
    env.setBlock(v(2, 64, 0), "sweet_berry_bush", { age: 1 });
    await expectFarmingError(
      harvestSweetBerryBush(env.skills, {
        spots: [v(2, 64, 0)],
        minAge: 2,
        pollMs: 1,
      }),
      "not_ready",
    );
    env.setBlock(v(3, 64, 0), "sweet_berry_bush", { age: 3 });
    await expectFarmingError(
      harvestSweetBerryBush(env.skills, {
        spots: [v(3, 64, 0)],
        zone: [8, 60, 8, 10, 80, 10],
        pollMs: 1,
      }),
      "unauthorized",
    );
    await expectFarmingError(
      harvestSweetBerryBush(env.skills, {
        spots: [v(3, 64, 0)],
        isSafe: (_point, role) => role !== "bush",
        pollMs: 1,
      }),
      "unsafe",
    );
  }
  {
    const env = createEnv({ groundY: 64, fullInventory: true });
    env.setBlock(v(2, 64, 0), "sweet_berry_bush", { age: 3 });
    let activated = 0;
    env.bot.activateBlock = async () => {
      activated++;
    };
    await expectFarmingError(
      harvestSweetBerryBush(env.skills, {
        spots: [v(2, 64, 0)],
        pollMs: 1,
      }),
      "inventory_full",
    );
    assert.equal(activated, 0);
  }
  {
    const env = createEnv({ groundY: 64 });
    const bush = env.setBlock(v(2, 64, 0), "sweet_berry_bush", {
      age: 3,
    });
    env.bot.activateBlock = async () => {
      bush.age = 1;
    };
    await expectFarmingError(
      harvestSweetBerryBush(env.skills, {
        spots: [v(2, 64, 0)],
        pollMs: 1,
        settleTimeoutMs: 5,
      }),
      "unverified",
    );
    assert.ok(env.calls.deactivate >= 1);
  }
});

test("plantStalkCrop plants sugar cane and bamboo with water/soil/block verification", async () => {
  {
    const env = createEnv({
      groundY: 64,
      counts: { sugar_cane: 2, sword: 1 },
      heldName: "sword",
    });
    env.setBlock(v(2, 63, 0), "sand");
    env.setBlock(v(2, 63, 1), "water");
    const spot = v(2, 64, 0);
    env.bot.activateBlock = async (block: any, face: any) => {
      assert.equal(block.name, "sand");
      assert.equal(env.heldName(), "sugar_cane");
      env.remove("sugar_cane", 1);
      env.setBlock(block.position.plus(face), "sugar_cane");
    };
    const receipt = await plantStalkCrop(env.skills, "sugar_cane", {
      spot,
      reserve: 1,
      pollMs: 1,
      placeTimeoutMs: 20,
    });
    assert.equal(receipt.crop, "sugar_cane");
    assert.equal(receipt.block, "sugar_cane");
    assert.deepEqual(receipt.consumed, { sugar_cane: 1 });
    assert.equal(receipt.verified, true);
    assert.equal(env.heldName(), "sword");
    assert.equal(env.counts.sugar_cane, 1);
  }
  {
    const env = createEnv({
      groundY: 64,
      counts: { sugar_cane: 2 },
    });
    env.setBlock(v(2, 63, 0), "sand");
    await expectFarmingError(
      plantStalkCrop(env.skills, "sugar_cane", {
        spot: v(2, 64, 0),
        reserve: 1,
        pollMs: 1,
      }),
      "no_water",
    );
  }
  {
    const env = createEnv({
      groundY: 64,
      counts: { bamboo: 2 },
    });
    const spot = v(2, 64, 0);
    env.bot.activateBlock = async (block: any, face: any) => {
      assert.equal(env.heldName(), "bamboo");
      env.remove("bamboo", 1);
      env.setBlock(block.position.plus(face), "bamboo_sapling");
    };
    const receipt = await plantStalkCrop(env.skills, "bamboo", {
      spot,
      reserve: 1,
      pollMs: 1,
      placeTimeoutMs: 20,
    });
    assert.equal(receipt.crop, "bamboo");
    assert.equal(receipt.block, "bamboo_sapling");
    assert.deepEqual(receipt.consumed, { bamboo: 1 });
    assert.equal(receipt.verified, true);
  }
});

test("harvestStalkCrop breaks upper stalk blocks leaving the base and verifies gain", async () => {
  const env = createEnv({ groundY: 64 });
  const base = v(2, 64, 0);
  appendColumn(env, base, ["sugar_cane", "sugar_cane", "sugar_cane"]);
  env.bot.dig = async (block: any) => {
    env.calls.dig.push(block);
    const pos = block.position;
    // Realistic cascade: breaking the cell above the base removes it and above.
    for (let y = pos.y; y <= base.y + 2; y++)
      env.setBlock(v(base.x, y, base.z), "air");
    env.add("sugar_cane", 2);
  };
  const receipt = await harvestStalkCrop(env.skills, "sugar_cane", {
    spots: [base],
    settleTimeoutMs: 20,
    pollMs: 1,
  });
  assert.equal(receipt.crop, "sugar_cane");
  assert.equal(receipt.harvested, 2);
  assert.equal(receipt.gained, 2);
  assert.equal(receipt.replanted, 0);
  assert.deepEqual(receipt.delta, { sugar_cane: 2 });
  assert.deepEqual(receipt.stalks, [
    { base: [2, 64, 0], broken: 2, gained: 2, replanted: false },
  ]);
  assert.equal(receipt.verified, true);
  assert.ok(receipt.evidence.includes("blocks_broken"));
  assert.ok(receipt.evidence.includes("inventory_gain"));
  assert.ok(receipt.evidence.includes("base_kept"));
  assert.equal(env.blockName(base), "sugar_cane");
  assert.equal(env.blockName(v(2, 65, 0)), "air");
});

test("harvestStalkCrop can break and replant the base with verified net inventory delta", async () => {
  const env = createEnv({ groundY: 64 });
  const base = v(2, 64, 0);
  env.setBlock(v(2, 63, 1), "water");
  appendColumn(env, base, ["sugar_cane", "sugar_cane"]);
  env.bot.dig = async (block: any) => {
    env.calls.dig.push(block);
    const pos = block.position;
    env.setBlock(pos, "air");
    if (pos.y > base.y) env.setBlock(v(base.x, base.y + 1, base.z), "air");
    env.add("sugar_cane", 1);
  };
  env.bot.activateBlock = async (block: any, face: any) => {
    assert.equal(env.heldName(), "sugar_cane");
    env.remove("sugar_cane", 1);
    env.setBlock(block.position.plus(face), "sugar_cane");
  };
  const receipt = await harvestStalkCrop(env.skills, "sugar_cane", {
    spots: [base],
    replant: true,
    settleTimeoutMs: 20,
    pollMs: 1,
    placeTimeoutMs: 20,
  });
  assert.equal(receipt.harvested, 2);
  assert.equal(receipt.gained, 2);
  assert.equal(receipt.replanted, 1);
  assert.deepEqual(receipt.delta, { sugar_cane: 1 });
  assert.deepEqual(receipt.stalks, [
    { base: [2, 64, 0], broken: 2, gained: 2, replanted: true },
  ]);
  assert.ok(receipt.evidence.includes("replanted"));
  assert.equal(env.counts.sugar_cane, 1);
  assert.equal(env.blockName(base), "sugar_cane");
});

test("harvestStalkCrop rejects short stalks, unauthorized stalks and unverified gains", async () => {
  {
    const env = createEnv({ groundY: 64 });
    const base = v(2, 64, 0);
    env.setBlock(base, "sugar_cane");
    await expectFarmingError(
      harvestStalkCrop(env.skills, "sugar_cane", {
        spots: [base],
        pollMs: 1,
      }),
      "not_ready",
    );
  }
  {
    const env = createEnv({ groundY: 64 });
    const base = v(2, 64, 0);
    appendColumn(env, base, ["bamboo", "bamboo"]);
    await expectFarmingError(
      harvestStalkCrop(env.skills, "bamboo", {
        spots: [base],
        zone: [8, 60, 8, 10, 80, 10],
        pollMs: 1,
      }),
      "unauthorized",
    );
  }
  {
    const env = createEnv({ groundY: 64 });
    const base = v(2, 64, 0);
    appendColumn(env, base, ["bamboo", "bamboo"]);
    env.bot.dig = async (block: any) => {
      env.calls.dig.push(block);
      env.setBlock(block.position, "air");
    };
    await expectFarmingError(
      harvestStalkCrop(env.skills, "bamboo", {
        spots: [base],
        pollMs: 1,
        settleTimeoutMs: 5,
      }),
      "unverified",
    );
  }
});

// ---------------------------------------------------------------------------
// Renewable farm planner
// ---------------------------------------------------------------------------

function completeFarmInput(): RenewableFarmInput {
  return {
    version: "26.1",
    stock: {
      sweet_berries: 2,
      sugar_cane: 2,
      bamboo: 2,
      melon_seeds: 2,
      pumpkin_seeds: 2,
      brown_mushroom: 2,
      wheat_seeds: 4,
      carrot: 4,
      potato: 4,
      beetroot_seeds: 4,
      wheat: 6,
      oak_sapling: 3,
      fishing_rod: 1,
      shears: 1,
      wooden_pickaxe: 1,
      wooden_hoe: 1,
      cobblestone: 8,
      stone: 8,
    },
    blocks: {
      dirt: 8,
      grass_block: 8,
      farmland: 8,
      water: 8,
      lava: 2,
      oak_log: 2,
    },
    water: { count: 8, adjacent: true, hydrated: true },
    lava: { count: 2 },
    light: 10,
    zone: [-10, 60, -10, 10, 80, 10],
    authorized: true,
    safe: true,
    space: {
      width: 8,
      length: 8,
      height: 6,
      area: 64,
      clear: true,
    },
    shore: { present: true, safe: true, authorized: true },
    animals: { cow: 2, sheep: 2 },
  };
}

test("planRenewableFarms ranks all supported families from complete observed facts", () => {
  const plan = planRenewableFarms(completeFarmInput());
  assert.equal(plan.version, "26.1");
  assert.equal(plan.versionKnown, true);
  assert.equal(plan.registryChecked, false);
  assert.equal(plan.authorized, true);
  assert.equal(plan.options.length, 14);
  assert.deepEqual(plan.unavailable, []);
  assert.deepEqual(plan.feasible, plan.options.map((option) => option.family));
  assert.equal(plan.best, "wheat");
  for (let i = 0; i < plan.options.length; i++) {
    const option = plan.options[i];
    assert.equal(option.rank, i + 1);
    assert.equal(option.feasible, true);
    assert.equal(option.status, "feasible");
    assert.deepEqual(option.reasons, []);
    assert.ok(option.checks.every((check) => check.satisfied));
    assert.ok(option.mechanics.length > 20);
    assert.ok(option.versionNotes.length > 20);
    assert.equal(option.executable, option.executors.length > 0);
    assert.ok(option.requires && typeof option.requires === "object");
  }
  const byFamily = Object.fromEntries(
    plan.options.map((option) => [option.family, option]),
  );
  for (const family of [
    "sweet_berries",
    "sugar_cane",
    "bamboo",
    "melon",
    "pumpkin",
    "mushroom",
    "cobblestone_generator",
    "wheat",
    "carrot",
    "potato",
    "beetroot",
    "timber",
    "animals",
    "fishing",
  ])
    assert.ok(byFamily[family], `missing family ${family}`);
  assert.deepEqual(byFamily.sweet_berries.executors, [
    "harvestSweetBerryBush",
    "plantSweetBerries",
  ]);
  assert.deepEqual(byFamily.sugar_cane.executors, [
    "plantStalkCrop",
    "harvestStalkCrop",
  ]);
  assert.deepEqual(byFamily.fishing.executors, ["fishOnce", "fishBatch"]);
  assert.deepEqual(byFamily.animals.executors, [
    "breedAnimals",
    "shearSheep",
  ]);
  assert.equal(byFamily.wheat.executable, false);
  assert.ok(byFamily.wheat.existingExecutors?.includes("survival.tendCrop"));
  assert.deepEqual(
    planRenewableFarms(completeFarmInput()),
    plan,
  );
});

test("planRenewableFarms rejects blocked water, soil and light with honest reasons", () => {
  const input = completeFarmInput();
  input.water = { count: 0, adjacent: false, hydrated: false };
  input.blocks = {};
  input.light = 4;
  const plan = planRenewableFarms(input);
  assert.deepEqual(plan.feasible, []);
  const byFamily = Object.fromEntries(
    plan.options.map((option) => [option.family, option]),
  );
  const sweet = byFamily.sweet_berries;
  assert.equal(sweet.feasible, false);
  assert.ok(sweet.reasons.includes("light_below_9"));
  assert.ok(sweet.reasons.includes("no_suitable_soil"));
  const melon = byFamily.melon;
  assert.ok(melon.reasons.includes("no_water_source"));
  assert.ok(melon.reasons.includes("light_below_9"));
  assert.ok(melon.reasons.includes("no_suitable_soil"));
  assert.ok(byFamily.sugar_cane.reasons.includes("no_water_source"));
  assert.ok(byFamily.mushroom.reasons.includes("no_suitable_soil"));
  assert.ok(
    byFamily.cobblestone_generator.reasons.includes("no_water_source"),
  );
  assert.ok(byFamily.fishing.reasons.includes("no_water_source"));
});

test("planRenewableFarms checks vertical space and authorization observations", () => {
  const lowSpace = completeFarmInput();
  lowSpace.space = {
    width: 8,
    length: 8,
    height: 2,
    area: 64,
    clear: true,
  };
  const plan = planRenewableFarms(lowSpace);
  const byFamily = Object.fromEntries(
    plan.options.map((option) => [option.family, option]),
  );
  assert.equal(byFamily.sugar_cane.feasible, false);
  assert.ok(byFamily.sugar_cane.reasons.includes("insufficient_height"));
  assert.equal(byFamily.bamboo.feasible, false);
  assert.ok(byFamily.bamboo.reasons.includes("insufficient_height"));
  assert.equal(byFamily.timber.feasible, false);
  assert.ok(byFamily.timber.reasons.includes("insufficient_height"));
  assert.equal(byFamily.melon.feasible, true);

  const noAuth = completeFarmInput();
  delete noAuth.zone;
  delete noAuth.authorized;
  const unauthorizedPlan = planRenewableFarms(noAuth);
  assert.equal(unauthorizedPlan.authorized, false);
  assert.deepEqual(unauthorizedPlan.feasible, []);
  assert.ok(
    unauthorizedPlan.options.every((option) =>
      option.reasons.includes("authorization_not_observed"),
    ),
  );

  const unsafe = completeFarmInput();
  unsafe.safe = false;
  const unsafePlan = planRenewableFarms(unsafe);
  assert.deepEqual(unsafePlan.feasible, []);
  assert.ok(
    unsafePlan.options.every((option) =>
      option.reasons.includes("unsafe_site"),
    ),
  );
});

test("planRenewableFarms handles unknown/older versions and unknown registries without inventing capability", () => {
  {
    const input = completeFarmInput();
    input.version = "snapshot-unknown";
    const plan = planRenewableFarms(input);
    assert.equal(plan.versionKnown, false);
    assert.deepEqual(plan.feasible, []);
    assert.equal(plan.best, undefined);
    assert.ok(
      plan.options.every((option) =>
        option.reasons.includes("unknown_version"),
      ),
    );
  }
  {
    const input = completeFarmInput();
    input.version = "1.13.2";
    const plan = planRenewableFarms(input);
    assert.equal(plan.versionKnown, true);
    assert.ok(!plan.feasible.includes("sweet_berries"));
    assert.ok(!plan.feasible.includes("bamboo"));
    const byFamily = Object.fromEntries(
      plan.options.map((option) => [option.family, option]),
    );
    assert.ok(
      byFamily.sweet_berries.reasons.includes("requires_minecraft_1.14"),
    );
    assert.ok(
      byFamily.bamboo.reasons.includes("requires_minecraft_1.14"),
    );
    assert.equal(byFamily.sugar_cane.feasible, true);
    assert.equal(byFamily.melon.feasible, true);
  }
  {
    const input = completeFarmInput();
    input.registry = { itemsByName: {}, blocksByName: {} };
    const plan = planRenewableFarms(input);
    assert.equal(plan.registryChecked, true);
    assert.deepEqual(plan.feasible, []);
    assert.equal(plan.options.length, 14);
    assert.ok(
      plan.options.every((option) =>
        option.reasons.some(
          (reason) =>
            reason.startsWith("unknown_registry_item:") ||
            reason.startsWith("unknown_registry_block:"),
        ),
      ),
    );
  }
  {
    const input = completeFarmInput();
    input.blocks = {};
    input.water = { count: 4, adjacent: true, hydrated: true };
    input.light = 10;
    input.space = { width: 8, length: 8, height: 6, area: 64, clear: true };
    const stock = { ...(input.stock as Record<string, number>) };
    delete stock.wooden_hoe;
    input.stock = stock;
    const plan = planRenewableFarms(input);
    const byFamily = Object.fromEntries(
      plan.options.map((option) => [option.family, option]),
    );
    // Water and light are fine but soil was not observed as present.
    assert.equal(byFamily.sweet_berries.feasible, false);
    assert.ok(byFamily.sweet_berries.reasons.includes("no_suitable_soil"));
    assert.equal(byFamily.melon.feasible, false);
    assert.ok(byFamily.melon.reasons.includes("missing_hoe_or_farmland"));
  }
});
