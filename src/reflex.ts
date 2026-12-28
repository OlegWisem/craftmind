/**
 * Fast, local reflexes for urgent hazards that should not wait for a full
 * pathfinder/guard loop. Detection is pure over a fakeable mineflayer-shaped
 * bot; state is kept in a per-bot WeakMap with bounded cooldowns.
 *
 * Reflexes only use normal player controls (setControlState/clearControlStates)
 * and item activation (shield). They never issue shell/world commands.
 */
import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import { Vec3 } from "vec3";

export type ReflexKind =
  | "lava"
  | "drowning"
  | "fall"
  | "on_fire"
  | "projectile";

export type ReflexActionName =
  | "dodge"
  | "block"
  | "escape"
  | "water_exit"
  | "safe_block"
  | "stop";

export type ReflexControl =
  | "forward"
  | "back"
  | "left"
  | "right"
  | "jump"
  | "sprint"
  | "sneak";

export type ReflexControls = Partial<Record<ReflexControl | "stop", boolean>>;

export type BlockClutchPlan = {
  itemName: string;
  itemSlot?: number | string;
  /** Solid block used as the placement reference. */
  reference: Vec3;
  /** Face normal from the reference block toward the target cell. */
  face: Vec3;
  /** Cell below the falling player that will receive the block. */
  target: Vec3;
};

export type ReflexResult = {
  /** Stable cooldown/calming key for this hazard instance. */
  id: string;
  kind: ReflexKind;
  action: ReflexActionName;
  priority: number;
  controls: ReflexControls;
  reason: string;
  hazard?: string;
  source?: Entity;
  sourceName?: string;
  /** Seconds until a projectile reaches the player, when known. */
  timeToImpact?: number;
  distance?: number;
  impactPoint?: Vec3;
  dodgeDirection?: Vec3;
  shieldHand?: "hand" | "offhand";
  /** World-space point to face while blocking/using an item, when known. */
  aimPoint?: Vec3;
  /** Use a carried water bucket (fall clutch or lava/fire escape). */
  waterBucket?: boolean;
  /** Supported disposable-block placement for a falling clutch. */
  blockClutch?: BlockClutchPlan;
};

export const REFLEX_PRIORITY = {
  lava: 100,
  drowning: 95,
  fall: 92,
  on_fire: 88,
  projectile: 80,
} as const;

export const PROJECTILE_NAMES = new Set([
  "arrow",
  "spectral_arrow",
  "fireball",
  "small_fireball",
  "snowball",
  "egg",
  "trident",
  "wither_skull",
]);

// Conservative set of projectiles this reflex will answer by raising a shield.
// Unknown or non-blockable projectile-like entities are ignored by detection.
const SHIELD_BLOCKABLE = new Set([
  "arrow",
  "spectral_arrow",
  "fireball",
  "small_fireball",
  "snowball",
  "egg",
  "trident",
  "wither_skull",
]);
const MOVEMENT_CONTROLS: readonly ReflexControl[] = [
  "forward",
  "back",
  "left",
  "right",
  "jump",
  "sprint",
  "sneak",
];

const PROJECTILE_RANGE = 16;
const PROJECTILE_FALLBACK_RANGE = 3.5;
const PROJECTILE_MIN_SPEED = 0.02; // blocks per tick (~0.4 blocks/s)
const PROJECTILE_HORIZON_SECONDS = 4;
const PLAYER_HALF_WIDTH = 0.65;
const PLAYER_FALLBACK_HEIGHT = 1.8;
const FALL_DAMAGE_HEIGHT = 3;
const FALL_SCAN_DEPTH = 12;
const EDGE_LOOKAHEAD = 0.8;
const EDGE_SCAN_DEPTH = 6;
const PLACEMENT_REACH = 4.5;
const HOTBAR_START = 36;
const HOTBAR_COUNT = 9;
const WATER_BUCKET = "water_bucket";
const HALF_PI = Math.PI / 2;

// Cheap, non-gravity blocks that are safe to spend on a fall clutch. Avoid
// valuables, hazards, fluids, falling blocks, and blocks requiring support.
const DISPOSABLE_BLOCKS = new Set([
  "dirt",
  "coarse_dirt",
  "rooted_dirt",
  "grass_block",
  "podzol",
  "mycelium",
  "stone",
  "cobblestone",
  "cobbled_deepslate",
  "deepslate",
  "granite",
  "diorite",
  "andesite",
  "tuff",
  "calcite",
  "dripstone_block",
  "netherrack",
  "basalt",
  "smooth_basalt",
  "blackstone",
  "end_stone",
  "sandstone",
  "red_sandstone",
  "clay",
  "moss_block",
  "mud",
  "packed_mud",
  "bamboo_block",
  "dried_kelp_block",
]);

const DANGEROUS_BLOCKS = new Set([
  "lava",
  "flowing_lava",
  "fire",
  "soul_fire",
  "magma_block",
  "campfire",
  "soul_campfire",
  "lava_cauldron",
]);

const PASSABLE_BLOCKS = new Set([
  "air",
  "cave_air",
  "void_air",
  "short_grass",
  "tall_grass",
  "fern",
  "large_fern",
  "dead_bush",
  "seagrass",
  "tall_seagrass",
]);

const SAFE_LANDING_BLOCKS = new Set([
  "water",
  "flowing_water",
  "bubble_column",
  "ladder",
  "vine",
  "weeping_vines",
  "weeping_vines_plant",
  "twisting_vines",
  "twisting_vines_plant",
  "cave_vines",
  "cave_vines_plant",
  "scaffolding",
]);

const CARDINALS = [
  new Vec3(1, 0, 0),
  new Vec3(-1, 0, 0),
  new Vec3(0, 0, 1),
  new Vec3(0, 0, -1),
];

const PLACEMENT_FACES = [
  new Vec3(0, -1, 0),
  new Vec3(0, 1, 0),
  ...CARDINALS,
];

type ItemLike = {
  name?: string;
  slot?: number | string;
  count?: number;
};

type InventoryLike = {
  slots?: (ItemLike | null | undefined)[];
  selectedItem?: ItemLike | null;
  offhand?: ItemLike | null;
  hotbarStart?: number;
  items?: () => ItemLike[];
};

type BotLike = Bot & {
  entity?: Entity & {
    isInWater?: boolean;
    isInLava?: boolean;
    onFire?: boolean;
    isOnFire?: boolean;
    fireTicks?: number;
    elytraFlying?: boolean;
    eyeHeight?: number;
    pitch?: number;
  };
  oxygenLevel?: number;
  inventory?: InventoryLike;
  heldItem?: ItemLike | null;
  offhandItem?: ItemLike | null;
  offHandItem?: ItemLike | null;
  quickBarSlot?: number;
  setQuickBarSlot?: (slot: number) => void;
  equip?: (item: unknown, destination?: string) => unknown;
  placeBlock?: (referenceBlock: unknown, faceVector: Vec3) => unknown;
  look?: (yaw: number, pitch: number, force?: boolean) => unknown;
  lookAt?: (point: Vec3, force?: boolean) => unknown;
  blockAt?: (pos: Vec3) => { name?: string; position?: Vec3 } | null;
  activateItem?: (offhand?: boolean) => void;
  deactivateItem?: () => void;
  setControlState?: (control: string, state: boolean) => void;
  clearControlStates?: () => void;
  pathfinder?: { setGoal?: (goal: null) => void };
};

type EntityLike = Entity & {
  velocity?: Vec3;
  motion?: Vec3;
  vel?: Vec3;
};

export type ReflexDetectOptions = {
  /** Horizontal/3D reach for projectiles in blocks. */
  reach?: number;
  /** Only react to projectiles arriving within this many seconds. */
  horizonSeconds?: number;
  /** Allow placing a disposable block for a falling clutch (default true). */
  allowBlockClutch?: boolean;
};

function normalizeName(name: unknown) {
  return typeof name === "string"
    ? name.toLowerCase().replace(/^minecraft:/, "")
    : "";
}

function toVec(value: unknown): Vec3 | undefined {
  if (!value) return undefined;
  if (value instanceof Vec3) return value;
  const v = value as { x?: unknown; y?: unknown; z?: unknown };
  if (
    typeof v.x === "number" &&
    typeof v.y === "number" &&
    typeof v.z === "number" &&
    Number.isFinite(v.x) &&
    Number.isFinite(v.y) &&
    Number.isFinite(v.z)
  )
    return new Vec3(v.x, v.y, v.z);
  return undefined;
}

function unit(v: Vec3) {
  return v.unit();
}

function blockName(bot: BotLike, pos: Vec3): string | undefined {
  try {
    if (typeof bot.blockAt !== "function") return undefined;
    const block = bot.blockAt(pos);
    return block ? normalizeName(block.name) : undefined;
  } catch {
    return undefined;
  }
}

function isWaterName(name: string | undefined) {
  return name === "water" || name === "flowing_water" || name === "bubble_column";
}

function isDangerousBlock(name: string | undefined) {
  return !!name && DANGEROUS_BLOCKS.has(name);
}

function isSafeLanding(name: string | undefined) {
  return !!name && SAFE_LANDING_BLOCKS.has(name);
}

function isPassable(name: string | undefined) {
  return name === undefined || PASSABLE_BLOCKS.has(name);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    !!value &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function detachPromise(value: unknown) {
  if (!isThenable(value)) return;
  Promise.resolve(value).catch(() => {
    // Best effort over a closing or fake client.
  });
}

function eyePosition(bot: BotLike): Vec3 | undefined {
  const feet = toVec(bot.entity?.position);
  if (!feet) return undefined;
  const height =
    typeof bot.entity?.height === "number" && bot.entity.height > 0
      ? bot.entity.height
      : PLAYER_FALLBACK_HEIGHT;
  const eyeHeight =
    typeof bot.entity?.eyeHeight === "number" && bot.entity.eyeHeight > 0
      ? bot.entity.eyeHeight
      : Math.min(1.62, height * 0.9);
  return feet.offset(0, eyeHeight, 0);
}

function inventoryItems(bot: BotLike): ItemLike[] {
  const result: ItemLike[] = [];
  const seen = new Set<ItemLike>();
  const add = (item: ItemLike | null | undefined, slot?: number) => {
    if (!item || typeof item !== "object") return;
    if (typeof item.count === "number" && item.count <= 0) return;
    if (seen.has(item)) return;
    seen.add(item);
    if (item.slot === undefined && slot !== undefined)
      result.push({ ...item, slot });
    else result.push(item);
  };
  const inv = bot.inventory;
  if (Array.isArray(inv?.slots))
    inv.slots.forEach((item, index) => add(item, index));
  try {
    if (typeof inv?.items === "function") {
      const listed = inv.items();
      if (Array.isArray(listed)) for (const item of listed) add(item);
    }
  } catch {
    // Inventory lookups are best effort over fake/closed clients.
  }
  add(inv?.selectedItem);
  add(bot.heldItem);
  add(bot.offhandItem);
  add(bot.offHandItem);
  add(inv?.offhand);
  return result;
}

function findInventoryItem(
  bot: BotLike,
  predicate: (item: ItemLike) => boolean,
): ItemLike | undefined {
  for (const item of inventoryItems(bot)) {
    try {
      if (predicate(item)) return item;
    } catch {
      // Ignore malformed fake items.
    }
  }
  return undefined;
}

function itemSlotNumber(item: ItemLike): number | undefined {
  if (typeof item.slot === "number" && Number.isFinite(item.slot))
    return item.slot;
  if (typeof item.slot === "string" && /^\d+$/.test(item.slot))
    return Number(item.slot);
  return undefined;
}

function hotbarIndex(bot: BotLike, item: ItemLike): number | undefined {
  const slot = itemSlotNumber(item);
  if (slot === undefined) return undefined;
  const start =
    typeof bot.inventory?.hotbarStart === "number"
      ? bot.inventory.hotbarStart
      : HOTBAR_START;
  if (slot >= start && slot < start + HOTBAR_COUNT) return slot - start;
  return undefined;
}

function currentlyHeld(bot: BotLike, name: string): boolean {
  if (normalizeName(bot.heldItem?.name) === name) return true;
  if (normalizeName(bot.inventory?.selectedItem?.name) === name) return true;
  const inv = bot.inventory;
  if (
    typeof bot.quickBarSlot === "number" &&
    Array.isArray(inv?.slots)
  ) {
    const start =
      typeof inv.hotbarStart === "number" ? inv.hotbarStart : HOTBAR_START;
    if (normalizeName(inv.slots[start + bot.quickBarSlot]?.name) === name)
      return true;
  }
  return false;
}

function canSelectItem(bot: BotLike, item: ItemLike): boolean {
  if (currentlyHeld(bot, normalizeName(item.name))) return true;
  if (hotbarIndex(bot, item) !== undefined && typeof bot.setQuickBarSlot === "function")
    return true;
  return typeof bot.equip === "function";
}

type SelectResult =
  | { status: "ready" }
  | { status: "pending"; promise: Promise<unknown> }
  | { status: "failed" };

function selectInventoryItem(
  bot: BotLike,
  item: ItemLike,
  name: string,
): SelectResult {
  if (currentlyHeld(bot, name)) return { status: "ready" };
  const hotbar = hotbarIndex(bot, item);
  if (typeof bot.equip === "function") {
    let result: unknown;
    try {
      result = bot.equip(item, "hand");
    } catch {
      result = undefined;
      if (hotbar !== undefined && typeof bot.setQuickBarSlot === "function") {
        try {
          bot.setQuickBarSlot(hotbar);
          return { status: "ready" };
        } catch {
          return { status: "failed" };
        }
      }
      return { status: "failed" };
    }
    const thenable = isThenable(result);
    if (currentlyHeld(bot, name) || hotbar !== undefined) {
      if (
        hotbar !== undefined &&
        !currentlyHeld(bot, name) &&
        typeof bot.setQuickBarSlot === "function"
      ) {
        try {
          bot.setQuickBarSlot(hotbar);
        } catch {
          // The hotbar slot was already selected via equip on a real client.
        }
      }
      if (thenable) detachPromise(result);
      return { status: "ready" };
    }
    if (thenable) {
      return {
        status: "pending",
        promise: Promise.resolve(result).then(() => {
          if (
            !currentlyHeld(bot, name) &&
            hotbar !== undefined &&
            typeof bot.setQuickBarSlot === "function"
          ) {
            try {
              bot.setQuickBarSlot(hotbar);
            } catch {
              // Best effort.
            }
          }
        }),
      };
    }
    return { status: "ready" };
  }
  if (hotbar !== undefined && typeof bot.setQuickBarSlot === "function") {
    try {
      bot.setQuickBarSlot(hotbar);
      return { status: "ready" };
    } catch {
      return { status: "failed" };
    }
  }
  return { status: "failed" };
}

function waterBucketUsable(bot: BotLike, item: ItemLike): boolean {
  return (
    typeof bot.activateItem === "function" &&
    typeof bot.deactivateItem === "function" &&
    (typeof bot.look === "function" || typeof bot.lookAt === "function") &&
    canSelectItem(bot, item)
  );
}

function usableWaterBucket(bot: BotLike): ItemLike | undefined {
  const item = findInventoryItem(
    bot,
    (entry) => normalizeName(entry.name) === WATER_BUCKET,
  );
  return item && waterBucketUsable(bot, item) ? item : undefined;
}

function hasWaterBucket(bot: BotLike): boolean {
  return !!findInventoryItem(
    bot,
    (entry) => normalizeName(entry.name) === WATER_BUCKET,
  );
}

function isDisposableBlock(name: string): boolean {
  return (
    DISPOSABLE_BLOCKS.has(name) ||
    /_planks$/.test(name) ||
    /_wool$/.test(name) ||
    name === "wool" ||
    /_terracotta$/.test(name)
  );
}

function planBlockClutch(
  bot: BotLike,
  feet: Vec3,
): BlockClutchPlan | undefined {
  const item = findInventoryItem(bot, (entry) =>
    isDisposableBlock(normalizeName(entry.name)),
  );
  if (!item || typeof bot.placeBlock !== "function") return undefined;
  if (!canSelectItem(bot, item)) return undefined;
  const target = new Vec3(
    Math.floor(feet.x),
    Math.floor(feet.y) - 1,
    Math.floor(feet.z),
  );
  const targetName = blockName(bot, target);
  if (!targetName || !isPassable(targetName) || isDangerousBlock(targetName))
    return undefined;
  const eye = eyePosition(bot) ?? feet;
  if (target.offset(0.5, 0.5, 0.5).distanceTo(eye) > PLACEMENT_REACH)
    return undefined;
  for (const dir of PLACEMENT_FACES) {
    const reference = target.plus(dir);
    const name = blockName(bot, reference);
    if (
      !name ||
      isPassable(name) ||
      isDangerousBlock(name) ||
      isWaterName(name)
    )
      continue;
    return {
      itemName: normalizeName(item.name),
      ...(item.slot !== undefined ? { itemSlot: item.slot } : {}),
      reference,
      face: dir.scaled(-1),
      target,
    };
  }
  return undefined;
}

function yawPitchTo(
  eye: Vec3,
  point: Vec3,
): { yaw: number; pitch: number } | undefined {
  const dx = point.x - eye.x;
  const dy = point.y - eye.y;
  const dz = point.z - eye.z;
  if (![dx, dy, dz].every(Number.isFinite)) return undefined;
  const horizontal = Math.hypot(dx, dz);
  if (horizontal < 1e-4 && Math.abs(dy) < 1e-4) return undefined;
  const yaw = Math.atan2(-dx, -dz);
  const rawPitch =
    horizontal < 1e-6
      ? dy < 0
        ? -HALF_PI
        : HALF_PI
      : Math.atan2(dy, horizontal);
  return {
    yaw,
    pitch: Math.max(-HALF_PI, Math.min(HALF_PI, rawPitch)),
  };
}

function callLook(bot: BotLike, yaw: number, pitch: number): boolean {
  if (typeof bot.look !== "function") return false;
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return false;
  try {
    const result = bot.look(
      yaw,
      Math.max(-HALF_PI, Math.min(HALF_PI, pitch)),
      true,
    );
    detachPromise(result);
    return true;
  } catch {
    return false;
  }
}

function callLookAt(bot: BotLike, point: Vec3): boolean {
  if (typeof bot.lookAt !== "function") return false;
  try {
    const result = bot.lookAt(point, true);
    detachPromise(result);
    return true;
  } catch {
    return false;
  }
}

function facePoint(bot: BotLike, point: Vec3 | undefined): boolean {
  const p = toVec(point);
  const eye = eyePosition(bot);
  if (!p || !eye) return false;
  const angles = yawPitchTo(eye, p);
  if (!angles) return false;
  if (callLook(bot, angles.yaw, angles.pitch)) return true;
  return callLookAt(bot, p);
}

function lookDown(bot: BotLike): boolean {
  const yaw =
    typeof bot.entity?.yaw === "number" && Number.isFinite(bot.entity.yaw)
      ? bot.entity.yaw
      : 0;
  if (callLook(bot, yaw, -HALF_PI)) return true;
  const feet = toVec(bot.entity?.position);
  return feet ? callLookAt(bot, feet.offset(0, -2, 0)) : false;
}

function blockObjectAt(
  bot: BotLike,
  pos: Vec3,
): { name?: string; position?: Vec3 } | undefined {
  try {
    if (typeof bot.blockAt !== "function") return undefined;
    const block = bot.blockAt(pos);
    if (!block) return undefined;
    if (toVec(block.position)) return block;
    return { ...block, position: pos };
  } catch {
    return undefined;
  }
}

/** World-space voting controls relative to the bot's current yaw. */
function moveControls(bot: BotLike, direction: Vec3): ReflexControls {
  const dir = new Vec3(direction.x, 0, direction.z);
  if (dir.norm() < 1e-6) return {};
  dir.normalize();
  const yaw = typeof bot.entity?.yaw === "number" ? bot.entity.yaw : 0;
  const forward = new Vec3(-Math.sin(yaw), 0, Math.cos(yaw));
  const right = new Vec3(-Math.cos(yaw), 0, -Math.sin(yaw));
  const f = dir.dot(forward);
  const r = dir.dot(right);
  const controls: ReflexControls = {};
  if (f > 0.35) controls.forward = true;
  else if (f < -0.35) controls.back = true;
  if (r > 0.35) controls.right = true;
  else if (r < -0.35) controls.left = true;
  if (!controls.forward && !controls.back && !controls.left && !controls.right)
    controls.forward = true;
  return controls;
}

function reverseDirection(bot: BotLike) {
  const yaw = typeof bot.entity?.yaw === "number" ? bot.entity.yaw : 0;
  return new Vec3(Math.sin(yaw), 0, -Math.cos(yaw));
}

/** Detect whether a shield is immediately usable, preferring the offhand. */
export function shieldHand(bot: Bot): "hand" | "offhand" | undefined {
  const b = bot as unknown as {
    entity?: { equipment?: unknown };
    inventory?: {
      slots?: unknown[];
      selectedItem?: { name?: string };
      offhand?: { name?: string };
      hotbarStart?: number;
      items?: () => { name?: string; slot?: number | string }[];
    };
    heldItem?: { name?: string };
    offhandItem?: { name?: string };
    offHandItem?: { name?: string };
    quickBarSlot?: number;
  };
  const inv = b.inventory;
  const itemName = (item: unknown) =>
    normalizeName((item as { name?: string } | undefined)?.name);

  if (inv?.slots && itemName(inv.slots[45]) === "shield") return "offhand";
  if (
    itemName(b.offhandItem) === "shield" ||
    itemName(b.offHandItem) === "shield" ||
    itemName(inv?.offhand) === "shield"
  )
    return "offhand";
  if (Array.isArray(b.entity?.equipment) && itemName(b.entity.equipment[1]) === "shield")
    return "offhand";

  try {
    const items = typeof inv?.items === "function" ? inv.items() : undefined;
    if (Array.isArray(items)) {
      const offhand = items.find(
        (item) =>
          itemName(item) === "shield" &&
          (item?.slot === 45 ||
            item?.slot === "off-hand" ||
            item?.slot === "offhand"),
      );
      if (offhand) return "offhand";
    }
  } catch {
    // Inventory lookups are best effort over fake/closed clients.
  }

  if (itemName(b.heldItem) === "shield" || itemName(inv?.selectedItem) === "shield")
    return "hand";
  if (typeof b.quickBarSlot === "number" && inv?.slots) {
    const start = typeof inv.hotbarStart === "number" ? inv.hotbarStart : 36;
    if (itemName(inv.slots[start + b.quickBarSlot]) === "shield") return "hand";
  }
  return undefined;
}

type ColumnHit =
  | { kind: "safe"; name: string; drop: number }
  | { kind: "solid"; name: string; drop: number }
  | { kind: "none"; drop: number };

function scanColumn(bot: BotLike, feet: Vec3, depth: number): ColumnHit {
  for (let i = 0; i < depth; i++) {
    const p = feet.offset(0, -(0.1 + i), 0);
    const name = blockName(bot, p);
    if (isPassable(name)) continue;
    const drop = Math.max(0, feet.y - (Math.floor(p.y) + 1));
    if (isSafeLanding(name)) return { kind: "safe", name: name!, drop };
    return { kind: "solid", name: name!, drop };
  }
  return { kind: "none", drop: depth };
}

function escapeFromBlockHazard(
  bot: BotLike,
  feet: Vec3,
  preferWater: boolean,
): { controls: ReflexControls; direction?: Vec3 } {
  let chosen: { dir: Vec3; water: boolean } | undefined;
  for (const dir of CARDINALS) {
    const p = feet.offset(dir.x, 0, dir.z);
    const at = blockName(bot, p);
    const below = blockName(bot, p.offset(0, -0.1, 0));
    if (isDangerousBlock(at) || isDangerousBlock(below)) continue;
    const supported =
      isWaterName(at) || isWaterName(below) || !isPassable(below);
    if (!supported) continue;
    const water = isWaterName(at) || isWaterName(below);
    if (!chosen || (preferWater && water && !chosen.water))
      chosen = { dir, water };
  }
  if (chosen) {
    return { controls: moveControls(bot, chosen.dir), direction: chosen.dir };
  }
  return {
    controls: { back: true, ...(preferWater ? {} : { jump: true }) },
    direction: reverseDirection(bot),
  };
}

function steerToSafeLanding(
  bot: BotLike,
  feet: Vec3,
): { direction: Vec3; controls: ReflexControls } | undefined {
  let best: { dir: Vec3; distance: number } | undefined;
  for (let x = -2; x <= 2; x++) {
    for (let z = -2; z <= 2; z++) {
      if (!x && !z) continue;
      const p = feet.offset(x, 0, z);
      const hit = scanColumn(bot, p, FALL_SCAN_DEPTH);
      if (hit.kind !== "safe") continue;
      const distance = Math.hypot(x, z);
      if (!best || distance < best.distance)
        best = { dir: new Vec3(x, 0, z).unit(), distance };
    }
  }
  if (!best) return undefined;
  return { direction: best.dir, controls: moveControls(bot, best.dir) };
}

function detectEnvironmental(
  bot: BotLike,
  options: ReflexDetectOptions = {},
): ReflexResult | undefined {
  const self = bot.entity;
  const feet = toVec(self?.position);
  if (!feet) return undefined;
  const height =
    typeof self?.height === "number" && self.height > 0
      ? self.height
      : PLAYER_FALLBACK_HEIGHT;
  const velocity = toVec(self?.velocity) ?? new Vec3(0, 0, 0);
  const eye = feet.offset(0, Math.min(1.62, height * 0.9), 0);
  const atFeet = blockName(bot, feet);
  const below = blockName(bot, feet.offset(0, -0.1, 0));
  const eyeBlock = blockName(bot, eye);
  const inWater =
    self?.isInWater === true ||
    isWaterName(eyeBlock) ||
    isWaterName(atFeet) ||
    isWaterName(below);

  // Acute lava/fire blocks at the feet or directly underneath.
  const blockHazard =
    (isDangerousBlock(atFeet) && atFeet) ||
    (isDangerousBlock(below) && below) ||
    (self?.isInLava === true ? "lava" : undefined);
  if (blockHazard) {
    const preferWater = /fire|lava/.test(blockHazard);
    const escape = escapeFromBlockHazard(bot, feet, preferWater);
    const controls = { ...escape.controls };
    if (/lava|fire/.test(blockHazard)) controls.jump = true;
    const waterBucket = !inWater && !!usableWaterBucket(bot);
    return {
      id: `lava:${blockHazard}`,
      kind: "lava",
      action: "escape",
      priority: REFLEX_PRIORITY.lava,
      controls,
      reason: `standing on or above ${blockHazard}`,
      hazard: blockHazard,
      distance: 0,
      dodgeDirection: escape.direction,
      ...(waterBucket
        ? { waterBucket: true, aimPoint: feet.offset(0, -2, 0) }
        : {}),
    };
  }

  // Low air while submerged: swim upward/exiting rather than waiting to die.
  const oxygen =
    typeof bot.oxygenLevel === "number" ? bot.oxygenLevel : undefined;
  if (oxygen !== undefined && oxygen <= 3 && inWater) {
    return {
      id: "drowning",
      kind: "drowning",
      action: "water_exit",
      priority: REFLEX_PRIORITY.drowning,
      controls: { jump: true, forward: true },
      reason: `oxygen low (${oxygen}) while in water`,
      hazard: "water",
      distance: 0,
    };
  }

  // Climbing or swimming down is safe; falling with no safe landing below is not.
  const onGround = self?.onGround !== false;
  const climbing =
    isSafeLanding(atFeet) || isSafeLanding(below);
  if (
    !onGround &&
    !inWater &&
    !climbing &&
    self?.elytraFlying !== true &&
    velocity.y <= 0.02
  ) {
    const hit = scanColumn(bot, feet, FALL_SCAN_DEPTH);
    if (hit.kind !== "safe" && (hit.kind === "none" || hit.drop > FALL_DAMAGE_HEIGHT)) {
      const steer = steerToSafeLanding(bot, feet);
      const base = {
        id: "fall",
        kind: "fall" as const,
        action: "safe_block" as const,
        priority: REFLEX_PRIORITY.fall,
        reason:
          hit.kind === "none"
            ? "falling with no safe landing below"
            : `falling toward ground ${hit.drop.toFixed(1)} blocks below`,
        hazard: hit.kind === "none" ? "void" : hit.name,
        distance: hit.kind === "none" ? 0 : hit.drop,
        dodgeDirection: steer?.direction,
      };
      if (usableWaterBucket(bot)) {
        return {
          ...base,
          controls: { stop: true },
          waterBucket: true,
          aimPoint: feet.offset(0, -2, 0),
        };
      }
      // Only fall back to a block when no water bucket is carried; a carried
      // but unusable bucket keeps the conservative steering/stopping path.
      const blockClutch = !hasWaterBucket(bot) && options.allowBlockClutch !== false
        ? planBlockClutch(bot, feet)
        : undefined;
      if (blockClutch) {
        return {
          ...base,
          controls: { stop: true },
          blockClutch,
        };
      }
      return {
        ...base,
        controls: steer ? steer.controls : { stop: true },
      };
    }
  }

  // Walking toward a drop with no safe landing is an imminent dangerous fall.
  if (onGround && !inWater) {
    const horizontal = new Vec3(velocity.x, 0, velocity.z);
    const speed = horizontal.norm();
    if (speed > 0.05) {
      const support = scanColumn(bot, feet, 2);
      if (support.kind === "solid" && support.drop <= 1) {
        const dir = horizontal.scaled(1 / speed);
        const ahead = feet.offset(
          dir.x * EDGE_LOOKAHEAD,
          0,
          dir.z * EDGE_LOOKAHEAD,
        );
        const hit = scanColumn(bot, ahead, EDGE_SCAN_DEPTH);
        if (hit.kind !== "safe" && (hit.kind === "none" || hit.drop > FALL_DAMAGE_HEIGHT)) {
          const backDir = new Vec3(-dir.x, 0, -dir.z);
          const controls = { ...moveControls(bot, backDir), sneak: true };
          return {
            id: "fall",
            kind: "fall",
            action: "safe_block",
            priority: REFLEX_PRIORITY.fall,
            controls,
            reason:
              hit.kind === "none"
                ? "moving toward a drop with no visible landing"
                : `moving toward a ${hit.drop.toFixed(1)}-block drop`,
            hazard: hit.kind === "none" ? "void" : hit.name,
            distance: hit.kind === "none" ? EDGE_LOOKAHEAD : hit.drop,
            dodgeDirection: backDir,
          };
        }
      }
    }
  }

  // Burning entity: move to water if adjacent, otherwise get off the spot.
  const onFire =
    self?.onFire === true ||
    self?.isOnFire === true ||
    (typeof self?.fireTicks === "number" && self.fireTicks > 0);
  if (onFire && !inWater) {
    const escape = escapeFromBlockHazard(bot, feet, true);
    const waterBucket = !!usableWaterBucket(bot);
    return {
      id: "on_fire",
      kind: "on_fire",
      action: "escape",
      priority: REFLEX_PRIORITY.on_fire,
      controls: escape.controls,
      reason: "bot is on fire",
      hazard: "fire",
      distance: 0,
      dodgeDirection: escape.direction,
      ...(waterBucket
        ? { waterBucket: true, aimPoint: feet.offset(0, -2, 0) }
        : {}),
    };
  }
  return undefined;
}

export function detectEnvironmentalReflex(
  bot: Bot,
  options: ReflexDetectOptions = {},
): ReflexResult | undefined {
  return detectEnvironmental(bot as BotLike, options);
}

function rayBoxEnter(
  origin: Vec3,
  dir: Vec3,
  min: Vec3,
  max: Vec3,
): number | undefined {
  let tMin = 0;
  let tMax = Infinity;
  for (const axis of ["x", "y", "z"] as const) {
    const o = origin[axis];
    const d = dir[axis];
    const lo = min[axis];
    const hi = max[axis];
    if (Math.abs(d) < 1e-9) {
      if (o < lo || o > hi) return undefined;
      continue;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return undefined;
  }
  return tMin >= 0 ? tMin : undefined;
}

function projectileDodgeDirection(
  projectilePos: Vec3,
  travel: Vec3,
  center: Vec3,
  impactTimeTicks: number,
  entityId: number | string | undefined,
): Vec3 {
  const horizontal = new Vec3(travel.x, 0, travel.z);
  if (horizontal.norm() > 1e-4) {
    const dir = unit(horizontal);
    const perp = new Vec3(-dir.z, 0, dir.x);
    const closestT = Math.max(
      0,
      Math.min(
        impactTimeTicks,
        center.minus(projectilePos).dot(travel) / Math.max(1e-9, travel.dot(travel)),
      ),
    );
    const onLine = projectilePos.plus(travel.scaled(closestT));
    const lateral = new Vec3(center.x - onLine.x, 0, center.z - onLine.z);
    let sign = 1;
    if (lateral.norm() > 0.05) sign = lateral.dot(perp) >= 0 ? 1 : -1;
    else if (typeof entityId === "number" && entityId % 2 !== 0) sign = -1;
    return perp.scaled(sign);
  }
  const away = new Vec3(center.x - projectilePos.x, 0, center.z - projectilePos.z);
  if (away.norm() > 0.05) return unit(away);
  return new Vec3(1, 0, 0);
}

export function detectProjectileReflexes(
  bot: Bot,
  options: ReflexDetectOptions = {},
): ReflexResult[] {
  const b = bot as BotLike;
  const self = b.entity;
  const feet = toVec(self?.position);
  if (!feet) return [];
  const height =
    typeof self?.height === "number" && self.height > 0
      ? self.height
      : PLAYER_FALLBACK_HEIGHT;
  const center = feet.offset(0, height * 0.5, 0);
  const min = new Vec3(
    feet.x - PLAYER_HALF_WIDTH,
    feet.y - 0.2,
    feet.z - PLAYER_HALF_WIDTH,
  );
  const max = new Vec3(
    feet.x + PLAYER_HALF_WIDTH,
    feet.y + height + 0.2,
    feet.z + PLAYER_HALF_WIDTH,
  );
  const reach = options.reach ?? PROJECTILE_RANGE;
  const horizonTicks =
    (options.horizonSeconds ?? PROJECTILE_HORIZON_SECONDS) * 20;
  const entities = b.entities ? Object.values(b.entities) : [];
  const shield = shieldHand(bot);
  const results: ReflexResult[] = [];

  for (const raw of entities) {
    const e = raw as EntityLike | undefined;
    if (!e || e === self || (e.id !== undefined && e.id === self?.id)) continue;
    if (e.isValid === false) continue;
    const name = normalizeName(e.name);
    if (!PROJECTILE_NAMES.has(name)) continue;
    const pos = toVec(e.position);
    if (!pos) continue;
    const distance = pos.distanceTo(center);
    if (distance > reach) continue;

    const rawVelocity =
      (e as { velocity?: unknown }).velocity ??
      (e as { motion?: unknown }).motion ??
      (e as { vel?: unknown }).vel;
    const velocity = toVec(rawVelocity);
    let tTicks: number;
    let travel: Vec3;

    if (velocity && velocity.norm() >= PROJECTILE_MIN_SPEED) {
      // Only projectiles moving toward the player are threats.
      if (center.minus(pos).dot(velocity) <= 0) continue;
      const enter = rayBoxEnter(pos, velocity, min, max);
      if (enter === undefined || enter > horizonTicks) continue;
      tTicks = enter;
      travel = velocity;
    } else if (!rawVelocity || !velocity) {
      // No velocity data at all: conservative proximity fallback.
      if (distance > PROJECTILE_FALLBACK_RANGE) continue;
      tTicks = Math.min(horizonTicks, (distance / 0.5) * 20);
      travel = center.minus(pos);
    } else {
      // Explicit zero/negligible velocity is a stationary or irrelevant entity.
      continue;
    }

    const timeToImpact = Math.max(0, tTicks / 20);
    const dodgeDir = projectileDodgeDirection(pos, travel, center, tTicks, e.id);
    const impactPoint = pos.plus(travel.scaled(tTicks));
    const sourceHeight =
      typeof e.height === "number" && e.height > 0 ? e.height : 0.5;
    const aimPoint = pos.offset(0, sourceHeight * 0.5, 0);
    const base = {
      id: `projectile:${name}:${String(e.id ?? pos.x + "," + pos.z)}`,
      kind: "projectile" as const,
      priority: REFLEX_PRIORITY.projectile,
      reason: `incoming ${name}`,
      hazard: name,
      source: e,
      sourceName: name,
      timeToImpact,
      distance,
      impactPoint,
      aimPoint,
      dodgeDirection: dodgeDir,
    };

    if (shield && SHIELD_BLOCKABLE.has(name)) {
      results.push({
        ...base,
        action: "block",
        controls: {},
        shieldHand: shield,
        reason: `incoming ${name}; raise shield`,
      });
    } else {
      results.push({
        ...base,
        action: "dodge",
        controls: moveControls(b, dodgeDir),
        reason: `dodge incoming ${name}`,
      });
    }
  }

  return results.sort(
    (a, c) => (a.timeToImpact ?? Infinity) - (c.timeToImpact ?? Infinity),
  );
}

export function detectIncomingProjectile(
  bot: Bot,
  options: ReflexDetectOptions = {},
): ReflexResult | undefined {
  return detectProjectileReflexes(bot, options)[0];
}

export function detectReflexes(
  bot: Bot,
  options: ReflexDetectOptions = {},
): ReflexResult[] {
  const results: ReflexResult[] = [];
  const env = detectEnvironmentalReflex(bot, options);
  if (env) results.push(env);
  results.push(...detectProjectileReflexes(bot, options));
  return results.sort(
    (a, b) =>
      b.priority - a.priority ||
      (a.timeToImpact ?? Infinity) - (b.timeToImpact ?? Infinity) ||
      (a.distance ?? Infinity) - (b.distance ?? Infinity),
  );
}

/** Highest-priority urgency from the current live bot state. */
export function detectReflex(
  bot: Bot,
  options: ReflexDetectOptions = {},
): ReflexResult | undefined {
  return detectReflexes(bot, options)[0];
}

export type ApplyReflexOptions = {
  active?: () => boolean;
  signal?: AbortSignal;
  /** Runs after old reflex controls are released and before new ones are set. */
  beforeApply?: (action: ReflexResult) => void;
};

type AppliedReflex = {
  id: string;
  controls: ReflexControl[];
  shieldHand?: "hand" | "offhand";
  /** Whether an activated held item (shield or water bucket) must be released. */
  itemActive?: boolean;
  abortSignal?: AbortSignal;
  abortListener?: () => void;
};

type ActiveReflex = {
  result: ReflexResult;
};

type BotReflexState = {
  applied?: AppliedReflex;
  active?: ActiveReflex;
  cooldowns: Map<string, number>;
};

const botReflexStates = new WeakMap<object, BotReflexState>();

function botState(bot: Bot): BotReflexState {
  let state = botReflexStates.get(bot);
  if (!state) {
    state = { cooldowns: new Map() };
    botReflexStates.set(bot, state);
  }
  return state;
}

function clearAllControls(bot: BotLike) {
  if (typeof bot.clearControlStates === "function") {
    try {
      bot.clearControlStates();
      return;
    } catch {
      // Fall through to individual controls.
    }
  }
  if (typeof bot.setControlState === "function") {
    for (const control of MOVEMENT_CONTROLS) {
      try {
        bot.setControlState(control, false);
      } catch {
        // Best effort over a closing client.
      }
    }
  }
}

function releaseApplied(bot: Bot) {
  const state = botReflexStates.get(bot);
  const applied = state?.applied;
  if (!state || !applied) return;
  state.applied = undefined;
  if (applied.abortSignal && applied.abortListener) {
    try {
      applied.abortSignal.removeEventListener("abort", applied.abortListener);
    } catch {
      // Ignore unusual fake AbortSignals.
    }
  }
  const b = bot as unknown as BotLike;
  if (applied.itemActive || applied.shieldHand) {
    applied.itemActive = false;
    try {
      if (typeof b.deactivateItem === "function") b.deactivateItem();
    } catch {
      // Best effort.
    }
  }
  if (applied.controls.length) {
    if (typeof b.setControlState === "function") {
      for (const control of applied.controls) {
        try {
          b.setControlState(control, false);
        } catch {
          // Best effort.
        }
      }
    } else if (typeof b.clearControlStates === "function") {
      try {
        b.clearControlStates();
      } catch {
        // Best effort.
      }
    }
  }
}

/** Release any controls/shield currently owned by the reflex layer. */
export function clearReflex(bot: Bot) {
  const state = botReflexStates.get(bot);
  if (!state) return;
  releaseApplied(bot);
  state.active = undefined;
}

/** Release active controls and forget cooldowns/calming state for this bot. */
export function resetReflex(bot: Bot) {
  const state = botReflexStates.get(bot);
  if (!state) return;
  releaseApplied(bot);
  state.active = undefined;
  state.cooldowns.clear();
}

function bindAbort(bot: Bot, applied: AppliedReflex, signal: AbortSignal) {
  const listener = () => {
    const state = botReflexStates.get(bot);
    if (!state || state.applied !== applied) return;
    clearReflex(bot);
  };
  applied.abortSignal = signal;
  applied.abortListener = listener;
  signal.addEventListener("abort", listener, { once: true });
}

function reflexCancelled(options: ApplyReflexOptions) {
  return !!options.signal?.aborted || (!!options.active && !options.active());
}

function registerApplied(
  bot: Bot,
  applied: AppliedReflex,
  options: ApplyReflexOptions,
): boolean {
  const state = botState(bot);
  state.applied = applied;
  if (options.signal) bindAbort(bot, applied, options.signal);
  if (reflexCancelled(options)) {
    clearReflex(bot);
    return false;
  }
  return true;
}

function appliedCurrent(bot: Bot, applied: AppliedReflex) {
  return botReflexStates.get(bot)?.applied === applied;
}

function setReflexControls(
  bot: BotLike,
  controls: ReflexControls,
): ReflexControl[] {
  const appliedControls: ReflexControl[] = [];
  for (const control of MOVEMENT_CONTROLS) {
    if (!controls[control]) continue;
    if (typeof bot.setControlState !== "function") continue;
    try {
      bot.setControlState(control, true);
      appliedControls.push(control);
    } catch {
      // Skip a rejected individual control.
    }
  }
  return appliedControls;
}

/**
 * Apply a reflex action through safe player controls. Respects abort/active
 * guards, clears conflicting control states, and tracks cleanup on the bot so
 * later release/abort does not leave movement, a raised shield or a used water
 * bucket stuck.
 */
export function applyReflex(
  bot: Bot,
  action: ReflexResult | undefined,
  options: ApplyReflexOptions = {},
): boolean {
  if (!action) return false;
  if (reflexCancelled(options)) {
    clearReflex(bot);
    return false;
  }
  const b = bot as unknown as BotLike;
  releaseApplied(bot);
  try {
    options.beforeApply?.(action);
  } catch {
    // A cleanup/stop callback failing must not prevent the urgent reflex.
  }
  if (reflexCancelled(options)) {
    clearReflex(bot);
    return false;
  }

  const state = botState(bot);

  const applyFallbackControls = (controls: ReflexControls): boolean => {
    clearAllControls(b);
    if (controls.stop) {
      return registerApplied(bot, { id: action.id, controls: [] }, options);
    }
    const appliedControls = setReflexControls(b, controls);
    if (!appliedControls.length) return true;
    return registerApplied(
      bot,
      { id: action.id, controls: appliedControls },
      options,
    );
  };

  if (action.action === "block") {
    const hazard = normalizeName(action.hazard ?? action.sourceName);
    if (hazard && !SHIELD_BLOCKABLE.has(hazard)) return false;
    const hand = shieldHand(bot);
    if (!hand || typeof b.activateItem !== "function") return false;
    clearAllControls(b);
    // Face the incoming projectile/source before raising the shield so the
    // directional block covers the correct side. Best effort only.
    if (action.aimPoint) facePoint(b, action.aimPoint);
    try {
      b.activateItem(hand === "offhand");
    } catch {
      return false;
    }
    return registerApplied(
      bot,
      {
        id: action.id,
        controls: [],
        shieldHand: hand,
        itemActive: true,
      },
      options,
    );
  }

  if (action.action === "safe_block" && action.waterBucket) {
    clearAllControls(b);
    const item = usableWaterBucket(b);
    if (!item) return applyFallbackControls(action.controls ?? { stop: true });
    const applied: AppliedReflex = {
      id: action.id,
      controls: [],
      itemActive: false,
    };
    if (!registerApplied(bot, applied, options)) return false;
    let settled = false;
    const fail = () => {
      if (settled || !appliedCurrent(bot, applied)) return;
      settled = true;
      releaseApplied(bot);
      if (reflexCancelled(options)) {
        clearReflex(bot);
        return;
      }
      applyFallbackControls(action.controls ?? { stop: true });
    };
    const proceed = () => {
      if (settled || !appliedCurrent(bot, applied)) return;
      if (reflexCancelled(options)) {
        clearReflex(bot);
        return;
      }
      lookDown(b);
      try {
        if (typeof b.activateItem !== "function") throw new Error("no activate");
        b.activateItem(false);
        applied.itemActive = true;
        settled = true;
      } catch {
        fail();
      }
    };
    const selection = selectInventoryItem(b, item, WATER_BUCKET);
    if (selection.status === "ready") {
      proceed();
      return settled || appliedCurrent(bot, applied);
    }
    if (selection.status === "pending") {
      selection.promise.then(
        () => {
          if (settled || !appliedCurrent(bot, applied)) return;
          if (reflexCancelled(options)) {
            clearReflex(bot);
            return;
          }
          proceed();
        },
        () => {
          if (settled || !appliedCurrent(bot, applied)) return;
          if (reflexCancelled(options)) {
            clearReflex(bot);
            return;
          }
          fail();
        },
      );
      return true;
    }
    fail();
    return settled || appliedCurrent(bot, applied);
  }

  if (action.action === "safe_block" && action.blockClutch) {
    clearAllControls(b);
    const plan = action.blockClutch;
    const itemName = normalizeName(plan.itemName);
    const item = findInventoryItem(
      b,
      (entry) => normalizeName(entry.name) === itemName,
    );
    const reference = blockObjectAt(b, plan.reference);
    const referenceName = blockName(b, plan.reference);
    const targetName = blockName(b, plan.target);
    if (
      !item ||
      !isDisposableBlock(itemName) ||
      !reference ||
      !referenceName ||
      isPassable(referenceName) ||
      isDangerousBlock(referenceName) ||
      isWaterName(referenceName) ||
      !targetName ||
      !isPassable(targetName) ||
      isDangerousBlock(targetName) ||
      typeof b.placeBlock !== "function" ||
      !canSelectItem(b, item)
    ) {
      return applyFallbackControls(action.controls ?? { stop: true });
    }
    const applied: AppliedReflex = { id: action.id, controls: [] };
    if (!registerApplied(bot, applied, options)) return false;
    let settled = false;
    const fail = () => {
      if (settled || !appliedCurrent(bot, applied)) return;
      settled = true;
      releaseApplied(bot);
      if (reflexCancelled(options)) {
        clearReflex(bot);
        return;
      }
      applyFallbackControls(action.controls ?? { stop: true });
    };
    const proceed = () => {
      if (settled || !appliedCurrent(bot, applied)) return;
      if (reflexCancelled(options)) {
        clearReflex(bot);
        return;
      }
      facePoint(b, plan.target.offset(0.5, 0.5, 0.5));
      try {
        const result = b.placeBlock!(reference, plan.face);
        if (isThenable(result)) {
          Promise.resolve(result).then(
            () => {
              if (appliedCurrent(bot, applied)) settled = true;
            },
            () => fail(),
          );
        } else {
          settled = true;
        }
      } catch {
        fail();
      }
    };
    const selection = selectInventoryItem(b, item, itemName);
    if (selection.status === "ready") {
      proceed();
      return settled || appliedCurrent(bot, applied);
    }
    if (selection.status === "pending") {
      selection.promise.then(
        () => {
          if (settled || !appliedCurrent(bot, applied)) return;
          if (reflexCancelled(options)) {
            clearReflex(bot);
            return;
          }
          proceed();
        },
        () => {
          if (settled || !appliedCurrent(bot, applied)) return;
          if (reflexCancelled(options)) {
            clearReflex(bot);
            return;
          }
          fail();
        },
      );
      return true;
    }
    fail();
    return settled || appliedCurrent(bot, applied);
  }

  if (action.action === "escape" && action.waterBucket) {
    const item = usableWaterBucket(b);
    if (item) {
      clearAllControls(b);
      const controls = action.controls ?? {};
      const applied: AppliedReflex = {
        id: action.id,
        controls: [],
        itemActive: false,
      };
      if (!registerApplied(bot, applied, options)) return false;
      let settled = false;
      const applyMovement = () => {
        clearAllControls(b);
        applied.controls = setReflexControls(b, controls);
        settled = true;
      };
      const proceed = () => {
        if (settled || !appliedCurrent(bot, applied)) return;
        if (reflexCancelled(options)) {
          clearReflex(bot);
          return;
        }
        lookDown(b);
        try {
          if (typeof b.activateItem !== "function")
            throw new Error("no activate");
          b.activateItem(false);
          applied.itemActive = true;
        } catch {
          // Water unavailable at activation time: fall back to movement.
          applyMovement();
          return;
        }
        // Movement controls follow the first escape action (water placement).
        applyMovement();
      };
      const selection = selectInventoryItem(b, item, WATER_BUCKET);
      if (selection.status === "ready") {
        proceed();
        return settled || appliedCurrent(bot, applied);
      }
      if (selection.status === "pending") {
        selection.promise.then(
          () => {
            if (settled || !appliedCurrent(bot, applied)) return;
            if (reflexCancelled(options)) {
              clearReflex(bot);
              return;
            }
            proceed();
          },
          () => {
            if (settled || !appliedCurrent(bot, applied)) return;
            if (reflexCancelled(options)) {
              clearReflex(bot);
              return;
            }
            applyMovement();
          },
        );
        return true;
      }
      applyMovement();
      return settled || appliedCurrent(bot, applied);
    }
    // No usable water bucket at apply time: use the normal movement path.
  }

  const controls = action.controls ?? {};
  clearAllControls(b);
  if (controls.stop) {
    // Stop leaves movement cleared; no controls remain held.
    state.applied = { id: action.id, controls: [] };
    return true;
  }

  const appliedControls = setReflexControls(b, controls);
  if (!appliedControls.length) {
    // An action with no applicable control still clears conflicts, but there
    // is nothing to release later.
    return true;
  }
  return registerApplied(
    bot,
    {
      id: action.id,
      controls: appliedControls,
    },
    options,
  );
}

export type ReflexControllerOptions = {
  now?: () => number;
  cooldownMs?: number | Partial<Record<ReflexKind, number>>;
  maxCooldowns?: number;
};

export type ReflexCheckOptions = ApplyReflexOptions &
  ReflexDetectOptions & {
    now?: number;
  };

const DEFAULT_COOLDOWNS: Record<ReflexKind, number> = {
  lava: 1000,
  drowning: 900,
  fall: 700,
  on_fire: 800,
  projectile: 600,
};

export class ReflexController {
  private readonly now: () => number;
  private readonly cooldownMs:
    | number
    | Partial<Record<ReflexKind, number>>
    | undefined;
  private readonly maxCooldowns: number;

  constructor(options: ReflexControllerOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.cooldownMs = options.cooldownMs;
    this.maxCooldowns = Math.max(1, Math.floor(options.maxCooldowns ?? 64));
  }

  private cooldownFor(kind: ReflexKind) {
    if (typeof this.cooldownMs === "number") return Math.max(0, this.cooldownMs);
    const configured = this.cooldownMs?.[kind];
    return Math.max(0, configured ?? DEFAULT_COOLDOWNS[kind]);
  }

  private prune(state: BotReflexState, now: number) {
    for (const [id, until] of state.cooldowns)
      if (until <= now) state.cooldowns.delete(id);
  }

  private bound(state: BotReflexState) {
    while (state.cooldowns.size > this.maxCooldowns) {
      let oldestKey: string | undefined;
      let oldestUntil = Infinity;
      for (const [id, until] of state.cooldowns) {
        if (until < oldestUntil) {
          oldestUntil = until;
          oldestKey = id;
        }
      }
      if (oldestKey === undefined) break;
      state.cooldowns.delete(oldestKey);
    }
  }

  /**
   * Inspect the current hazard, applying a new reflex when it is not calmed by
   * cooldown. Repeated checks while the same hazard persists keep the action
   * normally calm and return undefined; `current()` still exposes it.
   */
  check(bot: Bot, options: ReflexCheckOptions = {}): ReflexResult | undefined {
    const state = botState(bot);
    const now = options.now ?? this.now();
    this.prune(state, now);

    if (options.signal?.aborted || (options.active && !options.active())) {
      clearReflex(bot);
      return undefined;
    }

    const detected = detectReflex(bot, options);
    const active = state.active;
    if (active) {
      if (
        !detected ||
        detected.id !== active.result.id ||
        detected.action !== active.result.action
      ) {
        releaseApplied(bot);
        state.active = undefined;
      } else {
        // Still the same hazard: keep the already-applied controls held and
        // do not re-trigger/report the same action every physics tick.
        active.result = detected;
        return undefined;
      }
    }

    if (!detected) return undefined;
    const until = state.cooldowns.get(detected.id) ?? 0;
    if (now < until) return undefined;

    const applied = applyReflex(bot, detected, {
      active: options.active,
      signal: options.signal,
      beforeApply: options.beforeApply,
    });
    if (!applied) return undefined;

    state.active = { result: detected };
    const cooldown = this.cooldownFor(detected.kind);
    if (cooldown > 0) {
      state.cooldowns.set(detected.id, now + cooldown);
      this.prune(state, now);
      this.bound(state);
    } else {
      state.cooldowns.delete(detected.id);
    }
    return detected;
  }

  /** Currently active reflex action, if its controls are still being held. */
  current(bot: Bot): ReflexResult | undefined {
    return botReflexStates.get(bot)?.active?.result;
  }

  isActive(bot: Bot) {
    return !!this.current(bot);
  }

  /** Drop active controls and active reflex state, preserving cooldowns. */
  clear(bot: Bot) {
    clearReflex(bot);
  }

  /** Full cleanup including cooldown/calming memory. */
  reset(bot: Bot) {
    resetReflex(bot);
  }
}

export function createReflexController(options: ReflexControllerOptions = {}) {
  return new ReflexController(options);
}
