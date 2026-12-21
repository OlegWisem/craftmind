import test from "node:test";
import assert from "node:assert/strict";
import {
  isOwnGrave,
  labels,
  componentText,
  entityTexts,
} from "../src/graves.ts";

test("only the player's own grave label is accepted", () => {
  assert.equal(isOwnGrave("Могила atlas", "atlas"), true);
  assert.equal(isOwnGrave("Могила  ATLAS ", "atlas"), true);
  assert.equal(isOwnGrave("§cМогила atlas", "atlas"), true);
  assert.equal(isOwnGrave("Могила игрока atlas", "atlas"), true);
  assert.equal(isOwnGrave("Могила OtherPlayer", "atlas"), false);
  assert.equal(isOwnGrave("Могила atlas_2", "atlas_2"), true);
  assert.equal(isOwnGrave("Могила atlas_2", "atlas"), false);
  assert.equal(isOwnGrave("Просто табличка", "atlas"), false);
});

test("text_display metadata is decoded into a single readable label", () => {
  assert.equal(
    labels({ text: "Могила ", extra: [{ text: "atlas" }] }),
    "Могила atlas",
  );
  assert.equal(labels(["Могила", "atlas"]), "Могила atlas");
  assert.equal(componentText("§aМогила atlas"), "Могила atlas");
  assert.deepEqual(
    entityTexts({ metadata: ["Могила atlas", null, { text: "" }] }),
    ["Могила atlas"],
  );
});

import { HomesteadBot } from "../src/homestead.ts";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
test("never waste experience in water, near a recent attack or if aim changed", async () => {
  const bottle = { name: "experience_bottle", count: 1 };
  let water = true,
    aims = 0,
    throws = 0;
  const b = {
    entity: { onGround: true, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 },
    inventory: { items: () => [bottle] },
    heldItem: bottle,
    blockAt: (p: Vec3) =>
      p.y < 64 ? { boundingBox: "block" } : { name: water ? "water" : "air" },
    equip: async () => {},
    look: async () => {
      aims++;
    },
    activateItem: () => throws++,
    deactivateItem: () => {},
  };
  const home = new HomesteadBot(b as unknown as Bot, () => true);
  await home.breakExperienceBottles();
  assert.equal(aims, 0);
  water = false;
  await home.breakExperienceBottles();
  assert.equal(aims, 1);
  home.life.risk.playerAttack(b.entity.position);
  await home.breakExperienceBottles();
  assert.equal(aims, 1);
  assert.equal(throws, 0);
});

import { recentGrave } from "../src/graves.ts";

test("automatic recovery ignores old graves and recent attacks", () => {
  const death = new Vec3(0, 15, 0);
  const graves = [15, 4, 1].map((x) => ({
    chest: new Vec3(x, 15, 0),
    sign: new Vec3(x + 0.5, 16.7, 0.5),
  }));
  assert.equal(
    recentGrave(graves, death, () => false),
    graves[2],
  );
  assert.equal(
    recentGrave(graves, death, (p) => p.x <= 4),
    undefined,
  );
  assert.equal(isOwnGrave("не могила atlas", "atlas"), false);
  assert.equal(isOwnGrave("Могила atlas Могила guest", "atlas"), false);
});

test("no substitute chest, stale label, attack or stop during aim can open a grave", async () => {
  const chest = new Vec3(-136, 15, 141);
  const sign = chest.offset(0.5, 1.7, 0.5);
  let present = false,
    opens = 0,
    safe = true;
  const display = {
    name: "text_display",
    position: sign,
    isValid: true,
    metadata: ["Могила atlas"],
  };
  const b = {
    username: "atlas",
    entity: { position: chest.offset(1, 0, 0) },
    entities: { display },
    inventory: { slots: [] },
    blockAt: (p: Vec3) => ({
      name:
        (present && p.equals(chest)) || p.equals(chest.offset(1, 0, 0))
          ? "chest"
          : "air",
    }),
    lookAt: async () => {
      display.isValid = false;
    },
    openChest: async () => {
      opens++;
      throw Error("opened");
    },
  };
  const home = new HomesteadBot(b as unknown as Bot, () => true);
  assert.equal(home.ownGraves()[0].chest, undefined);
  present = true;
  assert.ok(home.ownGraves()[0].chest?.equals(chest));
  await assert.rejects(home.recoverGrave(chest, sign), /label changed/);
  display.isValid = true;
  b.lookAt = async () => {
    safe = false;
  };
  await assert.rejects(
    home.recoverGrave(chest, sign, () => safe),
    /stopped/,
  );
  b.lookAt = async () => {
    home.halted = true;
  };
  await assert.rejects(home.recoverGrave(chest, sign), /stopped/);
  assert.equal(opens, 0);
  assert.equal(home.halted, true);
});
