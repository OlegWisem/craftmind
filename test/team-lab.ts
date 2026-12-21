import { Courtesy } from "../src/courtesy.ts";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { setTimeout as delay } from "node:timers/promises";
import { writeFileSync, statSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { Board, type Village, type Order } from "../src/village.ts";
import { executeOne } from "../src/village-worker.ts";
import { pos, type Box } from "../src/world.ts";
const dir = process.argv[2];
assert.match(dir, /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
process.chdir(dir);
assert.ok(statSync("console").isFIFO());
const properties = readFileSync("server.properties", "utf8");
assert.match(properties, /^server-ip=127\.0\.0\.1$/m);
assert.match(properties, /^server-port=25680$/m);
const cmd = async (s: string) => {
  writeFileSync("console", s + "\n");
  await delay(850);
};
const bots: mf.Bot[] = [];
async function connect(username: string) {
  const b = mf.createBot({
    host: "127.0.0.1",
    port: 25680,
    version: "26.1",
    username,
    auth: "offline",
  });
  bots.push(b);
  b.loadPlugin(pf.pathfinder);
  await new Promise<void>((ok, fail) => {
    b.once("spawn", ok);
    b.once("error", fail);
    b.once("kicked", (reason) => fail(Error(String(reason))));
  });
  await b.waitForChunksToLoad();
  return b;
}
const west: Box = [-20, -62, -6, -2, -55, 6],
  east: Box = [2, -62, -6, 20, -55, 6];
const transit: Box = [-8, -62, -6, 20, -55, 6];
const orders: Order[] = [
  {
    id: "stone",
    kind: "gather",
    product: "cobblestone",
    quantity: 3,
    priority: 10,
    area: west,
    locks: [],
    after: [],
    stock: {},
  },
  {
    id: "farm",
    kind: "farm",
    priority: 10,
    area: east,
    locks: [],
    after: [],
    stock: {},
    target: [10, -60, 0],
  },
  {
    id: "chest",
    kind: "deliver",
    product: "cobblestone",
    quantity: 3,
    priority: 8,
    area: west,
    locks: ["chest--5_-60_0"],
    after: ["stone"],
    stock: {},
    target: [-5, -60, 0],
  },
  {
    id: "lamp",
    kind: "repair",
    product: "torch",
    priority: 9,
    area: east,
    locks: [],
    after: ["farm"],
    stock: { torch: 1 },
    target: [9, -60, 2],
  },
  {
    id: "take",
    kind: "retrieve",
    product: "cobblestone",
    quantity: 2,
    priority: 7,
    area: transit,
    locks: ["chest--5_-60_0"],
    after: ["verify"],
    stock: { cobblestone: 2 },
    target: [-5, -60, 0],
  },
  {
    id: "verify",
    kind: "inspect",
    expected: "torch",
    priority: 9,
    area: east,
    locks: [],
    after: ["lamp", "chest"],
    stock: {},
    target: [9, -60, 2],
  },
];
const config: Village = {
  world: "lab",
  people: [
    {
      name: "LabMiner",
      areas: [west],
      skills: ["gather", "deliver"],
      minHealth: 14,
      minFood: 10,
      night: true,
    },
    {
      name: "LabFarmer",
      areas: [transit],
      skills: ["farm", "repair", "inspect", "retrieve"],
      minHealth: 16,
      minFood: 14,
      night: false,
    },
  ],
  orders,
  protected: [[-1, -64, 8, 1, 100, 10]],
};
const board = new Board("team.db"),
  second = new Board("team.db");
try {
  board.init(config, { torch: 1 });
  const miner = await connect("LabMiner"),
    farmer = await connect("LabFarmer");
  await cmd(
    "tp LabMiner -9.5 -60 0.5\ntp LabFarmer 8.5 -60 0.5\nfill -13 -60 -1 -13 -60 1 stone\nsetblock -5 -60 0 chest\nsetblock 10 -61 1 water\nsetblock 10 -61 0 farmland[moisture=7]\nsetblock 10 -60 0 wheat[age=7]\ngive LabFarmer wheat_seeds 2\ngive LabFarmer torch 1\ngive LabMiner iron_pickaxe",
  );
  const options = {
    dir,
    world: "lab",
    dimension: miner.game.dimension,
    zones: {
      protected: config.protected,
      quarry: [west],
      estate: [east, [-6, -61, -1, -4, -59, 1] as Box],
      forest: [],
    },
    active: () => true,
    retreat: () => {},
  };
  for (let i = 0; i < 4; i++) {
    const work = await Promise.allSettled([
      executeOne(miner, board, options),
      executeOne(farmer, second, options),
    ]);
    console.log("ROUND", i, work);
    if (work.some((w) => w.status === "rejected")) throw Error("worker failed");
    if (board.status().jobs.every((j) => j.status === "done")) break;
  }
  assert.equal(
    board.status().jobs.filter((j) => j.status === "done").length,
    6,
  );
  assert.equal(board.status().free.torch, 0);
  assert.equal(board.status().free.cobblestone, 1);
  assert.equal(
    farmer.inventory.items().find((i) => i.name === "cobblestone")?.count,
    2,
  );
  const chest = await miner.openContainer(miner.blockAt(pos([-5, -60, 0]))!);
  try {
    assert.equal(
      chest.containerItems().find((i) => i.name === "cobblestone")?.count,
      1,
    );
  } finally {
    chest.close();
  }
  await cmd(
    "execute if block 10 -60 0 wheat if block 9 -60 2 torch if block -13 -60 -1 air if block -13 -60 0 air if block -13 -60 1 air run say TEAM_WORLD_OK",
  );
  assert.match(readFileSync("test.log", "utf8"), /TEAM_WORLD_OK/);
  await cmd("tp LabMiner -2.5 -60 -3.5\ntp LabFarmer 0.5 -60 -3.5");
  const greeting = new Courtesy(miner, () => true);
  assert.ok(greeting.nearby().some((p) => p.username === "LabFarmer"));
  await farmer.look(0, 0, true);
  await delay(250);
  greeting.aiReply = async (text) => ({ reply: text === "привет" ? "ку" : "не торгую я занят" });
  assert.equal(miner.controlState.sneak, false);
  const replies: string[] = [];
  miner.chat = (text) => {
    replies.push(text);
  };
  greeting.message("[Амата] LabFarmer: привет", () => true, "mine", false);
  greeting.message(
    "[Амата] LabFarmer: Атлас, дай мне ресурсов",
    () => true,
    "mine",
    false,
  );
  await delay(50);
  await greeting.greet();
  assert.deepEqual(replies, ["не торгую я занят"]);
  console.log("GREET_OK");
  console.log(
    "TEAM_OK",
    board.status().jobs.map((j) => [j.order.id, j.worker, j.status]),
  );
} finally {
  for (const b of bots) b.quit();
  second.close();
  board.close();
}
