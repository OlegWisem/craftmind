import test from "node:test";
import assert from "node:assert/strict";
import mcData from "minecraft-data";
import recipeLoader from "prismarine-recipe";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { Skills } from "../src/skills.ts";
import { RecipeError } from "../src/recipes.ts";

type Stack = {
  name: string;
  count: number;
  type: number;
  stackSize: number;
};
type RecipeLike = {
  result: { id: number; count: number };
  inShape?: ({ id: number } | null)[][] | null;
  ingredients?: ({ id: number } | null)[] | null;
  requiresTable?: boolean;
};
type MockRegistry = {
  itemsByName: Record<string, { id: number }>;
  items: Record<number, { name: string } | undefined>;
  blocksByName: Record<string, { id: number }>;
};

const zone = {
  build: [-10, 60, -10, 30, 85, 30],
  mine: [-10, 60, -10, 30, 85, 30],
  travel: [-10, 60, -10, 30, 85, 30],
  home: [0, 64, 0] as [number, number, number],
  dimension: "overworld",
};

function setupCraft(options: {
  inventory?: Record<string, number>;
  workbench?: boolean;
  recipesAll?: boolean;
  recipesFor?: boolean;
  furnaceOutput?: { name: string; count: number } | null;
  furnaceAutoOutput?: string;
  version?: string;
} = {}) {
  const registry = mcData("26.1") as unknown as MockRegistry;
  const { Recipe } = (
    recipeLoader as unknown as (value: unknown) => {
      Recipe: { find(id: number, metadata: number | null): RecipeLike[] };
    }
  )(registry);
  const stacks: Stack[] = [];
  const itemId = (name: string) => registry.itemsByName[name]?.id ?? 0;
  const add = (name: string, count = 1) => {
    if (!name || count <= 0) return;
    const stack = stacks.find(
      (entry) => entry.name === name && entry.count < entry.stackSize,
    );
    if (stack) stack.count += count;
    else
      stacks.push({
        name,
        count,
        type: itemId(name),
        stackSize: 64,
      });
  };
  const remove = (name: string, count = 1) => {
    let left = count;
    for (const stack of stacks) {
      if (stack.name !== name || left <= 0) continue;
      const take = Math.min(stack.count, left);
      stack.count -= take;
      left -= take;
    }
    for (let i = stacks.length - 1; i >= 0; i--)
      if (stacks[i].count <= 0) stacks.splice(i, 1);
    if (left > 0) throw Error("mock missing ingredient " + name);
  };
  for (const [name, count] of Object.entries(options.inventory ?? {}))
    add(name, count);
  const workbench =
    options.workbench === false ? undefined : new Vec3(5, 64, 5);
  const furnaceSite = new Vec3(3, 64, 3);
  const read = (p: Vec3) =>
    workbench && p.equals(workbench)
      ? "crafting_table"
      : p.equals(furnaceSite)
        ? "furnace"
        : "air";
  const craftOperations: { name: string; recipe: RecipeLike }[] = [];
  const benchCraftCalls: string[] = [];
  const collectCalls: string[] = [];
  const recipesForCalls: number[] = [];
  const recipesAllCalls: number[] = [];
  const approachCalls: number[] = [];
  const simulate = (recipe: RecipeLike, name: string) => {
    const counts: Record<string, number> = {};
    const addIngredient = (id: number | undefined) => {
      if (typeof id !== "number" || id < 0) return;
      const itemName = registry.items[id]?.name;
      if (itemName) counts[itemName] = (counts[itemName] ?? 0) + 1;
    };
    if (Array.isArray(recipe.inShape)) {
      for (const row of recipe.inShape)
        for (const ingredient of row ?? []) addIngredient(ingredient?.id);
    } else {
      for (const ingredient of recipe.ingredients ?? [])
        addIngredient(ingredient?.id);
    }
    for (const [item, count] of Object.entries(counts)) remove(item, count);
    const resultName = registry.items[recipe.result.id]?.name ?? name;
    add(resultName, recipe.result.count ?? 1);
    craftOperations.push({ name: resultName, recipe });
  };
  let furnaceState = {
    input: null as { name: string; count: number } | null,
    output: options.furnaceOutput ? { ...options.furnaceOutput } : null,
    fuelItem: null as { name: string; count: number } | null,
    fuel: 0,
  };
  const furnaceCalls = {
    open: 0,
    putInput: [] as string[],
    putFuel: [] as string[],
    takeOutput: 0,
    closed: 0,
  };
  const furnace = {
    outputItem: () => furnaceState.output,
    inputItem: () => furnaceState.input,
    fuelItem: () => furnaceState.fuelItem,
    get fuel() {
      return furnaceState.fuel;
    },
    takeOutput: async () => {
      furnaceCalls.takeOutput++;
      if (furnaceState.output) add(furnaceState.output.name, furnaceState.output.count);
      furnaceState.output = null;
    },
    putInput: async (id: number, _metadata: number | null, count: number) => {
      const name = registry.items[id]?.name ?? String(id);
      furnaceCalls.putInput.push(name);
      furnaceState.input = { name, count };
    },
    putFuel: async (id: number, _metadata: number | null, count: number) => {
      const name = registry.items[id]?.name ?? String(id);
      furnaceCalls.putFuel.push(name);
      furnaceState.fuelItem = { name, count };
      furnaceState.fuel = 8;
      if (options.furnaceAutoOutput)
        furnaceState.output = { name: options.furnaceAutoOutput, count: 1 };
    },
    close: async () => {
      furnaceCalls.closed++;
    },
  };
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    game: { dimension: "overworld" },
    version: options.version,
    health: 20,
    food: 20,
    time: { timeOfDay: 6000 },
    nearestEntity: () => undefined,
    registry,
    inventory: {
      items: () => stacks,
      slots: [],
      selectedItem: undefined,
      emptySlotCount: () => 20,
    },
    blockAt: (p: Vec3) =>
      workbench && p.equals(workbench)
        ? { name: "crafting_table", boundingBox: "block" }
        : p.equals(furnaceSite)
          ? { name: "furnace", boundingBox: "block" }
          : { name: "air", boundingBox: "empty" },
    recipesFor: (id: number) => {
      recipesForCalls.push(id);
      return options.recipesFor
        ? Recipe.find(id, null).filter((r) => !r.requiresTable)
        : [];
    },
    recipesAll:
      options.recipesAll === false
        ? undefined
        : (id: number, _metadata: number | null, bench: unknown) => {
            recipesAllCalls.push(id);
            return Recipe.find(id, null).filter(
              (r) => !r.requiresTable || !!bench,
            );
          },
    craft: async (recipe: RecipeLike, count = 1) => {
      if (recipe.requiresTable) throw Error("requires table");
      for (let i = 0; i < count; i++)
        simulate(recipe, registry.items[recipe.result.id]?.name ?? "");
    },
    findBlocks: () => [],
    openFurnace: async () => {
      furnaceCalls.open++;
      return furnace;
    },
  };
  const skill = Object.create(Skills.prototype) as Skills;
  Object.assign(skill, {
    b: bot as unknown as Bot,
    z: zone,
    guard: () => true,
    radius: 12,
    wood: "oak",
    skipped: new Map<string, number>(),
    workbench,
    furnaceSite,
    read,
    count: (name: string) =>
      stacks
        .filter((stack) => stack.name === name)
        .reduce((sum, stack) => sum + stack.count, 0),
    approach: async () => {
      approachCalls.push(1);
    },
    go: async () => {},
    collect: async (name: string) => {
      collectCalls.push(name);
      add(name, 1);
    },
    craftAtBench: async (recipe: unknown, _table: Vec3, name: string) => {
      benchCraftCalls.push(name);
      simulate(recipe as RecipeLike, name);
    },
  });
  return {
    skill,
    bot,
    registry,
    stacks,
    add,
    remove,
    read,
    craftOperations,
    benchCraftCalls,
    collectCalls,
    recipesForCalls,
    recipesAllCalls,
    approachCalls,
    furnaceCalls,
    furnaceState,
  };
}

test("missing table recipe resolves the crafting_table prerequisite without premature travel", async () => {
  const env = setupCraft({ inventory: { oak_planks: 4 }, workbench: false });
  const originalCraft = env.skill.craft.bind(env.skill);
  const calls: string[] = [];
  env.skill.craft = async (name) => {
    calls.push(name);
    return originalCraft(name);
  };
  await env.skill.craft("iron_pickaxe");
  assert.deepEqual(calls, ["iron_pickaxe", "crafting_table"]);
  assert.equal(env.skill.count("crafting_table"), 1);
  assert.equal(env.skill.count("oak_planks"), 0);
  assert.equal(env.approachCalls.length, 0);
  assert.ok(env.craftOperations.some((op) => op.name === "crafting_table"));
});

test("recipesAll fallback chooses live recipes and planner supplies ladder prerequisites from logs", async () => {
  const env = setupCraft({ inventory: { oak_log: 2 } });
  for (let attempt = 0; attempt < 8 && env.skill.count("ladder") < 3; attempt++)
    await env.skill.craft("ladder");
  assert.ok(env.skill.count("ladder") >= 3);
  assert.equal(env.skill.count("oak_log"), 1);
  assert.ok(env.craftOperations.some((op) => op.name === "oak_planks"));
  assert.ok(env.craftOperations.some((op) => op.name === "stick"));
  assert.ok(env.benchCraftCalls.includes("ladder"));
  assert.ok(env.recipesForCalls.length > 0);
  assert.ok(env.recipesAllCalls.length > 0);
});

test("recipesAll picks the live plank species instead of a fixed substitute", async () => {
  const env = setupCraft({ inventory: { birch_planks: 2 } });
  await env.skill.craft("stick");
  assert.equal(env.skill.count("stick"), 4);
  assert.equal(env.skill.count("birch_planks"), 0);
  const operation = env.craftOperations.find((op) => op.name === "stick");
  assert.ok(operation);
  const usedIds = [
    ...(operation!.recipe.inShape?.flat() ?? []),
    ...(operation!.recipe.ingredients ?? []),
  ]
    .filter((ingredient): ingredient is { id: number } => !!ingredient && ingredient.id >= 0)
    .map((ingredient) => env.registry.items[ingredient.id]?.name);
  assert.ok(usedIds.every((name) => name === "birch_planks"));
});

test("smelt plan picks input and fuel from live inventory", async () => {
  const env = setupCraft({
    inventory: { red_sand: 1, blaze_rod: 1 },
    workbench: false,
    furnaceAutoOutput: "glass",
  });
  await env.skill.smelt("glass", "sand");
  assert.deepEqual(env.furnaceCalls.putInput, ["red_sand"]);
  assert.deepEqual(env.furnaceCalls.putFuel, ["blaze_rod"]);
  assert.equal(env.furnaceCalls.takeOutput, 1);
  const cooked = setupCraft({
    inventory: { beef: 1, coal: 1 },
    workbench: false,
    furnaceAutoOutput: "cooked_beef",
  });
  await cooked.skill.craft("cooked_beef");
  assert.equal(cooked.skill.count("cooked_beef"), 1);
  assert.deepEqual(cooked.furnaceCalls.putInput, ["beef"]);
  assert.deepEqual(cooked.furnaceCalls.putFuel, ["coal"]);
  assert.equal(cooked.furnaceCalls.takeOutput, 1);
});

test("unrelated furnace output is rejected and never taken", async () => {
  const env = setupCraft({
    inventory: { raw_iron: 1, coal: 1 },
    workbench: false,
    furnaceOutput: { name: "glass", count: 1 },
  });
  await assert.rejects(
    env.skill.smelt("iron_ingot", "raw_iron"),
    /furnace in use|furnace occupied/,
  );
  assert.equal(env.furnaceCalls.takeOutput, 0);
  assert.equal(env.furnaceCalls.closed, 1);
  await assert.rejects(
    env.skill.smelt("iron_ingot", "raw_iron", true),
    /furnace occupied/,
  );
  assert.equal(env.furnaceCalls.takeOutput, 0);
});

test("arbitrary registry items resolve through concrete recipes and missing recipes fail typed", async () => {
  const env = setupCraft({
    inventory: { amethyst_shard: 1, copper_ingot: 2 },
  });
  await env.skill.craft("spyglass");
  assert.equal(env.skill.count("spyglass"), 1);
  assert.deepEqual(env.benchCraftCalls, ["spyglass"]);
  assert.equal(env.skill.count("copper_ingot"), 0);
  assert.equal(env.skill.count("amethyst_shard"), 0);

  await assert.rejects(
    env.skill.craft("elytra"),
    (error: unknown) =>
      error instanceof RecipeError &&
      error.code === "missing_recipe" &&
      /recipe unavailable/.test(error.message),
  );
  await assert.rejects(
    env.skill.craft("not_a_real_item"),
    (error: unknown) =>
      error instanceof RecipeError &&
      error.code === "unknown_item" &&
      /unknown recipe/.test(error.message),
  );
});

test("bots without recipesAll still resolve missing raw prerequisites gracefully", async () => {
  const env = setupCraft({ inventory: {}, recipesAll: false });
  await env.skill.craft("oak_planks");
  assert.deepEqual(env.collectCalls, ["oak_log"]);
});


test("bed/wool recolor recipe cycles fail honestly instead of overflowing the stack", async () => {
  const env = setupCraft({
    inventory: { jungle_planks: 5, oak_log: 4, stick: 5, jungle_log: 1 },
  });
  await assert.rejects(
    env.skill.craft("white_bed"),
    (error: unknown) =>
      error instanceof Error &&
      /No sheep found/.test(error.message) &&
      !(error instanceof RangeError),
  );
  await assert.rejects(
    env.skill.craft("white_wool"),
    /No sheep found/,
  );
});

test("dyeWool composes the server any-wool recipe for the carried colour", async () => {
  const env = setupCraft({ inventory: { brown_dye: 1, white_wool: 1 } });
  await env.skill.dyeWool("brown_dye", "white_wool", "brown_wool");
  assert.equal(env.skill.count("brown_dye"), 0);
  assert.equal(env.skill.count("white_wool"), 0);
  assert.equal(env.skill.count("brown_wool"), 1);
  const operation = env.craftOperations.at(-1);
  assert.equal(operation?.name, "brown_wool");
  const used = (operation?.recipe.ingredients ?? [])
    .map((ingredient) =>
      ingredient && "id" in ingredient
        ? env.registry.items[ingredient.id]?.name
        : undefined,
    );
  assert.deepEqual(used, ["brown_dye", "white_wool"]);
  await assert.rejects(
    env.skill.dyeWool("brown_dye", "white_wool", "brown_wool"),
    /missing wool dye ingredients/,
  );
});
