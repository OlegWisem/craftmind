import { choosePick, edible, selectFood } from "./expedition.ts";
import { durable } from "./survival-policy.ts";
import { eatOnce } from "./meal.ts";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import {
  type Zone,
  type Point,
  air,
  inside,
  pos,
  xyz,
  sites,
  diff,
  materials,
  buildStage,
  house,
  stairs,
  ground,
} from "./world.ts";
import type { Job } from "./store.ts";
import { hostile } from "./survival-policy.ts";
import { farmSafeStep, openPassage, walkGoal } from "./walk.ts";
const { goals, Movements } = pf;
/** Stand where the block is actually visible from the player's eye.
 * mineflayer-pathfinder's GoalLookAtBlock measures vertical reach from the
 * block's y + 1.6 instead of the eye, rejecting tall trees and also stopping
 * too early when its reach is raised. */
class GoalReachBlock extends goals.Goal {
  pos: Vec3;
  world: Bot["world"];
  reach: number;
  constructor(pos: Vec3, world: Bot["world"], reach = 4.8) {
    super();
    this.pos = pos;
    this.world = world;
    this.reach = reach;
  }
  eye(node: { x: number; y: number; z: number }) {
    return new Vec3(node.x + 0.5, node.y + 1.62, node.z + 0.5);
  }
  faces(eye: Vec3) {
    const { x, y, z } = this.pos;
    const out: Vec3[] = [];
    if (eye.x <= x) out.push(new Vec3(x, y + 0.5, z + 0.5));
    else if (eye.x >= x + 1) out.push(new Vec3(x + 1, y + 0.5, z + 0.5));
    if (eye.y <= y) out.push(new Vec3(x + 0.5, y, z + 0.5));
    else if (eye.y >= y + 1) out.push(new Vec3(x + 0.5, y + 1, z + 0.5));
    if (eye.z <= z) out.push(new Vec3(x + 0.5, y + 0.5, z));
    else if (eye.z >= z + 1) out.push(new Vec3(x + 0.5, y + 0.5, z + 1));
    return out;
  }
  heuristic(node: { x: number; y: number; z: number }) {
    const eye = this.eye(node);
    const center = this.pos.offset(0.5, 0.5, 0.5);
    return Math.max(0, eye.distanceTo(center) - this.reach);
  }
  isEnd(node: { x: number; y: number; z: number }) {
    const eye = this.eye(node);
    const center = this.pos.offset(0.5, 0.5, 0.5);
    // Mineflayer 26.1 canDigBlock uses a 5.1-block centre check. Keep a
    // margin and test the face rays that the server/client actually use.
    if (eye.distanceTo(center) > 4.9) return false;
    for (const target of this.faces(eye)) {
      const distance = eye.distanceTo(target);
      if (distance > 5.0) continue;
      const hit = this.world.raycast(
        eye,
        target.minus(eye).normalize(),
        distance + 0.1,
      ) as { position?: Vec3 } | null;
      if (hit?.position?.equals(this.pos)) return true;
    }
    return false;
  }
}
const up = new Vec3(0, 1, 0);
const directions = [
  up,
  up.scaled(-1),
  new Vec3(1, 0, 0),
  new Vec3(-1, 0, 0),
  new Vec3(0, 0, 1),
  new Vec3(0, 0, -1),
];
export const food = edible;
const ores: Record<string, string[]> = {
  cobblestone: ["stone", "cobblestone"],
  diorite: ["diorite"],
  raw_iron: ["iron_ore", "deepslate_iron_ore"],
  raw_copper: ["copper_ore", "deepslate_copper_ore"],
  raw_gold: ["gold_ore", "deepslate_gold_ore"],
  diamond: ["diamond_ore", "deepslate_diamond_ore"],
  redstone: ["redstone_ore", "deepslate_redstone_ore"],
  lapis_lazuli: ["lapis_ore", "deepslate_lapis_ore"],
  emerald: ["emerald_ore", "deepslate_emerald_ore"],
  coal: ["coal_ore", "deepslate_coal_ore"],
};
const smelting: Record<string, string> = {
  iron_ingot: "raw_iron",
  gold_ingot: "raw_gold",
  copper_ingot: "raw_copper",
  glass: "sand",
  stone: "cobblestone",
  cooked_beef: "beef",
  cooked_chicken: "chicken",
  cooked_porkchop: "porkchop",
  cooked_mutton: "mutton",
  cooked_rabbit: "rabbit",
  cooked_cod: "cod",
  cooked_salmon: "salmon",
};
export function requiredPickaxe(item: string) {
  if (["raw_gold", "diamond", "redstone", "emerald"].includes(item))
    return "iron_pickaxe";
  if (["raw_iron", "raw_copper", "lapis_lazuli"].includes(item))
    return "stone_pickaxe";
  return "wooden_pickaxe";
}
export function canMine(item: string, tool: string) {
  const tiers = [
    "wooden_pickaxe",
    "stone_pickaxe",
    "iron_pickaxe",
    "diamond_pickaxe",
    "netherite_pickaxe",
  ];
  return tiers.indexOf(tool) >= tiers.indexOf(requiredPickaxe(item));
}
export function inventory(b: Bot) {
  const result: Record<string, number> = {};
  for (const it of b.inventory.items())
    result[it.name] = (result[it.name] ?? 0) + it.count;
  return result;
}
export function stop(b: Bot) {
  b.pathfinder?.setGoal(null);
  if (b.targetDigBlock) b.stopDigging();
  b.clearControlStates();
}
export class Skills {
  b: Bot;
  z: Zone;
  guard: () => boolean;
  radius = 22;
  timberCabin = false;
  wood = "oak";
  skipped = new Map<string, number>();
  constructor(b: Bot, z: Zone, guard: () => boolean) {
    this.b = b;
    this.z = z;
    this.guard = guard;
    // Use the plugin registered on this client, including its protocol data.
    const MovementClass = b.pathfinder.movements
      .constructor as typeof Movements;
    const m = new MovementClass(b);
    m.canDig = false;
    m.allow1by1towers = false;
    m.allowParkour = false;
    m.canOpenDoors = false;
    m.scafoldingBlocks = [];
    m.exclusionAreasStep = [
      (block) => (block.position && inside(z.travel, block.position) ? 0 : 100),
    ];
    m.exclusionAreasBreak = [() => 100];
    m.exclusionAreasPlace = [() => 100];
    m.maxDropDown = 3; // Includes the ground block. Allow a two-block descent.
    m.infiniteLiquidDropdownDistance = false;
    // Open doors and trapdoors have a thin collision plate, but the
    // pathfinder classifies their entire cell as a solid obstacle.
    // Set this on the actual movement instance so zone filtering and all
    // derived walk searches use the same classification.
    const getBlock = m.getBlock.bind(m);
    m.getBlock = (p, dx, dy, dz) => {
      const block = getBlock(p, dx, dy, dz);
      if (p && openPassage(block)) {
        block.safe = true;
        block.physical = false;
        block.height = p.y + dy;
      }
      return block;
    };
    const neighbors = m.getNeighbors.bind(m);
    m.getNeighbors = (node) =>
      neighbors(node).filter(
        (n) =>
          inside(z.travel, new Vec3(n.x, n.y, n.z)) &&
          farmSafeStep(b, node, n),
      );
    b.pathfinder.setMovements(m);
  }
  check() {
    if (
      !this.guard() ||
      !inside(this.z.travel, this.b.entity.position) ||
      this.b.game.dimension !== this.z.dimension
    )
      throw Error("outside zone or stopped");
  }
  read = (v: Vec3) => this.b.blockAt(v, false)?.name;
  count = (s: string) => inventory(this.b)[s] ?? 0;
  candidates = (w: number, l: number) =>
    sites(this.z, this.b.entity.position, w, l, this.read);
  async go(goal: pf.goals.Goal, timeoutMs = 30000, searchMs = 900) {
    this.check();
    await walkGoal(this.b, goal, () => this.check(), {
      timeoutMs,
      searchMs,
      log: (...args) => console.log("WALK", ...args),
    });
    this.check();
  }
  async home() {
    await this.go(new goals.GoalNear(...this.z.home, 1));
    if (this.b.entity.position.distanceTo(pos(this.z.home)) > 2.25)
      throw Error("home unreachable");
  }
  threat() {
    const b = this.b;
    return (
      this.read(b.entity.position) === "lava" ||
      !!b.nearestEntity(
        (e) =>
          hostile.test(e.name ?? "") &&
          e.position.distanceTo(b.entity.position) < 7,
      )
    );
  }
  async eat() {
    const f = selectFood(this.b);
    if (f) {
      const foodBefore = this.b.food;
      const before = this.count(f.name);
      if (!await eatOnce(this.b, f, () => { this.check(); return true; })) return false;
      await delay(350);
      return this.b.food > foodBefore || this.count(f.name) < before;
    }
    return false;
  }
  async reachable(goal: pf.goals.Goal, dry = false, timeoutMs = 900) {
    const pathfinder = this.b.pathfinder;
    const search = pathfinder.getPathFromTo(
      pathfinder.movements,
      this.b.entity.position,
      goal,
      { timeout: timeoutMs, tickTimeout: 30, optimizePath: false },
    );
    for (const { result } of search) {
      if (
        result.status === "success" &&
        (!dry ||
          result.path.every((node) => {
            const p = new Vec3(node.x, node.y, node.z).floored();
            return [p, p.plus(up), p.minus(up)].every((v) => {
              const name = this.read(v);
              return (
                name &&
                ![
                  "water",
                  "lava",
                  "fire",
                  "magma_block",
                  "powder_snow",
                  "campfire",
                ].includes(name)
              );
            });
          }))
      )
        return true;
      // The first result can be partial. Yield so health and night events run.
      await delay(1);
      this.check();
    }
    return false;
  }
  async collect(item: string, exposedOnly = false) {
    if (item === "white_wool") { await this.gatherWool(); return; }
    const b = this.b,
      here = b.entity.position;
    if (
      b.inventory.emptySlotCount() === 0 &&
      !b.inventory.items().some((i) => i.name === item && i.count < i.stackSize)
    )
      throw Error("inventory full");
    const needsPick = !!ores[item];
    if (needsPick && !b.inventory.items().some((i) => canMine(item, i.name)))
      return this.craft(requiredPickaxe(item));
    if (
      !needsPick &&
      ![
        "oak_log",
        "spruce_log",
        "birch_log",
        "jungle_log",
        "acacia_log",
        "dark_oak_log",
        "sand",
        "dirt",
      ].includes(item)
    )
      throw Error("not a raw material");
    if (item === "cobblestone" && (await this.preferredQuarry?.())) return;
    const names = ores[item] ?? [item];
    const safe = (p: Vec3) => {
      if (
        !inside(this.z.mine, p) ||
        this.canHarvestAt?.(p) === false ||
        (this.skipped.get(p.toString()) ?? 0) > Date.now()
      )
        return false;
      if (
        exposedOnly &&
        (directions.some((d) => !this.read(p.plus(d))) ||
          !directions.some((d) => d.y >= 0 && air(this.read(p.plus(d)))) ||
          b.blockAt(p.minus(up))?.boundingBox !== "block")
      )
        return false;
      const feet = b.entity.position.floored();
      if (p.x === feet.x && p.z === feet.z && p.y < feet.y) return false;
      if (
        ["sand", "gravel", "water", "lava"].includes(
          this.read(p.plus(up)) ?? "",
        )
      )
        return false;
      return (
        directions.some((d) => air(this.read(p.plus(d)))) &&
        !directions.some((d) =>
          ["lava", "water"].includes(this.read(p.plus(d)) ?? ""),
        )
      );
    };
    const candidates = b.findBlocks({
      matching: names.map((n) => b.registry.blocksByName[n].id),
      maxDistance: this.radius,
      count: 64,
      useExtraInfo: (block) => safe(block.position),
    });
    candidates.sort((a, c) => a.distanceTo(here) - c.distanceTo(here));
    let p: Vec3 | undefined;
    const lookGoal = (target: Vec3) => new GoalReachBlock(target, b.world);
    for (const target of candidates.slice(0, 8)) {
      if (await this.reachable(lookGoal(target), exposedOnly)) {
        p = target;
        break;
      }
      this.skipped.set(target.toString(), Date.now() + 60000);
    }
    if (!p) {
      if (exposedOnly) throw Error("no accessible exposed " + item);
      if (
        item.endsWith("_log") &&
        this.relocateFor &&
        (await this.clearLeaves(names[0]))
      )
        return;
      if (this.relocateFor) return this.relocateFor(item);
      const center = pos([
        Math.floor((this.z.mine[0] + this.z.mine[3]) / 2),
        this.z.mine[1],
        Math.floor((this.z.mine[2] + this.z.mine[5]) / 2),
      ]);
      if (here.distanceTo(center) > 6) {
        await this.go(new goals.GoalNear(...xyz(center), 5));
        return;
      }
      throw Error("no exposed " + item);
    }
    try {
      await this.go(lookGoal(p));
      const block = b.blockAt(p);
      if (
        !block ||
        !names.includes(block.name) ||
        !safe(p) ||
        !b.canDigBlock(block)
      )
        throw Error("unreachable " + item);
      const items = b.inventory.items();
      const best = b.pathfinder.bestHarvestTool(block);
      const harvestable = items.filter(
        (i) => block.canHarvest(i.type) && durable(i),
      );
      const tool = needsPick
        ? choosePick(
            harvestable.filter((i) => canMine(item, i.name)),
            block.name,
            (i) => block.canHarvest(i.type),
          ) ??
          items.find(
            (i) => canMine(item, i.name) && block.canHarvest(i.type),
          )
        : best && durable(best) && block.canHarvest(best.type)
          ? best
          : harvestable[0] ?? best;
      if (tool) await b.equip(tool, "hand");
      this.check();
      if (needsPick && !block.canHarvest(b.heldItem?.type ?? null))
        throw Error("better tool required");
      if (this.read(p) !== block.name) throw Error("block changed");
      const before = this.count(item);
      try {
        await b.dig(block, true, "raycast");
      } catch (error) {
        // Mineflayer's raycast face finder rejects a floating log or a block
        // beside an overhang when the exact centre ray grazes a neighbour.
        // Keep the verified target and use Mineflayer's normal look-at dig
        // (as mineflayer-collectblock does), then require the same receipt.
        if (
          !/Block not in view/.test(String(error)) ||
          this.read(p) !== block.name
        )
          throw error;
        await b.lookAt(p.offset(0.5, 0.5, 0.5), true);
        await delay(120);
        this.check();
        await b.dig(block, true);
      }
      // dig resolves on the server's block update; give the item entity a
      // few ticks to appear without adding a fixed half-second to every cut.
      for (let wait = 0; wait < 6 && this.count(item) === before; wait++)
        await delay(50);
      this.check();
      if (this.count(item) === before) {
        const findDrop = (radius: number) =>
          b.nearestEntity(
            (e) =>
              e.name === "item" &&
              e.isValid &&
              e.position.distanceTo(p) < radius &&
              e.getDroppedItem()?.name === item,
          );
        // A freshly mined high block drops an item that is still falling.
        // Pathfinding to its first airborne position can return noPath even
        // though the drop lands at our feet a moment later.
        let drop = findDrop(2.5);
        if (drop) {
          let settling: NonNullable<typeof drop> = drop;
          const rests = () => {
            const floor = settling.position.floored();
            return b.blockAt(floor.minus(up))?.boundingBox === "block";
          };
          for (let settle = 0; settle < 8 && !rests(); settle++) {
            await delay(100);
            this.check();
            if (this.count(item) > before) break;
            const current = findDrop(3.5);
            if (current) settling = current;
          }
          drop = settling;
        }
        if (this.count(item) === before) {
          const dest = drop?.position ?? p;
          if (inside(this.z.travel, dest)) {
            const floor = dest.floored();
            const exact =
              air(this.read(floor)) &&
              air(this.read(floor.plus(up))) &&
              b.blockAt(floor.minus(up))?.boundingBox === "block";
            const goal = new goals.GoalNear(...xyz(dest), exact ? 0 : 1);
            // If the drop's voxel has no floor, walk to the supporting cell
            // below when it exists instead of asking A* for an airborne stand.
            const under = floor.minus(up);
            const underStand =
              air(this.read(under)) &&
              air(this.read(under.plus(up))) &&
              b.blockAt(under.minus(up))?.boundingBox === "block";
            try {
              await this.go(goal);
            } catch (error) {
              if (
                !/path (?:noPath|timeout)/.test(String(error)) ||
                exact ||
                !underStand
              )
                throw error;
              await this.go(
                new goals.GoalNear(...xyz(under), 1),
              );
            }
          }
          for (let wait = 0; wait < 6 && this.count(item) === before; wait++)
            await delay(100);
        }
      }
      if (this.count(item) === before) {
        const loose = b.nearestEntity(
          (e) =>
            e.name === "item" &&
            inside(this.z.mine, e.position) &&
            e.position.distanceTo(p) < 3 &&
            e.getDroppedItem()?.name === item,
        );
        if (loose) {
          const floor = loose.position.floored();
          if (
            air(this.read(floor)) &&
            air(this.read(floor.plus(up))) &&
            b.blockAt(floor.minus(up))?.boundingBox === "block"
          ) {
            await this.go(new goals.GoalBlock(...xyz(floor)));
            await delay(400);
          }
        }
        if (this.count(item) === before) throw Error("drop not picked up");
      }
    } catch (e) {
      this.skipped.set(p.toString(), Date.now() + 60000);
      throw e;
    }
  }
  async clearLeaves(log: string) {
    const b = this.b;
    const leaves = log.replace("_log", "_leaves");
    const id = b.registry.blocksByName[leaves]?.id;
    const logId = b.registry.blocksByName[log]?.id;
    if (!id || !logId) return false;
    const nearest = b.findBlocks({
      matching: id,
      maxDistance: 18,
      count: 8,
      useExtraInfo: (block) =>
        inside(this.z.mine, block.position) &&
        this.canHarvestAt?.(block.position) !== false &&
        block.getProperties().persistent === false &&
        (this.skipped.get(block.position.toString()) ?? 0) <= Date.now() &&
        directions.some((d) => this.read(block.position.plus(d)) === log) &&
        directions.some((d) => air(this.read(block.position.plus(d)))),
    });
    const target = nearest[0];
    if (!target) return false;
    try {
      await this.approach(target);
      this.check();
      const block = b.blockAt(target);
      if (block?.name !== leaves || block.getProperties().persistent !== false)
        return false;
      await b.dig(block, true, "raycast");
      return true;
    } catch (e) {
      this.skipped.set(target.toString(), Date.now() + 60000);
      throw e;
    }
  }
  async place(p: Vec3, name: string, expected = name) {
    const b = this.b;
    if (
      this.canChange?.(p) === false ||
      !inside(this.z.build, p) ||
      !air(this.read(p))
    )
      throw Error("occupied or forbidden");
    const faces = directions.filter((d) => {
      const v = p.plus(d),
        n = this.read(v);
      return (
        n &&
        (ground.has(n) ||
          n.endsWith("terracotta") ||
          n.endsWith("_planks") ||
          n.endsWith("_log") ||
          [
            "stone_bricks",
            "polished_diorite",
            "cobbled_deepslate",
            "blackstone",
            "deepslate_bricks",
            "deepslate_tiles",
            "polished_deepslate",
            "andesite",
          ].includes(n) ||
          n === "glass" ||
          n === "cobblestone") &&
        b.blockAt(v)?.boundingBox === "block"
      );
    });
    if (!faces.length) throw Error("no support");
    const goal = new goals.GoalPlaceBlock(p, b.world, {
      range: 4.3,
      LOS: true,
      faces,
    } as pf.GoalPlaceBlockOptions);
    const hit = () => {
      const feet = b.entity.position;
      if (
        Math.abs(feet.x - p.x - 0.5) < 0.81 &&
        Math.abs(feet.z - p.z - 0.5) < 0.81 &&
        feet.y < p.y + 1 &&
        feet.y + 1.8 > p.y
      )
        return null;
      return (
        goal as unknown as {
          getFaceAndRef: (eye: Vec3) => { ref: Vec3; face: Vec3 } | null;
        }
      ).getFaceAndRef(feet.offset(0, 1.62, 0));
    };
    // Pathfinder evaluates eyes at the centre of a voxel. A player near its
    // edge can miss the face or collide with the destination. Try alternatives.
    let ref = hit();
    const excluded = new Set<string>();
    const isEnd = goal.isEnd.bind(goal);
    goal.isEnd = (node) => !excluded.has(node.toString()) && isEnd(node);
    for (let tries = 0; !ref && tries < 5; tries++) {
      excluded.add(b.entity.position.floored().toString());
      await this.go(goal);
      await delay(180);
      this.check();
      ref = hit();
    }
    const item = b.inventory.items().find((i) => i.name === name);
    if (!ref || !item)
      throw Error(
        "missing face or " +
          name +
          " at " +
          p +
          " from " +
          b.entity.position.floored(),
      );
    const block = b.blockAt(ref.ref);
    if (!block) throw Error("unloaded");
    await b.equip(item, "hand");
    this.check();
    if (
      !air(this.read(p)) ||
      this.read(ref.ref) !== block.name ||
      !ref.ref.minus(ref.face).equals(p)
    )
      throw Error("site changed");
    await b.placeBlock(block, ref.face.scaled(-1));
    if (this.read(p) !== expected) throw Error("place failed");
  }
  workbench?: Vec3;
  relocateFor?: (item: string) => Promise<void>;
  preferredQuarry?: () => Promise<boolean>;
  canChange?: (point: Vec3) => boolean;
  canHarvestAt?: (point: Vec3) => boolean;
  async approach(p: Vec3, reach = 3.8) {
    this.check();
    const b = this.b;
    const block = b.blockAt(p);
    if (
      block &&
      b.entity.position.offset(0, 1.62, 0).distanceTo(p.offset(0.5, 0.5, 0.5)) <
        reach &&
      b.canSeeBlock(block)
    )
      return;
    // GoalLookAtBlock can spend a long time proving a route around partial
    // shells and water. Pick a plain open stand next to the target first;
    // walking there is a cheap GoalNear search and keeps the face visible.
    const stands: Vec3[] = [];
    for (const [dx, dz] of [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [1, -1], [-1, 1], [-1, -1],
    ])
      for (const dy of [0, -1, 1]) {
        const feet = p.offset(dx, dy, dz);
        if (
          !inside(this.z.build, feet) &&
          !inside(this.z.mine, feet) &&
          !inside(this.z.travel, feet)
        )
          continue;
        const at = this.read(feet),
          head = this.read(feet.offset(0, 1, 0));
        if (at == null || head == null || !air(at) || !air(head)) continue;
        const ground = b.blockAt(feet.offset(0, -1, 0));
        if (!ground || ground.boundingBox !== "block") continue;
        if (["water", "lava", "fire", "magma_block"].includes(ground.name))
          continue;
        if (feet.distanceTo(p) > Math.max(2.5, reach)) continue;
        stands.push(feet);
      }
    stands.sort(
      (a, c) => a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
    );
    for (const feet of stands.slice(0, 12)) {
      const goal = new goals.GoalNear(
        feet.x + 0.5, feet.y, feet.z + 0.5, 0.35,
      );
      try {
        if (!(await this.reachable(goal, true, 1500))) continue;
        await this.go(goal);
        const nowBlock = this.b.blockAt(p);
        if (nowBlock && this.b.canSeeBlock(nowBlock)) return;
        await b.lookAt(p.offset(0.5, 0.5, 0.5), true);
        const seen = nowBlock ?? block;
        if (seen && this.b.canSeeBlock(seen)) return;
      } catch (error) {
        if (/stopped|outside zone/.test(String(error))) throw error;
      }
    }
    await this.go(new goals.GoalLookAtBlock(p, this.b.world, { reach }));
  }
  async emptyHand() {
    const b = this.b;
    const slot = b.inventory.slots.slice(36, 45).findIndex((i) => !i);
    if (slot >= 0) b.setQuickBarSlot(slot);
    else if (b.inventory.emptySlotCount() > 0) await b.unequip("hand");
    else {
      const safe = b.inventory.slots
        .slice(36, 45)
        .findIndex(
          (i) => i?.name.endsWith("_pickaxe") || i?.name.endsWith("_sword"),
        );
      if (safe < 0) throw Error("no free hand");
      b.setQuickBarSlot(safe);
    }
    await delay(150);
  }
  async craftAtBench(
    recipe: {
      inShape?: { id: number }[][];
      ingredients?: { id: number }[];
    },
    table: Vec3,
    name: string,
  ) {
    const b = this.b;
    const bench = b.blockAt(table);
    if (bench?.name !== "crafting_table") throw Error("workbench changed");
    const faces = [
      new Vec3(1, 0, 0),
      new Vec3(-1, 0, 0),
      new Vec3(0, 0, 1),
      new Vec3(0, 0, -1),
    ];
    const solid = (p: Vec3) => {
      const n = this.read(p) ?? "";
      return n !== "" && !air(n) && n !== "water" && n !== "lava";
    };
    let w: NonNullable<typeof b.currentWindow> | undefined;
    for (const yOff of [-1, 0]) {
      const spots = faces
        .map((face) => ({
          face,
          feet: table.offset(face.x, yOff, face.z),
        }))
        .filter(
          ({ feet }) =>
            air(this.read(feet)) &&
            air(this.read(feet.offset(0, 1, 0))) &&
            solid(feet.offset(0, -1, 0)),
        )
        .sort(
          (a, c) =>
            a.feet.distanceTo(b.entity.position) -
            c.feet.distanceTo(b.entity.position),
        );
      for (const { face, feet } of spots) {
        try {
          await this.go(
            new goals.GoalNear(feet.x + 0.5, feet.y, feet.z + 0.5, 0.6),
          );
          if (
            b.entity.position.distanceTo(
              new Vec3(feet.x + 0.5, feet.y, feet.z + 0.5),
            ) > 1.6
          )
            continue;
          await this.emptyHand();
          this.check();
          await b.activateBlock(bench, face);
          for (let i = 0; i < 60 && !b.currentWindow; i++) await delay(100);
          if (
            b.currentWindow &&
            String(b.currentWindow.type).startsWith("minecraft:crafting")
          ) {
            w = b.currentWindow;
            break;
          }
        } catch {
          continue;
        }
      }
      if (w) break;
    }
    if (!w) throw Error("workbench unavailable");
    const before = this.count(name);
    let crafted = false;
    try {
      await delay(350);
      const grid = new Map<number, number[]>();
      if (recipe.inShape) {
        for (const [y, row] of recipe.inShape.entries())
          for (const [x, ing] of row.entries()) {
            if (ing.id < 0) continue;
            const slots = grid.get(ing.id) ?? [];
            slots.push(1 + x + y * 3);
            grid.set(ing.id, slots);
          }
      } else {
        for (const [i, ing] of (recipe.ingredients ?? []).entries()) {
          const slots = grid.get(ing.id) ?? [];
          slots.push(1 + i);
          grid.set(ing.id, slots);
        }
      }
      if (!grid.size) throw Error("empty recipe");
      for (const [id, slots] of grid) {
        while (slots.length) {
          const item = w.findInventoryItem(id, null, false);
          if (!item) throw Error("missing ingredient " + id);
          const source = item.slot;
          const amount = Math.min(item.count, slots.length);
          this.check();
          await b.clickWindow(source, 0, 0);
          await delay(120);
          for (const slot of slots.splice(0, amount)) {
            this.check();
            await b.clickWindow(slot, 1, 0);
            await delay(120);
          }
          if (w.selectedItem) await b.clickWindow(source, 0, 0);
          await delay(180);
        }
      }
      const until = Date.now() + 3000;
      while (w.slots[0]?.name !== name && Date.now() < until) await delay(100);
      if (w.slots[0]?.name !== name)
        throw Error(
          "unexpected result " +
            w.slots
              .slice(0, 10)
              .map((i) => i?.name)
              .join(","),
        );
      this.check();
      await b.putAway(0);
      await delay(450);
      crafted = true;
    } finally {
      if (b.currentWindow === w) b.closeWindow(w);
    }
    if (crafted) {
      await delay(300);
      if (this.count(name) <= before)
        throw Error("craft result not received " + name);
    }
  }
  choosePlanks?: (quantity: number) => string;
  furnaceSite?: Vec3;
  async smelt(
    output: string,
    input: string,
    ownedBatch = false,
  ): Promise<void> {
    const b = this.b;
    if (this.timberCabin && !this.furnaceSite)
      throw Error("no free furnace site");
    const site = this.furnaceSite ?? pos(this.z.home).offset(1, 0, 3);
    if (!inside(this.z.build, site)) throw Error("furnace outside build zone");
    if (this.read(site) !== "furnace") {
      if (!air(this.read(site))) throw Error("furnace site obstructed");
      if (!this.count("furnace")) return this.craft("furnace");
      return this.place(site, "furnace");
    }
    await this.approach(site, 3);
    this.check();
    const furnace = await b.openFurnace(b.blockAt(site)!);
    let missing = "";
    try {
      const result = furnace.outputItem();
      if (ownedBatch && result && result.name !== output)
        throw Error("furnace occupied");
      if (result) {
        if (!Object.hasOwn(smelting, result.name) && result.name !== "charcoal")
          throw Error("furnace in use");
        await furnace.takeOutput();
        return;
      }
      const active = furnace.inputItem();
      if (active && active.name !== input) {
        if (ownedBatch) throw Error("furnace occupied");
        if (!furnace.fuelItem() && !furnace.fuel)
          throw Error("furnace busy with " + active.name);
        await delay(2400);
        return;
      }
      const fuel =
        [
          "coal",
          "charcoal",
          ...["jungle", "oak", "spruce", "birch", "acacia", "dark_oak"].flatMap(
            (w) => [w + "_planks", w + "_log", w + "_door"],
          ),
        ].find(
          (name) =>
            (!ownedBatch || !name.endsWith("_door")) && this.count(name) > 0,
        ) ?? (!ownedBatch && this.count("stick") >= 2 ? "stick" : undefined);
      if (ownedBatch && !active && !this.count(input))
        throw Error("empty furnace");
      if (!active && !this.count(input)) missing = input;
      else if (!furnace.fuelItem() && !furnace.fuel && !fuel)
        missing = this.wood + "_planks";
      else {
        if (!active)
          await furnace.putInput(b.registry.itemsByName[input].id, null, 1);
        this.check();
        if (!furnace.fuelItem() && !furnace.fuel && fuel)
          await furnace.putFuel(
            b.registry.itemsByName[fuel].id,
            null,
            fuel === "stick" ? 2 : 1,
          );
        const until = Date.now() + 14000;
        while (!furnace.outputItem() && Date.now() < until) {
          await delay(400);
          this.check();
        }
        if (furnace.outputItem()?.name !== output)
          throw Error("smelting pending " + output);
        await furnace.takeOutput();
        return;
      }
    } finally {
      await furnace.close();
    }
    this.check();
    return missing === input ? this.collect(input) : this.craft(missing);
  }
  async settleCursor() {
    const b = this.b;
    if (b.currentWindow) return;
    const cursor = b.inventory.selectedItem;
    if (!cursor) return;
    const name = cursor.name;
    const count = cursor.count;
    const stack = b.inventory.slots.find(
      (i) => i && i.name === name && i.count < i.stackSize,
    );
    const slot = stack?.slot ?? b.inventory.firstEmptyInventorySlot();
    if (slot == null || slot < 0)
      throw Error("no inventory room for leftover " + name);
    await b.clickWindow(slot, 0, 0);
    await delay(300);
    const placed = b.inventory.slots[slot];
    if (
      b.inventory.selectedItem ||
      placed?.name !== name ||
      placed.count < count
    )
      throw Error("unconfirmed cursor transfer " + name);
  }
  async gatherWool() {
    this.check();
    const b = this.b;
    if (b.health < 14 || b.food < 10 || this.threat() || b.time.timeOfDay >= 12000) throw Error("Unsafe wool gathering conditions");
    const allowed = (p: Vec3) => inside(this.z.mine,p) && this.canHarvestAt?.(p)!==false;
    const sheep = b.nearestEntity(e => e.name === "sheep" && e.isValid && allowed(e.position) && e.position.distanceTo(b.entity.position)<40);
    if (!sheep) throw Error("No sheep found in the authorized gathering area");
    await this.go(new goals.GoalNear(...xyz(sheep.position),2));
    if (!sheep.isValid || !allowed(sheep.position) || sheep.position.distanceTo(b.entity.position)>3.5) throw Error("Sheep moved beyond reach");
    const shears = b.inventory.items().find(item=>item.name === "shears");
    const before = this.count("white_wool");
    if (shears) { await b.equip(shears,"hand"); await b.activateEntity(sheep); }
    else {
      for (let i=0;i<6 && sheep.isValid;i++) {
        this.check();
        if (sheep.position.distanceTo(b.entity.position)>3.5 || !allowed(sheep.position) || this.threat()) break;
        b.attack(sheep); await delay(700);
      }
    }
    const drop = b.nearestEntity(e=>e.name === "item" && e.getDroppedItem()?.name === "white_wool" && allowed(e.position) && e.position.distanceTo(sheep.position)<5);
    if (drop) await this.go(new goals.GoalNear(...xyz(drop.position),0));
    await delay(500);
    if (this.count("white_wool")<=before) throw Error("No white wool collected");
  }
  async craft(name: string): Promise<void> {
    if (name === "white_wool") { await this.gatherWool(); return; }
    if (Object.hasOwn(smelting, name)) return this.smelt(name, smelting[name]);
    const b = this.b;
    const info = b.registry.itemsByName[name];
    if (!info) throw Error("unknown recipe");
    const flexible: Record<string, number> = {
      chest: 8,
      crafting_table: 4,
      stick: 2,
      wooden_pickaxe: 3,
      wooden_hoe: 2,
    };
    const planks =
      Object.hasOwn(flexible, name) && this.choosePlanks
        ? this.choosePlanks(flexible[name])
        : this.wood + "_planks";
    const parts: Record<string, Record<string, number>> = {
      stick: { [planks]: 2 },
      crafting_table: { [planks]: 4 },
      chest: { [planks]: 8 },
      furnace: { cobblestone: 8 },
      wooden_hoe: { [planks]: 2, stick: 2 },
      stone_hoe: { cobblestone: 2, stick: 2 },
      bread: { wheat: 3 },
      [this.wood + "_door"]: { [planks]: 6 },
      white_bed: { [planks]: 3, white_wool: 3 },
      shears: { iron_ingot: 2 },
      torch: { [this.count("charcoal") ? "charcoal" : "coal"]: 1, stick: 1 },
      wooden_pickaxe: { [planks]: 3, stick: 2 },
      wooden_sword: { [planks]: 2, stick: 1 },
      wooden_shovel: { [planks]: 1, stick: 2 },
      wooden_axe: { [planks]: 3, stick: 2 },
      stone_pickaxe: { cobblestone: 3, stick: 2 },
      stone_axe: { cobblestone: 3, stick: 2 },
      stone_sword: { cobblestone: 2, stick: 1 },
      stone_shovel: { cobblestone: 1, stick: 2 },
      iron_pickaxe: { iron_ingot: 3, stick: 2 },
      iron_axe: { iron_ingot: 3, stick: 2 },
      iron_shovel: { iron_ingot: 1, stick: 2 },
      iron_hoe: { iron_ingot: 2, stick: 2 },
      iron_helmet: { iron_ingot: 5 },
      iron_chestplate: { iron_ingot: 8 },
      iron_leggings: { iron_ingot: 7 },
      iron_boots: { iron_ingot: 4 },
      bucket: { iron_ingot: 3 },
      diamond_pickaxe: { diamond: 3, stick: 2 },
      iron_sword: { iron_ingot: 2, stick: 1 },
      diamond_sword: { diamond: 2, stick: 1 },
      diamond_axe: { diamond: 3, stick: 2 },
      diamond_shovel: { diamond: 1, stick: 2 },
      diamond_hoe: { diamond: 2, stick: 2 },
      diamond_chestplate: { diamond: 8 },
      diamond_leggings: { diamond: 7 },
      diamond_boots: { diamond: 4 },
      diamond_helmet: { diamond: 5 },
      glass_pane: { glass: 6 },
    };
    const tableNeeded = [
      "chest",
      "furnace",
      "wooden_pickaxe",
      "wooden_sword",
      "wooden_shovel",
      "wooden_axe",
      "stone_pickaxe",
      "stone_axe",
      "stone_sword",
      "stone_shovel",
      "iron_pickaxe",
      "iron_axe",
      "iron_shovel",
      "iron_hoe",
      "iron_helmet",
      "iron_chestplate",
      "iron_leggings",
      "iron_boots",
      "diamond_pickaxe",
      "iron_sword",
      "diamond_sword",
      "diamond_axe",
      "diamond_shovel",
      "diamond_hoe",
      "diamond_chestplate",
      "diamond_leggings",
      "diamond_boots",
      "diamond_helmet",
      "bucket",
      "ladder",
      "glass_pane",
      "wooden_hoe",
      "stone_hoe",
      "bread",
      "white_bed",
      "shears",
      this.wood + "_door",
    ].includes(name);
    let table: Vec3 | undefined;
    if (tableNeeded && this.timberCabin && !this.workbench)
      throw Error("no free workbench site");
    if (tableNeeded && this.workbench) {
      const t = this.workbench;
      if (this.read(t) === undefined)
        await this.go(new goals.GoalNear(...xyz(t), 3));
      if (this.read(t) === "crafting_table") table = t;
      else if (!air(this.read(t))) throw Error("workbench position obstructed");
    } else if (tableNeeded) {
      table = b
        .findBlocks({
          matching: b.registry.blocksByName.crafting_table.id,
          maxDistance: 32,
          count: 30,
        })
        .find((v) => inside(this.z.build, v));
    }
    if (tableNeeded && !table) {
      if (!this.count("crafting_table")) return this.craft("crafting_table");
      const t = this.workbench ?? pos(this.z.home).offset(0, 0, 3);
      if (this.workbench && b.entity.position.distanceTo(t) > 4)
        await this.go(new goals.GoalNear(...xyz(t), 3));
      return this.place(t, "crafting_table");
    }
    const bench = table ? b.blockAt(table) : null;
    const recipe = b.recipesFor(info.id, null, 1, bench)[0];
    if (recipe) {
      if (bench && bench.name !== "crafting_table")
        throw Error("invalid table");
      if (table) {
        await this.approach(table, 3.5);
        if (this.read(table) !== "crafting_table")
          throw Error("workbench changed");
      }
      this.check();
      if (bench && table) await this.craftAtBench(recipe, table, name);
      else await b.craft(recipe, 1);
      await delay(400);
      await this.settleCursor();
      return;
    }
    if (name.endsWith("_planks"))
      return this.collect(name.replace("_planks", "_log"));
    for (const [item, n] of Object.entries(parts[name] ?? {})) {
      if (this.count(item) < n)
        return Object.hasOwn(ores, item)
          ? this.collect(item)
          : this.craft(item);
    }
    throw Error("recipe unavailable " + name);
  }
  async step(j: Job, save: () => void): Promise<boolean> {
    this.check();
    const d = j.plan!,
      b = this.b;
    this.radius = d.radius;
    this.wood = d.wood;
    if (d.action === "home") {
      await this.home();
      return true;
    }
    if (d.action === "survive") {
      for (const [item, count] of [
        [this.wood + "_log", 4],
        ["stone_pickaxe", 1],
        ["stone_axe", 1],
        ["cobblestone", 8],
      ] as const) {
        if (this.count(item) >= count) continue;
        j.progress = item + " " + this.count(item) + "/" + count;
        save();
        if (item.endsWith("_log") || item === "cobblestone")
          await this.collect(item);
        else await this.craft(item);
        return false;
      }
      await this.home();
      j.progress = "starter kit ready";
      return true;
    }
    if (d.action === "explore") {
      const candidates = this.candidates(5, 5);
      const visited = (j.visited ??= []);
      const next = candidates.find(
        (v) => !visited.some((p) => pos(p).distanceTo(pos(v.at)) < 3),
      );
      if (!next) {
        if (visited.length) return true;
        throw Error("no flat sites");
      }
      await this.go(new goals.GoalNear(...next.at, 1));
      visited.push(next.at);
      j.progress = visited.length + " sites";
      return visited.length >= 3;
    }
    if (d.action === "collect" || d.action === "craft") {
      j.target ??= this.count(d.item) + d.count;
      j.progress = this.count(d.item) + "/" + j.target + " " + d.item;
      save();
      if (this.count(d.item) >= j.target) return true;
      if (d.action === "collect") await this.collect(d.item);
      else await this.craft(d.item);
      j.progress = this.count(d.item) + "/" + j.target + " " + d.item;
      return this.count(d.item) >= j.target;
    }
    if (d.action !== "build") throw Error("unsupported goal");
    if (
      j.base &&
      !this.timberCabin &&
      !j.scaffold?.length &&
      house(j.base, d).every((cell) => air(this.read(pos(cell.at))))
    ) {
      // Re-evaluate access if the site changed while gathering materials.
      const rear = pos(j.base).offset(0, 0, d.length + 1);
      if (
        [0, 1, 2, 3].some(
          (x) =>
            !air(this.read(rear.offset(x, 0, 0))) ||
            !air(this.read(rear.offset(x, 1, 0))),
        )
      ) {
        j.base = undefined;
      }
    }
    if (!j.base) {
      const choices = sites(
        this.z,
        pos(this.z.home),
        d.width,
        d.length,
        this.read,
      );
      j.base = (choices[d.site] ?? choices[0])?.at;
      if (!j.base) throw Error("no flat building site");
      save();
    }
    const cells = house(j.base, d, this.timberCabin),
      steps = stairs(j.base, d, this.timberCabin);
    const { todo, conflict, unknown } = diff(cells, this.read);
    const access = diff(steps, this.read);
    if (
      access.conflict.length ||
      steps.some((c) => !inside(this.z.build, pos(c.at)))
    )
      throw Error("stairs obstructed");
    if (conflict.length) throw Error("site occupied " + conflict[0].at);
    if (unknown.length || access.unknown.length) {
      await this.go(new goals.GoalNear(...j.base, 3));
      return false;
    }
    j.progress = cells.length - todo.length + "/" + cells.length + " blocks";
    if (!todo.length) {
      // Only remove temporary blocks whose placements we recorded.
      const last = j.scaffold?.at(-1);
      if (!last) {
        if (access.todo.length !== steps.length)
          throw Error("unverified scaffold remains");
        return true;
      }
      const p = pos(last);
      const stairMaterial = steps[0].name;
      if (this.read(p) === stairMaterial) {
        // Descend while the staircase is intact. Dismantle each column
        // from the outside so the player never mines the floor below them.
        const stand = new Vec3(p.x, j.base[1], p.z + 1);
        if (!inside(this.z.travel, stand))
          throw Error("no access to scaffolding");
        if (!b.entity.position.floored().equals(stand)) {
          await this.go(new goals.GoalBlock(...xyz(stand)));
          await delay(250);
        }
        if (!b.entity.position.floored().equals(stand))
          throw Error("need ground position");
        const block = b.blockAt(p);
        if (
          this.canChange?.(p) === false ||
          !block ||
          block.name !== stairMaterial ||
          !inside(this.z.build, p)
        )
          throw Error("stairs changed");
        const tool = b.pathfinder.bestHarvestTool(block);
        if (tool) await b.equip(tool, "hand");
        this.check();
        await b.dig(block, true, "raycast");
        await delay(250);
        if (!air(this.read(p))) throw Error("stairs still present");
      }
      j.scaffold!.pop();
      return false;
    }
    const layer = todo.filter((c) => c.at[1] === todo[0].at[1]);
    const need = materials(
      buildStage(todo, access.todo, j.base[1], this.timberCabin),
    );
    if (
      (need[this.wood + "_log"] ?? 0) >= 8 &&
      !b.inventory.items().some((i) => i.name.endsWith("_axe")) &&
      this.count("cobblestone") >= 3
    ) {
      j.progress += "; crafting stone axe";
      await this.craft("stone_axe");
      return false;
    }
    for (const [name, n] of Object.entries(need)) {
      if (this.count(name) >= n) continue;
      j.progress += "; " + name + " " + this.count(name) + "/" + n;
      if (name.endsWith("_planks")) await this.craft(name);
      else await this.collect(name);
      return false;
    }
    if (access.todo.length && todo[0].at[1] > j.base[1]) {
      const cell = access.todo[0];
      await this.place(pos(cell.at), cell.name);
      (j.scaffold ??= []).push(cell.at);
      save();
      return false;
    }
    const targets = layer.filter((c) =>
      directions.some(
        (v) => b.blockAt(pos(c.at).plus(v))?.boundingBox === "block",
      ),
    );
    // Fill reachable cells before spending time moving to a new vantage point.
    const reachable = this.timberCabin
      ? targets.filter((cell) => {
          const p = pos(cell.at);
          const feet = b.entity.position;
          if (
            Math.abs(feet.x - p.x - 0.5) < 0.81 &&
            Math.abs(feet.z - p.z - 0.5) < 0.81 &&
            feet.y < p.y + 1 &&
            feet.y + 1.8 > p.y
          )
            return false;
          const goal = new goals.GoalPlaceBlock(p, b.world, {
            range: 4.3,
            LOS: true,
          } as pf.GoalPlaceBlockOptions);
          return (
            goal as unknown as { getFaceAndRef: (eye: Vec3) => unknown }
          ).getFaceAndRef(feet.offset(0, 1.62, 0));
        })
      : [];
    const choices = reachable.length ? reachable : targets;
    const next = choices.sort(
      (a, c) =>
        pos(a.at).distanceTo(b.entity.position) -
        pos(c.at).distanceTo(b.entity.position),
    )[j.failures % Math.max(1, choices.length)];
    if (!next) throw Error("no support in layer");
    await this.place(pos(next.at), next.name);
    return false;
  }
}
