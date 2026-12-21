// Explicit opt-in smoke test. Synthetic data only, no Minecraft connection.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Advisor } from "../src/advisor.ts";
import { Life, choices, type Options } from "../src/life.ts";

const life = new Life(),
  advisor = new Advisor({ maxCalls: 1 });
const snapshot: Options = {
  required: "finish",
  picks: 1,
  armor: ["iron_helmet", "iron_chestplate"],
  building: false,
  rebuilt: true,
  situation: {
    night: false,
    deep: false,
    home: true,
    carry: { torch: 10, poppy: 2, bread: 5 },
    bank: { oak_log: 8 },
    wood: "oak",
    slots: 20,
    lit: true,
    flowers: true,
    field: false,
    land: false,
    estate: false,
    forest: true,
    health: 20,
    food: 20,
    meals: 5,
    inventoryKnown: true,
  },
};
const available = choices(snapshot);
assert.ok(available.length > 1);
const started = Date.now();
let proposed = "";
const first = life.choose(snapshot, "before", async (data) => {
  const advice = await advisor.campaign(data);
  proposed = advice?.action ?? "";
  return advice;
});
assert.ok(life.status().planning);
while (life.status().planning && Date.now() - started < 97000) await delay(100);
assert.ok(available.includes(proposed), "no valid proposal");
const selected = life.choose(snapshot, "before");
assert.equal(selected, proposed);
assert.ok(life.goal);
console.log("BRAIN_OK", {
  first,
  selected,
  available,
  elapsed: Date.now() - started,
});
