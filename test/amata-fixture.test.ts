import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { amata, waitForRandomTravel } from "../src/servers/amata.ts";
import { shouldStartRandomTravel } from "../src/profile.ts";

const icons = [
  "diamond", "apple", "torch", "bread", "iron_ingot", "gold_ingot",
  "emerald", "coal", "feather", "bone", "egg", "cookie", "flint",
  "brick", "paper", "stick",
];
const titles = {
  create: "Придумай свой код",
  confirm: "Повтори тот же код",
  login: "Введи свой код",
} as const;
type Stage = keyof typeof titles;

function fixtureBot(initialStage: Stage) {
  let stage: Stage | null = initialStage;
  const clicks: string[] = [];
  const bot: any = {
    username: "AmataFixture",
    health: 20,
    entity: { position: { x: 0, y: 64, z: 0, clone() { return { ...this }; } } },
    game: { dimension: "overworld" },
    currentWindow: undefined as any,
    refresh() {
      this.currentWindow = stage
        ? {
            title: titles[stage],
            slots: [
              ...Array(18).fill(null),
              ...icons.map((name) => ({ name, count: 1 })),
              ...Array(6).fill(null),
            ],
          }
        : undefined;
    },
    async clickWindow(slot: number) {
      const name = this.currentWindow?.slots[slot]?.name;
      if (!name) throw Error("empty slot");
      clicks.push(name);
      if (clicks.length % 4 === 0) {
        stage = stage === "create" ? "confirm" : null;
        this.refresh();
      }
    },
    chat(command: string) {
      if (command !== "/rtp") return;
      setTimeout(() => {
        this.entity.position = { x: 180, y: 67, z: 95, clone() { return { ...this }; } };
      }, 20);
    },
  };
  bot.refresh();
  return { bot, clicks };
}

test("disposable Amata onboarding registers, logs back in and confirms travel", async () => {
  const state = mkdtempSync(join(tmpdir(), "amata-fixture-"));
  const previous = process.env.CRAFTMIND_STATE_DIR;
  process.env.CRAFTMIND_STATE_DIR = state;
  try {
    const first = fixtureBot("create");
    await amata.authenticate!(first.bot, true);
    const saved = JSON.parse(readFileSync(join(state, "auth.json"), "utf8"));
    assert.equal(saved.username, "AmataFixture");
    assert.equal(saved.sequence.length, 4);
    assert.equal(new Set(saved.sequence).size, 4);
    assert.equal(first.bot.currentWindow, undefined);
    // Reconnect uses the saved login sequence rather than registering again.
    const reconnect = fixtureBot("login");
    await amata.authenticate!(reconnect.bot, false);
    assert.equal(JSON.stringify(reconnect.clicks.slice(-4)), JSON.stringify(saved.sequence));
    const start = reconnect.bot.entity.position.clone();
    await assert.rejects(
      waitForRandomTravel(reconnect.bot, start, "overworld", 120),
      /not confirmed/,
    );
    await amata.randomTravel!(reconnect.bot);
    assert.ok(
      Math.hypot(
        reconnect.bot.entity.position.x - start.x,
        reconnect.bot.entity.position.z - start.z,
      ) > 64,
    );
  } finally {
    if (previous === undefined) delete process.env.CRAFTMIND_STATE_DIR;
    else process.env.CRAFTMIND_STATE_DIR = previous;
  }
});

test("reconnect with saved landing zone or established home skips random travel", () => {
  const profile = {
    server: { randomTravel: true },
    zone: undefined,
  } as never;
  assert.equal(shouldStartRandomTravel(profile, undefined, false), true);
  const savedZone = { travel: [0, 0, 0, 1, 1, 1], home: [0, 0, 0] };
  assert.equal(shouldStartRandomTravel(profile, savedZone, false), false);
  const state = mkdtempSync(join(tmpdir(), "amata-home-"));
  const home = join(state, "home.json");
  writeFileSync(home, JSON.stringify({ claimed: true, site: { base: [1, 2, 3] } }));
  assert.equal(shouldStartRandomTravel(profile, undefined, existsSync(home)), false);
  assert.deepEqual(JSON.parse(readFileSync(home, "utf8")).site.base, [1, 2, 3]);
});
