import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import pf from "mineflayer-pathfinder";
import { selectFood } from "./expedition.ts";
import { durable } from "./survival-policy.ts";
import { eating, eatOnce, interruptMeal } from "./meal.ts";
import { stop, withHeldControlLease } from "./skills.ts";
import { isHazardousBlock, walkGoal } from "./walk.ts";
import type { ControlSupervisor } from "./supervisor.ts";
import { hostile } from "./survival-policy.ts";
import { equipBestArmor, equippedArmorPoints } from "./armor.ts";
import {
  createReflexController,
  type ReflexController,
  type ReflexResult,
} from "./reflex.ts";
const { goals } = pf;
// survival-policy's conservative list covers the common Overworld hostiles.
// Add the remaining unambiguous hostile mobs without pulling in neutral mobs
// (endermen, piglins, wolves, bees) that are only threats after being hit.
const extraHostile =
  /^(evoker|illusioner|vex|wither_skeleton|wither|blaze|ghast|hoglin|zoglin|piglin_brute|magma_cube|guardian|elder_guardian|shulker|tnt)$/;
const isHostile = (name: string | undefined) =>
  hostile.test(name ?? "") || extraHostile.test(name ?? "");
// Guard routes share walk.ts's hazard classification, plus the acute
// environment blocks defense treats as unsafe even if paths rarely use them.
const extraHazardBlocks = /^(wither_rose|lava_cauldron|pointed_dripstone)$/;
const hazardousBlock = (name: string | undefined) =>
  isHazardousBlock(name) || extraHazardBlocks.test(name ?? "");
const ESCAPE_PATH_BUDGET_MS = 1000;
const APPROACH_PATH_BUDGET_MS = 240;
type WeaponStats = { damage: number; speed: number; cooldown: number };
const weaponTable: Record<string, { sword: [number, number]; axe: [number, number]; pickaxe: [number, number] }> = {
  wooden: { sword: [4, 1.6], axe: [7, 0.8], pickaxe: [2, 1.2] },
  golden: { sword: [4, 1.6], axe: [7, 1], pickaxe: [2, 1.2] },
  stone: { sword: [5, 1.6], axe: [9, 0.8], pickaxe: [3, 1.2] },
  copper: { sword: [5, 1.6], axe: [8, 0.9], pickaxe: [3.5, 1.2] },
  iron: { sword: [6, 1.6], axe: [9, 0.9], pickaxe: [4, 1.2] },
  diamond: { sword: [7, 1.6], axe: [9, 1], pickaxe: [5, 1.2] },
  netherite: { sword: [8, 1.6], axe: [10, 1], pickaxe: [6, 1.2] },
};
/** Vanilla attack damage, attack speed and recharge for the held weapon.
 * The idea comes from mineflayer-pvp's timing data, without giving that
 * plugin a second pathfinder/attack controller on CraftMind's client. */
export function weaponStats(name: string): WeaponStats {
  const bare = { damage: 1, speed: 4, cooldown: 250 };
  if (name === "mace") return { damage: 6, speed: 0.6, cooldown: 1650 };
  const [tier, ...rest] = name.split("_");
  const kind = rest.join("_") as "sword" | "axe" | "pickaxe";
  const stats = weaponTable[tier]?.[kind];
  if (!stats) return bare;
  const [damage, speed] = stats;
  return {
    damage,
    speed,
    cooldown: Math.ceil(20 / speed) * 50,
  };
}
export function weaponScore(name: string) {
  const stats = weaponStats(name);
  return stats.damage * stats.speed;
}
const fightable =
  /^(zombie|zombie_villager|husk|drowned|skeleton|stray|bogged|spider|silverfish|endermite|slime|magma_cube|wither_skeleton|hoglin|zoglin|piglin_brute)$/;
// Keep melee pursuit short. A shooter or a confirmed attacker can still
// interrupt work beyond that radius, but never draws us into a long chase.
const ranged = /^(skeleton|stray|bogged|pillager|witch|breeze|drowned|blaze)$/;

export function safeBed(bot: Bot, bed: Vec3, menu?: Bot["currentWindow"]) {
  return bot.health >= 16 && (!bot.currentWindow || bot.currentWindow === menu) && !eating(bot) &&
    !Object.values(bot.entities).some((e) => {
      if (!e.isValid || e.type === "player" || !isHostile(e.name)) return false;
      // Vanilla sleep safety only considers monsters within eight blocks of
      // the sleeper. The old 20-block ranged margin kept a full-health player
      // awake in a closed house whenever a skeleton roamed the yard.
      const range = 8;
      return e.position.distanceTo(bed) < range ||
        e.position.distanceTo(bot.entity.position) < range;
    });
}
function alertRange(name: string, attacker: boolean) {
  if (attacker) return 16;
  // Witches are slow and only dangerous at close range; reacting to one
  // visible through distant cave tunnels would make mining impossible.
  if (name === "witch") return 6;
  if (name === "creeper") return 11;
  // A visible archer beyond 14.5 blocks that has not attacked is not an
  // emergency. Keeping the old 16-block non-attacker alarm made a skeleton
  // standing outside a fenced base hold the player in shelter indefinitely.
  if (ranged.test(name)) return attacker ? 16 : 14.5;
  return 8;
}
export type ThreatInfo = {
  action: string;
  names: string[];
  nearest?: { name: string; distance: number; attacker: boolean };
  health: number;
  food: number;
};
export function response(
  health: number,
  food: number,
  targets: { name: string; distance: number; attacker: boolean }[],
  armed: boolean,
  armor = 0,
) {
  const threats = targets
    .filter(
      (t) =>
        t.distance < alertRange(t.name, t.attacker) &&
        (t.attacker || isHostile(t.name)),
    )
    .sort((a, b) => a.distance - b.distance);
  if (!threats.length) return "work";
  const t = threats[0];
  // Players are never hunted pre-emptively. A confirmed close attacker can
  // be met with one retaliatory strike; longer threats are avoided locally.
  if (threats.some(t=>t.name==="creeper" || t.name==="tnt")) return "escape";
  if (t.name === "player") {
    if (!t.attacker) return "work";
    if (health >= 12 && food >= 8 && threats.length === 1 && t.distance < 3)
      return "defend";
    return "escape";
  }
  const explosiveOrBoss = /^(creeper|tnt|witch|warden|ravager|cave_spider|wither|elder_guardian|evoker|illusioner|vex|shulker)$/.test(
    t.name,
  );
  if (explosiveOrBoss || threats.length > 1 || health <= 10 || (health < 16 && armor < 6) || food < 7)
    return "escape";
  const shooter = ranged.test(t.name);
  const canFight =
    armed &&
    fightable.test(t.name) &&
    health >= 12 &&
    food >= 8 &&
    threats.length === 1;
  if (!canFight)
    return t.distance < 4.5
      ? shooter || t.attacker || isHostile(t.name)
        ? "escape"
        : "wait"
      : shooter || t.attacker
        ? "escape"
        : isHostile(t.name)
          ? "escape"
          : "work";
  if (t.name === "spider" && !t.attacker && t.distance >= 3)
    return t.distance <= 5 ? "defend" : "work";
  // A starter sword without armor loses a ranged exchange. Break line of
  // sight when a shooter is visible, including a confirmed attacker.
  if (shooter && (armor < 6 || health < 16)) return "escape";
  if (shooter && !t.attacker && t.distance >= 6) return "escape";
  if (t.distance < 3) return "defend";
  // Only engage nearby threats or confirmed attackers; never chase distant
  // mobs through dark caves just because armor is worn.
  if (t.distance > 5 && t.attacker) return "escape";
  if (t.attacker || (armor >= 6 && t.distance <= 5)) return "engage";
  return t.distance < 4.5 ? "defend" : "work";
}
// The idle and campaign guards overlap, and campaign modules are reloaded.
// Keep the cooldown and each damage receipt on the shared client.
const combatKey: unique symbol = Symbol.for("craftmind.combat");
type Combat = {
  attackers: Map<Entity, number>;
  answered: WeakSet<Entity>;
  nextStrike: number;
  calm: Map<Entity, number>;
};
export function guard(
  b: Bot,
  active: () => boolean,
  retreat = () => b.chat("/spawn"),
  allowed: (p: Vec3) => boolean = () => true,
  onThreat: (info: ThreatInfo) => void = () => {},
  canEat = () => true,
  options: {
    /** Last-resort shelter attempt for an escape decision (for example,
     * returning to a closed house at night). Return true once sheltered. */
    shelter?: (target: Entity) => Promise<boolean> | boolean;
    /** Optional shared control supervisor; resolve owns a preempting attack
     * lease while defending and releases it on every exit. */
    supervisor?: ControlSupervisor;
    /** Optional abort signal for urgent reflex control actions. */
    signal?: AbortSignal;
    /** Optional reflex controller; per-bot state is shared in a WeakMap. */
    reflex?: ReflexController;
    /** Disable placing a fall-clutch block during controlled item work. */
    allowBlockClutch?: () => boolean;
  } = {},
) {
  const client = b as Bot & { [combatKey]?: Combat };
  const combat: Combat = (client[combatKey] ??= {
    attackers: new Map<Entity, number>(),
    answered: new WeakSet<Entity>(),
    nextStrike: 0,
    calm: new Map<Entity, number>(),
  });
  combat.calm ??= new Map<Entity, number>();
  const { attackers, calm } = combat;
  function calmed(e: Entity, distance: number, attacker: boolean) {
    const until = calm.get(e) ?? 0;
    if (until > Date.now()) return !attacker && distance > 4.5;
    if (until) calm.delete(e);
    return false;
  }
  let cancelMeal: (() => void) | undefined,
    interrupted = false,
    escaped = false,
    lastCheck = 0,
    reported: string | undefined,
    nextMeal = 0;
  const reflexController = options.reflex ?? createReflexController();
  let reflexOwner = false;
  let reflexReported: string | undefined;
  const hurt = (victim: Entity, source: Entity) => {
    if (
      victim === b.entity &&
      source &&
      source !== victim &&
      (source.type === "player" || isHostile(source.name))
    ) {
      combat.answered.delete(source);
      attackers.set(source, Date.now() + 4500);
    }
  };
  function weapon() {
    const weapons = b.inventory
      .items()
      .filter((item) => /^(?:netherite|diamond|iron|stone|golden|wooden|copper)_(?:sword|axe|pickaxe)$/.test(item.name) || item.name === "mace");
    return (
      weapons.sort(
        (a, c) =>
          Number(durable(c)) - Number(durable(a)) ||
          weaponScore(c.name) - weaponScore(a.name),
      )[0]
    );
  }
  function visibleFrom(feet: Vec3, e: Entity) {
    const eye = feet.offset(0, 1.62, 0);
    const ray = e.position.offset(0, e.height * 0.6, 0).minus(eye);
    // Water, plants and other empty collision shapes do not stop a trident.
    return !b.world.raycast(eye, ray.normalize(), ray.norm(), (block, iter?: {
      intersect: (shapes: typeof block.shapes, offset: Vec3) => unknown;
    }) => block.name !== "water" && block.name !== "bubble_column" &&
      !!block.shapes.length && (!iter || !!iter.intersect(block.shapes, block.position)));
  }
  function assess() {
    const feet = b.entity.position;
    if (emergency()) return { action: "escape" as const, targets: [] };
    const now = Date.now();
    for (const [e, expiry] of attackers)
      if (!e.isValid || now >= expiry) attackers.delete(e);
    const underground = !!b.game && feet.y < 50;
    const targets = Object.values(b.entities)
      .filter(
        (e) =>
          e.isValid &&
          e !== b.entity &&
          (attackers.has(e) ||
            (e.type !== "player" && isHostile(e.name))) &&
          feet.distanceTo(e.position) <
            alertRange(e.name ?? "", attackers.has(e)) &&
          !calmed(e, feet.distanceTo(e.position), attackers.has(e)) &&
          !(
            e.name === "drowned" &&
            !attackers.has(e) &&
            feet.distanceTo(e.position) > 4
          ) &&
          (attackers.has(e) ||
            Math.abs(e.position.y - feet.y) <=
              (ranged.test(e.name ?? "") ? 6 : 4)) &&
          !(
            underground &&
            !attackers.has(e) &&
            ranged.test(e.name ?? "") &&
            feet.distanceTo(e.position) >= 8
          ) &&
          visibleFrom(feet, e),
      )
      .map((e) => ({
        e,
        name: e.type === "player" ? "player" : (e.name ?? ""),
        distance: e.position.distanceTo(feet),
        attacker: attackers.has(e),
      }))
      .sort((a, b) => a.distance - b.distance);
    // Route away from a blast even when a melee mob is closer.
    const explosive = targets.findIndex(t=>t.name==="creeper" || t.name==="tnt");
    if (explosive>0) targets.unshift(...targets.splice(explosive,1));
    if (!targets.length) {
      // Without a visible threat let the campaign forage when food is exhausted.
      const meal =
        b.health < 16 &&
        b.food < 20 &&
        !b.currentWindow &&
        canEat() &&
        !eating(b) &&
        Date.now() >= nextMeal &&
        selectFood(b);
      return meal
        ? { action: "eat" as const, meal, targets }
        : { action: "work" as const, targets };
    }
    return {
      action: combat.answered.has(targets[0].e)
        ? ("escape" as const)
        : response(b.health, b.food, targets, !!weapon(), equippedArmorPoints(b)),
      target: targets[0]?.e,
      targets,
    };
  }
  const acuteFeetHazards = new Set(["lava", "fire", "soul_fire"]);
  const acuteBelowHazards = new Set([
    "lava",
    "magma_block",
    "campfire",
    "soul_campfire",
  ]);
  function emergency() {
    // Low HP alone is never permission to teleport out of combat.
    const feet = b.entity.position,
      eye = feet.offset(0, 1.62, 0);
    const atFeet = b.blockAt(feet)?.name;
    const below = b.blockAt(feet.offset(0, -0.1, 0))?.name;
    return (
      (b.blockAt(eye)?.name === "water" && b.oxygenLevel <= 3) ||
      (isHazardousBlock(atFeet) && acuteFeetHazards.has(atFeet ?? "")) ||
      (isHazardousBlock(below) && acuteBelowHazards.has(below ?? ""))
    );
  }
  function escape() {
    if (escaped || !active()) return;
    escaped = true;
    interrupted = true;
    reflexController.clear(b);
    reflexOwner = false;
    reflexReported = undefined;
    stop(b);
    retreat();
    console.log("RETREAT", b.health);
  }
  function reflexAllowed() {
    return active() && !options.signal?.aborted;
  }
  function enterReflex() {
    cancelMeal?.();
    interruptMeal(b);
    if (b.isSleeping && typeof b.wake === "function")
      void b.wake().catch(() => {});
    if (!interrupted) {
      interrupted = true;
      reflexOwner = true;
    }
    stop(b);
  }
  function reportReflex(action: ReflexResult) {
    const name = action.sourceName ?? action.hazard ?? action.kind;
    onThreat({
      action: action.action,
      names: [name],
      nearest:
        action.kind === "projectile"
          ? { name, distance: action.distance ?? 0, attacker: true }
          : undefined,
      health: b.health,
      food: b.food,
    });
  }
  function reflexNow(): ReflexResult | undefined {
    const triggered = reflexController.check(b, {
      active: reflexAllowed,
      signal: options.signal,
      beforeApply: enterReflex,
      ...(options.allowBlockClutch
        ? { allowBlockClutch: options.allowBlockClutch() }
        : {}),
    });
    if (triggered) {
      if (triggered.id !== reflexReported) {
        reflexReported = triggered.id;
        reportReflex(triggered);
      }
      return triggered;
    }
    const current = reflexController.current(b);
    if (!current) reflexReported = undefined;
    return current;
  }
  function resetReflexGuard() {
    reflexController.clear(b);
    reflexOwner = false;
    reflexReported = undefined;
  }
  async function route(
    goal: InstanceType<typeof goals.GoalNear>,
    approach: boolean,
    timeout: number,
  ) {
    const budget = Math.max(1, Math.floor(timeout));
    const finder = b.pathfinder;
    let result: Awaited<ReturnType<typeof finder.getPathTo>> | undefined;
    if (typeof finder.getPathFromTo === "function") {
      const deadline = performance.now() + budget;
      for (const { result: slice } of finder.getPathFromTo(
        finder.movements,
        b.entity.position,
        goal,
        { timeout: budget, tickTimeout: Math.min(30, budget) },
      )) {
        result = slice;
        if ((slice.status as string) !== "partial") break;
        if (!active() || escaped || performance.now() >= deadline) break;
        await delay(1);
        if (!active() || escaped) return;
      }
    } else {
      result = finder.getPathTo(finder.movements, goal, budget);
    }
    if (result?.status !== "success" || !result.path.length) return;
    if (!safePath(result.path, approach)) return;
    const last = result.path.at(-1)!;
    return new Vec3(last.x, last.y, last.z);
  }
  function safePath(path: readonly pf.Move[], approach: boolean) {
    const hazards = Object.values(b.entities).filter(
      (e) =>
        e.isValid &&
        e !== b.entity &&
        b.entity.position.distanceTo(e.position) <= 20 &&
        (e.type === "player" ? attackers.has(e) : isHostile(e.name)),
    );
    for (const step of path) {
      const p = new Vec3(step.x, step.y, step.z);
      if (!allowed(p) || step.toBreak.length || step.toPlace.length)
        return false;
      if (
        !approach &&
        hazards.some(
          (e) =>
            p.distanceTo(e.position) <
            Math.min(
              e.name === "creeper" || e.name === "tnt" ? 10 : 4,
              b.entity.position.distanceTo(e.position),
            ) - 0.25,
        )
      )
        return false;
      for (const h of [-1, 0, 1]) {
        const block = b.blockAt(p.offset(0, h, 0));
        if (!block || hazardousBlock(block.name)) return false;
      }
    }
    return true;
  }
  async function move(target: Entity, approach: boolean) {
    if (!b.pathfinder || !active() || escaped || !target.isValid) return false;
    const origin = b.entity.position.clone();
    const delta = origin.minus(target.position);
    const len = Math.hypot(delta.x, delta.z);
    const dx = len ? delta.x / len : 1,
      dz = len ? delta.z / len : 0;
    const candidates = approach
      ? [target.position]
      : [
          [dx, dz],
          [-dz, dx],
          [dz, -dx],
          [(dx-dz)*0.71,(dz+dx)*0.71],
          [(dx+dz)*0.71,(dz-dx)*0.71],
        ].flatMap(([x, z]) =>
          (target.name === "creeper" ? [8, 5, 3, 2] : [5, 3, 2]).map((d) =>
            origin.offset(x * d, 0, z * d),
          ),
        );
    const seekCover =
      !approach && (ranged.test(target.name ?? "") || target.type === "player");
    let goal: InstanceType<typeof goals.GoalNear> | undefined;
    const searchStart = performance.now();
    const budget = approach ? APPROACH_PATH_BUDGET_MS : ESCAPE_PATH_BUDGET_MS;
    const perCandidate = approach ? 80 : 180;
    for (const dest of candidates) {
      if (!active() || escaped) break;
      const remaining = budget - (performance.now() - searchStart);
      if (remaining <= 1) break;
      if (!allowed(dest)) continue;
      const candidate = new goals.GoalNear(dest.x, dest.y, dest.z, 1);
      const landing = await route(
        candidate,
        approach,
        Math.min(perCandidate, remaining),
      );
      if (!landing) continue;
      const gain = target.position.distanceTo(landing) - delta.norm();
      // A sidestep behind cover can be safer than running straight back.
      if (seekCover && gain >= 0 && !visibleFrom(landing, target)) {
        goal = candidate;
        break;
      }
      if (!approach && gain <= 0.5) continue;
      if (target.name==="creeper" && gain<1 && landing.distanceTo(target.position)<8) continue;
      goal ??= candidate;
      if (!seekCover) break;
    }
    if (!goal) return false;
    try {
      await walkGoal(
        b,
        goal,
        () => {
          if (
            !active() ||
            escaped ||
            !target.isValid ||
            reflexController.current(b)
          ) throw Error("stopped");
          const distance = target.position.distanceTo(b.entity.position);
          const state = assess();
          if (approach) {
            if (distance <= 2.8 || state.action !== "engage")
              throw Error("stopped");
            return;
          }
          if (target.name !== "creeper") {
            if (
              state.target !== target ||
              state.action === "work" ||
              (state.action === "defend" && !b.currentWindow)
            )
              throw Error("stopped");
            return;
          }
          // Creepers follow continuously at just under their alert radius.
          // Keep sprinting until well outside it or behind cover instead of
          // stopping at the first frame where the alarm drops.
          const safeDistance = 18;
          if (
            distance >= safeDistance ||
            (!visibleFrom(b.entity.position, target) && distance >= 6) ||
            (state.action === "defend" && !b.currentWindow) ||
            (state.target &&
              state.target !== target &&
              state.action !== "escape")
          )
            throw Error("stopped");
        },
        {
          urgent: true,
          sprint: !approach && b.food>=15,
          acceptPath: (path) => safePath(path, approach),
          timeoutMs: approach ? 1000 : 2200,
          stop: () =>
            !active() ||
            escaped ||
            !target.isValid ||
            !!reflexController.current(b),
        },
      );
    } catch {
      stop(b);
    }
    return origin.distanceTo(b.entity.position) > 0.1;
  }
  function inspect() {
    if (emergency()) {
      resetReflexGuard();
      return assess();
    }
    const reflex = reflexNow();
    if (reflex) {
      return {
        action: reflex.action,
        target: undefined,
        targets: [] as {
          e: Entity;
          name: string;
          distance: number;
          attacker: boolean;
        }[],
        meal: undefined,
        reflex,
      };
    }
    const state = assess();
    if (
      state.target &&
      state.action !== "work" &&
      (!reported || (state.action === "escape" && reported !== "escape"))
    ) {
      reported = state.action;
      const t = state.targets[0];
      onThreat({
        action: state.action,
        names: state.targets.map((x) => x.name),
        nearest: t
          ? { name: t.name, distance: t.distance, attacker: t.attacker }
          : undefined,
        health: b.health,
        food: b.food,
      });
    }
    if (!state.target) reported = undefined;
    return state;
  }
  function tick() {
    if (!active() || escaped) {
      cancelMeal?.();
      reflexController.clear(b);
      reflexOwner = false;
      return;
    }
    if (emergency()) {
      interruptMeal(b);
      escape();
      return;
    }
    const reflex = reflexNow();
    if (reflex) {
      // Urgent local reflex owns movement/blocking until the hazard clears.
      return;
    }
    if (reflexOwner && !resolving) {
      interrupted = false;
      reflexOwner = false;
    }
    if (Date.now() - lastCheck < 150) return;
    lastCheck = Date.now();
    const state = inspect();
    if (state.target || emergency()) interruptMeal(b);
    if (state.target && b.isSleeping && !interrupted)void b.wake().catch(()=>{});
    if (emergency()) escape();
    else if (state.action !== "work") {
      if (!interrupted) {
        interrupted = true;
        stop(b);
      }
      // Long blocking actions (smelting, sleeping, crafting) may not yield
      // to the campaign loop for several seconds. Resolve the threat now in
      // the background; the main action later stops on its next check.
      if (!resolving) void startResolve().catch((error) => {
        // A window can close or a meal can be interrupted between ticks.
        // Never leak a rejected promise from an event callback.
        console.log("GUARD_RETRY", String(error).slice(0, 120));
      });
    } else if (!resolving) {
      // A reflex may have interrupted a resolve loop that then yielded.
      interrupted = false;
      reflexOwner = false;
    }
  }
  let closed = false;
  let nextArmor = 0;
  b.on("entityHurt", hurt);
  b.on("physicsTick", tick);
  async function runResolve() {
    const lease = options.supervisor?.acquire({
      owner: "guard",
      category: "attack",
      preempt: true,
      label: "defense resolve",
    });
    try {
      await withHeldControlLease(b, lease, resolveBody);
    } finally {
      lease?.release();
    }
  }
  async function resolveBody() {
  if (b.currentWindow && assess().target) b.closeWindow(b.currentWindow);
  const end = Date.now() + 10000;
  let escapeMisses = 0;
  let escapeTarget: Entity | undefined;
  let nextShelter = 0;
  while (active() && !escaped && !closed && Date.now() < end) {
    if (emergency()) {
      interruptMeal(b);
      escape();
      return;
    }
    if (reflexNow()) {
      cancelMeal?.();
      return;
    }
    const state = inspect();
    const { action, target, meal } = state;
    if (target !== escapeTarget) {
      escapeTarget = target;
      escapeMisses = 0;
    }
    if (action === "work") {
      interrupted = false;
      return;
    }
    if (emergency()) {
      escape();
      return;
    }
    if (meal) {
      nextMeal = Date.now() + 3000;
      cancelMeal = () => interruptMeal(b);
      try {
        await eatOnce(b, meal, () =>
          active() &&
          !escaped &&
          canEat() &&
          !reflexController.current(b) &&
          assess().action === "work");
      } finally {
        cancelMeal = undefined;
      }
      continue;
    }
    const explosiveFlee =
      action === "escape" && /^(creeper|tnt)$/.test(target?.name ?? "");
    if (
      target &&
      !explosiveFlee &&
      Date.now() >= nextArmor &&
      !b.currentWindow &&
      !eating(b)
    ) {
      nextArmor = Date.now() + 1000;
      try {
        const worn = await equipBestArmor(
          b,
          () =>
            active() &&
            !escaped &&
            !closed &&
            !b.currentWindow &&
            !eating(b) &&
            !reflexController.current(b),
        );
        if (worn.length) continue;
      } catch (error) {
        console.log("ARMOR_SKIP", String(error).slice(0, 120));
      }
    }
    const item = weapon();
    if (!target) {
      interrupted = false;
      return;
    }
    if (
      action === "escape" ||
      (!item && target.type !== "player") ||
      b.currentWindow
    ) {
      if (
        action === "escape" &&
        options.shelter &&
        Date.now() >= nextShelter
      ) {
        nextShelter = Date.now() + 2000;
        try {
          if (await options.shelter(target)) {
            // Once the closed shelter is confirmed, a distant mob outside
            // cannot be escaped further; stop the per-action alarm loop.
            if (target.position.distanceTo(b.entity.position) > 4.5)
              calm.set(target, Date.now() + 10000);
            escapeMisses = 0;
            continue;
          }
        } catch (error) {
          console.log("SHELTER_SKIP", String(error).slice(0, 120));
        }
      }
      // A failed retreat never grants permission to attack. If a distant
      // non-attacking mob sits where no escape path exists (for example a
      // creeper on the roof or a drowned below the base), calm the alarm for
      // a few seconds instead of freezing every activity forever.
      if (!(await move(target, false))) {
        escapeMisses++;
        const distance = target.position.distanceTo(b.entity.position);
        const explosive = /^(?:creeper|tnt)$/.test(target.name ?? "");
        if (
          escapeMisses >= 3 &&
          !explosive &&
          !attackers.has(target) &&
          distance > 4.5
        ) {
          calm.set(target, Date.now() + 30000);
          console.log("GUARD_CALM", target.name ?? "mob", Math.round(distance * 10) / 10);
          escapeMisses = 0;
        } else await delay(250);
      } else escapeMisses = 0;
      continue;
    }
    if (action === "wait") {
      if (
        target.position.distanceTo(b.entity.position) < 3 ||
        end - Date.now() < 8800
      )
        await move(target, false);
      await delay(150);
      continue;
    }
    if (item && (!b.heldItem || b.heldItem.slot !== item.slot))
      await b.equip(item, "hand");
    if (!active() || escaped || !target.isValid) continue;
    await b.lookAt(target.position.offset(0, target.height * 0.6, 0), true);
    if (
      action === "engage" &&
      target.position.distanceTo(b.entity.position) > 2.8
    ) {
      const state = assess();
      if (
        state.action === "engage" &&
        state.target === target &&
        !(await move(target, true))
      )
        await delay(200);
      continue;
    }
    // Observe the fight between swings. Never sleep through a new creeper
    // or a sudden loss of health while waiting for the axe to recharge.
    if (Date.now() < combat.nextStrike) {
      await delay(100);
      continue;
    }
    const check = assess();
    if (
      active() &&
      !escaped &&
      !b.currentWindow &&
      target.isValid &&
      check.action === "defend" &&
      check.target === target &&
      b.entityAtCursor(3) === target
    ) {
      if (target.type === "player") combat.answered.add(target);
      combat.nextStrike = Date.now() + weaponStats(item?.name ?? "").cooldown;
      b.attack(target);
      console.log(
        "DEFEND",
        target.type === "player" ? "attacker" : target.name,
      );
    }
    await delay(100);
  }
  // Yield to the controller without suppressing a live threat.
  if (active() && !escaped) interrupted = inspect().action !== "work";
  }
  let resolving: Promise<void> | undefined;
  function startResolve() {
    if (closed) return Promise.resolve();
    if (resolving) return resolving;
    // Let an urgent reflex own the bot without taking the attack lease or
    // starting a competing pathfinder/combat loop.
    if (!emergency() && reflexNow()) return Promise.resolve();
    resolving = runResolve().finally(() => {
      resolving = undefined;
    });
    return resolving;
  }
  return {
    reset() {
      cancelMeal?.();
      reflexController.reset(b);
      reflexOwner = false;
      reflexReported = undefined;
      escaped = interrupted = false;
      nextArmor = 0;
      reported = undefined;
      attackers.clear();
      calm.clear();
      combat.answered = new WeakSet();
    },
    ok: () => !interrupted,
    escaped: () => escaped,
    tick,
    resolve() {
      return startResolve();
    },
    reflex: () => reflexController.current(b),
    close() {
      // The owner task is over. A resolve loop still in flight must stop
      // driving movement and combat controls for the next task.
      closed = true;
      cancelMeal?.();
      resetReflexGuard();
      b.off("entityHurt", hurt);
      b.off("physicsTick", tick);
    },
  };
}
