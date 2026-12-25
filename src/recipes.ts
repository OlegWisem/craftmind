import mcData from "minecraft-data";
import recipeLoader from "prismarine-recipe";

/** Version used when callers do not specify one. This is the current game
 * version in CraftMind's local world and the version the explicit smelting
 * table was verified against. */
export const CURRENT_VERSION = "26.1";

export type RecipeErrorCode =
  | "unsupported_version"
  | "invalid_count"
  | "invalid_request"
  | "unknown_item"
  | "missing_recipe"
  | "recipe_cycle"
  | "missing_station"
  | "missing_tool"
  | "unavailable_ingredient"
  | "limit_exceeded";

export class RecipeError extends Error {
  readonly code: RecipeErrorCode;
  readonly details?: Record<string, unknown>;
  constructor(
    code: RecipeErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "RecipeError";
    this.code = code;
    this.details = details;
  }
}

export type Stock = Record<string, number>;
export type RecipeKind = "craft" | "smelt";
export type Station = "none" | "crafting_table" | "furnace";
export type RecipeSource = "minecraft-data" | "smelting-map";

export type IngredientGroup = {
  /** Item units needed per recipe run for this group of equivalent slots. */
  count: number;
  /** Concrete item alternatives accepted for each slot in the group. */
  alternatives: string[];
};

export type RecipePattern = {
  output: string;
  /** Items produced by one recipe run. */
  outputCount: number;
  kind: RecipeKind;
  station: Station;
  requiresTable: boolean;
  /** True for shaped crafting patterns, false for shapeless/furnace rules. */
  shaped: boolean;
  ingredientGroups: IngredientGroup[];
  source: RecipeSource;
};

export type CompactRecipe = RecipePattern;

export type RecipeCoverage = {
  version: string;
  registryItems: number;
  recipeItems: number;
  craftableItems: number;
  smeltableItems: number;
  /** Number of concrete crafting recipe rows returned by Recipe.find. */
  rawCraftingRecipes: number;
  craftingPatterns: number;
  smeltingPatterns: number;
  recipePatterns: number;
  shapedPatterns: number;
  shapelessPatterns: number;
  tablePatterns: number;
  smeltingRules: number;
  fuelItems: number;
  sources: string[];
  limitations: string[];
};

export type RecipeQuery = {
  version: string;
  item?: string;
  known: boolean;
  recipes: CompactRecipe[];
  error?: PlannerIssue;
  coverage: RecipeCoverage;
  limitations: string[];
};

export type PlannerIssue = {
  code: RecipeErrorCode;
  message: string;
  item?: string;
  ingredient?: string;
  station?: Station;
  tool?: string;
  path?: string[];
};

export type AcquisitionStep = {
  kind: RecipeKind;
  item: string;
  /** Total output items produced by this step (runs * batchOutput). */
  count: number;
  runs: number;
  /** Output items per recipe run. */
  batchOutput: number;
  station: Station;
  requiresTable: boolean;
  /** Concrete item inputs consumed by all runs of this step. */
  ingredients: Stock;
  source: RecipeSource;
};

export type FuelUse = {
  item: string;
  count: number;
  fromStock: number;
  raw: number;
  /** Maximum furnace smelts those items can complete. */
  capacity: number;
};

export type PlanOptions = {
  /** Restrict what may be left as a raw need. Default: any no-recipe item,
   * plus known natural raw resources whose storage-block recipes are
   * reversible (coal, raw ores, gems). */
  raw?: boolean | readonly string[] | ((item: string) => boolean);
  /** Explicit fuel item(s), in preference order, or false to ignore fuel. */
  fuel?: string | readonly string[] | "auto" | false;
  /** False means the station is unavailable and a recipe requiring it fails. */
  stations?: Partial<Record<Exclude<Station, "none">, boolean>>;
  /** Check raw needs against a small common mining-tool policy. */
  requireTools?: boolean;
  /** Tools already owned, in addition to tools present in stock. */
  tools?: readonly string[] | Partial<Record<string, boolean>>;
  /** Alternative preference order (tie-break only after raw cost). */
  prefer?: readonly string[];
  /** Maximum dependency depth. */
  maxDepth?: number;
};

export type AcquisitionPlan = {
  ok: boolean;
  version: string;
  goal: { item: string; count: number };
  steps: AcquisitionStep[];
  raw: Stock;
  fuel: FuelUse[];
  stations: Exclude<Station, "none">[];
  remainingStock: Stock;
  produced: Stock;
  errors: PlannerIssue[];
  limitations: string[];
};

const LIMITATIONS = [
  "Crafting data comes from minecraft-data 3.120.0 through prismarine-recipe Recipe.find/recipes; tag expansions present in that data are grouped as per-slot alternatives (e.g. plank species and coal/charcoal).",
  "minecraft-data does not expose furnace recipes through prismarine-recipe; smelting uses a small explicit table verified for 26.1 covering common ores, food, stone, glass, brick, terracotta and charcoal.",
  "minecraft-data 26.1 only lists the base log per wood species for the planks recipe; wood/stripped-log variants that are valid in-game tags are not claimed unless the registry recipe data contains them.",
  "Stonecutter, smithing, brewing, trading, loot, mob drops and other non-crafting/non-furnace sources are not planned; such items become raw needs or typed errors depending on options.",
  "Fuel comes from an explicit common-fuel table. Fuel is aggregated across smelt steps in a plan and is taken from stock first, then left as a raw need of the chosen fuel item; fuel itself is not recursively crafted.",
];

/** Natural raw resources whose reversible storage-block recipes would
 * otherwise look like crafting loops (e.g. raw_iron <-> raw_iron_block). */
const BASE_RAW_ITEMS = [
  "coal",
  "raw_iron",
  "raw_copper",
  "raw_gold",
  "diamond",
  "redstone",
  "lapis_lazuli",
  "emerald",
  "cobblestone",
  "cobbled_deepslate",
  "blackstone",
  "dirt",
  "sand",
  "red_sand",
  "gravel",
  "clay_ball",
  "flint",
  "obsidian",
  "netherrack",
  "soul_sand",
  "soul_soil",
  "end_stone",
  "quartz",
  "amethyst_shard",
  "netherite_scrap",
  "wheat",
  "sugar_cane",
  "string",
  "bone",
  "feather",
  "leather",
  "ink_sac",
  "egg",
  "brown_egg",
  "blue_egg",
  "honeycomb",
  "slime_ball",
  "gunpowder",
];

const DEFAULT_PREFERENCE = [
  "oak_log",
  "oak_planks",
  "spruce_log",
  "spruce_planks",
  "birch_log",
  "birch_planks",
  "cobblestone",
  "raw_iron",
  "raw_copper",
  "raw_gold",
  "coal",
  "stick",
];

const WOOD_SPECIES = [
  "oak",
  "spruce",
  "birch",
  "jungle",
  "acacia",
  "dark_oak",
  "mangrove",
  "cherry",
  "pale_oak",
];

const CHARCOAL_WOOD_INPUTS = [
  ...WOOD_SPECIES.flatMap((wood) => [
    `${wood}_log`,
    `${wood}_wood`,
    `stripped_${wood}_log`,
    `stripped_${wood}_wood`,
  ]),
  "crimson_stem",
  "crimson_hyphae",
  "stripped_crimson_stem",
  "stripped_crimson_hyphae",
  "warped_stem",
  "warped_hyphae",
  "stripped_warped_stem",
  "stripped_warped_hyphae",
];

/** Explicit furnace input/output map verified for Minecraft 26.1. Entries are
 * filtered by registry item availability for other versions. This is
 * intentionally small and honest rather than claiming complete furnace data. */
const SMELTING_RULES: { output: string; inputs: string[] }[] = [
  { output: "iron_ingot", inputs: ["raw_iron", "iron_ore", "deepslate_iron_ore"] },
  { output: "gold_ingot", inputs: ["raw_gold", "gold_ore", "deepslate_gold_ore", "nether_gold_ore"] },
  { output: "copper_ingot", inputs: ["raw_copper", "copper_ore", "deepslate_copper_ore"] },
  { output: "netherite_scrap", inputs: ["ancient_debris"] },
  { output: "quartz", inputs: ["nether_quartz_ore"] },
  { output: "coal", inputs: ["coal_ore", "deepslate_coal_ore"] },
  { output: "diamond", inputs: ["diamond_ore", "deepslate_diamond_ore"] },
  { output: "redstone", inputs: ["redstone_ore", "deepslate_redstone_ore"] },
  { output: "lapis_lazuli", inputs: ["lapis_ore", "deepslate_lapis_ore"] },
  { output: "emerald", inputs: ["emerald_ore", "deepslate_emerald_ore"] },
  { output: "cooked_beef", inputs: ["beef"] },
  { output: "cooked_chicken", inputs: ["chicken"] },
  { output: "cooked_porkchop", inputs: ["porkchop"] },
  { output: "cooked_mutton", inputs: ["mutton"] },
  { output: "cooked_rabbit", inputs: ["rabbit"] },
  { output: "cooked_cod", inputs: ["cod"] },
  { output: "cooked_salmon", inputs: ["salmon"] },
  { output: "baked_potato", inputs: ["potato"] },
  { output: "dried_kelp", inputs: ["kelp"] },
  { output: "glass", inputs: ["sand", "red_sand"] },
  { output: "stone", inputs: ["cobblestone"] },
  { output: "smooth_stone", inputs: ["stone"] },
  { output: "brick", inputs: ["clay_ball"] },
  { output: "terracotta", inputs: ["clay"] },
  { output: "nether_brick", inputs: ["netherrack"] },
  { output: "cracked_stone_bricks", inputs: ["stone_bricks"] },
  { output: "cracked_deepslate_bricks", inputs: ["deepslate_bricks"] },
  { output: "cracked_deepslate_tiles", inputs: ["deepslate_tiles"] },
  { output: "cracked_nether_bricks", inputs: ["nether_bricks"] },
  { output: "cracked_polished_blackstone_bricks", inputs: ["polished_blackstone_bricks"] },
  { output: "charcoal", inputs: CHARCOAL_WOOD_INPUTS },
  { output: "popped_chorus_fruit", inputs: ["chorus_fruit"] },
  { output: "green_dye", inputs: ["cactus"] },
];

/** Furnace smelts completed per fuel item (Java Edition values for the common
 * fuels; fractional wood values are handled with floor capacity). */
const SMELTING_FUEL: Record<string, number> = (() => {
  const fuel: Record<string, number> = {
    coal: 8,
    charcoal: 8,
    coal_block: 80,
    blaze_rod: 12,
    dried_kelp_block: 200,
    lava_bucket: 100,
    stick: 0.5,
    bamboo: 0.25,
  };
  for (const wood of WOOD_SPECIES) {
    for (const part of ["log", "wood", "planks"]) fuel[`${wood}_${part}`] = 1.5;
  }
  for (const wood of ["crimson", "warped"]) {
    for (const part of ["stem", "hyphae", "planks"]) fuel[`${wood}_${part}`] = 1.5;
  }
  return fuel;
})();

const AUTO_STOCK_FUEL_ORDER = [
  "coal",
  "charcoal",
  "coal_block",
  "blaze_rod",
  "dried_kelp_block",
  "lava_bucket",
];

const RAW_TOOL_REQUIREMENTS: Record<string, string> = {
  cobblestone: "wooden_pickaxe",
  cobbled_deepslate: "wooden_pickaxe",
  blackstone: "wooden_pickaxe",
  stone: "wooden_pickaxe",
  coal: "wooden_pickaxe",
  sand: "none",
  gravel: "none",
  clay_ball: "none",
  iron_ore: "stone_pickaxe",
  deepslate_iron_ore: "stone_pickaxe",
  raw_iron: "stone_pickaxe",
  raw_copper: "stone_pickaxe",
  copper_ore: "stone_pickaxe",
  deepslate_copper_ore: "stone_pickaxe",
  lapis_ore: "stone_pickaxe",
  deepslate_lapis_ore: "stone_pickaxe",
  lapis_lazuli: "stone_pickaxe",
  gold_ore: "iron_pickaxe",
  deepslate_gold_ore: "iron_pickaxe",
  raw_gold: "iron_pickaxe",
  diamond_ore: "iron_pickaxe",
  deepslate_diamond_ore: "iron_pickaxe",
  diamond: "iron_pickaxe",
  redstone_ore: "iron_pickaxe",
  deepslate_redstone_ore: "iron_pickaxe",
  redstone: "iron_pickaxe",
  emerald_ore: "iron_pickaxe",
  deepslate_emerald_ore: "iron_pickaxe",
  emerald: "iron_pickaxe",
  obsidian: "diamond_pickaxe",
  ancient_debris: "diamond_pickaxe",
  netherite_scrap: "diamond_pickaxe",
};

const PICKAXE_TIERS = [
  "wooden_pickaxe",
  "stone_pickaxe",
  "iron_pickaxe",
  "diamond_pickaxe",
  "netherite_pickaxe",
];

type RegistryLike = {
  items: Record<number, { id: number; name: string } | undefined>;
  itemsByName: Record<string, { id: number; name: string } | undefined>;
  recipes: Record<string, unknown[]>;
};

type RawRecipeLike = {
  result: { id: number; count?: number };
  inShape?: ({ id: number } | null | undefined)[][] | null;
  ingredients?: ({ id: number } | null | undefined)[] | null;
  requiresTable?: boolean;
};

type Catalog = {
  version: string;
  registry: RegistryLike;
  knownItems: Set<string>;
  recipesByOutput: Map<string, RecipePattern[]>;
  rawBase: Set<string>;
  fuel: Record<string, number>;
  coverage: RecipeCoverage;
  limitations: string[];
};

const catalogCache = new Map<string, Catalog>();

function nowVersion(version: string | undefined): string {
  return version ?? CURRENT_VERSION;
}

function assertSupportedVersion(version: string) {
  const supported = (mcData as unknown as {
    supportedVersions?: { pc?: string[] };
  }).supportedVersions?.pc;
  if (!supported || !supported.includes(version)) {
    throw new RecipeError(
      "unsupported_version",
      "Unsupported Minecraft version: " + version,
      { version },
    );
  }
}

function sortedStock(input: Stock): Stock {
  const out: Stock = {};
  for (const key of Object.keys(input).sort()) {
    const value = input[key];
    if (Number.isFinite(value) && value > 0) out[key] = value;
  }
  return out;
}

function cloneStock(input: Stock): Stock {
  const out: Stock = {};
  for (const [key, value] of Object.entries(input)) if (value > 0) out[key] = value;
  return out;
}

function clonePattern(pattern: RecipePattern): CompactRecipe {
  return {
    output: pattern.output,
    outputCount: pattern.outputCount,
    kind: pattern.kind,
    station: pattern.station,
    requiresTable: pattern.requiresTable,
    shaped: pattern.shaped,
    ingredientGroups: pattern.ingredientGroups.map((group) => ({
      count: group.count,
      alternatives: [...group.alternatives],
    })),
    source: pattern.source,
  };
}

function clonePatterns(patterns: readonly RecipePattern[]): CompactRecipe[] {
  return patterns.map(clonePattern);
}

function patternSignature(pattern: RecipePattern): string {
  const groups = pattern.ingredientGroups
    .map((group) => `${group.count}:${group.alternatives.join(",")}`)
    .join(";");
  return [
    pattern.output,
    pattern.outputCount,
    pattern.kind,
    pattern.station,
    pattern.requiresTable ? "T" : "F",
    pattern.shaped ? "S" : "L",
    groups,
  ].join("|");
}

function alignShapelessColumns(columns: Set<string>[], items: string[]) {
  if (columns.length !== items.length) return false;
  const remaining = [...items];
  const assigned = new Set<number>();
  // First bind items that already fit exactly one open column. This keeps
  // fixed ingredients aligned even when an expanded tag alternative appears
  // at a different array position in a later data row.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = remaining.length - 1; i >= 0; i--) {
      const item = remaining[i];
      const candidates: number[] = [];
      for (let c = 0; c < columns.length; c++) {
        if (!assigned.has(c) && columns[c].has(item)) candidates.push(c);
      }
      if (candidates.length === 1) {
        const c = candidates[0];
        assigned.add(c);
        columns[c].add(item);
        remaining.splice(i, 1);
      }
    }
  }
  for (const item of remaining) {
    const open: number[] = [];
    for (let c = 0; c < columns.length; c++) if (!assigned.has(c)) open.push(c);
    if (!open.length) return false;
    // Prefer the most constrained (smallest alternative set) open column so a
    // new tag value lands in an already-varying slot rather than a fixed one.
    open.sort((a, b) => columns[a].size - columns[b].size || a - b);
    const c = open[0];
    assigned.add(c);
    columns[c].add(item);
  }
  return true;
}

function buildCraftPatternsFor(
  registry: RegistryLike,
  Recipe: { find(id: number, metadata: number | null): RawRecipeLike[] },
  outputId: number,
  outputName: string,
): { patterns: RecipePattern[]; rawCount: number } {
  const rawRecipes = Recipe.find(outputId, null);
  const nameOf = (id: number) => registry.items[id]?.name;
  type Entry = {
    shaped: boolean;
    slots: string[];
    count: number;
    table: boolean;
  };
  const buckets = new Map<string, Entry[]>();
  for (const raw of rawRecipes) {
    const count = raw.result?.count && raw.result.count > 0 ? raw.result.count : 1;
    const table = raw.requiresTable === true;
    if (Array.isArray(raw.inShape)) {
      const shape = raw.inShape;
      const rows = shape.length;
      const cols = shape[0]?.length ?? 0;
      if (!rows || !cols) continue;
      const mask: string[] = [];
      const slots: string[] = [];
      let valid = true;
      for (let y = 0; y < rows; y++) {
        const row = shape[y] ?? [];
        let rowMask = "";
        for (let x = 0; x < cols; x++) {
          const cell = row[x];
          const id = typeof cell?.id === "number" ? cell.id : -1;
          if (id < 0) {
            rowMask += "0";
            continue;
          }
          const name = nameOf(id);
          if (!name) {
            valid = false;
            break;
          }
          rowMask += "1";
          slots.push(name);
        }
        if (!valid) break;
        mask.push(rowMask);
      }
      if (!valid || !slots.length) continue;
      const key = `S:${mask.join("/")}:${count}:${table ? 1 : 0}`;
      const bucket = buckets.get(key) ?? [];
      bucket.push({ shaped: true, slots, count, table });
      buckets.set(key, bucket);
    } else if (Array.isArray(raw.ingredients)) {
      const slots: string[] = [];
      let valid = true;
      for (const cell of raw.ingredients) {
        const id = typeof cell?.id === "number" ? cell.id : -1;
        if (id < 0) continue;
        const name = nameOf(id);
        if (!name) {
          valid = false;
          break;
        }
        slots.push(name);
      }
      if (!valid || !slots.length) continue;
      const key = `L:${slots.length}:${count}:${table ? 1 : 0}`;
      const bucket = buckets.get(key) ?? [];
      bucket.push({ shaped: false, slots, count, table });
      buckets.set(key, bucket);
    }
  }

  const patterns: RecipePattern[] = [];
  const seen = new Set<string>();
  for (const entries of buckets.values()) {
    const first = entries[0];
    const slotsCount = first.slots.length;
    let columns: Set<string>[] = [];
    for (const entry of entries) {
      if (entry.slots.length !== slotsCount) continue;
      if (!columns.length) {
        columns = entry.slots.map((item) => new Set([item]));
        continue;
      }
      if (entry.shaped) {
        for (let i = 0; i < slotsCount; i++) columns[i].add(entry.slots[i]);
      } else if (!alignShapelessColumns(columns, entry.slots)) {
        // A degenerate bucket should not claim mixed ingredients that were
        // never aligned. Split it into its own single-recipe pattern below.
        columns = [];
        break;
      }
    }
    if (!columns.length) {
      for (const entry of entries) {
        const groups = new Map<string, number>();
        const order: string[] = [];
        for (const item of entry.slots) {
          if (!groups.has(item)) order.push(item);
          groups.set(item, (groups.get(item) ?? 0) + 1);
        }
        const pattern: RecipePattern = {
          output: outputName,
          outputCount: entry.count,
          kind: "craft",
          station: entry.table ? "crafting_table" : "none",
          requiresTable: entry.table,
          shaped: entry.shaped,
          ingredientGroups: order.map((item) => ({
            count: groups.get(item)!,
            alternatives: [item],
          })),
          source: "minecraft-data",
        };
        if (!seen.has(patternSignature(pattern))) {
          seen.add(patternSignature(pattern));
          patterns.push(pattern);
        }
      }
      continue;
    }
    const grouped = new Map<string, number>();
    const order: string[] = [];
    for (const column of columns) {
      const alternatives = [...column].sort();
      const key = alternatives.join("\u0001");
      if (!grouped.has(key)) order.push(key);
      grouped.set(key, (grouped.get(key) ?? 0) + 1);
    }
    const pattern: RecipePattern = {
      output: outputName,
      outputCount: first.count,
      kind: "craft",
      station: first.table ? "crafting_table" : "none",
      requiresTable: first.table,
      shaped: first.shaped,
      ingredientGroups: order.map((key) => ({
        count: grouped.get(key)!,
        alternatives: key.split("\u0001"),
      })),
      source: "minecraft-data",
    };
    const signature = patternSignature(pattern);
    if (!seen.has(signature)) {
      seen.add(signature);
      patterns.push(pattern);
    }
  }
  patterns.sort((a, b) => patternSignature(a).localeCompare(patternSignature(b)));
  return { patterns, rawCount: rawRecipes.length };
}

function buildCatalog(version: string): Catalog {
  assertSupportedVersion(version);
  let registry: RegistryLike;
  try {
    registry = mcData(version) as unknown as RegistryLike;
  } catch (error) {
    throw new RecipeError(
      "unsupported_version",
      "Cannot load minecraft-data for " + version + ": " + String(error),
      { version },
    );
  }
  const loader = recipeLoader as unknown as (value: unknown) => {
    Recipe: { find(id: number, metadata: number | null): RawRecipeLike[] };
  };
  const { Recipe } = loader(registry);
  const knownItems = new Set(Object.keys(registry.itemsByName));
  const recipesByOutput = new Map<string, RecipePattern[]>();
  let rawCraftingRecipes = 0;
  let shapedPatterns = 0;
  let shapelessPatterns = 0;
  let tablePatterns = 0;
  const craftableItems = new Set<string>();
  const smeltableItems = new Set<string>();

  for (const key of Object.keys(registry.recipes)) {
    const outputId = Number(key);
    if (!Number.isFinite(outputId)) continue;
    const outputName = registry.items[outputId]?.name;
    if (!outputName) continue;
    const { patterns, rawCount } = buildCraftPatternsFor(
      registry,
      Recipe,
      outputId,
      outputName,
    );
    if (!patterns.length) continue;
    rawCraftingRecipes += rawCount;
    craftableItems.add(outputName);
    for (const pattern of patterns) {
      recipesByOutput.set(outputName, [
        ...(recipesByOutput.get(outputName) ?? []),
        pattern,
      ]);
      if (pattern.shaped) shapedPatterns++;
      else shapelessPatterns++;
      if (pattern.requiresTable) tablePatterns++;
    }
  }

  const smeltRulesPresent: { output: string; inputs: string[] }[] = [];
  let smeltingRules = 0;
  for (const rule of SMELTING_RULES) {
    if (!knownItems.has(rule.output)) continue;
    const inputs = rule.inputs.filter((input) => knownItems.has(input));
    if (!inputs.length) continue;
    smeltRulesPresent.push({ output: rule.output, inputs });
    smeltingRules += inputs.length;
  }
  const smeltInputsByOutput = new Map<string, string[]>();
  for (const rule of smeltRulesPresent) {
    const list = smeltInputsByOutput.get(rule.output) ?? [];
    for (const input of rule.inputs) if (!list.includes(input)) list.push(input);
    smeltInputsByOutput.set(rule.output, list);
  }
  let smeltingPatterns = 0;
  for (const [output, inputs] of smeltInputsByOutput) {
    smeltableItems.add(output);
    const pattern: RecipePattern = {
      output,
      outputCount: 1,
      kind: "smelt",
      station: "furnace",
      requiresTable: false,
      shaped: false,
      ingredientGroups: [{ count: 1, alternatives: inputs.sort() }],
      source: "smelting-map",
    };
    recipesByOutput.set(output, [
      ...(recipesByOutput.get(output) ?? []),
      pattern,
    ]);
    smeltingPatterns++;
  }
  for (const patterns of recipesByOutput.values()) {
    patterns.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "craft" ? -1 : 1;
      return patternSignature(a).localeCompare(patternSignature(b));
    });
  }

  const fuel: Record<string, number> = {};
  for (const [item, rate] of Object.entries(SMELTING_FUEL)) {
    if (knownItems.has(item) && rate > 0) fuel[item] = rate;
  }

  const limitations = [...LIMITATIONS];
  const coverage: RecipeCoverage = {
    version,
    registryItems: knownItems.size,
    recipeItems: recipesByOutput.size,
    craftableItems: craftableItems.size,
    smeltableItems: smeltableItems.size,
    rawCraftingRecipes,
    craftingPatterns:
      shapedPatterns +
      shapelessPatterns,
    smeltingPatterns,
    recipePatterns: [...recipesByOutput.values()].reduce(
      (sum, patterns) => sum + patterns.length,
      0,
    ),
    shapedPatterns,
    shapelessPatterns,
    tablePatterns,
    smeltingRules,
    fuelItems: Object.keys(fuel).length,
    sources: ["minecraft-data", "prismarine-recipe", "explicit-smelting/26.1"],
    limitations,
  };
  return {
    version,
    registry,
    knownItems,
    recipesByOutput,
    rawBase: new Set(BASE_RAW_ITEMS),
    fuel,
    coverage,
    limitations,
  };
}

function getCatalog(versionInput?: string): Catalog {
  const version = nowVersion(versionInput);
  const cached = catalogCache.get(version);
  if (cached) return cached;
  const built = buildCatalog(version);
  catalogCache.set(version, built);
  return built;
}

/** True when the item name exists in the registry for this version. */
export function isKnownItem(version: string, item: string): boolean {
  const catalog = getCatalog(version);
  return typeof item === "string" && catalog.knownItems.has(item);
}

/** Compact recipe/catalog query. With no item it returns only coverage.
 * With an item it returns concrete patterns for that item (including
 * alternatives and smelting rules) without dumping the whole catalog. */
export function recipeQuery(version: string = CURRENT_VERSION, item?: string): RecipeQuery {
  const catalog = getCatalog(version);
  const coverage = catalog.coverage;
  const limitations = [...catalog.limitations];
  if (item === undefined) {
    return { version: catalog.version, known: false, recipes: [], coverage, limitations };
  }
  const known = catalog.knownItems.has(item);
  const patterns = known
    ? clonePatterns(catalog.recipesByOutput.get(item) ?? [])
    : [];
  const query: RecipeQuery = {
    version: catalog.version,
    item,
    known,
    recipes: patterns,
    coverage,
    limitations,
  };
  if (!known) {
    query.error = {
      code: "unknown_item",
      item,
      message: `Unknown item for Minecraft ${catalog.version}: ${item}`,
    };
  }
  return query;
}

type MutableState = {
  stock: Stock;
  steps: AcquisitionStep[];
  raw: Stock;
  produced: Stock;
};

type PlanCandidate = {
  ok: boolean;
  state: MutableState;
  score: PlanScore;
  issues: PlannerIssue[];
};

type PlanScore = {
  rawTotal: number;
  rawTypes: number;
  steps: number;
};

type PlanContext = {
  catalog: Catalog;
  options: PlanOptions;
  maxDepth: number;
  preference: Map<string, number>;
  canBeRaw: (item: string) => boolean;
};

function cloneState(state: MutableState): MutableState {
  return {
    stock: cloneStock(state.stock),
    steps: [...state.steps],
    raw: cloneStock(state.raw),
    produced: cloneStock(state.produced),
  };
}

function scoreState(state: MutableState): PlanScore {
  let rawTotal = 0;
  let rawTypes = 0;
  for (const value of Object.values(state.raw)) {
    if (value > 0) {
      rawTotal += value;
      rawTypes++;
    }
  }
  return { rawTotal, rawTypes, steps: state.steps.length };
}

function betterScore(a: PlanScore, b: PlanScore | undefined): boolean {
  if (!b) return true;
  if (a.rawTotal !== b.rawTotal) return a.rawTotal < b.rawTotal;
  if (a.rawTypes !== b.rawTypes) return a.rawTypes < b.rawTypes;
  return a.steps < b.steps;
}

function makeIssue(
  code: RecipeErrorCode,
  message: string,
  fields: Partial<PlannerIssue> = {},
): PlannerIssue {
  return { code, message, ...fields };
}

function issueKey(issue: PlannerIssue): string {
  return [issue.code, issue.item ?? "", issue.ingredient ?? "", issue.station ?? "", issue.tool ?? "", (issue.path ?? []).join(">")].join("|");
}

function dedupeIssues(issues: PlannerIssue[]): PlannerIssue[] {
  const seen = new Set<string>();
  const out: PlannerIssue[] = [];
  for (const issue of issues) {
    const key = issueKey(issue);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
}

function rawAllowed(ctx: PlanContext, item: string): boolean {
  return ctx.canBeRaw(item);
}

function preferenceRank(item: string, preference: Map<string, number>): number {
  const rank = preference.get(item);
  return rank === undefined ? Number.MAX_SAFE_INTEGER : rank;
}

function sortAlternatives(items: readonly string[], ctx: PlanContext): string[] {
  return [...items].sort((a, b) => {
    const ar = preferenceRank(a, ctx.preference);
    const br = preferenceRank(b, ctx.preference);
    if (ar !== br) return ar - br;
    return a.localeCompare(b);
  });
}

function takeStock(stock: Stock, item: string, amount: number): number {
  const have = stock[item] ?? 0;
  const used = Math.min(have, amount);
  if (used <= 0) return 0;
  const left = have - used;
  if (left > 0) stock[item] = left;
  else delete stock[item];
  return used;
}

function addStock(stock: Stock, item: string, amount: number) {
  if (amount <= 0) return;
  stock[item] = (stock[item] ?? 0) + amount;
}

function produce(
  item: string,
  qty: number,
  state: MutableState,
  path: string[],
  ctx: PlanContext,
): PlanCandidate {
  if (qty <= 0) {
    const copy = cloneState(state);
    return { ok: true, state: copy, score: scoreState(copy), issues: [] };
  }
  if (!ctx.catalog.knownItems.has(item)) {
    const issue = makeIssue("unknown_item", `Unknown item for Minecraft ${ctx.catalog.version}: ${item}`, {
      item,
      path: [...path],
    });
    return { ok: false, state: cloneState(state), score: scoreState(state), issues: [issue] };
  }
  const base = cloneState(state);
  const fromStock = takeStock(base.stock, item, qty);
  let remaining = qty - fromStock;
  if (remaining <= 0) {
    return { ok: true, state: base, score: scoreState(base), issues: [] };
  }
  const inPath = path.includes(item);
  const failures: PlannerIssue[] = [];
  const candidates: PlanCandidate[] = [];

  if (inPath) {
    failures.push(
      makeIssue("recipe_cycle", `Recipe cycle while acquiring ${item}: ${[...path, item].join(" -> ")}`, {
        item,
        path: [...path, item],
      }),
    );
  } else {
    if (path.length >= ctx.maxDepth) {
      failures.push(
        makeIssue("limit_exceeded", `Dependency depth exceeded while acquiring ${item}`, {
          item,
          path: [...path, item],
        }),
      );
    } else {
      const patterns = ctx.catalog.recipesByOutput.get(item) ?? [];
      for (const pattern of patterns) {
        if (pattern.requiresTable && ctx.options.stations?.crafting_table === false) {
          failures.push(
            makeIssue("missing_station", `${pattern.output} needs a crafting table`, {
              item: pattern.output,
              ingredient: item,
              station: "crafting_table",
            }),
          );
          continue;
        }
        if (pattern.station === "furnace" && ctx.options.stations?.furnace === false) {
          failures.push(
            makeIssue("missing_station", `${pattern.output} needs a furnace`, {
              item: pattern.output,
              ingredient: item,
              station: "furnace",
            }),
          );
          continue;
        }
        const result = tryPattern(pattern, remaining, base, [...path, item], ctx);
        if (result.ok) candidates.push(result);
        else failures.push(...result.issues);
      }
    }
  }

  if (rawAllowed(ctx, item)) {
    const rawState = cloneState(base);
    rawState.raw[item] = (rawState.raw[item] ?? 0) + remaining;
    candidates.push({ ok: true, state: rawState, score: scoreState(rawState), issues: [] });
  }

  if (candidates.length) {
    let best = candidates[0];
    for (let i = 1; i < candidates.length; i++) {
      if (betterScore(candidates[i].score, best.score)) best = candidates[i];
    }
    return best;
  }

  if (path.length === 0) {
    const patterns = ctx.catalog.recipesByOutput.get(item) ?? [];
    if (!patterns.length && !rawAllowed(ctx, item)) {
      failures.push(
        makeIssue("missing_recipe", `No recipe or allowed raw source for ${item}`, {
          item,
          path: [],
        }),
      );
    }
  } else {
    const patterns = ctx.catalog.recipesByOutput.get(item) ?? [];
    if (!patterns.length && !rawAllowed(ctx, item)) {
      failures.push(
        makeIssue("unavailable_ingredient", `Ingredient ${item} is not craftable from allowed raw items`, {
          item,
          ingredient: item,
          path: [...path],
        }),
      );
    }
  }
  if (!failures.length) {
    failures.push(
      makeIssue(
        ctx.catalog.recipesByOutput.has(item) || rawAllowed(ctx, item)
          ? "unavailable_ingredient"
          : "missing_recipe",
        `Cannot acquire ${item}`,
        { item, path: [...path] },
      ),
    );
  }
  return {
    ok: false,
    state: base,
    score: scoreState(base),
    issues: dedupeIssues(failures),
  };
}

function tryPattern(
  pattern: RecipePattern,
  remaining: number,
  base: MutableState,
  path: string[],
  ctx: PlanContext,
): PlanCandidate {
  const runs = Math.ceil(remaining / Math.max(1, pattern.outputCount));
  let state = cloneState(base);
  const usedIngredients: Stock = {};
  const groups = [...pattern.ingredientGroups].sort((a, b) => {
    if (a.alternatives.length !== b.alternatives.length)
      return a.alternatives.length - b.alternatives.length;
    if (a.count !== b.count) return b.count - a.count;
    return a.alternatives.join(",").localeCompare(b.alternatives.join(","));
  });
  const failures: PlannerIssue[] = [];
  for (const group of groups) {
    let need = group.count * runs;
    if (need <= 0) continue;
    const alternatives = sortAlternatives(group.alternatives, ctx);
    for (const alt of alternatives) {
      if (need <= 0) break;
      const used = takeStock(state.stock, alt, need);
      if (used > 0) {
        usedIngredients[alt] = (usedIngredients[alt] ?? 0) + used;
        need -= used;
      }
    }
    if (need <= 0) continue;
    let bestAlt: { alt: string; candidate: PlanCandidate } | undefined;
    const altFailures: PlannerIssue[] = [];
    for (const alt of alternatives) {
      const candidate = produce(alt, need, cloneState(state), path, ctx);
      if (!candidate.ok) {
        altFailures.push(...candidate.issues);
        continue;
      }
      if (!bestAlt || betterScore(candidate.score, bestAlt.candidate.score)) {
        bestAlt = { alt, candidate };
      }
    }
    if (!bestAlt) {
      failures.push(
        ...altFailures.length
          ? altFailures
          : [
              makeIssue(
                "unavailable_ingredient",
                `No usable alternative for ingredient group ${group.alternatives.join("/")} in ${pattern.output}`,
                { item: pattern.output, path: [...path] },
              ),
            ],
      );
      return {
        ok: false,
        state: base,
        score: scoreState(base),
        issues: dedupeIssues(failures),
      };
    }
    state = bestAlt.candidate.state;
    usedIngredients[bestAlt.alt] = (usedIngredients[bestAlt.alt] ?? 0) + need;
  }

  const producedCount = runs * pattern.outputCount;
  state.steps.push({
    kind: pattern.kind,
    item: pattern.output,
    count: producedCount,
    runs,
    batchOutput: pattern.outputCount,
    station: pattern.station,
    requiresTable: pattern.requiresTable,
    ingredients: sortedStock(usedIngredients),
    source: pattern.source,
  });
  state.produced[pattern.output] = (state.produced[pattern.output] ?? 0) + producedCount;
  addStock(state.stock, pattern.output, producedCount);
  takeStock(state.stock, pattern.output, remaining);
  return { ok: true, state, score: scoreState(state), issues: [] };
}

function fuelNeededFor(smelts: number, rate: number): number {
  if (smelts <= 0) return 0;
  if (rate <= 0) return Number.POSITIVE_INFINITY;
  return Math.max(1, Math.ceil(smelts / rate));
}

function fuelCapacity(count: number, rate: number): number {
  return Math.floor(count * rate + 1e-9);
}

function availableTools(ctx: PlanContext, stock: Stock): Set<string> {
  const tools = new Set<string>();
  for (const [item, count] of Object.entries(stock)) {
    if (count > 0 && item.endsWith("_pickaxe")) tools.add(item);
  }
  for (const item of Object.keys(RAW_TOOL_REQUIREMENTS)) {
    if ((stock[item] ?? 0) > 0) tools.add(item);
  }
  const supplied = ctx.options.tools;
  if (Array.isArray(supplied)) {
    for (const tool of supplied) tools.add(tool);
  } else if (supplied && typeof supplied === "object") {
    for (const [tool, available] of Object.entries(supplied)) {
      if (available) tools.add(tool);
    }
  }
  return tools;
}

function hasTool(tools: Set<string>, required: string): boolean {
  const requiredTier = PICKAXE_TIERS.indexOf(required);
  if (requiredTier < 0) return tools.has(required);
  for (const tool of tools) {
    const tier = PICKAXE_TIERS.indexOf(tool);
    if (tier >= requiredTier) return true;
  }
  return false;
}

function applyFuel(
  state: MutableState,
  smelts: number,
  ctx: PlanContext,
): { fuel: FuelUse[]; issues: PlannerIssue[] } {
  if (smelts <= 0 || ctx.options.fuel === false) return { fuel: [], issues: [] };
  const fuelOption = ctx.options.fuel;
  const explicit = typeof fuelOption === "string" && fuelOption !== "auto"
    ? [fuelOption]
    : Array.isArray(fuelOption)
      ? [...fuelOption]
      : undefined;
  const fuelUses: FuelUse[] = [];
  const issues: PlannerIssue[] = [];
  let remaining = smelts;
  const consumeFromStock = (item: string) => {
    if (remaining <= 0) return;
    const rate = ctx.catalog.fuel[item];
    if (!rate) return;
    const have = state.stock[item] ?? 0;
    if (have <= 0) return;
    const needed = fuelNeededFor(remaining, rate);
    const used = Math.min(have, needed);
    if (used <= 0) return;
    takeStock(state.stock, item, used);
    const capacity = fuelCapacity(used, rate);
    const covered = Math.min(remaining, capacity);
    remaining -= covered;
    fuelUses.push({
      item,
      count: used,
      fromStock: used,
      raw: 0,
      capacity,
    });
  };
  if (explicit) {
    for (const item of explicit) {
      if (!ctx.catalog.fuel[item]) {
        issues.push(
          makeIssue("unavailable_ingredient", `${item} is not in the explicit fuel table`, {
            item,
            ingredient: item,
          }),
        );
        continue;
      }
      consumeFromStock(item);
    }
    if (remaining > 0) {
      const fallback = explicit.find((item) => ctx.catalog.fuel[item]);
      if (!fallback) {
        issues.push(
          makeIssue("missing_recipe", "No valid fuel item was supplied for smelting", {
            item: "coal",
          }),
        );
      } else if (!rawAllowed(ctx, fallback)) {
        issues.push(
          makeIssue("unavailable_ingredient", `Fuel ${fallback} is needed but not an allowed raw item`, {
            item: fallback,
            ingredient: fallback,
          }),
        );
      } else {
        const rate = ctx.catalog.fuel[fallback];
        const count = fuelNeededFor(remaining, rate);
        const capacity = fuelCapacity(count, rate);
        state.raw[fallback] = (state.raw[fallback] ?? 0) + count;
        fuelUses.push({ item: fallback, count, fromStock: 0, raw: count, capacity });
        remaining = Math.max(0, remaining - Math.min(remaining, capacity));
      }
    }
  } else {
    for (const item of AUTO_STOCK_FUEL_ORDER) {
      if (remaining <= 0) break;
      if (ctx.catalog.fuel[item]) consumeFromStock(item);
    }
    if (remaining > 0) {
      const fallback = ["coal", "charcoal"].find(
        (item) => ctx.catalog.fuel[item] && rawAllowed(ctx, item),
      );
      if (!fallback) {
        issues.push(
          makeIssue("unavailable_ingredient", "Coal/charcoal fuel is needed but not an allowed raw item", {
            item: "coal",
            ingredient: "coal",
          }),
        );
      } else {
        const rate = ctx.catalog.fuel[fallback];
        const count = fuelNeededFor(remaining, rate);
        const capacity = fuelCapacity(count, rate);
        state.raw[fallback] = (state.raw[fallback] ?? 0) + count;
        fuelUses.push({ item: fallback, count, fromStock: 0, raw: count, capacity });
      }
    }
  }
  return { fuel: fuelUses, issues };
}

function planFailure(
  version: string,
  goalItem: string,
  count: number,
  errors: PlannerIssue[],
  limitations: string[] = [],
  remainingStock: Stock = {},
): AcquisitionPlan {
  return {
    ok: false,
    version,
    goal: { item: goalItem, count },
    steps: [],
    raw: {},
    fuel: [],
    stations: [],
    remainingStock: sortedStock(remainingStock),
    produced: {},
    errors,
    limitations,
  };
}

/** Deterministic acquisition/crafting plan. It never executes world actions.
 * Planning failures are returned as typed errors; unsupported versions and
 * invalid arguments are also represented as typed errors in the result. */
export function planAcquisition(
  version: string = CURRENT_VERSION,
  goalItem = "",
  count = 1,
  stock: Stock = {},
  options: PlanOptions = {},
): AcquisitionPlan {
  const requestedVersion = nowVersion(version);
  if (typeof goalItem !== "string" || !goalItem) {
    return planFailure(requestedVersion, String(goalItem ?? ""), Number(count), [
      makeIssue("invalid_request", "goalItem must be a non-empty item name"),
    ]);
  }
  if (!Number.isSafeInteger(count) || count < 0) {
    return planFailure(requestedVersion, goalItem, Number(count), [
      makeIssue("invalid_count", "count must be a non-negative integer", { item: goalItem }),
    ]);
  }
  let catalog: Catalog;
  try {
    catalog = getCatalog(requestedVersion);
  } catch (error) {
    if (error instanceof RecipeError) {
      return planFailure(requestedVersion, goalItem, count, [
        makeIssue(error.code, error.message, { item: goalItem }),
      ]);
    }
    throw error;
  }
  const invalidStock = Object.entries(stock ?? {}).find(
    ([, value]) => typeof value !== "number" || !Number.isFinite(value) || value < 0,
  );
  if (invalidStock) {
    return planFailure(requestedVersion, goalItem, count, [
      makeIssue("invalid_request", `Invalid stock amount for ${invalidStock[0]}`, {
        item: invalidStock[0],
      }),
    ]);
  }
  if (!catalog.knownItems.has(goalItem)) {
    return planFailure(requestedVersion, goalItem, count, [
      makeIssue("unknown_item", `Unknown item for Minecraft ${requestedVersion}: ${goalItem}`, {
        item: goalItem,
      }),
    ], [...catalog.limitations], stock);
  }
  if (count === 0) {
    return {
      ok: true,
      version: requestedVersion,
      goal: { item: goalItem, count },
      steps: [],
      raw: {},
      fuel: [],
      stations: [],
      remainingStock: sortedStock(stock),
      produced: {},
      errors: [],
      limitations: [...catalog.limitations],
    };
  }
  const preference = new Map<string, number>();
  const preferenceList = [...(options.prefer ?? []), ...DEFAULT_PREFERENCE];
  preferenceList.forEach((item, index) => {
    if (!preference.has(item)) preference.set(item, index);
  });
  const rawOption = options.raw;
  const canBeRaw = (item: string): boolean => {
    if (!catalog.knownItems.has(item)) return false;
    if (rawOption === false) return false;
    if (rawOption === true || rawOption === undefined) {
      return catalog.rawBase.has(item) || !catalog.recipesByOutput.has(item);
    }
    if (Array.isArray(rawOption)) return rawOption.includes(item);
    if (typeof rawOption === "function") return rawOption(item) === true;
    return false;
  };
  const ctx: PlanContext = {
    catalog,
    options,
    maxDepth: options.maxDepth ?? 24,
    preference,
    canBeRaw,
  };
  const initial: MutableState = {
    stock: cloneStock(stock),
    steps: [],
    raw: {},
    produced: {},
  };
  const result = produce(goalItem, count, initial, [], ctx);
  if (!result.ok) {
    return planFailure(
      requestedVersion,
      goalItem,
      count,
      dedupeIssues(result.issues),
      [...catalog.limitations],
      stock,
    );
  }
  let state = result.state;
  const errors: PlannerIssue[] = [];
  const smelts = state.steps
    .filter((step) => step.kind === "smelt")
    .reduce((sum, step) => sum + step.runs, 0);
  const fuelResult = applyFuel(state, smelts, ctx);
  const fuelIssues = [...fuelResult.issues];
  if (fuelIssues.length) errors.push(...fuelIssues);

  if (options.requireTools) {
    const tools = availableTools(ctx, state.stock);
    for (const rawItem of Object.keys(state.raw)) {
      const required = RAW_TOOL_REQUIREMENTS[rawItem];
      if (required && required !== "none" && !hasTool(tools, required)) {
        errors.push(
          makeIssue("missing_tool", `${rawItem} needs ${required}`, {
            item: rawItem,
            tool: required,
          }),
        );
      }
    }
  }
  const stations = new Set<Exclude<Station, "none">>();
  for (const step of state.steps) {
    if (step.station !== "none") stations.add(step.station);
  }
  const stationOrder: Exclude<Station, "none">[] = ["crafting_table", "furnace"];
  const finalErrors = dedupeIssues(errors);
  return {
    ok: finalErrors.length === 0,
    version: requestedVersion,
    goal: { item: goalItem, count },
    steps: state.steps,
    raw: sortedStock(state.raw),
    fuel: fuelResult.fuel,
    stations: stationOrder.filter((station) => stations.has(station)),
    remainingStock: sortedStock(state.stock),
    produced: sortedStock(state.produced),
    errors: finalErrors,
    limitations: [...catalog.limitations],
  };
}

/** Compact helper for prompts/diagnostics: item recipe patterns and all
 * ingredient alternatives without exposing the full catalog. */
export function recipeSummary(version: string = CURRENT_VERSION, item: string) {
  const query = recipeQuery(version, item);
  const alternatives = [
    ...new Set(
      query.recipes.flatMap((recipe) =>
        recipe.ingredientGroups.flatMap((group) => group.alternatives),
      ),
    ),
  ].sort();
  return {
    version: query.version,
    item,
    known: query.known,
    recipeCount: query.recipes.length,
    recipes: query.recipes.map((recipe) => ({
      kind: recipe.kind,
      output: recipe.output,
      outputCount: recipe.outputCount,
      station: recipe.station,
      requiresTable: recipe.requiresTable,
      shaped: recipe.shaped,
      source: recipe.source,
      ingredients: recipe.ingredientGroups.map((group) => ({
        count: group.count,
        alternatives: [...group.alternatives],
      })),
    })),
    alternatives,
    error: query.error,
    limitations: query.limitations.slice(0, 3),
  };
}
