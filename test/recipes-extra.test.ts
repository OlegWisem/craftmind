import test from "node:test";
import assert from "node:assert/strict";
import {
  CURRENT_VERSION,
  isKnownItem,
  planAcquisition,
  recipeQuery,
  recipeSummary,
} from "../src/recipes.ts";

test("coverage reports station conversions and raw-source metadata honestly", () => {
  const query = recipeQuery(CURRENT_VERSION);
  assert.ok(query.coverage.stonecutterRules > 0);
  assert.ok(query.coverage.stonecutterPatterns > 0);
  assert.ok(query.coverage.stonecutterItems > 0);
  assert.ok(query.coverage.smithingRules >= 9);
  assert.ok(query.coverage.smithingPatterns >= 9);
  assert.ok(query.coverage.brewingPatterns > 5);
  assert.equal(query.coverage.virtualItems, 2);
  assert.ok(query.coverage.rawSourceItems > 10);
  assert.ok(query.coverage.mobSourceItems > 5);
  assert.ok(query.coverage.lootSourceItems >= 1);
  assert.ok(query.coverage.tradeSourceItems >= 1);
  assert.ok(
    query.coverage.sources.some((source) => source.includes("stonecutter")),
  );
  assert.ok(query.coverage.sources.some((source) => source.includes("smithing")));
  assert.ok(query.coverage.sources.some((source) => source.includes("brewing")));
  assert.ok(
    query.coverage.limitations.some((line) => /stonecutter/i.test(line)),
  );
  assert.ok(query.coverage.limitations.some((line) => /smithing/i.test(line)));
  assert.ok(query.coverage.limitations.some((line) => /brewing/i.test(line)));
  assert.ok(query.coverage.limitations.some((line) => /execution/i.test(line)));
});

test("stonecutter patterns expose yield, station, source and missing-station errors", () => {
  const stairs = recipeQuery("26.1", "stone_stairs");
  const stairsCutter = stairs.recipes.find((recipe) => recipe.kind === "stonecutter");
  assert.ok(stairsCutter);
  assert.equal(stairsCutter.station, "stonecutter");
  assert.equal(stairsCutter.requiresTable, false);
  assert.equal(stairsCutter.source, "stonecutter-map");
  assert.equal(stairsCutter.outputCount, 1);
  assert.deepEqual(stairsCutter.ingredientGroups, [
    { count: 1, alternatives: ["stone"] },
  ]);

  const slab = recipeQuery("26.1", "stone_slab").recipes.find(
    (recipe) => recipe.kind === "stonecutter",
  );
  assert.ok(slab);
  assert.equal(slab.outputCount, 2);
  assert.deepEqual(slab.ingredientGroups, [
    { count: 1, alternatives: ["stone"] },
  ]);

  const wall = recipeQuery("26.1", "cobbled_deepslate_wall").recipes.find(
    (recipe) => recipe.kind === "stonecutter",
  );
  assert.ok(wall);
  assert.equal(wall.outputCount, 1);
  assert.equal(wall.station, "stonecutter");

  const plan = planAcquisition("26.1", "stone_stairs", 4, { stone: 4 });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.raw, {});
  assert.deepEqual(plan.stations, ["stonecutter"]);
  assert.deepEqual(plan.steps, [
    {
      kind: "stonecutter",
      item: "stone_stairs",
      count: 4,
      runs: 4,
      batchOutput: 1,
      station: "stonecutter",
      requiresTable: false,
      ingredients: { stone: 4 },
      source: "stonecutter-map",
    },
  ]);

  // Batch slabs keep the extra cut output in remaining stock.
  const slabPlan = planAcquisition("26.1", "stone_slab", 5, { stone: 3 });
  assert.equal(slabPlan.ok, true);
  assert.equal(slabPlan.steps[0].kind, "stonecutter");
  assert.equal(slabPlan.steps[0].runs, 3);
  assert.equal(slabPlan.steps[0].batchOutput, 2);
  assert.equal(slabPlan.steps[0].count, 6);
  assert.deepEqual(slabPlan.steps[0].ingredients, { stone: 3 });
  assert.deepEqual(slabPlan.remainingStock, { stone_slab: 1 });
  assert.deepEqual(slabPlan.produced, { stone_slab: 6 });

  // With the stonecutter disabled, the crafting-table recipe can still win.
  const fallback = planAcquisition("26.1", "stone_stairs", 4, { stone: 6 }, {
    stations: { stonecutter: false },
  });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.steps[0].kind, "craft");
  assert.equal(fallback.steps[0].station, "crafting_table");
  assert.deepEqual(fallback.steps[0].ingredients, { stone: 6 });

  const missing = planAcquisition("26.1", "stone_stairs", 4, { stone: 4 }, {
    stations: { stonecutter: false },
    raw: [],
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.steps.length, 0);
  assert.ok(
    missing.errors.some(
      (error) =>
        error.code === "missing_station" && error.station === "stonecutter",
    ),
  );

  // Stonecutter rules are version-gated rather than claimed for old versions.
  assert.ok(
    recipeQuery("1.12.2", "stone_stairs").recipes.every(
      (recipe) => recipe.kind !== "stonecutter",
    ),
  );
  assert.ok(
    recipeQuery("1.21.4", "stone_stairs").recipes.some(
      (recipe) => recipe.kind === "stonecutter",
    ),
  );
});

test("smithing plans netherite upgrades and preserves reversible storage conversions", () => {
  const query = recipeQuery("26.1", "netherite_pickaxe");
  const smithing = query.recipes.find((recipe) => recipe.kind === "smithing");
  assert.ok(smithing);
  assert.equal(smithing.station, "smithing_table");
  assert.equal(smithing.source, "smithing-map");
  assert.equal(smithing.outputCount, 1);
  assert.ok(
    smithing.ingredientGroups.some((group) =>
      group.alternatives.includes("diamond_pickaxe"),
    ),
  );
  assert.ok(
    smithing.ingredientGroups.some((group) =>
      group.alternatives.includes("netherite_ingot"),
    ),
  );
  assert.ok(
    smithing.ingredientGroups.some((group) =>
      group.alternatives.includes("netherite_upgrade_smithing_template"),
    ),
  );

  const stocked = planAcquisition("26.1", "netherite_pickaxe", 1, {
    diamond_pickaxe: 1,
    netherite_ingot: 1,
    netherite_upgrade_smithing_template: 1,
  });
  assert.equal(stocked.ok, true);
  assert.deepEqual(stocked.stations, ["smithing_table"]);
  assert.deepEqual(stocked.raw, {});
  assert.deepEqual(stocked.fuel, []);
  assert.equal(stocked.steps.length, 1);
  assert.deepEqual(stocked.steps[0], {
    kind: "smithing",
    item: "netherite_pickaxe",
    count: 1,
    runs: 1,
    batchOutput: 1,
    station: "smithing_table",
    requiresTable: false,
    ingredients: {
      diamond_pickaxe: 1,
      netherite_ingot: 1,
      netherite_upgrade_smithing_template: 1,
    },
    source: "smithing-map",
  });

  const missing = planAcquisition("26.1", "netherite_pickaxe", 1, {
    diamond_pickaxe: 1,
    netherite_ingot: 1,
    netherite_upgrade_smithing_template: 1,
  }, {
    stations: { smithing_table: false },
    raw: false,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.steps.length, 0);
  assert.ok(
    missing.errors.some(
      (error) =>
        error.code === "missing_station" && error.station === "smithing_table",
    ),
  );

  const fromScratch = planAcquisition("26.1", "netherite_pickaxe", 1, {});
  assert.equal(fromScratch.ok, true);
  assert.ok(fromScratch.raw.netherite_upgrade_smithing_template >= 1);
  assert.ok(
    fromScratch.rawSources.netherite_upgrade_smithing_template.some(
      (source) =>
        source.source === "loot" && source.origin === "bastion_remnant",
    ),
  );
  assert.ok(
    fromScratch.steps.some(
      (step) => step.kind === "smithing" && step.item === "netherite_pickaxe",
    ),
  );

  // A reversible netherite block conversion feeds a smithing step and leaves
  // the unused ingots in stock rather than treating the block as raw.
  const fromBlock = planAcquisition("26.1", "netherite_pickaxe", 1, {
    diamond_pickaxe: 1,
    netherite_block: 1,
    netherite_upgrade_smithing_template: 1,
  });
  assert.equal(fromBlock.ok, true);
  assert.deepEqual(
    fromBlock.steps.map((step) => [step.kind, step.item, step.count]),
    [
      ["craft", "netherite_ingot", 9],
      ["smithing", "netherite_pickaxe", 1],
    ],
  );
  assert.deepEqual(fromBlock.steps[0].ingredients, { netherite_block: 1 });
  assert.deepEqual(fromBlock.remainingStock, { netherite_ingot: 8 });
  assert.deepEqual(fromBlock.raw, {});

  const compress = planAcquisition("26.1", "netherite_block", 1, {
    netherite_ingot: 9,
  });
  assert.equal(compress.ok, true);
  assert.equal(compress.steps.length, 1);
  assert.equal(compress.steps[0].item, "netherite_block");
  assert.deepEqual(compress.steps[0].ingredients, { netherite_ingot: 9 });
  assert.deepEqual(compress.raw, {});

  // Template requirement is versioned: pre-1.20 smithing has no template slot.
  const oldSmithing = recipeQuery("1.19.4", "netherite_pickaxe").recipes.find(
    (recipe) => recipe.kind === "smithing",
  );
  assert.ok(oldSmithing);
  assert.equal(oldSmithing.ingredientGroups.length, 2);
  assert.ok(
    oldSmithing.ingredientGroups.every(
      (group) =>
        !group.alternatives.includes("netherite_upgrade_smithing_template"),
    ),
  );
  const modernSmithing = recipeQuery("1.21.4", "netherite_pickaxe").recipes.find(
    (recipe) => recipe.kind === "smithing",
  );
  assert.ok(modernSmithing);
  assert.equal(modernSmithing.ingredientGroups.length, 3);
});

test("brewing plans potion chains with brewing-stand fuel and typed failures", () => {
  assert.equal(isKnownItem("26.1", "water_bottle"), true);
  assert.equal(isKnownItem("26.1", "awkward_potion"), true);
  const water = recipeQuery("26.1", "water_bottle");
  assert.equal(water.known, true);
  assert.equal(water.virtual?.baseItem, "potion");
  assert.equal(water.virtual?.variant, "water");
  assert.deepEqual(water.recipes, []);

  const awkward = recipeQuery("26.1", "awkward_potion");
  assert.equal(awkward.virtual?.baseItem, "potion");
  assert.equal(awkward.recipes.length, 1);
  assert.equal(awkward.recipes[0].kind, "brew");
  assert.equal(awkward.recipes[0].station, "brewing_stand");
  assert.equal(awkward.recipes[0].source, "brewing-map");
  assert.equal(awkward.recipes[0].variant, "awkward");
  assert.ok(
    awkward.recipes[0].ingredientGroups.some((group) =>
      group.alternatives.includes("water_bottle"),
    ),
  );
  assert.ok(
    awkward.recipes[0].ingredientGroups.some((group) =>
      group.alternatives.includes("nether_wart"),
    ),
  );

  const potionQuery = recipeQuery("26.1", "potion");
  assert.ok(
    potionQuery.recipes.some(
      (recipe) =>
        recipe.kind === "brew" &&
        recipe.variant === "awkward" &&
        recipe.ingredientGroups.some((group) =>
          group.alternatives.includes("water_bottle"),
        ),
    ),
  );
  const healing = potionQuery.recipes.find(
    (recipe) => recipe.kind === "brew" && recipe.variant === "healing",
  );
  assert.ok(healing);
  assert.ok(
    healing.ingredientGroups.some((group) =>
      group.alternatives.includes("glistering_melon_slice"),
    ),
  );
  assert.ok(
    healing.ingredientGroups.some((group) =>
      group.alternatives.includes("awkward_potion"),
    ),
  );

  const splashQuery = recipeQuery("26.1", "splash_potion");
  assert.ok(
    splashQuery.recipes.some(
      (recipe) =>
        recipe.kind === "brew" &&
        recipe.ingredientGroups.some((group) =>
          group.alternatives.includes("gunpowder"),
        ),
    ),
  );
  const lingeringQuery = recipeQuery("26.1", "lingering_potion");
  assert.ok(
    lingeringQuery.recipes.some(
      (recipe) =>
        recipe.kind === "brew" &&
        recipe.ingredientGroups.some((group) =>
          group.alternatives.includes("dragon_breath"),
        ),
    ),
  );

  const potionPlan = planAcquisition("26.1", "potion", 1, {
    water_bottle: 1,
    nether_wart: 1,
    blaze_powder: 1,
  });
  assert.equal(potionPlan.ok, true);
  assert.deepEqual(potionPlan.raw, {});
  assert.deepEqual(potionPlan.stations, ["brewing_stand"]);
  assert.equal(potionPlan.steps.length, 1);
  assert.deepEqual(potionPlan.steps[0], {
    kind: "brew",
    item: "potion",
    count: 1,
    runs: 1,
    batchOutput: 1,
    station: "brewing_stand",
    requiresTable: false,
    ingredients: { nether_wart: 1, water_bottle: 1 },
    source: "brewing-map",
    variant: "awkward",
    baseItem: "potion",
  });
  assert.equal(potionPlan.fuel.length, 1);
  assert.deepEqual(potionPlan.fuel[0], {
    item: "blaze_powder",
    count: 1,
    fromStock: 1,
    raw: 0,
    capacity: 20,
    station: "brewing_stand",
  });
  assert.deepEqual(potionPlan.remainingStock, {});

  const splashPlan = planAcquisition("26.1", "splash_potion", 1, {
    potion: 1,
    gunpowder: 1,
    blaze_powder: 1,
  });
  assert.equal(splashPlan.ok, true);
  assert.deepEqual(splashPlan.raw, {});
  assert.equal(splashPlan.steps.length, 1);
  assert.equal(splashPlan.steps[0].kind, "brew");
  assert.equal(splashPlan.steps[0].item, "splash_potion");
  assert.equal(splashPlan.steps[0].variant, "splash");
  assert.deepEqual(splashPlan.steps[0].ingredients, {
    gunpowder: 1,
    potion: 1,
  });

  const lingeringPlan = planAcquisition("26.1", "lingering_potion", 1, {
    splash_potion: 1,
    dragon_breath: 1,
    blaze_powder: 1,
  });
  assert.equal(lingeringPlan.ok, true);
  assert.equal(lingeringPlan.steps[0].kind, "brew");
  assert.equal(lingeringPlan.steps[0].item, "lingering_potion");
  assert.deepEqual(lingeringPlan.steps[0].ingredients, {
    dragon_breath: 1,
    splash_potion: 1,
  });

  // From scratch the planner builds awkward potion then splash potion; fuel
  // can be disabled explicitly for tests that only track ingredients.
  const fromScratch = planAcquisition("26.1", "splash_potion", 1, {}, {
    fuel: false,
  });
  assert.equal(fromScratch.ok, true);
  assert.deepEqual(fromScratch.raw, {
    gunpowder: 1,
    nether_wart: 1,
    water_bottle: 1,
  });
  assert.deepEqual(
    fromScratch.steps.map((step) => [step.kind, step.item]),
    [
      ["brew", "potion"],
      ["brew", "splash_potion"],
    ],
  );
  assert.deepEqual(fromScratch.fuel, []);
  assert.deepEqual(fromScratch.stations, ["brewing_stand"]);

  const missingStation = planAcquisition("26.1", "splash_potion", 1, {
    potion: 1,
    gunpowder: 1,
    blaze_powder: 1,
  }, {
    stations: { brewing_stand: false },
    raw: false,
  });
  assert.equal(missingStation.ok, false);
  assert.equal(missingStation.steps.length, 0);
  assert.ok(
    missingStation.errors.some(
      (error) =>
        error.code === "missing_station" && error.station === "brewing_stand",
    ),
  );

  const missingFuel = planAcquisition("26.1", "splash_potion", 1, {
    potion: 1,
    gunpowder: 1,
  }, {
    raw: false,
  });
  assert.equal(missingFuel.ok, false);
  assert.ok(
    missingFuel.errors.some(
      (error) =>
        error.code === "unavailable_ingredient" &&
        /blaze_powder/.test(error.message),
    ),
  );

  // With explicit raw restrictions, blaze powder can still be planned from an
  // allowed blaze rod and its craft step is ordered before the brew step.
  const craftedFuel = planAcquisition("26.1", "splash_potion", 1, {
    potion: 1,
    gunpowder: 1,
    blaze_rod: 1,
  }, {
    raw: false,
  });
  assert.equal(craftedFuel.ok, true);
  assert.deepEqual(
    craftedFuel.steps.map((step) => [step.kind, step.item]),
    [
      ["craft", "blaze_powder"],
      ["brew", "splash_potion"],
    ],
  );
  assert.equal(craftedFuel.fuel[0].item, "blaze_powder");
  assert.equal(craftedFuel.fuel[0].fromStock, 0);
  assert.equal(craftedFuel.fuel[0].raw, 0);
  assert.deepEqual(craftedFuel.raw, {});

  const invalidFuel = planAcquisition("26.1", "splash_potion", 1, {
    potion: 1,
    gunpowder: 1,
  }, {
    brewingFuel: "coal",
  });
  assert.equal(invalidFuel.ok, false);
  assert.ok(
    invalidFuel.errors.some(
      (error) =>
        error.code === "unavailable_ingredient" &&
        /brewing fuel table/i.test(error.message),
    ),
  );

  const missingIngredient = planAcquisition("26.1", "lingering_potion", 1, {
    splash_potion: 1,
  }, {
    raw: false,
  });
  assert.equal(missingIngredient.ok, false);
  assert.ok(
    missingIngredient.errors.some(
      (error) =>
        error.code === "unavailable_ingredient" &&
        error.message.includes("dragon_breath"),
    ),
  );
});

test("mob, loot and trade raw sources are provenance metadata, not recipes", () => {
  const expectations: [string, string, string][] = [
    ["white_wool", "mob", "sheep"],
    ["leather", "mob", "cow"],
    ["beef", "mob", "cow"],
    ["string", "mob", "spider"],
    ["bone", "mob", "skeleton"],
    ["gunpowder", "mob", "creeper"],
    ["ender_pearl", "mob", "enderman"],
    ["blaze_rod", "mob", "blaze"],
    ["clay_ball", "loot", "clay"],
    ["dragon_breath", "mob", "ender_dragon"],
    ["netherite_upgrade_smithing_template", "loot", "bastion_remnant"],
    ["bread", "trade", "farmer_villager"],
    ["ender_pearl", "trade", "cleric_villager"],
    ["emerald", "trade", "villager_trading"],
  ];
  for (const [item, source, origin] of expectations) {
    const query = recipeQuery("26.1", item);
    assert.ok(
      query.rawSources.some(
        (entry) => entry.source === source && entry.origin === origin,
      ),
      `${item} should have ${source} provenance from ${origin}`,
    );
    assert.ok(
      query.recipes.every(
        (recipe) =>
          recipe.kind === "craft" ||
          recipe.kind === "smelt" ||
          recipe.kind === "stonecutter" ||
          recipe.kind === "smithing" ||
          recipe.kind === "brew",
      ),
    );
  }

  const wool = recipeQuery("26.1", "white_wool").rawSources.find(
    (entry) => entry.source === "mob" && entry.origin === "sheep",
  );
  assert.ok(wool);
  assert.equal(wool.method, "shearing");
  assert.equal(wool.min, 1);
  assert.equal(wool.max, 3);

  const woolPlan = planAcquisition("26.1", "white_wool", 1, {});
  assert.equal(woolPlan.ok, true);
  assert.deepEqual(woolPlan.steps, []);
  assert.deepEqual(woolPlan.raw, { white_wool: 1 });
  assert.ok(
    woolPlan.rawSources.white_wool.some(
      (entry) => entry.source === "mob" && entry.origin === "sheep",
    ),
  );

  const leatherPlan = planAcquisition("26.1", "leather", 1, {});
  assert.equal(leatherPlan.ok, true);
  assert.deepEqual(leatherPlan.raw, { leather: 1 });
  assert.ok(
    leatherPlan.rawSources.leather.some(
      (entry) => entry.source === "mob" && entry.origin === "cow",
    ),
  );

  const clayPlan = planAcquisition("26.1", "clay_ball", 1, {});
  assert.equal(clayPlan.ok, true);
  assert.deepEqual(clayPlan.raw, { clay_ball: 1 });
  assert.ok(
    clayPlan.rawSources.clay_ball.some(
      (entry) => entry.source === "loot" && entry.origin === "clay",
    ),
  );

  const emeraldPlan = planAcquisition("26.1", "emerald", 1, {});
  assert.equal(emeraldPlan.ok, true);
  assert.deepEqual(emeraldPlan.raw, { emerald: 1 });
  assert.ok(
    emeraldPlan.rawSources.emerald.some((entry) => entry.source === "trade"),
  );

  // Raw source provenance never bypasses explicit raw restrictions or invents
  // a recipe for a no-recipe loot item.
  const disallowed = planAcquisition("26.1", "clay_ball", 1, {}, {
    raw: false,
  });
  assert.equal(disallowed.ok, false);
  assert.ok(
    disallowed.errors.some((error) => error.code === "missing_recipe"),
  );
});

test("recipeSummary exposes new station patterns and honest unsupported cases stay typed", () => {
  const summary = recipeSummary("26.1", "splash_potion");
  assert.equal(summary.recipes[0].kind, "brew");
  assert.equal(summary.recipes[0].station, "brewing_stand");
  assert.equal(summary.recipes[0].source, "brewing-map");
  assert.equal(summary.recipes[0].variant, "splash");
  assert.ok(Array.isArray(summary.rawSources));
  assert.ok(summary.limitations.some((line) => /brewing/i.test(line)));

  const potionSummary = recipeSummary("26.1", "potion");
  assert.ok(
    potionSummary.recipes.some(
      (recipe) => recipe.kind === "brew" && recipe.variant === "healing",
    ),
  );

  // Unsupported direct deepslate tile cutting is not claimed; the existing
  // crafting chain remains the way to obtain it.
  assert.ok(
    recipeQuery("26.1", "deepslate_tiles").recipes.every(
      (recipe) => recipe.kind !== "stonecutter",
    ),
  );
  const deepslate = planAcquisition("26.1", "deepslate_tiles", 4, {});
  assert.equal(deepslate.ok, true);
  assert.deepEqual(deepslate.raw, { cobbled_deepslate: 4 });

  // Non-classic netherite variants are intentionally not claimed as smithing
  // recipes without verified data.
  const nautilus = recipeQuery("26.1", "netherite_nautilus_armor");
  assert.equal(
    nautilus.recipes.some((recipe) => recipe.kind === "smithing"),
    false,
  );
  const unsupported = planAcquisition(
    "26.1",
    "netherite_nautilus_armor",
    1,
    {},
    { raw: false },
  );
  assert.equal(unsupported.ok, false);
  assert.ok(
    unsupported.errors.some(
      (error) =>
        error.code === "missing_recipe" &&
        error.item === "netherite_nautilus_armor",
    ),
  );

  // The template duplication recipe references itself; the planner falls back
  // to loot provenance instead of looping.
  const template = planAcquisition(
    "26.1",
    "netherite_upgrade_smithing_template",
    1,
    {},
  );
  assert.equal(template.ok, true);
  assert.deepEqual(template.steps, []);
  assert.deepEqual(template.raw, { netherite_upgrade_smithing_template: 1 });
  assert.ok(
    template.rawSources.netherite_upgrade_smithing_template.some(
      (entry) => entry.source === "loot",
    ),
  );
  const cycle = planAcquisition("26.1", "coal", 1, {}, { raw: false });
  assert.equal(cycle.ok, false);
  assert.ok(cycle.errors.some((error) => error.code === "recipe_cycle"));

  const unknown = recipeQuery("26.1", "not_a_real_item");
  assert.equal(unknown.known, false);
  assert.equal(unknown.error?.code, "unknown_item");
  assert.deepEqual(unknown.rawSources, []);
});
