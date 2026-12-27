import test from "node:test";
import assert from "node:assert/strict";
import mcData from "minecraft-data";
import recipeLoader from "prismarine-recipe";
import {
  CURRENT_VERSION,
  RecipeError,
  composterShape,
  isKnownItem,
  planAcquisition,
  recipeQuery,
  recipeSummary,
} from "../src/recipes.ts";
import {
  itemRecipeSummary,
  localPlan,
  parse,
  schema,
  validDecisionItem,
} from "../src/brain.ts";
import {
  houseRecipes,
  productionBill,
  productionPlan,
} from "../src/house-production.ts";
import type { BuildPlan } from "../src/house-build.ts";
import type { CompiledCell, HouseLayout } from "../src/house.ts";

test("composter uses mixed wooden slabs and rejects non-wooden slabs", () => {
  const registry = mcData(CURRENT_VERSION);
  const loadRecipes = recipeLoader as unknown as (value: typeof registry) => {
    Recipe: typeof import("prismarine-recipe").Recipe;
  };
  const { Recipe } = loadRecipes(registry);
  const recipes = Recipe.find(registry.itemsByName.composter.id, null);
  const oak = registry.itemsByName.oak_slab.id;
  const birch = registry.itemsByName.birch_slab.id;
  const stone = registry.itemsByName.stone_slab.id;

  const shape = composterShape(recipes, [
    { type: oak, count: 6 },
    { type: stone, count: 64 },
    { type: birch, count: 6 },
  ]);
  assert.deepEqual(shape?.map((row) => row.map(({ id }) => id)), [
    [oak, -1, oak],
    [oak, -1, oak],
    [oak, oak, birch],
  ]);
  assert.equal(composterShape(recipes, [
    { type: oak, count: 6 },
    { type: stone, count: 64 },
  ]), undefined);
});

test("recipe query returns compact versioned coverage without dumping the catalog", () => {
  const query = recipeQuery(CURRENT_VERSION);
  assert.equal(query.version, "26.1");
  assert.equal(query.known, false);
  assert.deepEqual(query.recipes, []);
  assert.ok(query.coverage.registryItems > 1000);
  assert.ok(query.coverage.craftableItems > 500);
  assert.ok(query.coverage.rawCraftingRecipes > 1000);
  assert.ok(query.coverage.shapedPatterns > 500);
  assert.ok(query.coverage.shapelessPatterns > 100);
  assert.ok(query.coverage.smeltingRules > 20);
  assert.ok(query.coverage.fuelItems > 10);
  assert.ok(query.coverage.limitations.some((line) => /furnace|smelting/i.test(line)));
  assert.ok(query.coverage.limitations.some((line) => /stonecutter/i.test(line)));

  // The catalog is version-aware, not hard-coded to 26.1.
  assert.equal(recipeQuery("1.21.4", "stick").known, true);
  const older = planAcquisition("1.21.4", "stick", 4, { oak_planks: 2 });
  assert.equal(older.ok, true);
  assert.deepEqual(older.steps.map((step) => step.item), ["stick"]);
});

test("2x2 recipe stays table-free and reports output and ingredient groups", () => {
  const table = recipeQuery("26.1", "crafting_table");
  assert.equal(table.known, true);
  assert.ok(table.recipes.length >= 1);
  const recipe = table.recipes.find((r) => r.ingredientGroups[0]?.alternatives.includes("oak_planks"));
  assert.ok(recipe);
  assert.equal(recipe.kind, "craft");
  assert.equal(recipe.outputCount, 1);
  assert.equal(recipe.shaped, true);
  assert.equal(recipe.requiresTable, false);
  assert.equal(recipe.station, "none");
  assert.deepEqual(recipe.ingredientGroups, [
    {
      count: 4,
      alternatives: recipe.ingredientGroups[0].alternatives,
    },
  ]);
  assert.ok(recipe.ingredientGroups[0].alternatives.includes("spruce_planks"));
  assert.ok(recipe.ingredientGroups[0].alternatives.includes("birch_planks"));

  const plan = planAcquisition("26.1", "crafting_table", 1, { oak_planks: 4 });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(plan.raw, {});
  assert.deepEqual(plan.stations, []);
  assert.equal(plan.steps.length, 1);
  assert.deepEqual(plan.steps[0], {
    kind: "craft",
    item: "crafting_table",
    count: 1,
    runs: 1,
    batchOutput: 1,
    station: "none",
    requiresTable: false,
    ingredients: { oak_planks: 4 },
    source: "minecraft-data",
  });
  assert.deepEqual(plan.remainingStock, {});
});

test("3x3 table recipes expose station requirement and typed missing_station", () => {
  const chestQuery = recipeQuery("26.1", "chest");
  const chestRecipe = chestQuery.recipes[0];
  assert.equal(chestRecipe.shaped, true);
  assert.equal(chestRecipe.requiresTable, true);
  assert.equal(chestRecipe.station, "crafting_table");
  assert.equal(chestRecipe.ingredientGroups.length, 1);
  assert.equal(chestRecipe.ingredientGroups[0].count, 8);

  const plan = planAcquisition("26.1", "chest", 1, { oak_planks: 8 });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.steps.map((s) => s.item), ["chest"]);
  assert.equal(plan.steps[0].station, "crafting_table");
  assert.equal(plan.steps[0].requiresTable, true);
  assert.deepEqual(plan.stations, ["crafting_table"]);

  const missing = planAcquisition("26.1", "chest", 1, { oak_planks: 8 }, {
    stations: { crafting_table: false },
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.steps.length, 0);
  assert.ok(missing.errors.some((error) => error.code === "missing_station" && error.station === "crafting_table"));
});

test("tagged plank alternatives allow mixed wood from stock and choose available species", () => {
  const mixed = planAcquisition("26.1", "stick", 4, { oak_planks: 1, birch_planks: 1 });
  assert.equal(mixed.ok, true);
  assert.deepEqual(mixed.raw, {});
  assert.equal(mixed.steps.length, 1);
  assert.deepEqual(mixed.steps[0].ingredients, { birch_planks: 1, oak_planks: 1 });
  assert.equal(mixed.steps[0].count, 4);

  const chest = planAcquisition("26.1", "chest", 1, { oak_planks: 4, birch_planks: 4, spruce_log: 5 });
  assert.equal(chest.ok, true);
  assert.deepEqual(chest.raw, {});
  assert.deepEqual(chest.steps[0].ingredients, { birch_planks: 4, oak_planks: 4 });

  // Chooses the plank species whose log is already in stock (zero raw need).
  const species = planAcquisition("26.1", "stick", 4, { spruce_log: 1 });
  assert.equal(species.ok, true);
  assert.deepEqual(species.raw, {});
  assert.deepEqual(
    species.steps.map((step) => [step.item, step.ingredients]),
    [
      ["spruce_planks", { spruce_log: 1 }],
      ["stick", { spruce_planks: 2 }],
    ],
  );

  // Bamboo has its own one-stick recipe in the data; use it when available.
  const bamboo = planAcquisition("26.1", "stick", 1, { bamboo: 2 });
  assert.equal(bamboo.ok, true);
  assert.deepEqual(bamboo.steps.map((step) => [step.item, step.count, step.ingredients]), [
    ["stick", 1, { bamboo: 2 }],
  ]);
});

test("batch yields round up and leftover outputs remain in stock", () => {
  const sticks = planAcquisition("26.1", "stick", 5, { oak_planks: 4 });
  assert.equal(sticks.ok, true);
  assert.deepEqual(sticks.raw, {});
  assert.equal(sticks.steps.length, 1);
  assert.equal(sticks.steps[0].runs, 2);
  assert.equal(sticks.steps[0].count, 8);
  assert.deepEqual(sticks.steps[0].ingredients, { oak_planks: 4 });
  assert.deepEqual(sticks.remainingStock, { stick: 3 });
  assert.deepEqual(sticks.produced, { stick: 8 });

  const planks = planAcquisition("26.1", "oak_planks", 9, {});
  assert.equal(planks.ok, true);
  assert.deepEqual(planks.raw, { oak_log: 3 });
  assert.equal(planks.steps.length, 1);
  assert.equal(planks.steps[0].runs, 3);
  assert.equal(planks.steps[0].count, 12);
  assert.deepEqual(planks.steps[0].ingredients, { oak_log: 3 });
  assert.deepEqual(planks.remainingStock, { oak_planks: 3 });
});

test("partial stock is consumed before crafting the remainder", () => {
  const sticks = planAcquisition("26.1", "stick", 4, { stick: 1, oak_planks: 2 });
  assert.equal(sticks.ok, true);
  assert.deepEqual(sticks.raw, {});
  assert.equal(sticks.steps.length, 1);
  assert.equal(sticks.steps[0].runs, 1);
  assert.equal(sticks.steps[0].count, 4);
  assert.deepEqual(sticks.steps[0].ingredients, { oak_planks: 2 });
  assert.deepEqual(sticks.remainingStock, { stick: 1 });

  const planks = planAcquisition("26.1", "oak_planks", 5, { oak_planks: 2, oak_log: 1 });
  assert.equal(planks.ok, true);
  assert.deepEqual(planks.raw, {});
  assert.equal(planks.steps.length, 1);
  assert.equal(planks.steps[0].runs, 1);
  assert.equal(planks.steps[0].count, 4);
  assert.deepEqual(planks.remainingStock, { oak_planks: 1 });
});

test("smelting plans include output counts, furnace station, and fuel accounting", () => {
  const rawOnly = planAcquisition("26.1", "iron_ingot", 3, { raw_iron: 3 });
  assert.equal(rawOnly.ok, true);
  assert.deepEqual(rawOnly.raw, { coal: 1 });
  assert.deepEqual(rawOnly.stations, ["furnace"]);
  assert.equal(rawOnly.steps.length, 1);
  assert.equal(rawOnly.steps[0].kind, "smelt");
  assert.equal(rawOnly.steps[0].item, "iron_ingot");
  assert.equal(rawOnly.steps[0].runs, 3);
  assert.equal(rawOnly.steps[0].count, 3);
  assert.deepEqual(rawOnly.steps[0].ingredients, { raw_iron: 3 });
  assert.deepEqual(rawOnly.fuel, [
    { item: "coal", count: 1, fromStock: 0, raw: 1, capacity: 8 },
  ]);

  const withCoal = planAcquisition("26.1", "iron_ingot", 3, { raw_iron: 3, coal: 1 });
  assert.equal(withCoal.ok, true);
  assert.deepEqual(withCoal.raw, {});
  assert.deepEqual(withCoal.fuel, [
    { item: "coal", count: 1, fromStock: 1, raw: 0, capacity: 8 },
  ]);
  assert.deepEqual(withCoal.remainingStock, {});

  const partial = planAcquisition("26.1", "iron_ingot", 3, { raw_iron: 1, coal: 1 });
  assert.equal(partial.ok, true);
  assert.deepEqual(partial.raw, { raw_iron: 2 });
  assert.equal(partial.steps.length, 1);
  assert.equal(partial.steps[0].runs, 3);
  assert.deepEqual(partial.steps[0].ingredients, { raw_iron: 3 });

  const nine = planAcquisition("26.1", "iron_ingot", 9, { raw_iron: 9, coal: 1 });
  assert.equal(nine.ok, true);
  assert.deepEqual(nine.raw, { coal: 1 });
  assert.deepEqual(nine.fuel, [
    { item: "coal", count: 1, fromStock: 1, raw: 0, capacity: 8 },
    { item: "coal", count: 1, fromStock: 0, raw: 1, capacity: 8 },
  ]);

  const charcoal = planAcquisition("26.1", "charcoal", 1, { oak_log: 1, coal: 1 });
  assert.equal(charcoal.ok, true);
  assert.deepEqual(charcoal.raw, {});
  assert.equal(charcoal.steps[0].kind, "smelt");
  assert.deepEqual(charcoal.steps[0].ingredients, { oak_log: 1 });

  const noFurnace = planAcquisition("26.1", "glass", 1, { sand: 1, coal: 1 }, {
    stations: { furnace: false },
  });
  assert.equal(noFurnace.ok, false);
  assert.ok(noFurnace.errors.some((error) => error.code === "missing_station" && error.station === "furnace"));

  const noFuel = planAcquisition("26.1", "glass", 1, { sand: 1 }, { fuel: false });
  assert.equal(noFuel.ok, true);
  assert.deepEqual(noFuel.raw, {});
  assert.deepEqual(noFuel.fuel, []);
});

test("reversible iron storage conversions work in both directions", () => {
  const block = planAcquisition("26.1", "iron_block", 1, { iron_ingot: 9 });
  assert.equal(block.ok, true);
  assert.equal(block.steps.length, 1);
  assert.equal(block.steps[0].item, "iron_block");
  assert.equal(block.steps[0].station, "crafting_table");
  assert.deepEqual(block.steps[0].ingredients, { iron_ingot: 9 });
  assert.deepEqual(block.raw, {});

  const ingots = planAcquisition("26.1", "iron_ingot", 9, { iron_block: 1 });
  assert.equal(ingots.ok, true);
  assert.equal(ingots.steps.length, 1);
  assert.equal(ingots.steps[0].item, "iron_ingot");
  assert.equal(ingots.steps[0].count, 9);
  assert.equal(ingots.steps[0].station, "none");
  assert.deepEqual(ingots.steps[0].ingredients, { iron_block: 1 });

  const nuggets = planAcquisition("26.1", "iron_ingot", 2, { iron_nugget: 18 });
  assert.equal(nuggets.ok, true);
  assert.deepEqual(nuggets.raw, {});
  assert.equal(nuggets.steps.length, 1);
  assert.equal(nuggets.steps[0].station, "crafting_table");
  assert.deepEqual(nuggets.steps[0].ingredients, { iron_nugget: 18 });
  assert.equal(nuggets.steps[0].count, 2);

  const reverseNuggets = planAcquisition("26.1", "iron_nugget", 9, { iron_ingot: 1 });
  assert.equal(reverseNuggets.ok, true);
  assert.equal(reverseNuggets.steps[0].count, 9);
  assert.deepEqual(reverseNuggets.steps[0].ingredients, { iron_ingot: 1 });
});

test("multi-stage prerequisite chain is ordered from raw needs to final craft", () => {
  const stocked = planAcquisition("26.1", "iron_pickaxe", 1, {
    oak_log: 2,
    raw_iron: 3,
    coal: 1,
  });
  assert.equal(stocked.ok, true);
  assert.deepEqual(stocked.raw, {});
  assert.deepEqual(stocked.stations, ["crafting_table", "furnace"]);
  assert.deepEqual(stocked.steps.map((step) => step.item), [
    "iron_ingot",
    "oak_planks",
    "stick",
    "iron_pickaxe",
  ]);
  assert.deepEqual(stocked.steps.at(-1)!.ingredients, {
    iron_ingot: 3,
    stick: 2,
  });
  assert.equal(stocked.steps.at(-1)!.station, "crafting_table");
  assert.equal(stocked.steps[0].kind, "smelt");
  assert.deepEqual(stocked.remainingStock, { oak_log: 1, oak_planks: 2, stick: 2 });

  const fromScratch = planAcquisition("26.1", "iron_pickaxe", 1, {});
  assert.equal(fromScratch.ok, true);
  assert.deepEqual(fromScratch.raw, { coal: 1, oak_log: 1, raw_iron: 3 });
  assert.deepEqual(fromScratch.steps.map((step) => step.item), [
    "iron_ingot",
    "oak_planks",
    "stick",
    "iron_pickaxe",
  ]);

  const deepslate = planAcquisition("26.1", "deepslate_tiles", 4, {});
  assert.equal(deepslate.ok, true);
  assert.deepEqual(deepslate.raw, { cobbled_deepslate: 4 });
  assert.deepEqual(deepslate.steps.map((step) => step.item), [
    "polished_deepslate",
    "deepslate_bricks",
    "deepslate_tiles",
  ]);
});

test("missing recipe, cycle, unavailable ingredient, missing tool and unsupported version are typed", () => {
  const missing = planAcquisition("26.1", "elytra", 1, {}, { raw: false });
  assert.equal(missing.ok, false);
  assert.equal(missing.steps.length, 0);
  assert.ok(missing.errors.some((error) => error.code === "missing_recipe" && error.item === "elytra"));

  const unknown = planAcquisition("26.1", "not_a_real_item", 1, {});
  assert.equal(unknown.ok, false);
  assert.ok(unknown.errors.some((error) => error.code === "unknown_item"));

  // Reversible storage recipes become a real cycle once raw needs are banned.
  const cycle = planAcquisition("26.1", "coal", 1, {}, { raw: false });
  assert.equal(cycle.ok, false);
  assert.ok(cycle.errors.some((error) => error.code === "recipe_cycle"));

  const unavailable = planAcquisition("26.1", "stick", 1, {}, { raw: [] });
  assert.equal(unavailable.ok, false);
  assert.ok(unavailable.errors.some((error) => error.code === "unavailable_ingredient"));

  const allowOnlyLogs = planAcquisition("26.1", "stick", 1, {}, {
    raw: ["oak_log"],
    prefer: ["oak_planks"],
  });
  assert.equal(allowOnlyLogs.ok, true);
  assert.deepEqual(allowOnlyLogs.raw, { oak_log: 1 });
  assert.deepEqual(allowOnlyLogs.steps.map((step) => step.item), ["oak_planks", "stick"]);

  const missingTool = planAcquisition("26.1", "diamond", 1, {}, { requireTools: true });
  assert.equal(missingTool.ok, false);
  assert.ok(missingTool.errors.some((error) => error.code === "missing_tool" && error.tool === "iron_pickaxe"));
  const withTools = planAcquisition("26.1", "diamond", 1, {}, {
    requireTools: true,
    tools: ["iron_pickaxe"],
  });
  assert.equal(withTools.ok, true);
  assert.deepEqual(withTools.raw, { diamond: 1 });

  const badVersion = planAcquisition("bogus", "stick", 1, {});
  assert.equal(badVersion.ok, false);
  assert.equal(badVersion.errors[0].code, "unsupported_version");
  assert.throws(
    () => recipeQuery("bogus"),
    (error: unknown) => error instanceof RecipeError && error.code === "unsupported_version",
  );
});

test("house recipes keep accent wood and the deepslate tiles chain", () => {
  const recipes = houseRecipes("spruce", "dark_oak");
  assert.ok(recipes.dark_oak_planks);
  assert.ok(recipes.dark_oak_stairs);
  assert.ok(recipes.dark_oak_shelf);
  assert.ok(recipes.deepslate_tiles);
  assert.ok(recipes.deepslate_tile_stairs);
  assert.ok(recipes.deepslate_tile_slab);
  assert.ok(recipes.deepslate_tile_wall);
  assert.deepEqual(
    productionBill({ dark_oak_planks: 1 }, {}, recipes).raw,
    { dark_oak_log: 1 },
  );
  assert.deepEqual(
    productionBill({ deepslate_tiles: 4 }, {}, recipes).raw,
    { cobbled_deepslate: 4 },
  );

  const cell: CompiledCell = {
    at: [10, 64, 10],
    local: [0, 0, 0],
    name: "dark_oak_planks",
    state: {},
    phase: "lower",
  };
  const layout = {
    project: {
      palette: {
        wood: { preferred: "spruce", alternative: "dark_oak", selected: "spruce" },
        wall: "polished_diorite",
        roof: { preferred: "cobbled_deepslate", alternatives: [], selected: "cobbled_deepslate" },
      },
      plot: {},
    },
    palette: { wood: "spruce", wall: "polished_diorite", roof: "cobbled_deepslate" },
    cells: [cell],
  } as unknown as HouseLayout;
  const plan = {
    cells: [cell],
    meta: [{ item: "dark_oak_planks", secondary: false }],
  } as unknown as BuildPlan;
  const stone = { name: "stone", state: {} };
  const reader = {
    allowed: () => true,
    read: () => stone,
    readAt: () => stone,
  };
  const production = productionPlan(layout, plan, reader, {}, () => false);
  assert.equal(production.raw.dark_oak_log, 1);
  assert.equal(production.raw.dark_oak_planks, undefined);
});

test("brain accepts arbitrary registry items and exposes a compact recipe query", () => {
  assert.equal("enum" in schema.properties.item, false);
  assert.equal(schema.properties.item.pattern, "^(?:none|[a-z0-9_]{1,80})$");

  const base = {
    action: "craft",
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
    reason: "test",
  };
  assert.equal(parse(JSON.stringify({ ...base, item: "tinted_glass" })).item, "tinted_glass");
  assert.equal(parse(JSON.stringify({ ...base, item: "deepslate_tiles" })).item, "deepslate_tiles");
  assert.equal(parse(JSON.stringify(base)).item, "none");
  assert.throws(() => parse(JSON.stringify({ ...base, item: "lava_bucket" })));
  assert.throws(() => parse(JSON.stringify({ ...base, item: "not_a_real_item" })));
  assert.throws(() => parse(JSON.stringify({ ...base, item: "Bad-Name" })));

  assert.equal(validDecisionItem("tinted_glass"), true);
  assert.equal(validDecisionItem("bucket"), true);
  assert.equal(validDecisionItem("lava_bucket"), false);
  assert.equal(validDecisionItem("barrier"), false);
  assert.equal(isKnownItem("26.1", "spyglass"), true);
  assert.equal(localPlan("craft 5 tinted_glass")?.item, "tinted_glass");
  assert.equal(localPlan("collect 12 deepslate_tiles")?.item, "deepslate_tiles");
  assert.equal(localPlan("craft 1 lava_bucket"), undefined);

  const summary = itemRecipeSummary("stick");
  assert.equal(summary.known, true);
  assert.ok(summary.recipeCount >= 2);
  assert.ok(summary.alternatives.includes("oak_planks"));
  assert.ok(summary.alternatives.includes("bamboo_planks"));
  assert.ok(summary.recipes.every((recipe) => recipe.ingredients.length > 0));
  assert.equal(recipeSummary("26.1", "chest").recipes[0].station, "crafting_table");
  assert.equal(itemRecipeSummary("not_a_real_item").known, false);
});
