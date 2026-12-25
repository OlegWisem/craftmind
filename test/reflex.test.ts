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
  const calls = {
    cleared: 0,
    activate: [] as boolean[],
    deactivate: 0,
    attacks: 0,
    pathQueries: 0,
    pathGoals: 0,
  };
  const self = {
    position: options.position ?? new Vec3(0, 0, 0),
    velocity: options.velocity ?? new Vec3(0, 0, 0),
    yaw: options.yaw ?? 0,
    onGround: options.onGround ?? true,
    height: 1.8,
    isInWater: options.isInWater ?? false,
    ...(options.isInLava ? { isInLava: true } : {}),
    ...(options.onFire ? { onFire: true } : {}),
    ...(options.elytraFlying ? { elytraFlying: true } : {}),
  };
  const entities = options.entities ?? {};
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
      slots: options.slots ?? [],
      items: () => options.items ?? [],
      selectedItem: options.heldItem ?? null,
    },
    blockAt: options.blocks ?? (() => ({ name: "air" })),
    world: { raycast: () => null },
    controlState: controls,
    setControlState(name: string, state: boolean) {
      controls.set(name, state);
      controlLog.push([name, state]);
    },
    clearControlStates() {
      calls.cleared++;
      for (const key of [...controls.keys()]) controls.set(key, false);
    },
    activateItem(offhand?: boolean) {
      calls.activate.push(!!offhand);
    },
    deactivateItem() {
      calls.deactivate++;
    },
    equip() {
      return Promise.resolve();
    },
    look() {
      return Promise.resolve();
    },
    lookAt() {
      return Promise.resolve();
    },
    entityAtCursor: () => undefined,
    attack() {
      calls.attacks++;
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
  return { bot, self, controls, controlLog, calls };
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
