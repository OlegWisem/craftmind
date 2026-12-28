// Live two-member exchange fixture: accepted ownership, competing claim
// rejection, destination capacity pressure with retryable failure, real item
// toss/pickup between connected Minecraft clients, provider disconnect and
// quarantined transfers, exact receipt rejection, and reconciliation after
// reconnect. Run via LAB_PORT=25680 bash lab/workshop-check --only --team-exchange
import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import {
  TeamBoard,
  type MemberIdentity,
  type TeamConfig,
} from "../src/team.ts";
import { slotRoom } from "../src/chest-transfer.ts";
import type { Box, Point } from "../src/world.ts";

const directory = process.argv[2];
assert.match(directory ?? "", /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
process.chdir(directory);
assert.ok(statSync("console").isFIFO());
const properties = readFileSync("server.properties", "utf8");
const port = Number(properties.match(/^server-port=(25679|25680)$/m)?.[1]);
assert.ok(port, "fixture server port missing");

const command = async (lines: string | string[], waitMs = 300) => {
  writeFileSync(
    "console",
    (Array.isArray(lines) ? lines.join("\n") : lines) + "\n",
  );
  await delay(waitMs);
};

async function until<T>(
  check: () => T | undefined | false | Promise<T | undefined | false>,
  label: string,
  timeoutMs = 12000,
  intervalMs = 50,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(intervalMs);
  }
  throw Error("timed out waiting for " + label);
}

const area: Box = [-8, -61, -6, 12, -54, 8];
const alphaHome: Point = [0, -60, 2];
const betaHome: Point = [4, -60, 2];
const rivalHome: Point = [8, -60, 2];

const config: TeamConfig = {
  version: 1,
  teamId: "exchange-lab",
  world: "exchange-lab",
  members: [
    {
      name: "LabAlpha",
      profileId: "profile-lab-alpha",
      privateStateKey: "state-lab-alpha",
      role: "gatherer",
      skills: ["gather", "deliver", "inspect"],
      areas: [area],
      home: alphaHome,
      dimension: "overworld",
      minHealth: 10,
      minFood: 8,
      night: true,
    },
    {
      name: "LabBeta",
      profileId: "profile-lab-beta",
      privateStateKey: "state-lab-beta",
      role: "builder",
      skills: ["build", "deliver", "inspect"],
      areas: [area],
      home: betaHome,
      dimension: "overworld",
      minHealth: 10,
      minFood: 8,
      night: true,
    },
    {
      name: "LabRival",
      profileId: "profile-lab-rival",
      privateStateKey: "state-lab-rival",
      role: "builder",
      skills: ["build", "inspect"],
      areas: [area],
      home: rivalHome,
      dimension: "overworld",
      minHealth: 10,
      minFood: 8,
      night: true,
    },
  ],
  access: { owners: ["LabOwner"], authorized: [], allowGuestChat: false },
  shared: { editAreas: [area], protectedAreas: [], chests: [], overlapGap: 0 },
  policy: {
    allowSharedEdits: true,
    allowTransfers: true,
    allowLoans: true,
    allowExchange: true,
    maxTransferQuantity: 64,
    maxOfferQuantity: 64,
    maxLoanQuantity: 16,
    taskLeaseMs: 20000,
    memberTimeoutMs: 30000,
    transferTtlMs: 20000,
    reservationTtlMs: 20000,
    offerTtlMs: 20000,
    maxTasksPerPlan: 24,
    maxTotalTasks: 64,
    maxActiveTransfers: 8,
    maxOffers: 16,
    maxReservations: 16,
  },
  coordinator: {
    eligibleRoles: ["coordinator", "builder", "gatherer"],
    preferred: ["LabAlpha", "LabBeta", "LabRival"],
    leaseMs: 5000,
  },
};

const dbFile = "exchange-team.db";
const board = new TeamBoard(dbFile);
board.init(config, {});

const identities: Record<string, MemberIdentity> = Object.fromEntries(
  config.members.map((member) => [
    member.name,
    { name: member.name, profileId: member.profileId },
  ]),
);
const alphaId = identities.LabAlpha!;
const betaId = identities.LabBeta!;
const rivalId = identities.LabRival!;

function heartbeat(board: TeamBoard, name: string, position: Point) {
  const member = config.members.find((entry) => entry.name === name)!;
  board.registerMember({
    name: member.name,
    profileId: member.profileId,
    privateStateKey: member.privateStateKey,
  });
  board.heartbeat({
    name: member.name,
    profileId: member.profileId,
    privateStateKey: member.privateStateKey,
    health: 20,
    food: 20,
    night: false,
    position,
    dimension: "overworld",
    busy: false,
  });
}

for (const [name, at] of [
  ["LabAlpha", alphaHome],
  ["LabBeta", betaHome],
  ["LabRival", rivalHome],
] as const)
  heartbeat(board, name, at);

const bots: mf.Bot[] = [];
async function connect(username: string) {
  const bot = mf.createBot({
    host: "127.0.0.1",
    port,
    version: "26.1",
    username,
    auth: "offline",
  });
  bots.push(bot);
  bot.loadPlugin(pf.pathfinder);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("connect timeout " + username)), 30000);
    bot.once("spawn", () => {
      clearTimeout(timer);
      resolve();
    });
    bot.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  await bot.waitForChunksToLoad().catch(() => {});
  return bot;
}

const itemCount = (bot: mf.Bot, name: string) =>
  bot.inventory
    .items()
    .filter((item) => item.name === name)
    .reduce((sum, item) => sum + item.count, 0);
const roomFor = (bot: mf.Bot, name: string) =>
  slotRoom(
    bot.inventory.items() as never,
    { name },
    bot.inventory.emptySlotCount(),
    64,
  );
const receipt = (
  transferId: string,
  item: string,
  count: number,
  sourceBefore: number,
  sourceAfter: number,
  destinationBefore: number,
  destinationAfter: number,
  destinationCapacity: number | undefined,
  evidence: string,
) => ({
  transferId,
  item,
  count,
  sourceBefore,
  sourceAfter,
  destinationBefore,
  destinationAfter,
  ...(destinationCapacity !== undefined ? { destinationCapacity } : {}),
  observedAt: Date.now(),
  evidence,
});

async function moveNear(bot: mf.Bot, at: Point) {
  await bot.pathfinder.goto(
    new pf.goals.GoalNear(at[0] + 0.5, at[1], at[2] + 0.5, 0.35),
  );
  await delay(180);
}

async function tossAndPickup(
  giver: mf.Bot,
  receiver: mf.Bot,
  itemName: string,
  count: number,
) {
  const beforeGiver = itemCount(giver, itemName);
  const beforeReceiver = itemCount(receiver, itemName);
  const stack = giver.inventory
    .items()
    .find((item) => item.name === itemName && item.count >= count);
  assert.ok(stack, `giver lacks ${count} ${itemName}`);
  await giver.lookAt(receiver.entity.position.offset(0, 1.2, 0), true);
  await delay(120);
  await giver.tossStack(stack);
  await delay(150);
  // Leave pickup range before the server's item delay expires so the drop is
  // collected by the intended member, not returned to the giver.
  giver.setControlState("back", true);
  await delay(700);
  giver.setControlState("back", false);
  const drop = await until(
    () =>
      Object.values(receiver.entities).find(
        (entity: any) =>
          entity.name === "item" &&
          entity.isValid &&
          entity.getDroppedItem()?.name === itemName &&
          entity.position.distanceTo(receiver.entity.position) < 9,
      ),
    `${itemName} drop visible to receiver`,
  );
  await receiver.pathfinder.goto(
    new pf.goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.8),
  );
  await until(
    () => itemCount(receiver, itemName) === beforeReceiver + count,
    `receiver picks up ${count} ${itemName}`,
    8000,
  );
  await delay(250);
  assert.equal(
    itemCount(giver, itemName),
    beforeGiver - count,
    `giver ${itemName} count changed by exactly the exchange`,
  );
}

let alpha: mf.Bot | undefined;
let beta: mf.Bot | undefined;
let reconnectedAlpha: mf.Bot | undefined;
let secondBoard: TeamBoard | undefined;
try {
  alpha = await connect("LabAlpha");
  beta = await connect("LabBeta");
  await moveNear(alpha, alphaHome);
  await moveNear(beta, betaHome);
  heartbeat(board, "LabAlpha", alphaHome);
  heartbeat(board, "LabBeta", betaHome);
  heartbeat(board, "LabRival", rivalHome);

  // Fixture inventory: both bots have exchange stock, Beta is completely full
  // (35 dirt stacks plus one cobblestone) so the incoming planks need a slot.
  await command(
    [
      "difficulty peaceful",
      "gamerule minecraft:spawn_mobs false",
      "gamerule minecraft:advance_time false",
      "time set noon",
      "fill -4 -60 -2 10 -56 6 air",
      "clear LabAlpha",
      "clear LabBeta",
      "tp LabAlpha 0.5 -60 2.5",
      "tp LabBeta 4.5 -60 2.5",
      "give LabAlpha oak_planks 2",
      "give LabBeta cobblestone 1",
      ...Array.from({ length: 35 }, () => "give LabBeta dirt 64"),
      "kill @e[type=!player]",
    ],
    1400,
  );
  await alpha.waitForChunksToLoad().catch(() => {});
  await beta.waitForChunksToLoad().catch(() => {});
  await until(
    () =>
      itemCount(alpha!, "oak_planks") === 2 &&
      itemCount(beta!, "cobblestone") === 1 &&
      itemCount(beta!, "dirt") === 35 * 64 &&
      beta!.inventory.emptySlotCount() === 0,
    "fixture inventories",
  );

  // Ownership: competing claims for the same accepted exchange have one owner.
  const offer = board.createOffer({
    id: "exchange-live",
    kind: "exchange",
    from: alphaId,
    items: { oak_planks: 2 },
    want: { cobblestone: 1 },
    note: "live member exchange with capacity pressure",
  });
  assert.equal(board.acceptOffer("exchange-live", betaId).acceptedBy, "LabBeta");
  assert.throws(
    () => board.acceptOffer("exchange-live", rivalId),
    /already accepted/,
  );
  assert.throws(
    () => board.acceptOffer("exchange-live", alphaId),
    /already accepted/,
  );

  // Both physical legs are planned up front. The plank leg demands capacity.
  const plankPlan = board.planTransfer({
    id: "exchange-planks",
    provider: alphaId,
    receiver: betaId,
    item: "oak_planks",
    count: 2,
    source: { kind: "member", member: "LabAlpha" },
    destination: { kind: "member", member: "LabBeta" },
    preconditions: { sourceAtLeast: 2, destinationCapacity: 2 },
  })!;
  assert.ok(plankPlan?.token);
  const cobblePlan = board.planTransfer({
    id: "exchange-cobble",
    provider: betaId,
    receiver: alphaId,
    item: "cobblestone",
    count: 1,
    source: { kind: "member", member: "LabBeta" },
    destination: { kind: "member", member: "LabAlpha" },
    preconditions: { sourceAtLeast: 1, destinationCapacity: 1 },
  })!;
  assert.ok(cobblePlan?.token);
  const alphaCobbleRoomBefore = roomFor(alpha, "cobblestone");
  const betaPlankRoomBefore = roomFor(beta, "oak_planks");
  assert.equal(betaPlankRoomBefore, 0, "destination inventory must start full");
  const fullReceipt = receipt(
    "exchange-planks",
    "oak_planks",
    2,
    itemCount(alpha, "oak_planks"),
    itemCount(alpha, "oak_planks"),
    itemCount(beta, "oak_planks"),
    itemCount(beta, "oak_planks"),
    betaPlankRoomBefore,
    "receiver inventory full; nothing moved",
  );
  const retry = board.failTransfer({
    transferId: "exchange-planks",
    token: plankPlan.token,
    provider: alphaId,
    receiver: betaId,
    reason: "destination inventory full",
    retryable: true,
    receipt: fullReceipt,
  });
  assert.equal(retry.status, "open");
  assert.equal(board.status().transfers.find((t) => t.id === "exchange-planks")!.status, "open");

  // Free one slot on Beta, then perform both real member-to-member pickups.
  await command("clear LabBeta minecraft:dirt 64", 450);
  await until(() => beta!.inventory.emptySlotCount() >= 1, "freed Beta slot");
  const betaPlankRoomAfter = roomFor(beta!, "oak_planks");
  assert.ok(betaPlankRoomAfter >= 2);
  await moveNear(alpha, alphaHome);
  await moveNear(beta, betaHome);
  await tossAndPickup(beta, alpha, "cobblestone", 1);
  await moveNear(alpha, alphaHome);
  await moveNear(beta, betaHome);
  await tossAndPickup(alpha, beta, "oak_planks", 2);
  assert.equal(itemCount(alpha, "oak_planks"), 0);
  assert.equal(itemCount(alpha, "cobblestone"), 1);
  assert.equal(itemCount(beta, "oak_planks"), 2);
  assert.equal(itemCount(beta, "cobblestone"), 0);

  // Interruption after physical movement, before settlement: halt the team,
  // disconnect and reconnect the provider, and open a fresh board connection.
  board.haltTeam({ actor: "LabOwner", reason: "exchange interruption" });
  const ended = new Promise<void>((resolve) =>
    alpha!.once("end", () => resolve()),
  );
  alpha!.quit();
  await Promise.race([ended, delay(4000)]);
  await delay(600);
  reconnectedAlpha = await connect("LabAlpha");
  await reconnectedAlpha.waitForChunksToLoad().catch(() => {});
  await until(
    () =>
      itemCount(reconnectedAlpha!, "cobblestone") === 1 &&
      itemCount(reconnectedAlpha!, "oak_planks") === 0,
    "reconnected provider inventory persisted",
  );
  heartbeat(board, "LabAlpha", alphaHome);
  secondBoard = new TeamBoard(dbFile);
  assert.equal(
    secondBoard.status().transfers.find((t) => t.id === "exchange-planks")!.status,
    "review",
  );
  assert.equal(
    secondBoard.status().transfers.find((t) => t.id === "exchange-cobble")!.status,
    "review",
  );

  const plankReceipt = receipt(
    "exchange-planks",
    "oak_planks",
    2,
    2,
    0,
    0,
    2,
    betaPlankRoomAfter,
    "observed Alpha planks 2->0 and Beta planks 0->2 after reconnect",
  );
  const cobbleReceipt = receipt(
    "exchange-cobble",
    "cobblestone",
    1,
    1,
    0,
    0,
    1,
    alphaCobbleRoomBefore,
    "observed Beta cobblestone 1->0 and Alpha cobblestone 0->1",
  );
  // A wrong physical delta is rejected before any settlement is posted.
  assert.throws(
    () =>
      secondBoard!.reconcileTransfer({
        transferId: "exchange-planks",
        provider: alphaId,
        receiver: betaId,
        outcome: "moved",
        evidence: "bad delta attempt",
        receipt: { ...plankReceipt, sourceAfter: 1 },
      }),
    /receipt source delta mismatch/,
  );
  assert.equal(
    secondBoard.status().transfers.find((t) => t.id === "exchange-planks")!.status,
    "review",
  );
  const settledPlanks = secondBoard.reconcileTransfer({
    transferId: "exchange-planks",
    provider: alphaId,
    receiver: betaId,
    outcome: "moved",
    evidence: "reconciled exact plank inventory after reconnect",
    receipt: plankReceipt,
  });
  const settledCobble = secondBoard.reconcileTransfer({
    transferId: "exchange-cobble",
    provider: betaId,
    receiver: alphaId,
    outcome: "moved",
    evidence: "reconciled exact cobblestone inventory after reconnect",
    receipt: cobbleReceipt,
  });
  assert.equal(settledPlanks.status, "confirmed");
  assert.equal(settledPlanks.confirmedCount, 2);
  assert.equal(settledCobble.status, "confirmed");
  assert.equal(settledCobble.confirmedCount, 1);
  assert.equal(secondBoard.status().stock.oak_planks ?? 0, 0);
  assert.equal(secondBoard.status().stock.cobblestone ?? 0, 0);
  secondBoard.resumeTeam({ actor: "LabOwner", reason: "settlement complete" });

  // Authoritative server inventories and client observations agree.
  await command(
    [
      "data get entity LabAlpha Inventory",
      "data get entity LabBeta Inventory",
    ],
    900,
  );
  const serverLog = readFileSync("test.log", "utf8");
  const lastData = (name: string) =>
    serverLog
      .split(/\r?\n/)
      .filter((line) => line.includes(`${name} has the following entity data`))
      .at(-1) ?? "";
  const countInData = (line: string, item: string) => {
    const entries = line.match(/\{[^{}]*id:\s*"minecraft:[^"]+"[^{}]*\}/g) ?? [];
    return entries
      .filter((entry) => entry.includes(`minecraft:${item}`))
      .reduce((sum, entry) => {
        const count = entry.match(/count:\s*(\d+)/i);
        return sum + (count ? Number(count[1]) : 0);
      }, 0);
  };
  const alphaData = lastData("LabAlpha");
  const betaData = lastData("LabBeta");
  assert.equal(countInData(alphaData, "oak_planks"), 0, alphaData.slice(-300));
  assert.equal(countInData(alphaData, "cobblestone"), 1, alphaData.slice(-300));
  assert.equal(countInData(betaData, "oak_planks"), 2, betaData.slice(-300));
  assert.equal(countInData(betaData, "cobblestone"), 0, betaData.slice(-300));

  const finalOffer = secondBoard.status().offers.find((entry) => entry.id === offer.id);
  console.log(
    "TEAM_EXCHANGE_OK",
    JSON.stringify({
      offerId: offer.id,
      acceptedBy: finalOffer?.acceptedBy ?? null,
      competingClaimRejected: true,
      destinationCapacityBefore: betaPlankRoomBefore,
      destinationCapacityAfter: betaPlankRoomAfter,
      retryableFailure: retry.lastError,
      interruptedProviderReconnected: true,
      badReceiptRejected: true,
      settlement: {
        planks: settledPlanks.status,
        cobble: settledCobble.status,
      },
      inventories: {
        LabAlpha: {
          oak_planks: itemCount(reconnectedAlpha, "oak_planks"),
          cobblestone: itemCount(reconnectedAlpha, "cobblestone"),
        },
        LabBeta: {
          oak_planks: itemCount(beta!, "oak_planks"),
          cobblestone: itemCount(beta!, "cobblestone"),
        },
      },
    }),
  );
} finally {
  try {
    alpha?.quit();
  } catch {}
  try {
    reconnectedAlpha?.quit();
  } catch {}
  try {
    beta?.quit();
  } catch {}
  await delay(300);
  try {
    secondBoard?.close();
  } catch {}
  try {
    board.close();
  } catch {}
}
