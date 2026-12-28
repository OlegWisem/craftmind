import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import {
  applyReflex,
  clearReflex,
  createReflexController,
  detectEnvironmentalReflex,
  detectIncomingProjectile,
  detectProjectileReflexes,
  detectReflex,
  detectReflexes,
  resetReflex,
  shieldHand,
  REFLEX_PRIORITY,
  type ReflexResult,
} from "../src/reflex.ts";
import { guard } from "../src/defense.ts";
import { createControlSupervisor } from "../src/supervisor.ts";

type ItemLike = { name: string; slot?: number | string };

function fakeBot(
  options: {
    position?: Vec3;
    velocity?: Vec3;
    yaw?: number;
    pitch?: number;
    onGround?: boolean;
    isInWater?: boolean;
    isInLava?: boolean;
    onFire?: boolean;
    elytraFlying?: boolean;
    oxygenLevel?: number;
    blocks?: (pos: Vec3) => { name: string } | null;
    items?: ItemLike[];
    slots?: (ItemLike | null | undefined)[];
    heldItem?: ItemLike | null;
    quickBarSlot?: number;
    entities?: Record<string, unknown>;
  } = {},
) {
  const controls = new Map<string, boolean>();
  const controlLog: [string, boolean][] = [];
  const events: string[] = [];
  const calls = {
    cleared: 0,
    activate: [] as boolean[],
    deactivate: 0,
    attacks: 0,
    pathQueries: 0,
    pathGoals: 0,
    looks: [] as { yaw: number; pitch: number }[],
    lookAts: [] as Vec3[],
    equips: [] as { name?: string; destination?: string }[],
    quickBarSlots: [] as number[],
    placeBlocks: [] as { reference: unknown; face: Vec3 }[],
  };
  const self = {
    position: options.position ?? new Vec3(0, 0, 0),
    velocity: options.velocity ?? new Vec3(0, 0, 0),
    yaw: options.yaw ?? 0,
    pitch: options.pitch ?? 0,
    onGround: options.onGround ?? true,
    height: 1.8,
    isInWater: options.isInWater ?? false,
    ...(options.isInLava ? { isInLava: true } : {}),
    ...(options.onFire ? { onFire: true } : {}),
    ...(options.elytraFlying ? { elytraFlying: true } : {}),
  };
  const entities = options.entities ?? {};
  const slots = options.slots ?? [];
  const items = options.items ?? [];
  const bot = Object.assign(new EventEmitter(), {
    entity: self,
    entities,
    health: 20,
    food: 20,
    oxygenLevel: options.oxygenLevel ?? 20,
    currentWindow: null,
    heldItem: options.heldItem ?? null,
    quickBarSlot: options.quickBarSlot ?? 0,
    inventory: {
      slots,
      hotbarStart: 36,
      items: () => items,
      selectedItem: options.heldItem ?? null,
    },
    blockAt: options.blocks ?? (() => ({ name: "air" })),
    world: { raycast: () => null },
    controlState: controls,
    setControlState(name: string, state: boolean) {
      controls.set(name, state);
      controlLog.push([name, state]);
      if (state) events.push(`control:${name}`);
    },
    clearControlStates() {
      calls.cleared++;
      for (const key of [...controls.keys()]) controls.set(key, false);
    },
    activateItem(offhand?: boolean) {
      calls.activate.push(!!offhand);
      events.push(offhand ? "activate:offhand" : "activate:hand");
    },
    deactivateItem() {
      calls.deactivate++;
      events.push("deactivate");
    },
    equip(item: { name?: string; slot?: number | string }, destination?: string) {
      calls.equips.push({ name: item?.name, destination });
      events.push(`equip:${item?.name ?? "unknown"}`);
      if (destination === "hand" && item) bot.heldItem = item as ItemLike;
      return Promise.resolve();
    },
    setQuickBarSlot(slot: number) {
      calls.quickBarSlots.push(slot);
      events.push(`quickbar:${slot}`);
      bot.quickBarSlot = slot;
      const selected = slots[36 + slot];
      if (selected) {
        bot.heldItem = selected;
        bot.inventory.selectedItem = selected;
      }
    },
    placeBlock(reference: unknown, face: Vec3) {
      calls.placeBlocks.push({ reference, face });
      events.push("placeBlock");
      return Promise.resolve();
    },
    entityAtCursor: () => undefined,
    attack() {
      calls.attacks++;
    },
    look(yaw: number, pitch: number) {
      calls.looks.push({ yaw, pitch });
      events.push("look");
      self.yaw = yaw;
      self.pitch = pitch;
      return Promise.resolve();
    },
    lookAt(point: Vec3) {
      calls.lookAts.push(point);
      events.push("lookAt");
      return Promise.resolve();
    },
    pathfinder: {
      movements: {},
      getPathTo() {
        calls.pathQueries++;
        return { status: "noPath", path: [] };
      },
      setGoal() {
        calls.pathGoals++;
      },
    },
  });
  return { bot, self, controls, controlLog, calls, events };
}

function projectile(
  name: string,
  position: Vec3,
  velocity: Vec3 | undefined,
  extra: Record<string, unknown> = {},
) {
  return {
    id: 100,
    type: "projectile",
    name,
    position,
    velocity,
    height: 0.5,
    width: 0.5,
    isValid: true,
    ...extra,
  };
}

function asBot(bot: unknown) {
  return bot as Bot;
}

test("incoming arrow and fireball trigger dodge with direction and impact estimate", () => {
  const arrow = projectile("arrow", new Vec3(0, 1, 8), new Vec3(0, 0, -1), { id: 10 });
  const arrowBot = fakeBot({ entities: { 10: arrow } });
  const dodge = detectIncomingProjectile(asBot(arrowBot.bot));
  assert.ok(dodge);
  assert.equal(dodge.kind, "projectile");
  assert.equal(dodge.action, "dodge");
  assert.equal(dodge.sourceName, "arrow");
  assert.equal(dodge.priority, REFLEX_PRIORITY.projectile);
  assert.ok(dodge.timeToImpact !== undefined && dodge.timeToImpact > 0.3 && dodge.timeToImpact < 0.5);
  assert.ok(dodge.distance !== undefined && dodge.distance > 7 && dodge.distance < 9);
  assert.ok(dodge.controls.left || dodge.controls.right || dodge.controls.back || dodge.controls.forward);
  assert.ok(dodge.dodgeDirection && dodge.dodgeDirection.z === 0);
  assert.ok(dodge.impactPoint && dodge.impactPoint.z > -1 && dodge.impactPoint.z < 1);

  const fireball = projectile(
    "fireball",
    new Vec3(0, 1, -4),
    new Vec3(0, 0, 0.2),
    { id: 11 },
  );
  const fireBot = fakeBot({ entities: { 11: fireball } });
  const fireDodge = detectReflex(asBot(fireBot.bot));
  assert.equal(fireDodge?.kind, "projectile");
  assert.equal(fireDodge?.action, "dodge");
  assert.equal(fireDodge?.sourceName, "fireball");
  assert.ok(
    fireDodge?.timeToImpact !== undefined &&
      fireDodge.timeToImpact > 0.5 &&
      fireDodge.timeToImpact < 1.2,
  );
  assert.ok(detectProjectileReflexes(asBot(fireBot.bot)).length === 1);
});

test("shield in the offhand or main hand chooses a block instead of a dodge", () => {
  const arrow = projectile("arrow", new Vec3(0, 1, 6), new Vec3(0, 0, -1), { id: 12 });
  const slots: (ItemLike | null | undefined)[] = [];
  slots[45] = { name: "shield" };
  const offhand = fakeBot({ entities: { 12: arrow }, slots });
  assert.equal(shieldHand(asBot(offhand.bot)), "offhand");
  const block = detectReflex(asBot(offhand.bot));
  assert.equal(block?.action, "block");
  assert.equal(block?.shieldHand, "offhand");
  assert.deepEqual(block?.controls, {});
  assert.equal(applyReflex(asBot(offhand.bot), block), true);
  assert.deepEqual(offhand.calls.activate, [true]);
  clearReflex(asBot(offhand.bot));
  assert.equal(offhand.calls.deactivate, 1);

  const mainhand = fakeBot({
    entities: { 12: arrow },
    heldItem: { name: "shield", slot: 36 },
  });
  assert.equal(shieldHand(asBot(mainhand.bot)), "hand");
  const handBlock = detectReflex(asBot(mainhand.bot));
  assert.equal(handBlock?.action, "block");
  assert.equal(handBlock?.shieldHand, "hand");
  assert.equal(applyReflex(asBot(mainhand.bot), handBlock), true);
  assert.deepEqual(mainhand.calls.activate, [false]);
});

test("far, stationary, receding, missing and irrelevant projectiles are ignored", () => {
  assert.equal(
    detectReflex(asBot(fakeBot({
      entities: { 1: projectile("arrow", new Vec3(0, 1, 30), new Vec3(0, 0, -1)) },
    }).bot)),
    undefined,
  );
  assert.equal(
    detectReflex(asBot(fakeBot({
      entities: { 1: projectile("arrow", new Vec3(0, 1, 2), new Vec3(0, 0, 0)) },
    }).bot)),
    undefined,
  );
  assert.equal(
    detectReflex(asBot(fakeBot({
      entities: { 1: projectile("arrow", new Vec3(0, 1, 4), new Vec3(0, 0, 1)) },
    }).bot)),
    undefined,
  );
  assert.equal(
    detectReflex(asBot(fakeBot({
      entities: { 1: projectile("arrow", new Vec3(5, 1, 8), new Vec3(0, 0, -1)) },
    }).bot)),
    undefined,
  );
  assert.equal(
    detectReflex(asBot(fakeBot({
      entities: { 1: { type: "mob", name: "zombie", position: new Vec3(0, 1, 2), isValid: true } },
    }).bot)),
    undefined,
  );
  assert.equal(
    detectReflex(asBot(fakeBot({
      entities: { 1: projectile("experience_bottle", new Vec3(0, 1, 2), new Vec3(0, 0, -1)) },
    }).bot)),
    undefined,
  );
  // A slow projectile that is still many seconds away is ignored until closer.
  assert.equal(
    detectReflex(asBot(fakeBot({
      entities: { 1: projectile("fireball", new Vec3(0, 1, 12), new Vec3(0, 0, -0.05)) },
    }).bot)),
    undefined,
  );
  // Without velocity data, only a nearby projectile uses the proximity fallback.
  assert.equal(
    detectReflex(asBot(fakeBot({
      entities: { 1: projectile("arrow", new Vec3(0, 1, 8), undefined) },
    }).bot)),
    undefined,
  );
  const nearby = detectReflex(asBot(fakeBot({
    entities: { 1: projectile("arrow", new Vec3(0, 1, 2), undefined) },
  }).bot));
  assert.equal(nearby?.kind, "projectile");
  assert.equal(nearby?.action, "dodge");
});

test("falling over air/lava/void triggers safe_block but water/ladder and short drops do not", () => {
  const falling = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  const fall = detectEnvironmentalReflex(asBot(falling.bot));
  assert.equal(fall?.kind, "fall");
  assert.equal(fall?.action, "safe_block");
  assert.equal(fall?.priority, REFLEX_PRIORITY.fall);
  assert.equal(fall?.controls.stop, true);

  const intoWater = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    blocks: (p) => (p.y < 10 ? { name: "water" } : { name: "air" }),
  });
  assert.equal(detectEnvironmentalReflex(asBot(intoWater.bot)), undefined);

  const ontoLadder = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    blocks: (p) => (p.y < 16 ? { name: "ladder" } : { name: "air" }),
  });
  assert.equal(detectEnvironmentalReflex(asBot(ontoLadder.bot)), undefined);

  // A two-block drop is not dangerous.
  const shortDrop = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.2, 0),
    onGround: false,
    blocks: (p) => (Math.floor(p.y) <= 17 ? { name: "stone" } : { name: "air" }),
  });
  assert.equal(detectEnvironmentalReflex(asBot(shortDrop.bot)), undefined);

  const jumpingUp = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, 0.4, 0),
    onGround: false,
  });
  assert.equal(detectEnvironmentalReflex(asBot(jumpingUp.bot)), undefined);

  const voidFall = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
  });
  const voidResult = detectEnvironmentalReflex(asBot(voidFall.bot));
  assert.equal(voidResult?.action, "safe_block");
  assert.equal(voidResult?.hazard, "void");
});

test("walking toward a dangerous drop is caught while ordinary ground walking is not", () => {
  const edge = fakeBot({
    position: new Vec3(0, 10, 0),
    velocity: new Vec3(0, 0, 0.2),
    onGround: true,
    blocks: (p) =>
      p.z > 0.4 ? { name: "air" } : p.y < 10 ? { name: "stone" } : { name: "air" },
  });
  const result = detectEnvironmentalReflex(asBot(edge.bot));
  assert.equal(result?.kind, "fall");
  assert.equal(result?.action, "safe_block");
  assert.equal(result?.controls.sneak, true);
  assert.equal(result?.controls.back, true);

  const walking = fakeBot({
    position: new Vec3(0, 10, 0),
    velocity: new Vec3(0, 0, 0.2),
    onGround: true,
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  assert.equal(detectEnvironmentalReflex(asBot(walking.bot)), undefined);

  const shallowWater = fakeBot({
    position: new Vec3(0, 10, 0),
    velocity: new Vec3(0.1, 0, 0.1),
    onGround: true,
    isInWater: true,
    oxygenLevel: 20,
    blocks: (p) => (p.y < 10 ? { name: "water" } : { name: "air" }),
  });
  assert.equal(detectEnvironmentalReflex(asBot(shallowWater.bot)), undefined);
});

test("standing in lava/fire/magma/campfire triggers escape priority", () => {
  for (const name of [
    "lava",
    "flowing_lava",
    "fire",
    "soul_fire",
    "magma_block",
    "campfire",
    "soul_campfire",
    "lava_cauldron",
  ]) {
    const hazard = fakeBot({
      position: new Vec3(0, 10, 0),
      blocks: (p) => (p.y < 10 ? { name } : { name: "air" }),
    });
    const result = detectEnvironmentalReflex(asBot(hazard.bot));
    assert.equal(result?.kind, "lava", name);
    assert.equal(result?.action, "escape", name);
    assert.equal(result?.priority, REFLEX_PRIORITY.lava, name);
    assert.ok(
      result?.controls.jump || result?.controls.back || result?.controls.left || result?.controls.right || result?.controls.forward,
      name,
    );
  }
  const inLava = fakeBot({ isInLava: true });
  assert.equal(detectEnvironmentalReflex(asBot(inLava.bot))?.kind, "lava");
});

test("low oxygen underwater triggers water_exit; land and normal water do not", () => {
  const drowning = fakeBot({
    isInWater: true,
    oxygenLevel: 2,
    blocks: () => ({ name: "water" }),
  });
  const result = detectEnvironmentalReflex(asBot(drowning.bot));
  assert.equal(result?.kind, "drowning");
  assert.equal(result?.action, "water_exit");
  assert.equal(result?.controls.jump, true);
  assert.equal(result?.controls.forward, true);
  assert.equal(result?.priority, REFLEX_PRIORITY.drowning);

  const breathingWater = fakeBot({
    isInWater: true,
    oxygenLevel: 4,
    blocks: () => ({ name: "water" }),
  });
  assert.equal(detectEnvironmentalReflex(asBot(breathingWater.bot)), undefined);

  const lowAirOnLand = fakeBot({
    oxygenLevel: 1,
    blocks: () => ({ name: "air" }),
  });
  assert.equal(detectEnvironmentalReflex(asBot(lowAirOnLand.bot)), undefined);
});

test("on-fire state triggers escape and ordinary grounded state stays calm", () => {
  const burning = fakeBot({
    position: new Vec3(0, 10, 0),
    onFire: true,
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  const result = detectEnvironmentalReflex(asBot(burning.bot));
  assert.equal(result?.kind, "on_fire");
  assert.equal(result?.action, "escape");
  assert.equal(result?.priority, REFLEX_PRIORITY.on_fire);
  assert.ok(Object.values(result?.controls ?? {}).some(Boolean));

  const ordinary = fakeBot({
    position: new Vec3(0, 10, 0),
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  assert.equal(detectReflex(asBot(ordinary.bot)), undefined);
});

test("urgent environmental hazards outrank incoming projectiles", () => {
  const lavaResult = detectReflexes(asBot(fakeBot({
    position: new Vec3(0, 10, 0),
    entities: { 20: projectile("arrow", new Vec3(0, 11, 6), new Vec3(0, 0, -1), { id: 20 }) },
    blocks: (p) => (p.y < 10 ? { name: "lava" } : { name: "air" }),
  }).bot));
  assert.deepEqual(lavaResult.map((h) => h.kind), ["lava", "projectile"]);
  assert.equal(lavaResult[0].priority > lavaResult[1].priority, true);

  const falling = detectReflexes(asBot(fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    entities: { 20: projectile("arrow", new Vec3(0, 21, 6), new Vec3(0, 0, -1), { id: 20 }) },
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  }).bot));
  assert.deepEqual(falling.map((h) => h.kind), ["fall", "projectile"]);

  const burning = detectReflexes(asBot(fakeBot({
    position: new Vec3(0, 10, 0),
    onFire: true,
    entities: { 20: projectile("arrow", new Vec3(0, 11, 6), new Vec3(0, 0, -1), { id: 20 }) },
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  }).bot));
  assert.deepEqual(burning.map((h) => h.kind), ["on_fire", "projectile"]);
});

test("controller keeps repeated hazards calm, releases controls, and suppresses reappearance by cooldown", () => {
  let now = 1000;
  const controller = createReflexController({
    now: () => now,
    cooldownMs: { projectile: 600 },
  });
  const arrow = projectile("arrow", new Vec3(0, 1, 8), new Vec3(0, 0, -1), { id: 30 });
  const fixture = fakeBot({ entities: { 30: arrow } });
  const bot = asBot(fixture.bot);

  const first = controller.check(bot);
  assert.equal(first?.kind, "projectile");
  assert.equal(first?.action, "dodge");
  assert.equal(fixture.controls.get("left"), true);
  assert.equal(controller.current(bot)?.id, first?.id);
  const clearedAfterApply = fixture.calls.cleared;

  now = 1100;
  assert.equal(controller.check(bot), undefined);
  assert.equal(fixture.calls.cleared, clearedAfterApply);
  assert.equal(fixture.controls.get("left"), true);

  // Hazard disappears: controls are released even though the cooldown remains.
  fixture.bot.entities = {};
  assert.equal(controller.check(bot), undefined);
  assert.equal(controller.current(bot), undefined);
  assert.equal(fixture.controls.get("left"), false);

  // Same arrow reappears before the cooldown: calmed, no controls applied.
  fixture.bot.entities = { 30: arrow };
  now = 1300;
  assert.equal(controller.check(bot), undefined);
  assert.equal(controller.current(bot), undefined);
  assert.equal(fixture.controls.get("left"), false);

  // After the cooldown the reflex can fire again.
  now = 1650;
  const again = controller.check(bot);
  assert.equal(again?.id, first?.id);
  assert.equal(fixture.controls.get("left"), true);
});

test("controller lets a higher-priority hazard interrupt an active calmed reflex", () => {
  let now = 100;
  const controller = createReflexController({ now: () => now });
  const arrow = projectile("arrow", new Vec3(0, 11, 8), new Vec3(0, 0, -1), { id: 31 });
  const fixture = fakeBot({
    position: new Vec3(0, 10, 0),
    entities: { 31: arrow },
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  const bot = asBot(fixture.bot);
  assert.equal(controller.check(bot)?.kind, "projectile");
  fixture.bot.blockAt = (p: Vec3) =>
    p.y < 10 ? { name: "lava" } : { name: "air" };
  now = 150;
  const lava = controller.check(bot);
  assert.equal(lava?.kind, "lava");
  assert.equal(lava?.action, "escape");
  assert.equal(controller.current(bot)?.kind, "lava");
  assert.ok(fixture.controls.get("jump") || fixture.controls.get("back") || fixture.controls.get("left"));
});

test("applyReflex clears conflicts and cancellation releases movement and shield controls", () => {
  const fixture = fakeBot();
  const bot = asBot(fixture.bot);
  fixture.controls.set("forward", true);
  fixture.controls.set("sprint", true);
  const action: ReflexResult = {
    id: "test:step",
    kind: "projectile",
    action: "dodge",
    priority: REFLEX_PRIORITY.projectile,
    controls: { left: true },
    reason: "test",
  };
  assert.equal(applyReflex(bot, action), true);
  assert.equal(fixture.controls.get("forward"), false);
  assert.equal(fixture.controls.get("sprint"), false);
  assert.equal(fixture.controls.get("left"), true);
  assert.equal(fixture.calls.cleared > 0, true);

  // An inactive guard cancels the reflex and clears its controls.
  assert.equal(applyReflex(bot, action, { active: () => false }), false);
  assert.equal(fixture.controls.get("left"), false);

  // Aborting after apply releases controls immediately via the signal listener.
  const aborter = new AbortController();
  assert.equal(applyReflex(bot, action, { signal: aborter.signal }), true);
  assert.equal(fixture.controls.get("left"), true);
  aborter.abort();
  assert.equal(fixture.controls.get("left"), false);

  // A pre-aborted signal refuses to apply anything.
  const preAborted = new AbortController();
  preAborted.abort();
  assert.equal(applyReflex(bot, action, { signal: preAborted.signal }), false);
  assert.equal(fixture.controls.get("left"), false);

  // Shield block cleanup deactivates the item and controller active state.
  const slots: (ItemLike | null | undefined)[] = [];
  slots[45] = { name: "shield" };
  const shieldFixture = fakeBot({ slots, entities: {} });
  const arrow = projectile("arrow", new Vec3(0, 1, 6), new Vec3(0, 0, -1), { id: 40 });
  shieldFixture.bot.entities = { 40: arrow };
  const shieldBot = asBot(shieldFixture.bot);
  const blockAction = detectReflex(shieldBot);
  const shieldAbort = new AbortController();
  assert.equal(applyReflex(shieldBot, blockAction, { signal: shieldAbort.signal }), true);
  assert.deepEqual(shieldFixture.calls.activate, [true]);
  shieldAbort.abort();
  assert.equal(shieldFixture.calls.deactivate, 1);

  // Controller active/abort cancellation clears both controls and current state.
  let alive = true;
  const controller = createReflexController({ now: () => 500 });
  const liveFixture = fakeBot({
    entities: { 41: projectile("arrow", new Vec3(0, 1, 8), new Vec3(0, 0, -1), { id: 41 }) },
  });
  const liveBot = asBot(liveFixture.bot);
  assert.equal(
    controller.check(liveBot, { active: () => alive })?.kind,
    "projectile",
  );
  assert.equal(liveFixture.controls.get("left"), true);
  alive = false;
  assert.equal(controller.check(liveBot, { active: () => alive }), undefined);
  assert.equal(liveFixture.controls.get("left"), false);
  assert.equal(controller.current(liveBot), undefined);

  resetReflex(bot);
});

test("guard tick prioritizes projectile reflex, reports once, and cleans up on close", () => {
  const arrow = projectile("arrow", new Vec3(0, 1, 8), new Vec3(0, 0, -1), { id: 50 });
  const fixture = fakeBot({ entities: { 50: arrow } });
  const bot = fixture.bot;
  const retreats: number[] = [];
  const threats: string[] = [];
  const watch = guard(
    asBot(bot),
    () => true,
    () => retreats.push(1),
    undefined,
    (info) => threats.push(info.action),
  );
  watch.tick();
  assert.equal(watch.reflex()?.action, "dodge");
  assert.equal(fixture.controls.get("left"), true);
  assert.equal(retreats.length, 0);
  assert.equal(fixture.calls.attacks, 0);
  assert.equal(fixture.calls.pathQueries, 0);
  assert.deepEqual(threats, ["dodge"]);

  watch.tick();
  assert.deepEqual(threats, ["dodge"]);
  assert.equal(watch.reflex()?.action, "dodge");

  // Hazard gone: reflex controls release and pressing threat clears.
  bot.entities = {};
  watch.tick();
  assert.equal(watch.reflex(), undefined);
  assert.equal(fixture.controls.get("left"), false);
  assert.equal(watch.ok(), true);

  // A late projectile applies controls again and close always cleans them up.
  bot.entities = { 51: projectile("arrow", new Vec3(0, 1, 7), new Vec3(0, 0, -1), { id: 51 }) };
  watch.tick();
  assert.ok(watch.reflex());
  const activeControl = [...fixture.controls.entries()].find(([, value]) => value);
  assert.ok(activeControl);
  watch.close();
  assert.equal(fixture.controls.get(activeControl[0]), false);
  assert.equal(bot.listenerCount("physicsTick"), 0);
  assert.equal(bot.listenerCount("entityHurt"), 0);
  assert.equal(watch.reflex(), undefined);
});

test("guard missile reflex does not preempt an unrelated supervisor lease", () => {
  const supervisor = createControlSupervisor();
  const moveLease = supervisor.acquire({ owner: "runner", category: "move" });
  const epoch = supervisor.epoch;
  const arrow = projectile("arrow", new Vec3(0, 1, 7), new Vec3(0, 0, -1), { id: 60 });
  const fixture = fakeBot({ entities: { 60: arrow } });
  const watch = guard(asBot(fixture.bot), () => true, undefined, undefined, undefined, undefined, {
    supervisor,
  });
  try {
    watch.tick();
    assert.equal(watch.reflex()?.action, "dodge");
    assert.equal(moveLease.ended, false);
    assert.equal(moveLease.endReason, undefined);
    assert.equal(supervisor.epoch, epoch);
    assert.equal(supervisor.holder("bot")?.owner, "runner");
  } finally {
    watch.close();
    moveLease.release();
    supervisor.close();
  }
});

test("guard tick applies shield block and deactivates it on close", () => {
  const slots: (ItemLike | null | undefined)[] = [];
  slots[45] = { name: "shield" };
  const arrow = projectile("arrow", new Vec3(0, 1, 7), new Vec3(0, 0, -1), { id: 70 });
  const fixture = fakeBot({ slots, entities: { 70: arrow } });
  const watch = guard(asBot(fixture.bot), () => true);
  watch.tick();
  assert.equal(watch.reflex()?.action, "block");
  assert.deepEqual(fixture.calls.activate, [true]);
  watch.close();
  assert.equal(fixture.calls.deactivate, 1);
  assert.equal(fixture.calls.attacks, 0);
});

test("guard tick handles falling locally and keeps lava emergency teleport behavior", () => {
  const falling = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  let fallRetreats = 0;
  const fallWatch = guard(asBot(falling.bot), () => true, () => {
    fallRetreats++;
  });
  fallWatch.tick();
  assert.equal(fallWatch.reflex()?.action, "safe_block");
  assert.equal(fallWatch.escaped(), false);
  assert.equal(fallRetreats, 0);
  fallWatch.close();

  const lava = fakeBot({
    blocks: (p) => (p.y < 0 ? { name: "lava" } : { name: "air" }),
  });
  let lavaRetreats = 0;
  const lavaWatch = guard(asBot(lava.bot), () => true, () => {
    lavaRetreats++;
  });
  lavaWatch.tick();
  assert.equal(lavaWatch.escaped(), true);
  assert.equal(lavaRetreats, 1);
  lavaWatch.close();
});

test("shield block faces the projectile before raising and cleans up on abort", async () => {
  const arrow = projectile("arrow", new Vec3(6, 1, 0), new Vec3(-1, 0, 0), {
    id: 80,
  });
  const slots: (ItemLike | null | undefined)[] = [];
  slots[45] = { name: "shield" };
  const fixture = fakeBot({
    slots,
    entities: { 80: arrow },
    yaw: Math.PI,
  });
  const bot = asBot(fixture.bot);
  const action = detectReflex(bot);
  assert.equal(action?.action, "block");
  assert.equal(action?.shieldHand, "offhand");
  assert.ok(action?.aimPoint);
  const aborter = new AbortController();
  assert.equal(applyReflex(bot, action, { signal: aborter.signal }), true);
  assert.deepEqual(fixture.calls.activate, [true]);
  assert.equal(fixture.calls.looks.length, 1);
  const look = fixture.calls.looks[0];
  // Facing +X from mineflayer yaw convention is -PI/2 (wrapped).
  const yawError = Math.atan2(
    Math.sin(look.yaw + Math.PI / 2),
    Math.cos(look.yaw + Math.PI / 2),
  );
  assert.ok(Math.abs(yawError) < 0.02, `yaw was ${look.yaw}`);
  assert.ok(look.pitch < 0 && look.pitch > -Math.PI / 2);
  const lookIndex = fixture.events.indexOf("look");
  const activateIndex = fixture.events.indexOf("activate:offhand");
  assert.ok(lookIndex >= 0 && activateIndex > lookIndex);
  aborter.abort();
  assert.equal(fixture.calls.deactivate, 1);
  clearReflex(bot);
  assert.equal(fixture.calls.deactivate, 1);

  // If look is unavailable, fall back to lookAt; a rejecting look promise is
  // swallowed and must not leave an unhandled rejection.
  const fallback = fakeBot({ slots, entities: { 80: arrow } });
  const fallbackBot = asBot(fallback.bot);
  const fallbackAction = detectReflex(fallbackBot);
  Reflect.deleteProperty(fallback.bot, "look");
  assert.equal(applyReflex(fallbackBot, fallbackAction), true);
  assert.equal(fallback.calls.lookAts.length, 1);
  assert.equal(fallback.calls.activate.length, 1);
  clearReflex(fallbackBot);

  const rejecting = fakeBot({ slots, entities: { 80: arrow } });
  const rejectingBot = asBot(rejecting.bot);
  const rejectingAction = detectReflex(rejectingBot);
  rejecting.bot.look = () => Promise.reject(new Error("look failed"));
  assert.equal(applyReflex(rejectingBot, rejectingAction), true);
  assert.deepEqual(rejecting.calls.activate, [true]);
  await Promise.resolve();
  clearReflex(rejectingBot);
  assert.equal(rejecting.calls.deactivate, 1);
});

test("shield block requires both a carried shield and a blockable projectile", () => {
  const arrow = projectile("arrow", new Vec3(0, 1, 6), new Vec3(0, 0, -1), {
    id: 81,
  });
  const noShield = fakeBot({ entities: { 81: arrow } });
  const noShieldBot = asBot(noShield.bot);
  const dodge = detectReflex(noShieldBot);
  assert.equal(dodge?.action, "dodge");
  assert.equal(applyReflex(noShieldBot, dodge), true);
  assert.equal(noShield.calls.activate.length, 0);

  // A crafted block action cannot raise a shield that is not carried.
  const crafted: ReflexResult = {
    id: "projectile:arrow:manual",
    kind: "projectile",
    action: "block",
    priority: REFLEX_PRIORITY.projectile,
    controls: {},
    reason: "manual block",
    hazard: "arrow",
    sourceName: "arrow",
    shieldHand: "offhand",
    aimPoint: new Vec3(0, 1, 6),
  };
  const missing = fakeBot();
  assert.equal(applyReflex(asBot(missing.bot), crafted), false);
  assert.equal(missing.calls.activate.length, 0);

  // Non-blockable projectile-like entities do not trigger detection or block.
  const slots: (ItemLike | null | undefined)[] = [];
  slots[45] = { name: "shield" };
  const bottle = fakeBot({
    slots,
    entities: {
      82: projectile(
        "experience_bottle",
        new Vec3(0, 1, 2),
        new Vec3(0, 0, -1),
        { id: 82 },
      ),
    },
  });
  const bottleBot = asBot(bottle.bot);
  assert.equal(detectReflex(bottleBot), undefined);
  assert.equal(
    applyReflex(bottleBot, {
      ...crafted,
      hazard: "experience_bottle",
      sourceName: "experience_bottle",
    }),
    false,
  );
  assert.equal(bottle.calls.activate.length, 0);
});

test("falling clutch uses a carried water bucket and deactivates on landing", () => {
  const falling = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    items: [{ name: "water_bucket", slot: 36 }],
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  const bot = asBot(falling.bot);
  const result = detectEnvironmentalReflex(bot);
  assert.equal(result?.kind, "fall");
  assert.equal(result?.action, "safe_block");
  assert.equal(result?.waterBucket, true);
  assert.equal(result?.controls.stop, true);
  assert.equal(result?.blockClutch, undefined);

  const controller = createReflexController({
    now: () => 1000,
    cooldownMs: { fall: 700 },
  });
  assert.equal(controller.check(bot)?.waterBucket, true);
  assert.deepEqual(falling.calls.activate, [false]);
  assert.ok(
    falling.calls.equips.some(
      (call) => call.name === "water_bucket" && call.destination === "hand",
    ) || falling.calls.quickBarSlots.length > 0,
  );
  const down = falling.calls.looks.at(-1);
  assert.ok(down && down.pitch <= -Math.PI / 2 + 0.01);
  assert.ok(
    falling.events.indexOf("look") < falling.events.indexOf("activate:hand"),
  );
  assert.equal(falling.calls.deactivate, 0);

  // Still falling: same hazard stays active without re-activating the bucket.
  assert.equal(controller.check(bot), undefined);
  assert.equal(falling.calls.activate.length, 1);
  assert.equal(falling.calls.deactivate, 0);

  // Landing clears the hazard and deactivates the bucket state.
  falling.self.onGround = true;
  falling.self.velocity = new Vec3(0, 0, 0);
  assert.equal(controller.check(bot), undefined);
  assert.equal(falling.calls.deactivate, 1);
  assert.equal(controller.current(bot), undefined);

  const voidFall = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    items: [{ name: "water_bucket", slot: 36 }],
  });
  const voidResult = detectEnvironmentalReflex(asBot(voidFall.bot));
  assert.equal(voidResult?.kind, "fall");
  assert.equal(voidResult?.hazard, "void");
  assert.equal(voidResult?.waterBucket, true);
});

test("fall clutch falls back safely when equipment or APIs are absent and cancellation stops pending use", async () => {
  const fallingBlocks = (p: Vec3) =>
    p.y < 10 ? { name: "stone" } : { name: "air" };
  const bare = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    blocks: fallingBlocks,
  });
  const bareResult = detectEnvironmentalReflex(asBot(bare.bot));
  assert.equal(bareResult?.action, "safe_block");
  assert.equal(bareResult?.waterBucket, undefined);
  assert.equal(bareResult?.blockClutch, undefined);
  assert.equal(bareResult?.controls.stop, true);
  assert.equal(applyReflex(asBot(bare.bot), bareResult), true);
  assert.equal(bare.calls.activate.length, 0);
  assert.equal(bare.calls.placeBlocks.length, 0);
  clearReflex(asBot(bare.bot));

  // Carried bucket without activateItem: no fake clutch, conservative fallback
  // even when a disposable block and placement API exist.
  const noActivate = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    items: [
      { name: "water_bucket", slot: 36 },
      { name: "dirt", slot: 37 },
    ],
    blocks: (p) => {
      const y = Math.floor(p.y);
      if (p.x === 1 && p.z === 0 && y === 19) return { name: "stone" };
      if (y <= 15) return { name: "stone" };
      return { name: "air" };
    },
  });
  Reflect.deleteProperty(noActivate.bot, "activateItem");
  const noActivateResult = detectEnvironmentalReflex(asBot(noActivate.bot));
  assert.equal(noActivateResult?.waterBucket, undefined);
  assert.equal(noActivateResult?.blockClutch, undefined);
  assert.equal(noActivateResult?.controls.stop, true);
  assert.equal(applyReflex(asBot(noActivate.bot), noActivateResult), true);
  assert.equal(noActivate.calls.activate.length, 0);
  assert.equal(noActivate.calls.placeBlocks.length, 0);

  // Bucket in the main inventory without equip/setQuickBarSlot selection.
  const noSelect = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    items: [{ name: "water_bucket", slot: 10 }],
    blocks: fallingBlocks,
  });
  Reflect.deleteProperty(noSelect.bot, "equip");
  const noSelectResult = detectEnvironmentalReflex(asBot(noSelect.bot));
  assert.equal(noSelectResult?.waterBucket, undefined);
  assert.equal(noSelectResult?.controls.stop, true);
  assert.equal(applyReflex(asBot(noSelect.bot), noSelectResult), true);
  assert.equal(noSelect.calls.activate.length, 0);

  // Pending async equip cancelled before resolution must not activate later.
  const pending = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    items: [{ name: "water_bucket", slot: 10 }],
    blocks: fallingBlocks,
  });
  let resolveEquip!: () => void;
  pending.bot.equip = () =>
    new Promise<void>((resolve) => {
      resolveEquip = resolve;
    });
  const pendingBot = asBot(pending.bot);
  const pendingAction = detectEnvironmentalReflex(pendingBot);
  assert.equal(pendingAction?.waterBucket, true);
  const aborter = new AbortController();
  assert.equal(
    applyReflex(pendingBot, pendingAction, { signal: aborter.signal }),
    true,
  );
  assert.equal(pending.calls.activate.length, 0);
  aborter.abort();
  resolveEquip();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(pending.calls.activate.length, 0);
  assert.equal(pending.calls.deactivate, 0);
  assert.equal(createReflexController().current(pendingBot), undefined);
});

test("falling clutch places a supported disposable block when no water bucket is carried", () => {
  const supportBlocks = (p: Vec3) => {
    const y = Math.floor(p.y);
    if (p.x === 1 && p.z === 0 && y === 19) return { name: "stone" };
    if (y <= 15) return { name: "stone" };
    return { name: "air" };
  };
  const fixture = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    items: [{ name: "dirt", slot: 37 }],
    blocks: supportBlocks,
  });
  const bot = asBot(fixture.bot);
  const result = detectEnvironmentalReflex(bot);
  assert.equal(result?.action, "safe_block");
  assert.equal(result?.waterBucket, undefined);
  assert.ok(result?.blockClutch);
  assert.equal(result?.blockClutch.itemName, "dirt");
  assert.ok(result?.blockClutch.target.equals(new Vec3(0, 19, 0)));
  assert.ok(result?.blockClutch.reference.equals(new Vec3(1, 19, 0)));
  assert.ok(result?.blockClutch.face.equals(new Vec3(-1, 0, 0)));
  assert.equal(result?.controls.stop, true);
  assert.equal(applyReflex(bot, result), true);
  assert.equal(fixture.calls.placeBlocks.length, 1);
  const placed = fixture.calls.placeBlocks[0];
  const reference = placed.reference as { name?: string; position?: Vec3 };
  assert.equal(reference.name, "stone");
  assert.ok(reference.position?.equals(new Vec3(1, 19, 0)));
  assert.ok(placed.face.equals(new Vec3(-1, 0, 0)));
  assert.ok(fixture.calls.equips.some((call) => call.name === "dirt"));
  assert.ok(
    fixture.events.indexOf("placeBlock") >
      fixture.events.findIndex((event) => event.startsWith("equip:")),
  );
  clearReflex(bot);
  assert.equal(fixture.calls.deactivate, 0);
  for (const [name, value] of fixture.controls)
    assert.equal(value, false, name);

  // No supported neighbor: no fake placement success, keep stop fallback.
  const noSupport = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    items: [{ name: "dirt", slot: 37 }],
    blocks: (p) => (Math.floor(p.y) <= 15 ? { name: "stone" } : { name: "air" }),
  });
  const noSupportResult = detectEnvironmentalReflex(asBot(noSupport.bot));
  assert.equal(noSupportResult?.blockClutch, undefined);
  assert.equal(noSupportResult?.controls.stop, true);
  assert.equal(applyReflex(asBot(noSupport.bot), noSupportResult), true);
  assert.equal(noSupport.calls.placeBlocks.length, 0);

  // Gravity/valuable blocks are not considered harmless disposable blocks.
  const sand = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    items: [{ name: "sand", slot: 37 }],
    blocks: supportBlocks,
  });
  assert.equal(
    detectEnvironmentalReflex(asBot(sand.bot))?.blockClutch,
    undefined,
  );

  // Missing placeBlock API keeps the steering/stopping fallback.
  const noPlace = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    items: [{ name: "dirt", slot: 37 }],
    blocks: supportBlocks,
  });
  Reflect.deleteProperty(noPlace.bot, "placeBlock");
  const noPlaceResult = detectEnvironmentalReflex(asBot(noPlace.bot));
  assert.equal(noPlaceResult?.blockClutch, undefined);
  assert.equal(noPlaceResult?.controls.stop, true);
  assert.equal(applyReflex(asBot(noPlace.bot), noPlaceResult), true);
  assert.equal(noPlace.calls.deactivate, 0);
});

test("controlled item work can disable falling block placement without disabling stop controls", () => {
  const fixture = fakeBot({
    position: new Vec3(0, 20, 0),
    velocity: new Vec3(0, -0.6, 0),
    onGround: false,
    items: [{ name: "dirt", slot: 37 }],
    blocks: (p) => {
      const y = Math.floor(p.y);
      if (p.x === 1 && p.z === 0 && y === 19) return { name: "stone" };
      if (y <= 15) return { name: "stone" };
      return { name: "air" };
    },
  });
  const bot = asBot(fixture.bot);
  const result = detectEnvironmentalReflex(bot, { allowBlockClutch: false });
  assert.equal(result?.action, "safe_block");
  assert.equal(result?.blockClutch, undefined);
  assert.equal(result?.controls.stop, true);
  assert.equal(applyReflex(bot, result), true);
  assert.equal(fixture.calls.placeBlocks.length, 0);
});

test("environment escape activates a water bucket before movement and cleans up", () => {
  const lava = fakeBot({
    position: new Vec3(0, 10, 0),
    items: [{ name: "water_bucket", slot: 36 }],
    blocks: (p) => (p.y < 10 ? { name: "lava" } : { name: "air" }),
  });
  const lavaBot = asBot(lava.bot);
  const lavaResult = detectEnvironmentalReflex(lavaBot);
  assert.equal(lavaResult?.kind, "lava");
  assert.equal(lavaResult?.action, "escape");
  assert.equal(lavaResult?.waterBucket, true);
  assert.ok(
    lavaResult?.controls.jump ||
      lavaResult?.controls.back ||
      lavaResult?.controls.left ||
      lavaResult?.controls.right ||
      lavaResult?.controls.forward,
  );
  const controller = createReflexController({ now: () => 100 });
  assert.equal(controller.check(lavaBot)?.waterBucket, true);
  assert.deepEqual(lava.calls.activate, [false]);
  const activateIndex = lava.events.indexOf("activate:hand");
  const firstControl = lava.events.findIndex((event) =>
    event.startsWith("control:"),
  );
  assert.ok(activateIndex >= 0 && firstControl > activateIndex);
  const down = lava.calls.looks.at(-1);
  assert.ok(down && down.pitch <= -Math.PI / 2 + 0.01);
  const held = [...lava.controls.entries()]
    .filter(([, value]) => value)
    .map(([name]) => name);
  assert.ok(held.length > 0);
  assert.equal(controller.check(lavaBot), undefined);
  assert.equal(lava.calls.activate.length, 1);
  lava.bot.blockAt = () => ({ name: "air" });
  assert.equal(controller.check(lavaBot), undefined);
  assert.equal(lava.calls.deactivate, 1);
  for (const name of held) assert.equal(lava.controls.get(name), false, name);

  const burning = fakeBot({
    position: new Vec3(0, 10, 0),
    onFire: true,
    items: [{ name: "water_bucket", slot: 36 }],
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  const burningBot = asBot(burning.bot);
  const burnResult = detectEnvironmentalReflex(burningBot);
  assert.equal(burnResult?.kind, "on_fire");
  assert.equal(burnResult?.action, "escape");
  assert.equal(burnResult?.waterBucket, true);
  assert.equal(applyReflex(burningBot, burnResult), true);
  assert.deepEqual(burning.calls.activate, [false]);
  const burnActivate = burning.events.indexOf("activate:hand");
  const burnControl = burning.events.findIndex((event) =>
    event.startsWith("control:"),
  );
  assert.ok(burnActivate >= 0 && burnControl > burnActivate);
  clearReflex(burningBot);
  assert.equal(burning.calls.deactivate, 1);
  for (const [name, value] of burning.controls)
    assert.equal(value, false, name);

  // No bucket: existing movement-only escape behavior is preserved.
  const bare = fakeBot({
    position: new Vec3(0, 10, 0),
    onFire: true,
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  const bareBot = asBot(bare.bot);
  const bareResult = detectEnvironmentalReflex(bareBot);
  assert.equal(bareResult?.action, "escape");
  assert.equal(bareResult?.waterBucket, undefined);
  assert.equal(applyReflex(bareBot, bareResult), true);
  assert.equal(bare.calls.activate.length, 0);
  clearReflex(bareBot);
  assert.equal(bare.calls.deactivate, 0);
});

test("water escape cancellation releases bucket and movement controls", () => {
  const fixture = fakeBot({
    position: new Vec3(0, 10, 0),
    onFire: true,
    items: [{ name: "water_bucket", slot: 36 }],
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  const bot = asBot(fixture.bot);
  let alive = true;
  const controller = createReflexController({ now: () => 1 });
  assert.equal(
    controller.check(bot, { active: () => alive })?.kind,
    "on_fire",
  );
  assert.deepEqual(fixture.calls.activate, [false]);
  assert.ok([...fixture.controls.values()].some(Boolean));
  alive = false;
  assert.equal(controller.check(bot, { active: () => alive }), undefined);
  assert.equal(fixture.calls.deactivate, 1);
  assert.equal(controller.current(bot), undefined);
  for (const [name, value] of fixture.controls)
    assert.equal(value, false, name);

  // Replacing an active water escape releases the bucket before new controls.
  const replacement = fakeBot({
    position: new Vec3(0, 10, 0),
    onFire: true,
    items: [{ name: "water_bucket", slot: 36 }],
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  const replacementBot = asBot(replacement.bot);
  const action = detectReflex(replacementBot);
  assert.equal(applyReflex(replacementBot, action), true);
  assert.equal(replacement.calls.activate.length, 1);
  const dodge: ReflexResult = {
    id: "projectile:arrow:override",
    kind: "projectile",
    action: "dodge",
    priority: REFLEX_PRIORITY.projectile,
    controls: { left: true },
    reason: "override",
  };
  assert.equal(applyReflex(replacementBot, dodge), true);
  assert.equal(replacement.calls.deactivate, 1);
  assert.equal(replacement.controls.get("left"), true);
  clearReflex(replacementBot);
  assert.equal(replacement.controls.get("left"), false);
});

test("guard keeps emergency spawn ahead of water reflex and leaves leases alone for on-fire escape", () => {
  const lava = fakeBot({
    items: [{ name: "water_bucket", slot: 36 }],
    blocks: (p) => (p.y < 0 ? { name: "lava" } : { name: "air" }),
  });
  let retreats = 0;
  const lavaWatch = guard(asBot(lava.bot), () => true, () => {
    retreats++;
  });
  lavaWatch.tick();
  assert.equal(lavaWatch.escaped(), true);
  assert.equal(retreats, 1);
  assert.equal(lava.calls.activate.length, 0);
  lavaWatch.close();

  const supervisor = createControlSupervisor();
  const moveLease = supervisor.acquire({ owner: "runner", category: "move" });
  const epoch = supervisor.epoch;
  const burning = fakeBot({
    position: new Vec3(0, 10, 0),
    onFire: true,
    items: [{ name: "water_bucket", slot: 36 }],
    blocks: (p) => (p.y < 10 ? { name: "stone" } : { name: "air" }),
  });
  const watch = guard(
    asBot(burning.bot),
    () => true,
    () => {
      retreats++;
    },
    undefined,
    undefined,
    undefined,
    { supervisor },
  );
  try {
    watch.tick();
    assert.equal(watch.reflex()?.kind, "on_fire");
    assert.equal(watch.reflex()?.waterBucket, true);
    assert.deepEqual(burning.calls.activate, [false]);
    assert.equal(retreats, 1);
    assert.equal(moveLease.ended, false);
    assert.equal(moveLease.endReason, undefined);
    assert.equal(supervisor.epoch, epoch);
    assert.equal(supervisor.holder("bot")?.owner, "runner");
  } finally {
    watch.close();
    moveLease.release();
    supervisor.close();
  }
  assert.equal(burning.calls.deactivate, 1);
  for (const [name, value] of burning.controls)
    assert.equal(value, false, name);
});
