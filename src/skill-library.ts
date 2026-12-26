/**
 * Deterministic, data-only skill registry for CraftMind.
 *
 * A skill is a versioned, serializable description of an ordered sequence of
 * already-known bot capabilities plus preconditions and expected receipts.
 * Nothing in this module evaluates model output or arbitrary code: steps may
 * only reference capability identifiers that were explicitly registered, and
 * payloads are restricted to plain JSON values.
 */

export const SKILL_SCHEMA_VERSION = 1 as const;
export const SUPPORTED_SKILL_VERSIONS = [1] as const;
export const DEFAULT_SKILL_INDEX_MAX_CHARS = 3200;

export type SkillParamScalar = string | number | boolean | null;
export type SkillParams = Record<string, SkillParamScalar | SkillParamScalar[]>;

export interface InventoryRequirement {
  kind: "inventory";
  item: string;
  count: number;
  /** Other acceptable item names (for example fuel alternatives). */
  alternatives?: string[];
}

export interface StationRequirement {
  kind: "station";
  station: string;
}

export interface ToolRequirement {
  kind: "tool";
  /** Exact item name (stone_pickaxe) or tool class (pickaxe). */
  tool: string;
  /** Minimum tier for a tool class or tiered tool, 0=wooden .. 4=netherite. */
  minTier?: number;
}

export interface ZoneRequirement {
  kind: "zone";
  zone: string;
}

export interface HealthRequirement {
  kind: "health";
  min: number;
}

export interface FoodRequirement {
  kind: "food";
  min: number;
}

export interface TimeRequirement {
  kind: "time";
  phase: "day" | "night";
}

export type SkillRequirement =
  | InventoryRequirement
  | StationRequirement
  | ToolRequirement
  | ZoneRequirement
  | HealthRequirement
  | FoodRequirement
  | TimeRequirement;

export interface SkillStep {
  /** Registered capability identifier. Never a command, path or script. */
  capability: string;
  params?: SkillParams;
  /** Human-readable deterministic check that must pass after the step. */
  verify: string;
  /** Optional named receipt check understood by the caller. */
  receipt?: string;
  optional?: boolean;
}

export interface SkillEffect {
  kind: "inventory" | "world" | "state";
  description: string;
  item?: string;
  /** Positive adds items, negative consumes items. */
  delta?: number;
  block?: string;
  station?: string;
}

export interface SkillDefinitionInput {
  id: string;
  version: number;
  title: string;
  description: string;
  goal: string;
  tags: string[];
  preconditions: SkillRequirement[];
  steps: SkillStep[];
  effects: SkillEffect[];
  verification: string;
  dependsOn?: string[];
  safety?: string;
}

export interface SkillDefinition
  extends Omit<SkillDefinitionInput, "dependsOn"> {
  dependsOn: string[];
}

export interface SkillStepReceipt {
  capability: string;
  ok: boolean;
  verified?: string;
  evidence?: SkillParams;
  error?: string;
  at?: number;
}

export interface SkillReceipt {
  skillId: string;
  version: number;
  ok: boolean;
  steps: SkillStepReceipt[];
  startedAt?: number;
  finishedAt?: number;
  note?: string;
}

export interface ReceiptCheck {
  ok: boolean;
  issues: string[];
}

export interface SkillState {
  inventory?: Record<string, number>;
  stations?: string[];
  tools?: string[];
  zones?: string[];
  health?: number;
  food?: number;
  /** Minecraft ticks in the 0..23999 day cycle. */
  timeOfDay?: number;
  goal?: string;
}

export interface SkillQuery {
  goal?: string;
  tags?: string[];
  inventory?: Record<string, number>;
  state?: SkillState;
  limit?: number;
  requireReady?: boolean;
  exclude?: string[];
}

export interface SkillSummary {
  id: string;
  version: number;
  title: string;
  goal: string;
  tags: string[];
  stepCount: number;
  dependsOn: string[];
}

export interface SkillMatch extends SkillSummary {
  score: number;
  relevance: number;
  ready: boolean;
  unmet: string[];
  matchedTags: string[];
  matchedTokens: string[];
  definition: SkillDefinition;
}

export interface SkillScore {
  score: number;
  relevance: number;
  inventoryScore: number;
  ready: boolean;
  unmet: string[];
  matchedTags: string[];
  matchedTokens: string[];
}

export interface SkillIndexOptions {
  maxChars?: number;
  maxSkills?: number;
  tags?: string[];
  /** Compact model-facing lines (id, version, capability chain and first tag). */
  compact?: boolean;
}

export interface SkillListOptions {
  tags?: string[];
  capability?: string;
}

export interface SerializedSkillRegistry {
  schemaVersion: number;
  capabilities: Record<string, string>;
  skills: SkillDefinition[];
}

export type SkillLibraryErrorCode =
  | "unsupported_version"
  | "invalid_skill"
  | "invalid_capability"
  | "duplicate_skill"
  | "missing_skill"
  | "missing_capability"
  | "missing_dependency"
  | "dependency_cycle"
  | "invalid_serialization"
  | "invalid_receipt";

export interface SkillValidationIssue {
  code: SkillLibraryErrorCode;
  message: string;
  skillId?: string;
  capability?: string;
  details?: Record<string, unknown>;
}

export class SkillLibraryError extends Error {
  code: SkillLibraryErrorCode;
  skillId?: string;
  details?: Record<string, unknown>;

  constructor(
    code: SkillLibraryErrorCode,
    message: string,
    options: { skillId?: string; details?: Record<string, unknown> } = {},
  ) {
    super(message);
    this.name = "SkillLibraryError";
    this.code = code;
    this.skillId = options.skillId;
    this.details = options.details;
  }
}

export type CapabilitySource =
  | Iterable<string>
  | ReadonlyMap<string, string>
  | Readonly<Record<string, string>>;

/**
 * Capability catalog matching the verified actions already exposed by
 * CraftMind's runners/executors. Later wiring can pass a subset or superset.
 */
export const CRAFTMIND_CAPABILITIES: Readonly<Record<string, string>> =
  Object.freeze({
    walk: "Pathfind safely to a verified stand or target point",
    dig: "Harvest a verified block with a suitable tool",
    pickup: "Collect a verified dropped item entity",
    craft: "Craft a recipe in inventory or at a verified crafting table",
    smelt: "Load, fuel and collect a verified furnace operation",
    stonecutter: "Cut a verified stone recipe at a stonecutter with a returned inventory receipt",
    smithing: "Apply a verified smithing template transformation at a smithing table",
    brewing: "Brew potions at a verified brewing stand and verify bottle output",
    place: "Place a carried block at a verified support position",
    inspect: "Observe a target block, station or inventory state",
    eat: "Consume a carried food item when safe",
    equip: "Equip armor, tool or weapon from inventory",
    attack: "Strike a verified hostile entity within safe reach",
    defend: "React to nearby threats with attack or retreat policy",
    retreat: "Move to a safe dry shelter or escape route",
    sleep: "Use a bound bed for the night or set spawn",
    open_station: "Interact with a verified crafting or furnace station",
    open_container: "Open a verified storage container",
    withdraw: "Move items from a verified container into inventory",
    deposit: "Move items from inventory into a verified container",
    survey: "Scan nearby loaded blocks, entities and dropped items",
    build: "Apply a verified blueprint placement step",
    plant: "Plant a seed or sapling on verified farmland or soil",
    harvest: "Harvest a mature crop or farm product",
    recover_grave: "Recover verified own drops or an authorized grave",
    water_pickup:
      "Recover dropped items in or near water using a safe dry, wade, swim, boat or owned temporary bridge route",
    fish: "Catch fish from a safe authorized shore with a fishing rod and verified inventory delta",
    breed_animals:
      "Feed two adult animals and verify food consumption plus offspring or observed breeding",
    shear_animals: "Shear an adult sheep with shears and verify wool gain",
    replant_saplings:
      "Plant carried sapling species on safe authorized soil while preserving a reserve",
    sweet_berries:
      "Plant or harvest sweet berry bushes with verified block and inventory evidence",
    stalk_crop:
      "Plant or harvest sugar cane or bamboo stalks with verified blocks and inventory deltas",
    farm_plan:
      "Evaluate renewable farm families from observed stock, tools, blocks, water and authorization",
  });

const ID_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const CAPABILITY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const TAG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ITEM_PATTERN = /^[a-z0-9][a-z0-9_:-]{0,63}$/;
const ZONE_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const PARAM_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
const RECEIPT_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const TOOL_TIERS = [
  "wooden",
  "stone",
  "iron",
  "diamond",
  "netherite",
] as const;
const TOOL_KINDS = ["pickaxe", "axe", "shovel", "hoe", "sword"] as const;
const FORBIDDEN_KEYS = new Set([
  "code",
  "script",
  "command",
  "shell",
  "exec",
  "eval",
  "function",
  "fn",
  "js",
  "javascript",
  "source",
  "run",
  "__proto__",
  "constructor",
  "prototype",
]);

const MAX_TAGS = 12;
const MAX_PRECONDITIONS = 16;
const MAX_STEPS = 24;
const MAX_EFFECTS = 12;
const MAX_PARAMS = 24;
const MAX_PARAM_ARRAY = 16;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function cloneSkill(definition: SkillDefinition): SkillDefinition {
  return structuredClone(definition);
}

function isSupportedVersion(version: number): boolean {
  return (SUPPORTED_SKILL_VERSIONS as readonly number[]).includes(version);
}

function toCapabilityMap(input: CapabilitySource): Map<string, string> {
  const result = new Map<string, string>();
  if (input instanceof Map) {
    for (const [id, description] of input) {
      if (typeof id !== "string" || !CAPABILITY_PATTERN.test(id))
        throw new SkillLibraryError(
          "invalid_capability",
          `Invalid capability id: ${String(id)}`,
        );
      if (typeof description !== "string" || !description.trim())
        throw new SkillLibraryError(
          "invalid_capability",
          `Capability "${id}" needs a description`,
        );
      result.set(id, description.trim());
    }
    return result;
  }
  if (isPlainRecord(input)) {
    for (const [id, description] of Object.entries(input)) {
      if (!CAPABILITY_PATTERN.test(id))
        throw new SkillLibraryError(
          "invalid_capability",
          `Invalid capability id: ${id}`,
        );
      if (typeof description !== "string" || !description.trim())
        throw new SkillLibraryError(
          "invalid_capability",
          `Capability "${id}" needs a description`,
        );
      result.set(id, description.trim());
    }
    return result;
  }
  if (
    typeof input === "object" &&
    input !== null &&
    typeof (input as Iterable<unknown>)[Symbol.iterator] === "function"
  ) {
    for (const id of input as Iterable<unknown>) {
      if (typeof id !== "string" || !CAPABILITY_PATTERN.test(id))
        throw new SkillLibraryError(
          "invalid_capability",
          `Invalid capability id: ${String(id)}`,
        );
      if (!result.has(id)) result.set(id, `Registered capability: ${id}`);
    }
    return result;
  }
  throw new SkillLibraryError(
    "invalid_capability",
    "Capabilities must be a record, map or iterable of identifiers",
  );
}

function normalizeParams(
  raw: unknown,
  context: string,
): { value?: SkillParams; error?: string } {
  if (!isPlainRecord(raw))
    return { error: `${context} must be a plain object` };
  const keys = Object.keys(raw);
  if (keys.length > MAX_PARAMS)
    return { error: `${context} has too many parameters` };
  const params: SkillParams = {};
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase()))
      return { error: `${context} contains forbidden key "${key}"` };
    if (!PARAM_KEY_PATTERN.test(key))
      return { error: `${context} contains invalid key "${key}"` };
    const value = raw[key];
    if (Array.isArray(value)) {
      if (value.length > MAX_PARAM_ARRAY)
        return { error: `${context}.${key} array is too long` };
      for (const element of value) {
        if (
          !(
            typeof element === "string" ||
            typeof element === "boolean" ||
            element === null ||
            (typeof element === "number" && Number.isFinite(element))
          )
        )
          return {
            error: `${context}.${key} must contain only primitive values`,
          };
        if (typeof element === "string" && element.length > 200)
          return { error: `${context}.${key} contains an oversized string` };
      }
      params[key] = [...value] as SkillParamScalar[];
      continue;
    }
    if (
      typeof value !== "string" &&
      typeof value !== "boolean" &&
      value !== null &&
      !(typeof value === "number" && Number.isFinite(value))
    )
      return { error: `${context}.${key} must be a primitive value` };
    if (typeof value === "string" && value.length > 200)
      return { error: `${context}.${key} is an oversized string` };
    params[key] = value;
  }
  return { value: params };
}

function normalizeRequirement(
  raw: unknown,
  context: string,
): { value?: SkillRequirement; error?: string } {
  if (!isPlainRecord(raw)) return { error: `${context} must be an object` };
  const kind = raw.kind;
  if (typeof kind !== "string")
    return { error: `${context}.kind must be a string` };
  const allowedByKind: Record<string, Set<string>> = {
    inventory: new Set(["kind", "item", "count", "alternatives"]),
    station: new Set(["kind", "station"]),
    tool: new Set(["kind", "tool", "minTier"]),
    zone: new Set(["kind", "zone"]),
    health: new Set(["kind", "min"]),
    food: new Set(["kind", "min"]),
    time: new Set(["kind", "phase"]),
  };
  const allowed = allowedByKind[kind];
  if (!allowed) return { error: `${context} has unknown kind "${kind}"` };
  for (const key of Object.keys(raw))
    if (!allowed.has(key))
      return { error: `${context} has unexpected field "${key}"` };
  if (kind === "inventory") {
    if (typeof raw.item !== "string" || !ITEM_PATTERN.test(raw.item))
      return { error: `${context}.item must be an item id` };
    if (
      typeof raw.count !== "number" ||
      !Number.isInteger(raw.count) ||
      raw.count < 1
    )
      return { error: `${context}.count must be a positive integer` };
    const value: InventoryRequirement = {
      kind: "inventory",
      item: raw.item,
      count: raw.count,
    };
    if (raw.alternatives !== undefined) {
      if (!Array.isArray(raw.alternatives) || raw.alternatives.length === 0)
        return {
          error: `${context}.alternatives must be a non-empty array`,
        };
      const alternatives: string[] = [];
      for (const alternative of raw.alternatives) {
        if (
          typeof alternative !== "string" ||
          !ITEM_PATTERN.test(alternative)
        )
          return { error: `${context}.alternatives contains an invalid item` };
        if (alternative === raw.item || alternatives.includes(alternative))
          return { error: `${context}.alternatives contains a duplicate` };
        alternatives.push(alternative);
      }
      value.alternatives = alternatives;
    }
    return { value };
  }
  if (kind === "station") {
    if (typeof raw.station !== "string" || !ITEM_PATTERN.test(raw.station))
      return { error: `${context}.station must be a block id` };
    return {
      value: { kind: "station", station: raw.station },
    };
  }
  if (kind === "tool") {
    if (typeof raw.tool !== "string" || !ITEM_PATTERN.test(raw.tool))
      return {
        error: `${context}.tool must be an item id or tool class`,
      };
    let minTier: number | undefined;
    if (raw.minTier !== undefined) {
      if (
        typeof raw.minTier !== "number" ||
        !Number.isInteger(raw.minTier) ||
        raw.minTier < 0 ||
        raw.minTier >= TOOL_TIERS.length
      )
        return { error: `${context}.minTier must be 0..${TOOL_TIERS.length - 1}` };
      minTier = raw.minTier;
    }
    const value: ToolRequirement = { kind: "tool", tool: raw.tool };
    if (minTier !== undefined) value.minTier = minTier;
    return { value };
  }
  if (kind === "zone") {
    if (typeof raw.zone !== "string" || !ZONE_PATTERN.test(raw.zone))
      return { error: `${context}.zone must be a zone name` };
    return { value: { kind: "zone", zone: raw.zone } };
  }
  if (kind === "health") {
    if (
      typeof raw.min !== "number" ||
      !Number.isFinite(raw.min) ||
      raw.min < 0 ||
      raw.min > 20
    )
      return { error: `${context}.min must be 0..20` };
    return { value: { kind: "health", min: raw.min } };
  }
  if (kind === "food") {
    if (
      typeof raw.min !== "number" ||
      !Number.isFinite(raw.min) ||
      raw.min < 0 ||
      raw.min > 20
    )
      return { error: `${context}.min must be 0..20` };
    return { value: { kind: "food", min: raw.min } };
  }
  if (kind === "time") {
    if (raw.phase !== "day" && raw.phase !== "night")
      return { error: `${context}.phase must be "day" or "night"` };
    return { value: { kind: "time", phase: raw.phase } };
  }
  return { error: `${context} is not a supported requirement` };
}

function normalizeEffect(
  raw: unknown,
  context: string,
): { value?: SkillEffect; error?: string } {
  if (!isPlainRecord(raw)) return { error: `${context} must be an object` };
  const allowed = new Set([
    "kind",
    "description",
    "item",
    "delta",
    "block",
    "station",
  ]);
  for (const key of Object.keys(raw))
    if (!allowed.has(key))
      return { error: `${context} has unexpected field "${key}"` };
  const kind = raw.kind;
  if (kind !== "inventory" && kind !== "world" && kind !== "state")
    return { error: `${context}.kind is invalid` };
  if (
    typeof raw.description !== "string" ||
    !raw.description.trim() ||
    raw.description.length > 300
  )
    return { error: `${context}.description is invalid` };
  const value: SkillEffect = {
    kind,
    description: raw.description.trim(),
  };
  if (kind === "inventory") {
    if (typeof raw.item !== "string" || !ITEM_PATTERN.test(raw.item))
      return { error: `${context}.item must be an item id` };
    if (
      typeof raw.delta !== "number" ||
      !Number.isInteger(raw.delta) ||
      raw.delta === 0
    )
      return { error: `${context}.delta must be a non-zero integer` };
    if (raw.block !== undefined || raw.station !== undefined)
      return { error: `${context} has fields for another effect kind` };
    value.item = raw.item;
    value.delta = raw.delta;
    return { value };
  }
  if (kind === "world") {
    if (raw.item !== undefined || raw.delta !== undefined)
      return { error: `${context} has fields for another effect kind` };
    if (raw.block !== undefined) {
      if (typeof raw.block !== "string" || !ITEM_PATTERN.test(raw.block))
        return { error: `${context}.block must be a block id` };
      value.block = raw.block;
    }
    if (raw.station !== undefined) {
      if (typeof raw.station !== "string" || !ITEM_PATTERN.test(raw.station))
        return { error: `${context}.station must be a block id` };
      value.station = raw.station;
    }
    if (value.block === undefined && value.station === undefined)
      return { error: `${context} needs a block or station` };
    return { value };
  }
  if (
    raw.item !== undefined ||
    raw.delta !== undefined ||
    raw.block !== undefined ||
    raw.station !== undefined
  )
    return { error: `${context} has fields for another effect kind` };
  return { value };
}

function normalizeSkillShape(
  raw: unknown,
  context: string,
): { definition?: SkillDefinition; issues: SkillValidationIssue[] } {
  const issues: SkillValidationIssue[] = [];
  const skillIdHint =
    isPlainRecord(raw) && typeof raw.id === "string" ? raw.id : undefined;
  const fail = (message: string, details?: Record<string, unknown>) =>
    issues.push({
      code: "invalid_skill",
      message,
      skillId: skillIdHint,
      details,
    });

  if (!isPlainRecord(raw)) {
    fail(`${context} must be a plain object`);
    return { issues };
  }

  const allowedKeys = new Set([
    "id",
    "version",
    "title",
    "description",
    "goal",
    "tags",
    "preconditions",
    "steps",
    "effects",
    "verification",
    "dependsOn",
    "safety",
  ]);
  for (const key of Object.keys(raw))
    if (!allowedKeys.has(key))
      fail(
        `Skill ${skillIdHint ?? context} has unsupported field "${key}"`,
        { field: key },
      );

  const readText = (
    key: string,
    min: number,
    max: number,
    required = true,
  ): string | undefined => {
    const value = raw[key];
    if (value === undefined && !required) return undefined;
    if (typeof value !== "string" || value.trim().length < min) {
      fail(
        `Skill ${skillIdHint ?? context} field "${key}" must be a string of ${min}..${max} characters`,
        { field: key },
      );
      return undefined;
    }
    const trimmed = value.trim();
    if (trimmed.length > max) {
      fail(
        `Skill ${skillIdHint ?? context} field "${key}" is too long`,
        { field: key },
      );
      return undefined;
    }
    return trimmed;
  };

  const id = raw.id;
  if (typeof id !== "string" || !ID_PATTERN.test(id))
    fail(
      `Skill ${skillIdHint ?? context} id must match ${ID_PATTERN}`,
      { field: "id" },
    );

  let version: number | undefined;
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version)) {
    fail(`Skill ${skillIdHint ?? context} version must be an integer`, {
      field: "version",
    });
  } else if (!isSupportedVersion(raw.version)) {
    issues.push({
      code: "unsupported_version",
      message: `Skill ${skillIdHint ?? context} version ${raw.version} is not supported`,
      skillId: skillIdHint,
      details: { version: raw.version },
    });
  } else {
    version = raw.version;
  }

  const title = readText("title", 1, 160);
  const description = readText("description", 1, 600);
  const goal = readText("goal", 1, 160);
  const verification = readText("verification", 1, 500);
  const safety = readText("safety", 1, 400, false);

  let tags: string[] | undefined;
  if (!Array.isArray(raw.tags)) {
    fail(`Skill ${skillIdHint ?? context} tags must be an array`, {
      field: "tags",
    });
  } else if (raw.tags.length > MAX_TAGS) {
    fail(`Skill ${skillIdHint ?? context} has too many tags`, {
      field: "tags",
    });
  } else {
    const seen = new Set<string>();
    const list: string[] = [];
    let valid = true;
    for (const tag of raw.tags) {
      if (typeof tag !== "string" || !TAG_PATTERN.test(tag)) {
        fail(
          `Skill ${skillIdHint ?? context} has invalid tag "${String(tag)}"`,
          { field: "tags" },
        );
        valid = false;
        continue;
      }
      if (seen.has(tag)) {
        fail(`Skill ${skillIdHint ?? context} has duplicate tag "${tag}"`, {
          field: "tags",
        });
        valid = false;
        continue;
      }
      seen.add(tag);
      list.push(tag);
    }
    if (valid) tags = list;
  }

  const preconditions: SkillRequirement[] = [];
  if (!Array.isArray(raw.preconditions)) {
    fail(
      `Skill ${skillIdHint ?? context} preconditions must be an array`,
      { field: "preconditions" },
    );
  } else if (raw.preconditions.length > MAX_PRECONDITIONS) {
    fail(
      `Skill ${skillIdHint ?? context} has too many preconditions`,
      { field: "preconditions" },
    );
  } else {
    for (const [index, entry] of raw.preconditions.entries()) {
      const { value, error } = normalizeRequirement(
        entry,
        `preconditions[${index}]`,
      );
      if (error)
        fail(`Skill ${skillIdHint ?? context}: ${error}`, {
          field: "preconditions",
          index,
        });
      else if (value) preconditions.push(value);
    }
  }

  const steps: SkillStep[] = [];
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    fail(
      `Skill ${skillIdHint ?? context} needs at least one step`,
      { field: "steps" },
    );
  } else if (raw.steps.length > MAX_STEPS) {
    fail(`Skill ${skillIdHint ?? context} has too many steps`, {
      field: "steps",
    });
  } else {
    for (const [index, entry] of raw.steps.entries()) {
      const ctx = `steps[${index}]`;
      if (!isPlainRecord(entry)) {
        fail(`Skill ${skillIdHint ?? context} ${ctx} must be an object`, {
          field: "steps",
          index,
        });
        continue;
      }
      const allowedStep = new Set([
        "capability",
        "params",
        "verify",
        "receipt",
        "optional",
      ]);
      for (const key of Object.keys(entry))
        if (!allowedStep.has(key))
          fail(
            `Skill ${skillIdHint ?? context} ${ctx} has unsupported field "${key}"`,
            { field: "steps", index, key },
          );
      if (
        typeof entry.capability !== "string" ||
        !CAPABILITY_PATTERN.test(entry.capability)
      ) {
        fail(
          `Skill ${skillIdHint ?? context} ${ctx}.capability must be a capability id`,
          { field: "steps", index },
        );
        continue;
      }
      if (
        typeof entry.verify !== "string" ||
        !entry.verify.trim() ||
        entry.verify.length > 400
      ) {
        fail(
          `Skill ${skillIdHint ?? context} ${ctx}.verify is missing`,
          { field: "steps", index },
        );
        continue;
      }
      const step: SkillStep = {
        capability: entry.capability,
        verify: entry.verify.trim(),
      };
      if (entry.params !== undefined) {
        const { value, error } = normalizeParams(entry.params, `${ctx}.params`);
        if (error) {
          fail(`Skill ${skillIdHint ?? context} ${error}`, {
            field: "steps",
            index,
          });
          continue;
        }
        if (value) step.params = value;
      }
      if (entry.receipt !== undefined) {
        if (
          typeof entry.receipt !== "string" ||
          !RECEIPT_PATTERN.test(entry.receipt)
        ) {
          fail(
            `Skill ${skillIdHint ?? context} ${ctx}.receipt must be a receipt identifier`,
            { field: "steps", index },
          );
          continue;
        }
        step.receipt = entry.receipt;
      }
      if (entry.optional !== undefined) {
        if (typeof entry.optional !== "boolean") {
          fail(
            `Skill ${skillIdHint ?? context} ${ctx}.optional must be boolean`,
            { field: "steps", index },
          );
          continue;
        }
        if (entry.optional) step.optional = true;
      }
      steps.push(step);
    }
  }

  const effects: SkillEffect[] = [];
  if (!Array.isArray(raw.effects)) {
    fail(`Skill ${skillIdHint ?? context} effects must be an array`, {
      field: "effects",
    });
  } else if (raw.effects.length > MAX_EFFECTS) {
    fail(`Skill ${skillIdHint ?? context} has too many effects`, {
      field: "effects",
    });
  } else {
    for (const [index, entry] of raw.effects.entries()) {
      const { value, error } = normalizeEffect(entry, `effects[${index}]`);
      if (error)
        fail(`Skill ${skillIdHint ?? context}: ${error}`, {
          field: "effects",
          index,
        });
      else if (value) effects.push(value);
    }
  }

  let dependsOn: string[] = [];
  if (raw.dependsOn !== undefined) {
    if (!Array.isArray(raw.dependsOn)) {
      fail(`Skill ${skillIdHint ?? context} dependsOn must be an array`, {
        field: "dependsOn",
      });
    } else {
      const seen = new Set<string>();
      const list: string[] = [];
      let valid = true;
      for (const dep of raw.dependsOn) {
        if (typeof dep !== "string" || !ID_PATTERN.test(dep)) {
          fail(
            `Skill ${skillIdHint ?? context} has invalid dependency "${String(dep)}"`,
            { field: "dependsOn" },
          );
          valid = false;
          continue;
        }
        if (seen.has(dep)) {
          fail(
            `Skill ${skillIdHint ?? context} lists dependency "${dep}" twice`,
            { field: "dependsOn" },
          );
          valid = false;
          continue;
        }
        seen.add(dep);
        list.push(dep);
      }
      if (valid) dependsOn = list;
    }
  }

  if (issues.length > 0) return { issues };
  if (
    typeof id !== "string" ||
    version === undefined ||
    !title ||
    !description ||
    !goal ||
    !verification ||
    !tags
  )
    return { issues };
  const definition: SkillDefinition = {
    id,
    version,
    title,
    description,
    goal,
    tags,
    preconditions,
    steps,
    effects,
    verification,
    dependsOn,
  };
  if (safety !== undefined) definition.safety = safety;
  return { definition, issues: [] };
}

export interface ValidateSkillOptions {
  existingSkills?: readonly SkillDefinition[];
}

export function validateSkillDefinitions(
  definitions: readonly unknown[],
  capabilities: CapabilitySource = CRAFTMIND_CAPABILITIES,
  options: ValidateSkillOptions = {},
): SkillValidationIssue[] {
  const issues: SkillValidationIssue[] = [];
  let capabilitiesMap: Map<string, string>;
  try {
    capabilitiesMap = toCapabilityMap(capabilities);
  } catch (error) {
    if (error instanceof SkillLibraryError)
      return [{ code: error.code, message: error.message }];
    throw error;
  }
  const existing = options.existingSkills ?? [];
  const nodes = new Map<string, string[]>();
  const newDefinitions = new Map<string, SkillDefinition>();
  for (const skill of existing) {
    nodes.set(skill.id, [...(skill.dependsOn ?? [])]);
  }
  for (const [index, raw] of definitions.entries()) {
    const context =
      isPlainRecord(raw) && typeof raw.id === "string"
        ? raw.id
        : `definitions[${index}]`;
    const { definition, issues: shapeIssues } = normalizeSkillShape(
      raw,
      context,
    );
    issues.push(...shapeIssues);
    if (!definition) continue;
    if (nodes.has(definition.id)) {
      issues.push({
        code: "duplicate_skill",
        message: `Skill "${definition.id}" is already registered`,
        skillId: definition.id,
      });
      continue;
    }
    for (const [stepIndex, step] of definition.steps.entries()) {
      if (!capabilitiesMap.has(step.capability)) {
        issues.push({
          code: "missing_capability",
          message: `Skill "${definition.id}" step ${stepIndex} uses unknown capability "${step.capability}"`,
          skillId: definition.id,
          capability: step.capability,
          details: { step: stepIndex, capability: step.capability },
        });
      }
    }
    nodes.set(definition.id, [...definition.dependsOn]);
    newDefinitions.set(definition.id, definition);
  }

  for (const [id, deps] of nodes) {
    if (!newDefinitions.has(id)) continue;
    for (const dependency of deps) {
      if (!nodes.has(dependency)) {
        issues.push({
          code: "missing_dependency",
          message: `Skill "${id}" depends on unknown skill "${dependency}"`,
          skillId: id,
          details: { dependency },
        });
      }
    }
  }

  const colors = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const reportedCycles = new Set<string>();
  const visit = (id: string): void => {
    colors.set(id, 1);
    stack.push(id);
    const deps = [...(nodes.get(id) ?? [])].sort(compareIds);
    for (const dependency of deps) {
      if (!nodes.has(dependency)) continue;
      const color = colors.get(dependency) ?? 0;
      if (color === 0) {
        visit(dependency);
      } else if (color === 1) {
        const start = stack.indexOf(dependency);
        const cycle = [...stack.slice(start), dependency];
        const cycleMembers = [...new Set(cycle)].sort(compareIds).join(",");
        if (!reportedCycles.has(cycleMembers)) {
          reportedCycles.add(cycleMembers);
          issues.push({
            code: "dependency_cycle",
            message: `Skill dependency cycle: ${cycle.join(" -> ")}`,
            skillId: dependency,
            details: { cycle },
          });
        }
      }
    }
    stack.pop();
    colors.set(id, 2);
  };
  for (const id of [...nodes.keys()].sort(compareIds)) {
    if ((colors.get(id) ?? 0) === 0) visit(id);
  }
  return issues;
}

export function assertValidSkillDefinitions(
  definitions: readonly unknown[],
  capabilities: CapabilitySource = CRAFTMIND_CAPABILITIES,
  options: ValidateSkillOptions = {},
): SkillDefinition[] {
  const issues = validateSkillDefinitions(definitions, capabilities, options);
  if (issues.length > 0) {
    const first = issues[0]!;
    throw new SkillLibraryError(first.code, first.message, {
      skillId: first.skillId,
      details: first.details,
    });
  }
  return definitions.map((raw, index) => {
    const { definition } = normalizeSkillShape(raw, `definitions[${index}]`);
    if (!definition)
      throw new SkillLibraryError(
        "invalid_skill",
        `Skill definition ${index} could not be normalized`,
      );
    return definition;
  });
}

function parseTieredTool(
  name: string,
): { tier: number; kind: string } | undefined {
  for (const kind of TOOL_KINDS) {
    if (!name.endsWith(`_${kind}`)) continue;
    const prefix = name.slice(0, -(kind.length + 1));
    const tier = TOOL_TIERS.indexOf(prefix as (typeof TOOL_TIERS)[number]);
    if (tier >= 0) return { tier, kind };
  }
  return undefined;
}

function ownedToolNames(state: SkillState): string[] | undefined {
  if (state.inventory === undefined && state.tools === undefined)
    return undefined;
  const names = new Set<string>();
  for (const [name, count] of Object.entries(state.inventory ?? {}))
    if (count > 0) names.add(name);
  for (const tool of state.tools ?? []) if (tool) names.add(tool);
  return [...names];
}

function hasSuitableTool(requirement: ToolRequirement, state: SkillState): boolean {
  const owned = ownedToolNames(state);
  if (!owned) return false;
  const minTier = requirement.minTier ?? 0;
  if ((TOOL_KINDS as readonly string[]).includes(requirement.tool)) {
    return owned.some((name) => {
      const parsed = parseTieredTool(name);
      return (
        parsed !== undefined &&
        parsed.kind === requirement.tool &&
        parsed.tier >= minTier
      );
    });
  }
  const required = parseTieredTool(requirement.tool);
  if (required) {
    return owned.some((name) => {
      const parsed = parseTieredTool(name);
      return (
        parsed !== undefined &&
        parsed.kind === required.kind &&
        parsed.tier >= Math.max(required.tier, minTier)
      );
    });
  }
  return owned.includes(requirement.tool);
}

export interface RequirementResult {
  requirement: SkillRequirement;
  ok: boolean;
  reason: string;
}

export interface RequirementCheck {
  ok: boolean;
  results: RequirementResult[];
  unmet: RequirementResult[];
}

export function evaluateRequirement(
  requirement: SkillRequirement,
  state: SkillState = {},
): RequirementResult {
  if (requirement.kind === "inventory") {
    if (!state.inventory) {
      return {
        requirement,
        ok: false,
        reason: `inventory unknown; need ${requirement.item} x${requirement.count}`,
      };
    }
    const candidates = [
      requirement.item,
      ...(requirement.alternatives ?? []),
    ];
    let bestItem = requirement.item;
    let bestCount = 0;
    for (const item of candidates) {
      const count = state.inventory[item] ?? 0;
      if (count > bestCount) {
        bestCount = count;
        bestItem = item;
      }
    }
    return {
      requirement,
      ok: bestCount >= requirement.count,
      reason:
        bestCount >= requirement.count
          ? `have ${bestItem} x${bestCount} (need ${requirement.count})`
          : `need ${requirement.item} x${requirement.count}` +
            (requirement.alternatives?.length
              ? ` or one of ${requirement.alternatives.join(", ")}`
              : "") +
            `; have ${bestCount}`,
    };
  }
  if (requirement.kind === "station") {
    const ok = (state.stations ?? []).includes(requirement.station);
    return {
      requirement,
      ok,
      reason: ok
        ? `station ${requirement.station} available`
        : `station ${requirement.station} unavailable`,
    };
  }
  if (requirement.kind === "tool") {
    const owned = ownedToolNames(state);
    const ok = hasSuitableTool(requirement, state);
    return {
      requirement,
      ok,
      reason: ok
        ? `suitable tool ${requirement.tool} available`
        : owned === undefined
          ? `tool state unknown; need ${requirement.tool}`
          : `need tool ${requirement.tool}${requirement.minTier !== undefined ? ` tier ${requirement.minTier}+` : ""}`,
    };
  }
  if (requirement.kind === "zone") {
    if (requirement.zone === "any")
      return {
        requirement,
        ok: true,
        reason: "any zone accepted",
      };
    const ok = (state.zones ?? []).includes(requirement.zone);
    return {
      requirement,
      ok,
      reason: ok
        ? `zone ${requirement.zone} authorized`
        : `zone ${requirement.zone} unavailable`,
    };
  }
  if (requirement.kind === "health") {
    const ok = state.health !== undefined && state.health >= requirement.min;
    return {
      requirement,
      ok,
      reason: ok
        ? `health ${state.health}/${requirement.min}`
        : state.health === undefined
          ? `health unknown; need >= ${requirement.min}`
          : `health ${state.health} below ${requirement.min}`,
    };
  }
  if (requirement.kind === "food") {
    const ok = state.food !== undefined && state.food >= requirement.min;
    return {
      requirement,
      ok,
      reason: ok
        ? `food ${state.food}/${requirement.min}`
        : state.food === undefined
          ? `food unknown; need >= ${requirement.min}`
          : `food ${state.food} below ${requirement.min}`,
    };
  }
  if (requirement.kind === "time") {
    if (state.timeOfDay === undefined)
      return {
        requirement,
        ok: false,
        reason: `time unknown; need ${requirement.phase}`,
      };
    const ticks = ((state.timeOfDay % 24000) + 24000) % 24000;
    const isDay = ticks < 12000;
    const ok =
      requirement.phase === "day" ? isDay : !isDay;
    return {
      requirement,
      ok,
      reason: ok
        ? `time is ${requirement.phase} (${Math.floor(ticks)})`
        : `time is ${isDay ? "day" : "night"}; need ${requirement.phase}`,
    };
  }
  return {
    requirement,
    ok: false,
    reason: "unsupported requirement",
  };
}

export function checkRequirements(
  requirements: readonly SkillRequirement[],
  state: SkillState = {},
): RequirementCheck {
  const results = requirements.map((requirement) =>
    evaluateRequirement(requirement, state),
  );
  const unmet = results.filter((result) => !result.ok);
  return { ok: unmet.length === 0, results, unmet };
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "for",
  "i",
  "make",
  "my",
  "need",
  "of",
  "some",
  "the",
  "to",
  "want",
  "we",
  "with",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
}

function tokenMatches(queryToken: string, skillToken: string): boolean {
  if (queryToken === skillToken) return true;
  if (
    queryToken.length > 3 &&
    queryToken.endsWith("s") &&
    queryToken.slice(0, -1) === skillToken
  )
    return true;
  if (
    skillToken.length > 3 &&
    skillToken.endsWith("s") &&
    skillToken.slice(0, -1) === queryToken
  )
    return true;
  return false;
}

function mergeQueryState(query: SkillQuery): SkillState {
  const state: SkillState = { ...(query.state ?? {}) };
  if (query.inventory)
    state.inventory = { ...(state.inventory ?? {}), ...query.inventory };
  if (query.goal !== undefined && state.goal === undefined)
    state.goal = query.goal;
  return state;
}

export function scoreSkill(
  definition: SkillDefinition,
  query: SkillQuery = {},
): SkillScore {
  const state = mergeQueryState(query);
  const goalText = query.goal ?? query.state?.goal ?? "";
  const queryTokens = [
    ...new Set(tokenize(goalText)),
  ].sort(compareIds);
  const tagTokens = new Set(definition.tags.flatMap(tokenize));
  const idTokens = new Set(tokenize(definition.id.replace(/_/g, " ")));
  const goalTokens = new Set(tokenize(definition.goal));
  const titleTokens = new Set(tokenize(definition.title));
  const descriptionTokens = new Set(tokenize(definition.description));
  const matchedTokens: string[] = [];
  let goalScore = 0;
  for (const token of queryTokens) {
    let hit = false;
    if ([...tagTokens].some((value) => tokenMatches(token, value))) {
      goalScore += 4;
      hit = true;
    }
    if ([...idTokens].some((value) => tokenMatches(token, value))) {
      goalScore += 3;
      hit = true;
    }
    if ([...goalTokens].some((value) => tokenMatches(token, value))) {
      goalScore += 2.5;
      hit = true;
    }
    if ([...titleTokens].some((value) => tokenMatches(token, value))) {
      goalScore += 1.5;
      hit = true;
    }
    if ([...descriptionTokens].some((value) => tokenMatches(token, value))) {
      goalScore += 1;
      hit = true;
    }
    if (hit) matchedTokens.push(token);
  }
  const requestedTags = [
    ...new Set(
      (query.tags ?? [])
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean),
    ),
  ].sort(compareIds);
  const matchedTags = requestedTags.filter((tag) =>
    definition.tags.includes(tag),
  );
  const tagScore = matchedTags.length * 3;
  const check = checkRequirements(definition.preconditions, state);
  const totalPreconditions = definition.preconditions.length;
  const satisfied = totalPreconditions - check.unmet.length;
  const inventoryScore =
    totalPreconditions === 0
      ? 1
      : (satisfied / totalPreconditions) * 2 +
        (check.unmet.length === 0 ? 1 : 0);
  const relevance = goalScore + tagScore;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return {
    score: round(relevance + inventoryScore),
    relevance: round(relevance),
    inventoryScore: round(inventoryScore),
    ready: check.ok,
    unmet: check.unmet.map((entry) => entry.reason),
    matchedTags,
    matchedTokens,
  };
}

function summarize(definition: SkillDefinition): SkillSummary {
  return {
    id: definition.id,
    version: definition.version,
    title: definition.title,
    goal: definition.goal,
    tags: [...definition.tags],
    stepCount: definition.steps.length,
    dependsOn: [...definition.dependsOn],
  };
}

function packBoundedLines(
  header: string,
  lines: readonly string[],
  hiddenAfter: number,
  maxChars: number,
): string {
  if (maxChars <= 0) return "";
  if (header.length > maxChars) return header.slice(0, maxChars);
  const out = [header];
  let used = header.length;
  const total = lines.length + hiddenAfter;
  const markerFor = (hidden: number) =>
    `- ... ${hidden} more skill${hidden === 1 ? "" : "s"}`;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const remainingAfter = total - index - 1;
    const marker = remainingAfter > 0 ? markerFor(remainingAfter) : "";
    const needed =
      1 + line.length + (remainingAfter > 0 ? 1 + marker.length : 0);
    if (used + needed <= maxChars) {
      out.push(line);
      used += 1 + line.length;
    } else {
      const hidden = total - index;
      if (hidden > 0) {
        const fallback = markerFor(hidden);
        if (used + 1 + fallback.length <= maxChars) {
          out.push(fallback);
          used += 1 + fallback.length;
        }
      }
      return out.join("\n");
    }
  }
  if (hiddenAfter > 0) {
    const marker = markerFor(hiddenAfter);
    if (used + 1 + marker.length <= maxChars) out.push(marker);
  }
  return out.join("\n");
}

export interface SkillRegistryOptions {
  capabilities?: CapabilitySource;
  skills?: readonly SkillDefinitionInput[];
  /** Defaults to true when no explicit skills array is supplied. */
  builtins?: boolean;
}

export class SkillRegistry {
  #capabilities: Map<string, string>;
  #skills: Map<string, SkillDefinition>;

  constructor(options: SkillRegistryOptions = {}) {
    this.#capabilities = toCapabilityMap(
      options.capabilities ?? CRAFTMIND_CAPABILITIES,
    );
    this.#skills = new Map();
    const includeBuiltins = options.builtins ?? options.skills === undefined;
    const initial: unknown[] = [];
    if (includeBuiltins) initial.push(...BUILTIN_SKILLS);
    if (options.skills) initial.push(...options.skills);
    if (initial.length > 0) this.#registerUnknown(initial);
  }

  #registerUnknown(definitions: readonly unknown[]): SkillDefinition[] {
    const issues = validateSkillDefinitions(
      definitions,
      this.#capabilities,
      { existingSkills: [...this.#skills.values()] },
    );
    if (issues.length > 0) {
      const first = issues[0]!;
      throw new SkillLibraryError(first.code, first.message, {
        skillId: first.skillId,
        details: first.details,
      });
    }
    const normalized: SkillDefinition[] = [];
    for (const [index, raw] of definitions.entries()) {
      const { definition } = normalizeSkillShape(
        raw,
        `definitions[${index}]`,
      );
      if (!definition)
        throw new SkillLibraryError(
          "invalid_skill",
          `Skill definition ${index} could not be normalized`,
        );
      normalized.push(definition);
    }
    for (const definition of normalized)
      this.#skills.set(definition.id, definition);
    return normalized.map(cloneSkill);
  }

  get size(): number {
    return this.#skills.size;
  }

  has(id: string): boolean {
    return this.#skills.has(id);
  }

  hasCapability(id: string): boolean {
    return this.#capabilities.has(id);
  }

  ids(): string[] {
    return [...this.#skills.keys()].sort(compareIds);
  }

  capabilityIds(): string[] {
    return [...this.#capabilities.keys()].sort(compareIds);
  }

  capabilities(): Record<string, string> {
    return Object.fromEntries(
      [...this.#capabilities.entries()].sort(([a], [b]) => compareIds(a, b)),
    );
  }

  register(definition: SkillDefinitionInput): SkillDefinition {
    return this.#registerUnknown([definition])[0]!;
  }

  registerMany(
    definitions: readonly SkillDefinitionInput[],
  ): SkillDefinition[] {
    if (definitions.length === 0) return [];
    return this.#registerUnknown(definitions);
  }

  validate(): SkillValidationIssue[] {
    return validateSkillDefinitions(
      [...this.#skills.values()],
      this.#capabilities,
    );
  }

  assertValid(): void {
    const issues = this.validate();
    if (issues.length > 0) {
      const first = issues[0]!;
      throw new SkillLibraryError(first.code, first.message, {
        skillId: first.skillId,
        details: first.details,
      });
    }
  }

  list(options: SkillListOptions = {}): SkillSummary[] {
    const wanted = options.tags?.map((tag) => tag.trim().toLowerCase());
    return [...this.#skills.values()]
      .filter((definition) => {
        if (
          wanted &&
          wanted.length > 0 &&
          !definition.tags.some((tag) => wanted.includes(tag))
        )
          return false;
        if (
          options.capability &&
          !definition.steps.some(
            (step) => step.capability === options.capability,
          )
        )
          return false;
        return true;
      })
      .sort((a, b) => compareIds(a.id, b.id))
      .map(summarize);
  }

  describe(id: string): SkillDefinition {
    const definition = this.#skills.get(id);
    if (!definition)
      throw new SkillLibraryError(
        "missing_skill",
        `Unknown skill "${id}"`,
        { skillId: id },
      );
    return cloneSkill(definition);
  }

  retrieve(query: SkillQuery = {}, limit?: number): SkillMatch[] {
    const maxResults = clampInt(limit ?? query.limit ?? 5, 0, 50);
    if (maxResults === 0) return [];
    const excluded = new Set(query.exclude ?? []);
    const hasCriteria = Boolean(
      query.goal?.trim() || (query.tags && query.tags.length > 0),
    );
    const matches: SkillMatch[] = [];
    for (const definition of this.#skills.values()) {
      if (excluded.has(definition.id)) continue;
      const score = scoreSkill(definition, query);
      if (hasCriteria && score.relevance <= 0) continue;
      if (query.requireReady && !score.ready) continue;
      matches.push({
        ...summarize(definition),
        score: score.score,
        relevance: score.relevance,
        ready: score.ready,
        unmet: score.unmet,
        matchedTags: score.matchedTags,
        matchedTokens: score.matchedTokens,
        definition: cloneSkill(definition),
      });
    }
    matches.sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.ready) - Number(a.ready) ||
        compareIds(a.id, b.id),
    );
    return matches.slice(0, maxResults);
  }

  index(options: SkillIndexOptions = {}): string {
    const maxChars = clampInt(
      options.maxChars ?? DEFAULT_SKILL_INDEX_MAX_CHARS,
      0,
      100000,
    );
    if (maxChars === 0) return "";
    const maxSkills = clampInt(options.maxSkills ?? 40, 1, 200);
    const wanted = options.tags?.map((tag) => tag.trim().toLowerCase());
    const definitions = [...this.#skills.values()]
      .filter(
        (definition) =>
          !wanted ||
          wanted.length === 0 ||
          definition.tags.some((tag) => wanted.includes(tag)),
      )
      .sort((a, b) => compareIds(a.id, b.id));
    const sliced = definitions.slice(0, maxSkills);
    const hidden = definitions.length - sliced.length;
    const header = `SKILLS v${SKILL_SCHEMA_VERSION} (${definitions.length})`;
    const lines = sliced.map((definition) => {
      const capabilities = definition.steps
        .map((step) => step.capability)
        .join(">");
      if (options.compact) {
        const tag = definition.tags[0] ? ` #${definition.tags[0]}` : "";
        return `- ${definition.id}@${definition.version} ${capabilities}${tag}`;
      }
      return `- ${definition.id}@${definition.version} ${definition.title} [${definition.tags.slice(0, 5).join(",")}] :: ${definition.goal} | ${capabilities}`;
    });
    return packBoundedLines(header, lines, hidden, maxChars);
  }

  toJSON(): SerializedSkillRegistry {
    return {
      schemaVersion: SKILL_SCHEMA_VERSION,
      capabilities: this.capabilities(),
      skills: this.ids().map((id) => this.describe(id)),
    };
  }

  static fromJSON(input: string | unknown): SkillRegistry {
    let value = input;
    if (typeof input === "string") {
      try {
        value = JSON.parse(input);
      } catch {
        throw new SkillLibraryError(
          "invalid_serialization",
          "Skill registry JSON could not be parsed",
        );
      }
    }
    if (!isPlainRecord(value))
      throw new SkillLibraryError(
        "invalid_serialization",
        "Serialized skill registry must be an object",
      );
    const allowedKeys = new Set(["schemaVersion", "capabilities", "skills"]);
    for (const key of Object.keys(value)) {
      if (!allowedKeys.has(key))
        throw new SkillLibraryError(
          "invalid_serialization",
          `Serialized skill registry has unexpected field "${key}"`,
          { details: { field: key } },
        );
    }
    if (typeof value.schemaVersion !== "number")
      throw new SkillLibraryError(
        "invalid_serialization",
        "Serialized skill registry needs a numeric schemaVersion",
      );
    if (value.schemaVersion !== SKILL_SCHEMA_VERSION)
      throw new SkillLibraryError(
        "unsupported_version",
        `Skill registry schema version ${value.schemaVersion} is not supported`,
        { details: { schemaVersion: value.schemaVersion } },
      );
    if (!Array.isArray(value.skills))
      throw new SkillLibraryError(
        "invalid_serialization",
        "Serialized skill registry skills must be an array",
      );
    let capabilities: CapabilitySource;
    if (value.capabilities === undefined) {
      capabilities = CRAFTMIND_CAPABILITIES;
    } else {
      if (!isPlainRecord(value.capabilities))
        throw new SkillLibraryError(
          "invalid_serialization",
          "Serialized capabilities must be an object",
        );
      for (const [id, description] of Object.entries(value.capabilities)) {
        if (typeof description !== "string")
          throw new SkillLibraryError(
            "invalid_serialization",
            `Capability "${id}" description must be a string`,
          );
      }
      capabilities = value.capabilities as Record<string, string>;
    }
    let capabilityMap: Map<string, string>;
    try {
      capabilityMap = toCapabilityMap(capabilities);
    } catch (error) {
      if (error instanceof SkillLibraryError)
        throw new SkillLibraryError("invalid_serialization", error.message);
      throw error;
    }
    const registry = new SkillRegistry({
      capabilities: capabilityMap,
      skills: [],
      builtins: false,
    });
    registry.#registerUnknown(value.skills);
    return registry;
  }
}

export function deserializeSkillRegistry(
  input: string | unknown,
): SkillRegistry {
  return SkillRegistry.fromJSON(input);
}

export function serializeSkillRegistry(
  registry: SkillRegistry,
): SerializedSkillRegistry {
  return registry.toJSON();
}

/**
 * Deterministic, built-in verified skill catalog. Skills describe metadata and
 * ordered capability calls only; executors live in the runner/supervisor.
 */
const builtinSkillList: SkillDefinition[] = [
  {
    id: "collect_wood",
    version: 1,
    title: "Collect wood logs",
    description:
      "Reach an exposed tree, harvest logs and confirm that drops enter the inventory.",
    goal: "gather wood logs",
    tags: [
      "wood",
      "logs",
      "gather",
      "collect",
      "timber",
      "tree",
      "oak",
      "spruce",
      "birch",
    ],
    preconditions: [
      { kind: "zone", zone: "mine" },
      { kind: "health", min: 8 },
      { kind: "food", min: 6 },
    ],
    steps: [
      {
        capability: "walk",
        params: { target: "nearest_exposed_log", zone: "mine" },
        verify: "player has a reachable stand within interaction range of a visible log",
        receipt: "position_verified",
      },
      {
        capability: "dig",
        params: { block: "oak_log", drop: "oak_log" },
        verify: "target block changed and a matching log drop appeared",
        receipt: "block_removed",
      },
      {
        capability: "pickup",
        params: { item: "oak_log" },
        verify: "inventory oak_log count increased after pickup",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "oak_log",
        delta: 1,
        description: "At least one harvested log is in the inventory",
      },
    ],
    verification:
      "Blocks broken, dropped items and final inventory delta are checked; tree species parameters may be supplied by the executor.",
    dependsOn: [],
    safety:
      "Do not chop the supporting trunk below the player; keep a dry escape route.",
  },
  {
    id: "craft_planks",
    version: 1,
    title: "Craft wood planks",
    description: "Convert carried logs into planks in the inventory.",
    goal: "craft planks from logs",
    tags: ["wood", "planks", "craft", "carpentry", "material"],
    preconditions: [{ kind: "inventory", item: "oak_log", count: 1 }],
    steps: [
      {
        capability: "craft",
        params: { recipe: "oak_planks", input: "oak_log", count: 4 },
        verify: "log count decreased by one and plank count increased by four",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "oak_log",
        delta: -1,
        description: "One log consumed",
      },
      {
        kind: "inventory",
        item: "oak_planks",
        delta: 4,
        description: "Four planks produced",
      },
    ],
    verification: "Inventory counts before and after the craft window confirm planks.",
    dependsOn: ["collect_wood"],
  },
  {
    id: "craft_sticks",
    version: 1,
    title: "Craft sticks",
    description: "Turn planks into sticks for tools and torches.",
    goal: "craft sticks from planks",
    tags: ["wood", "sticks", "craft", "tools", "material"],
    preconditions: [{ kind: "inventory", item: "oak_planks", count: 2 }],
    steps: [
      {
        capability: "craft",
        params: { recipe: "stick", input: "oak_planks", count: 4 },
        verify: "two planks consumed and four sticks added to inventory",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "oak_planks",
        delta: -2,
        description: "Two planks consumed",
      },
      {
        kind: "inventory",
        item: "stick",
        delta: 4,
        description: "Four sticks produced",
      },
    ],
    verification: "Inventory stick delta and plank consumption are confirmed.",
    dependsOn: ["craft_planks"],
  },
  {
    id: "place_crafting_table",
    version: 1,
    title: "Place a crafting table",
    description:
      "Craft or carry a crafting table and place it on a verified solid support inside the build zone.",
    goal: "craft and place a crafting table",
    tags: ["crafting", "table", "station", "place", "setup"],
    preconditions: [
      { kind: "inventory", item: "oak_planks", count: 4 },
      { kind: "zone", zone: "build" },
    ],
    steps: [
      {
        capability: "craft",
        params: { recipe: "crafting_table", input: "oak_planks", count: 4 },
        verify: "crafting table item exists in inventory and four planks were consumed",
        receipt: "inventory_delta",
      },
      {
        capability: "place",
        params: { item: "crafting_table", support: "solid_block" },
        verify: "block at the planned site is crafting_table and inventory count decreased",
        receipt: "block_placed",
      },
      {
        capability: "inspect",
        params: { target: "crafting_table" },
        verify: "the placed block is visible, reachable and not blocking a doorway",
        receipt: "block_verified",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "oak_planks",
        delta: -4,
        description: "Planks consumed to craft the table",
      },
      {
        kind: "world",
        block: "crafting_table",
        description: "A reachable crafting table occupies the verified site",
      },
    ],
    verification: "Placement is confirmed by re-reading the target block and inventory.",
    dependsOn: ["craft_planks"],
  },
  {
    id: "craft_basic_tools",
    version: 1,
    title: "Craft basic wooden tools",
    description:
      "Make a wooden pickaxe, axe and sword at a verified crafting table for early survival.",
    goal: "craft wooden pickaxe axe sword basic tools",
    tags: ["craft", "tools", "wooden", "pickaxe", "axe", "sword", "survival"],
    preconditions: [
      { kind: "station", station: "crafting_table" },
      { kind: "zone", zone: "build" },
      { kind: "inventory", item: "oak_planks", count: 8 },
      { kind: "inventory", item: "stick", count: 5 },
    ],
    steps: [
      {
        capability: "craft",
        params: { recipe: "wooden_pickaxe", station: "crafting_table" },
        verify: "wooden_pickaxe count increased and ingredients were consumed",
        receipt: "inventory_delta",
      },
      {
        capability: "craft",
        params: { recipe: "wooden_axe", station: "crafting_table" },
        verify: "wooden_axe count increased and ingredients were consumed",
        receipt: "inventory_delta",
      },
      {
        capability: "craft",
        params: { recipe: "wooden_sword", station: "crafting_table" },
        verify: "wooden_sword count increased and ingredients were consumed",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "oak_planks",
        delta: -8,
        description: "Planks consumed for three tools",
      },
      {
        kind: "inventory",
        item: "stick",
        delta: -5,
        description: "Sticks consumed for three tools",
      },
      {
        kind: "inventory",
        item: "wooden_pickaxe",
        delta: 1,
        description: "Wooden pickaxe crafted",
      },
      {
        kind: "inventory",
        item: "wooden_axe",
        delta: 1,
        description: "Wooden axe crafted",
      },
      {
        kind: "inventory",
        item: "wooden_sword",
        delta: 1,
        description: "Wooden sword crafted",
      },
    ],
    verification: "Each craft result is checked in the table window and inventory deltas.",
    dependsOn: ["craft_planks", "craft_sticks", "place_crafting_table"],
  },
  {
    id: "place_bed",
    version: 1,
    title: "Place and bind a bed",
    description:
      "Place a carried bed in the home zone and verify its two-block footprint and spawn binding.",
    goal: "place bed and set spawn",
    tags: ["bed", "sleep", "spawn", "home", "place", "night"],
    preconditions: [
      { kind: "inventory", item: "white_bed", count: 1 },
      { kind: "zone", zone: "home" },
    ],
    steps: [
      {
        capability: "place",
        params: { item: "white_bed", footprint: 2 },
        verify: "both bed cells are present at the planned site and the bed item was consumed",
        receipt: "block_placed",
      },
      {
        capability: "inspect",
        params: { target: "white_bed" },
        verify: "bed is reachable, unobstructed and can bind the player respawn point",
        receipt: "block_verified",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "white_bed",
        delta: -1,
        description: "Bed item placed",
      },
      {
        kind: "world",
        block: "white_bed",
        description: "An accessible bed occupies the verified home site",
      },
      {
        kind: "state",
        description: "Attempting to sleep at the placed bed sets the player spawn",
      },
    ],
    verification: "Both bed blocks and the post-placement interaction receipt are checked.",
    dependsOn: [],
    safety: "Keep the bed clear of doors, fire and lava; sleep only when the shelter is secure.",
  },
  {
    id: "smelt_batch",
    version: 1,
    title: "Smelt a batch at a furnace",
    description:
      "Load raw ore and fuel into a verified furnace, wait for output and collect the smelted ingots.",
    goal: "smelt iron or ore batch in furnace",
    tags: ["smelt", "furnace", "iron", "fuel", "ore", "batch", "cook"],
    preconditions: [
      { kind: "station", station: "furnace" },
      { kind: "inventory", item: "raw_iron", count: 1 },
      {
        kind: "inventory",
        item: "coal",
        count: 1,
        alternatives: ["charcoal", "oak_planks"],
      },
    ],
    steps: [
      {
        capability: "walk",
        params: { target: "furnace", reach: 3 },
        verify: "player reaches a visible safe standing spot near the furnace",
        receipt: "position_verified",
      },
      {
        capability: "open_station",
        params: { station: "furnace" },
        verify: "furnace window opened and shows the expected input, fuel and output slots",
        receipt: "station_open",
      },
      {
        capability: "smelt",
        params: {
          input: "raw_iron",
          output: "iron_ingot",
          fuel: ["coal", "charcoal", "oak_planks"],
        },
        verify: "furnace progress completed and iron_ingot appears in the output slot",
        receipt: "furnace_output",
      },
      {
        capability: "pickup",
        params: { item: "iron_ingot", from: "furnace_output" },
        verify: "furnace output slot emptied and inventory iron_ingot increased",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "iron_ingot",
        delta: 1,
        description: "At least one smelted ingot enters the inventory",
      },
      {
        kind: "world",
        station: "furnace",
        description: "Furnace was used and its output slot was collected",
      },
    ],
    verification:
      "Input and fuel consumption, furnace output item and final inventory delta are checked.",
    dependsOn: [],
    safety:
      "Never leave an active furnace unattended at night; keep a safe exit and extinguishing route.",
  },
  {
    id: "cut_stone",
    version: 1,
    title: "Cut stone at a stonecutter",
    description:
      "Select a verified stonecutter recipe and collect the requested cut stone output.",
    goal: "cut stone into slabs at a stonecutter",
    tags: ["stonecutter", "stone", "slab", "cut", "craft", "station"],
    preconditions: [
      { kind: "station", station: "stonecutter" },
      { kind: "inventory", item: "stone", count: 1 },
    ],
    steps: [
      {
        capability: "stonecutter",
        params: {
          station: "stonecutter",
          input: "stone",
          output: "stone_slab",
          count: 2,
        },
        verify:
          "stonecutter window receipt confirms input consumption and at least two stone_slab outputs",
        receipt: "stonecutter_output",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "stone",
        delta: -1,
        description: "Stone input consumed by the stonecutter",
      },
      {
        kind: "inventory",
        item: "stone_slab",
        delta: 2,
        description: "At least two stone slabs collected",
      },
      {
        kind: "world",
        station: "stonecutter",
        description: "A verified stonecutter produced the cut stone receipt",
      },
    ],
    verification:
      "The returned stonecutter receipt matches the requested recipe output and observed inventory delta.",
    dependsOn: [],
    safety:
      "Use only an authorized stonecutter and keep room in the inventory for cut outputs.",
  },
  {
    id: "upgrade_netherite",
    version: 1,
    title: "Upgrade gear at a smithing table",
    description:
      "Apply a smithing template, diamond base and netherite addition at a verified smithing table.",
    goal: "upgrade diamond gear to netherite at a smithing table",
    tags: ["smithing", "table", "netherite", "upgrade", "gear", "craft", "station"],
    preconditions: [
      { kind: "station", station: "smithing_table" },
      {
        kind: "inventory",
        item: "netherite_upgrade_smithing_template",
        count: 1,
      },
      { kind: "inventory", item: "diamond_pickaxe", count: 1 },
      { kind: "inventory", item: "netherite_ingot", count: 1 },
    ],
    steps: [
      {
        capability: "smithing",
        params: {
          station: "smithing_table",
          template: "netherite_upgrade_smithing_template",
          base: "diamond_pickaxe",
          addition: "netherite_ingot",
          output: "netherite_pickaxe",
        },
        verify:
          "smithing table receipt confirms template/base/addition consumption and netherite_pickaxe output",
        receipt: "smithing_output",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "netherite_upgrade_smithing_template",
        delta: -1,
        description: "Smithing template consumed",
      },
      {
        kind: "inventory",
        item: "diamond_pickaxe",
        delta: -1,
        description: "Diamond pickaxe base upgraded",
      },
      {
        kind: "inventory",
        item: "netherite_ingot",
        delta: -1,
        description: "Netherite ingot addition consumed",
      },
      {
        kind: "inventory",
        item: "netherite_pickaxe",
        delta: 1,
        description: "Netherite pickaxe produced",
      },
      {
        kind: "world",
        station: "smithing_table",
        description: "A verified smithing table produced the upgrade receipt",
      },
    ],
    verification:
      "The returned smithing receipt reports matching inputs/output and positive inventory delta.",
    dependsOn: [],
    safety:
      "Verify the template, base and addition before consuming irreversible smithing inputs.",
  },
  {
    id: "brew_potion",
    version: 1,
    title: "Brew a potion batch",
    description:
      "Brew carried potion bottles with a verified ingredient and output at a brewing stand.",
    goal: "brew splash potions at a brewing stand",
    tags: ["brewing", "potion", "stand", "brew", "splash", "station", "craft"],
    preconditions: [
      { kind: "station", station: "brewing_stand" },
      { kind: "inventory", item: "potion", count: 1 },
      { kind: "inventory", item: "gunpowder", count: 1 },
    ],
    steps: [
      {
        capability: "brewing",
        params: {
          station: "brewing_stand",
          ingredient: "gunpowder",
          bottles: ["potion"],
          output: "splash_potion",
          fuelItem: "blaze_powder",
        },
        verify:
          "brewing stand receipt confirms ingredient consumption, bottle transformation and splash_potion output",
        receipt: "brewing_output",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "potion",
        delta: -1,
        description: "Potion bottle consumed and transformed",
      },
      {
        kind: "inventory",
        item: "gunpowder",
        delta: -1,
        description: "Brewing ingredient consumed",
      },
      {
        kind: "inventory",
        item: "splash_potion",
        delta: 1,
        description: "Splash potion output collected",
      },
      {
        kind: "world",
        station: "brewing_stand",
        description: "A verified brewing stand produced the potion receipt",
      },
    ],
    verification:
      "The returned brewing receipt verifies ingredient consumption, bottle output and fuel handling.",
    dependsOn: [],
    safety:
      "Keep fuel and bottle slots clear and never leave an active brew unattended near hazards.",
  },
  {
    id: "make_bread",
    version: 1,
    title: "Bake bread",
    description: "Craft bread from three carried wheat at a verified crafting table.",
    goal: "make bread from wheat",
    tags: ["bread", "food", "wheat", "craft", "bake", "cook", "hunger"],
    preconditions: [
      { kind: "station", station: "crafting_table" },
      { kind: "inventory", item: "wheat", count: 3 },
      { kind: "zone", zone: "build" },
    ],
    steps: [
      {
        capability: "craft",
        params: { recipe: "bread", station: "crafting_table", input: "wheat", count: 3 },
        verify: "three wheat consumed and bread count increased in inventory",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "wheat",
        delta: -3,
        description: "Three wheat consumed",
      },
      {
        kind: "inventory",
        item: "bread",
        delta: 1,
        description: "One bread produced",
      },
    ],
    verification: "Inventory wheat and bread deltas confirm the craft result.",
    dependsOn: ["place_crafting_table"],
  },
  {
    id: "recover_drops",
    version: 1,
    title: "Recover dropped items or own grave",
    description:
      "Scan for eligible dropped items or the player's recent death drops, reach them safely and confirm pickup.",
    goal: "recover dropped items death grave pickup",
    tags: ["recover", "drops", "pickup", "death", "grave", "items", "water"],
    preconditions: [
      { kind: "health", min: 4 },
      { kind: "food", min: 4 },
    ],
    steps: [
      {
        capability: "survey",
        params: { target: "dropped_items", ownership: "own_or_authorized" },
        verify: "drop positions, item types, ownership and route hazards are observed",
        receipt: "drops_surveyed",
      },
      {
        capability: "walk",
        params: { target: "nearest_eligible_drop", dry: true },
        verify: "player reaches a safe stand within pickup range without entering lava",
        receipt: "position_verified",
      },
      {
        capability: "pickup",
        params: { target: "eligible_drops", confirm: "inventory_delta" },
        verify: "item entity disappears and the matching inventory count increases",
        receipt: "inventory_delta",
      },
      {
        capability: "inspect",
        params: { target: "recovery_state" },
        verify: "recovered and missing stacks are reconciled; no locked grave was opened",
        receipt: "inventory_reconciled",
      },
    ],
    effects: [
      {
        kind: "state",
        description:
          "Eligible dropped stacks are recovered or recorded as unreachable/expired with receipts",
      },
    ],
    verification:
      "Per-stack inventory deltas and entity disappearance confirm pickup; locked containers are never forced.",
    dependsOn: [],
    safety:
      "Respect ownership rules and graves; do not dive into water or lava without an escape route.",
  },
  {
    id: "build_starter_step",
    version: 1,
    title: "Place one verified starter structure block",
    description:
      "Apply a single verified blueprint cell placement for an early shelter with support and access checks.",
    goal: "build starter shelter step place block",
    tags: ["build", "starter", "shelter", "house", "place", "blueprint"],
    preconditions: [
      { kind: "zone", zone: "build" },
      {
        kind: "inventory",
        item: "oak_planks",
        count: 1,
        alternatives: ["cobblestone", "oak_log"],
      },
    ],
    steps: [
      {
        capability: "walk",
        params: { target: "next_blueprint_cell", reach: 4 },
        verify: "player stands safely within placement reach of the next blueprint cell",
        receipt: "position_verified",
      },
      {
        capability: "inspect",
        params: { target: "blueprint_cell", check: "support_and_empty" },
        verify: "target cell is air, has a legal support face and is not occupied by a fixture",
        receipt: "site_verified",
      },
      {
        capability: "place",
        params: { target: "blueprint_cell", material: "planned_block" },
        verify: "placed block matches the blueprint cell and material count decreased by one",
        receipt: "block_placed",
      },
      {
        capability: "inspect",
        params: { target: "blueprint_cell", check: "placed" },
        verify: "re-read block equals the planned block and temporary scaffolds remain unchanged",
        receipt: "block_verified",
      },
    ],
    effects: [
      {
        kind: "world",
        block: "blueprint_cell",
        description: "One planned permanent block is present at its blueprint cell",
      },
    ],
    verification:
      "Target block identity, material inventory delta and blueprint cell progress are checked.",
    dependsOn: ["craft_basic_tools", "place_crafting_table"],
    safety:
      "Never place blocks inside protected land or where they block the only exit.",
  },
  {
    id: "water_recovery",
    version: 1,
    title: "Recover dropped items in or near water",
    description:
      "Plan a safe dry, wade, swim, boat or permitted temporary bridge route to dropped items in water, verify inventory gain and remove owned bridge blocks.",
    goal: "recover dropped items water shore swim bridge pickup",
    tags: ["recover", "drops", "pickup", "water", "swim", "bridge", "death"],
    preconditions: [
      { kind: "health", min: 6 },
      { kind: "food", min: 6 },
    ],
    steps: [
      {
        capability: "water_pickup",
        params: { radius: 8, maxDepth: 4, allowBridge: true, allowSwim: true },
        verify:
          "current, depth, breath and dry exit were checked; inventory increased and owned bridge blocks were removed",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "state",
        description:
          "Eligible water drops are collected with verified inventory deltas; unsafe or unreachable drops are reported",
      },
    ],
    verification:
      "Positive inventory delta confirms pickup; temporary bridge placements are verified and removed or cleanup is reported as failed.",
    dependsOn: [],
    safety:
      "Never enter lava, blind currents or water without a dry exit and breath budget; temporary bridges require authorization and are removed after use.",
  },
  {
    id: "assess_farms",
    version: 1,
    title: "Assess renewable farm options",
    description:
      "Evaluate observed stock, tools, blocks, water, animals and authorization to rank feasible renewable food and material farms.",
    goal: "assess renewable farms food timber animals fishing",
    tags: ["farm", "food", "renewable", "planning", "animals", "fishing"],
    preconditions: [{ kind: "zone", zone: "build" }],
    steps: [
      {
        capability: "farm_plan",
        verify:
          "farm options are ranked from observed facts with unavailable families and reasons reported honestly",
        receipt: "farm_plan_ready",
      },
    ],
    effects: [
      {
        kind: "state",
        description: "Renewable farm feasibility and prerequisites are reported without world edits",
      },
    ],
    verification:
      "The planner output includes version, registry/authorization flags and feasible/unavailable family lists.",
    dependsOn: [],
    safety:
      "Missing observations remain unavailable; never assume water, light, soil, animals or tools that were not observed.",
  },
  {
    id: "breed_livestock",
    version: 1,
    title: "Breed two adult animals",
    description:
      "Select two adult breedable animals, feed the species food and verify consumption plus offspring or breeding evidence.",
    goal: "breed animals livestock food renewable",
    tags: ["farm", "animals", "breed", "food", "renewable"],
    preconditions: [
      { kind: "health", min: 6 },
      { kind: "food", min: 6 },
    ],
    steps: [
      {
        capability: "breed_animals",
        params: { radius: 16 },
        verify:
          "two adult animals consumed the species food and birth/love/XP evidence was observed",
        receipt: "breeding_verified",
      },
    ],
    effects: [
      {
        kind: "state",
        description: "A breeding pair is fed and an offspring or breeding observation is verified",
      },
    ],
    verification:
      "Food consumption plus offspring entity, love metadata, XP event or configured observation confirms success.",
    dependsOn: [],
    safety:
      "Avoid breeding near threats or while hungry; keep breeding stock and never chase animals into hazards.",
  },
  {
    id: "fish_food",
    version: 1,
    title: "Catch fish from a safe shore",
    description:
      "Cast a fishing rod from a safe authorized shore, wait boundedly for a bite and verify the caught item in inventory.",
    goal: "fish food fishing rod shore catch",
    tags: ["food", "fish", "fishing", "shore", "water", "renewable"],
    preconditions: [
      { kind: "inventory", item: "fishing_rod", count: 1 },
      { kind: "health", min: 6 },
      { kind: "food", min: 4 },
    ],
    steps: [
      {
        capability: "fish",
        params: { count: 1, searchRadius: 24, castTimeoutMs: 30000 },
        verify:
          "a safe shore and water were verified, rod was cleaned up and the caught item increased in inventory",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "state",
        description: "One or more fish/treasure items are caught with a verified inventory delta",
      },
    ],
    verification:
      "Caught item count is confirmed by the post-cast inventory delta and rod/controls are released.",
    dependsOn: [],
    safety:
      "Only fish from safe authorized shores; stop on threats, low health, timeout or missing water.",
  },
  {
    id: "harvest_berries",
    version: 1,
    title: "Harvest sweet berry bushes",
    description:
      "Harvest mature sweet berry bushes safely and confirm sweet berries increased in inventory.",
    goal: "harvest sweet berries farm food",
    tags: ["farm", "berries", "sweet_berries", "food", "harvest", "renewable"],
    preconditions: [
      { kind: "health", min: 4 },
      { kind: "food", min: 4 },
    ],
    steps: [
      {
        capability: "sweet_berries",
        params: { action: "harvest", radius: 16, limit: 4 },
        verify:
          "mature authorized bushes were harvested, bush state was observed and sweet_berries increased",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "state",
        description: "Sweet berries are collected from mature bushes with verified inventory gain",
      },
    ],
    verification:
      "Sweet berry inventory delta is positive and harvested bush evidence is returned.",
    dependsOn: [],
    safety:
      "Avoid touching berry bushes through hazards; stop on threats or when no mature authorized bush exists.",
  },
  {
    id: "harvest_stalks",
    version: 1,
    title: "Harvest sugar cane or bamboo",
    description:
      "Harvest mature sugar cane or bamboo stalks and optionally replant the base with verified inventory accounting.",
    goal: "harvest sugar cane bamboo stalks farm food material",
    tags: ["farm", "sugar_cane", "bamboo", "harvest", "renewable"],
    preconditions: [{ kind: "zone", zone: "build" }],
    steps: [
      {
        capability: "stalk_crop",
        params: {
          crop: "sugar_cane",
          action: "harvest",
          radius: 16,
          limit: 8,
          replant: true,
        },
        verify:
          "mature authorized stalks were harvested, optional replanting was verified and inventory increased",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "state",
        description: "Stalk crop yield is verified and bases are replanted when requested",
      },
    ],
    verification:
      "Stalk harvest receipt plus positive crop inventory delta confirms yield; replanting checks block state.",
    dependsOn: [],
    safety:
      "Keep authorized support blocks and water adjacency; do not break protected crops or strand drops.",
  },
  {
    id: "plant_stalks",
    version: 1,
    title: "Plant sugar cane or bamboo",
    description:
      "Plant one carried sugar cane or bamboo item on a verified safe support with required water adjacency.",
    goal: "plant sugar cane bamboo farm renewable",
    tags: ["farm", "sugar_cane", "bamboo", "plant", "renewable"],
    preconditions: [{ kind: "zone", zone: "build" }],
    steps: [
      {
        capability: "stalk_crop",
        params: {
          crop: "sugar_cane",
          action: "plant",
          count: 1,
          reserve: 1,
          searchRadius: 12,
        },
        verify:
          "an authorized support/water-adjacent spot received the stalk block and one carried item was consumed",
        receipt: "block_placed",
      },
    ],
    effects: [
      {
        kind: "world",
        block: "sugar_cane",
        description: "A sugar cane stalk is planted on verified soil beside water",
      },
    ],
    verification:
      "Placed block and support/water conditions are re-read and inventory consumption matches.",
    dependsOn: [],
    safety:
      "Keep a planting reserve and never place on unauthorized, unstable or unwatered blocks.",
  },
  {
    id: "replant_saplings",
    version: 1,
    title: "Replant carried tree saplings",
    description:
      "Plant carried tree saplings on verified soil with headroom and light while keeping a sapling reserve.",
    goal: "plant replant saplings timber tree farm wood renewable",
    tags: ["farm", "timber", "sapling", "tree", "plant", "renewable"],
    preconditions: [{ kind: "zone", zone: "build" }],
    steps: [
      {
        capability: "replant_saplings",
        params: { count: 1, reserve: 1, searchRadius: 12 },
        verify:
          "a carried sapling was placed on authorized soil with headroom/light and inventory decreased",
        receipt: "block_placed",
      },
    ],
    effects: [
      {
        kind: "world",
        block: "sapling",
        description: "A tree sapling is planted for a renewable timber cycle",
      },
    ],
    verification:
      "Placed sapling block matches the species and consumed inventory item was observed.",
    dependsOn: [],
    safety:
      "Keep at least one sapling per species and avoid planting where trees block exits or protected structures.",
  },
  {
    id: "shear_sheep",
    version: 1,
    title: "Shear an adult sheep",
    description:
      "Approach an adult unsheared sheep with shears and verify wool inventory gain plus sheared state.",
    goal: "shear sheep wool farm animal renewable",
    tags: ["farm", "sheep", "wool", "shear", "animal", "renewable"],
    preconditions: [
      { kind: "inventory", item: "shears", count: 1 },
      { kind: "health", min: 4 },
      { kind: "food", min: 4 },
    ],
    steps: [
      {
        capability: "shear_animals",
        params: { radius: 16 },
        verify:
          "an adult unsheared sheep was sheared and wool inventory increased with sheared evidence",
        receipt: "inventory_delta",
      },
    ],
    effects: [
      {
        kind: "inventory",
        item: "white_wool",
        delta: 1,
        description: "Wool is collected from a sheared sheep",
      },
    ],
    verification:
      "Positive wool inventory delta and sheep sheared evidence confirm the shearing.",
    dependsOn: [],
    safety:
      "Approach only safe authorized sheep; preserve shears and stop on threats or missing animals.",
  },
];

export const BUILTIN_SKILLS: readonly SkillDefinition[] =
  Object.freeze(builtinSkillList);

export function builtinSkills(): SkillDefinition[] {
  return BUILTIN_SKILLS.map((skill) => cloneSkill(skill));
}

export function builtinCapabilities(): Record<string, string> {
  return { ...CRAFTMIND_CAPABILITIES };
}

export function verifySkillReceipt(
  definition: SkillDefinition,
  receipt: SkillReceipt,
): ReceiptCheck {
  const issues: string[] = [];
  if (!isPlainRecord(receipt)) {
    return { ok: false, issues: ["receipt must be an object"] };
  }
  if (receipt.skillId !== definition.id)
    issues.push(
      `receipt skillId "${String(receipt.skillId)}" does not match "${definition.id}"`,
    );
  if (receipt.version !== definition.version)
    issues.push(
      `receipt version ${String(receipt.version)} does not match ${definition.version}`,
    );
  if (receipt.ok !== true)
    issues.push("receipt does not report a successful skill execution");
  if (!Array.isArray(receipt.steps)) {
    issues.push("receipt steps must be an array");
    return { ok: false, issues };
  }
  let expectedIndex = 0;
  for (const [index, stepReceipt] of receipt.steps.entries()) {
    if (!isPlainRecord(stepReceipt)) {
      issues.push(`step ${index} receipt must be an object`);
      continue;
    }
    if (typeof stepReceipt.capability !== "string") {
      issues.push(`step ${index} receipt needs a capability`);
      continue;
    }
    while (expectedIndex < definition.steps.length) {
      const expected = definition.steps[expectedIndex]!;
      if (expected.capability === stepReceipt.capability) break;
      if (expected.optional) {
        expectedIndex++;
        continue;
      }
      break;
    }
    const expected = definition.steps[expectedIndex];
    if (!expected || expected.capability !== stepReceipt.capability) {
      issues.push(
        `step ${index}: capability "${stepReceipt.capability}" does not match expected "${expected?.capability ?? "(none)"}"`,
      );
      continue;
    }
    if (stepReceipt.ok !== true)
      issues.push(
        `step ${index} (${stepReceipt.capability}) did not report success`,
      );
    expectedIndex++;
  }
  for (let index = expectedIndex; index < definition.steps.length; index++) {
    const expected = definition.steps[index]!;
    if (!expected.optional)
      issues.push(
        `missing required step ${index} (${expected.capability}) in receipt`,
      );
  }
  return { ok: issues.length === 0, issues };
}

export function createSkillRegistry(
  options: {
    capabilities?: CapabilitySource;
    extraCapabilities?: CapabilitySource;
    skills?: readonly SkillDefinitionInput[];
    extraSkills?: readonly SkillDefinitionInput[];
    builtins?: boolean;
  } = {},
): SkillRegistry {
  const capabilities: Record<string, string> = {
    ...CRAFTMIND_CAPABILITIES,
  };
  const addCapabilities = (source?: CapabilitySource) => {
    if (!source) return;
    if (source instanceof Map) {
      for (const [id, description] of source)
        capabilities[id] = description;
      return;
    }
    if (isPlainRecord(source)) {
      for (const [id, description] of Object.entries(source))
        if (typeof description === "string") capabilities[id] = description;
      return;
    }
    for (const id of source as Iterable<string>)
      capabilities[id] = `Registered capability: ${id}`;
  };
  addCapabilities(options.capabilities);
  addCapabilities(options.extraCapabilities);
  const includeBuiltins = options.builtins ?? true;
  const skills: SkillDefinitionInput[] = [];
  if (includeBuiltins) skills.push(...BUILTIN_SKILLS);
  if (options.skills) skills.push(...options.skills);
  if (options.extraSkills) skills.push(...options.extraSkills);
  return new SkillRegistry({ capabilities, skills, builtins: false });
}
