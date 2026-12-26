// Isolated 3-team-agent + owner multi-client collaboration lab.
// Run only through lab/multi-bot-check so all state is disposable.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import {
  TeamBoard,
  type MemberIdentity,
  type TeamConfig,
  type TaskInput,
} from "../src/team.ts";
import { KnowledgeStore } from "../src/team-knowledge.ts";
import type { TeamBlueprintCell } from "../src/team-runtime.ts";
import type { Box, Point } from "../src/world.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = process.argv[2];
assert.match(dir ?? "", /^\/tmp\/multibot-lab\.[a-zA-Z0-9]+$/);
process.chdir(dir);
assert.ok(statSync("console").isFIFO());
const properties = readFileSync("server.properties", "utf8");
assert.match(properties, /^server-ip=127\.0\.0\.1$/m);
assert.match(properties, /^server-port=25684$/m);
const port = 25684;
const stateDir = resolve(dir, "team-state");

const cmd = async (lines: string | string[], waitMs = 800) => {
  writeFileSync(
    "console",
    (Array.isArray(lines) ? lines.join("\n") : lines) + "\n",
  );
  await delay(waitMs);
};

const log = (kind: string, data: Record<string, unknown>) =>
  console.log(kind, JSON.stringify(data));

function waitFor(
  condition: () => boolean,
  label: string,
  timeoutMs = 15000,
  intervalMs = 100,
) {
  return (async () => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (condition()) return;
      await delay(intervalMs);
    }
    assert.fail(`timed out waiting for ${label}`);
  })();
}

// ---------------------------------------------------------------------------
// Team policy, areas, blueprint and shared plan
// ---------------------------------------------------------------------------
const westEdit: Box = [-16, -62, -3, -10, -57, 3];
const depotEdit: Box = [-8, -62, -3, -2, -57, 3];
const eastEdit: Box = [5, -62, -6, 22, -54, 10];
const protectedArea: Box = [25, -64, 20, 29, -55, 26];
const gatherArea: Box = [-14, -61, -2, -10, -58, 2];
const scoutArea: Box = [-16, -61, -2, -14, -58, 2];
const depotArea: Box = [-7, -61, -2, -3, -58, 2];
const chestPoint: Point = [-5, -60, 0];
const floorArea: Box = [10, -60, 0, 14, -60, 4];
const westWallArea: Box = [10, -59, 0, 11, -58, 4];
const eastWallArea: Box = [13, -59, 0, 14, -58, 4];
const centerWallArea: Box = [12, -59, 0, 12, -58, 4];
const roofArea: Box = [10, -57, 0, 14, -57, 4];
const crownArea: Box = [11, -56, 1, 13, -56, 3];
const stepsArea: Box = [9, -60, 2, 9, -58, 4];

const base: Point = [10, -60, 0];
const blueprintCells: TeamBlueprintCell[] = [];
const pushCell = (x: number, y: number, z: number, name: string, section: string) =>
  blueprintCells.push({ at: [x, y, z], name, section });
for (let x = 0; x < 5; x++)
  for (let z = 0; z < 5; z++)
    pushCell(base[0] + x, base[1], base[2] + z, "oak_planks", "floor");
for (let y = 1; y <= 2; y++)
  for (let x = 0; x < 5; x++)
    for (let z = 0; z < 5; z++) {
      const perimeter = x === 0 || x === 4 || z === 0 || z === 4;
      if (!perimeter) continue;
      if (x === 2 && z === 0) continue; // open doorway
      const section = x <= 1 ? "frame-west" : x >= 3 ? "frame-east" : "frame-center";
      const corner = (x === 0 || x === 4) && (z === 0 || z === 4);
      const window = y === 2 && ((x === 0 && z === 2) || (x === 4 && z === 2));
      const name = corner ? "oak_log" : window ? "glass_pane" : "oak_planks";
      pushCell(base[0] + x, base[1] + y, base[2] + z, name, section);
    }
for (let x = 0; x < 5; x++)
  for (let z = 0; z < 5; z++)
    pushCell(base[0] + x, base[1] + 3, base[2] + z, "oak_planks", "roof");
for (let x = 1; x <= 3; x++)
  for (let z = 1; z <= 3; z++)
    pushCell(base[0] + x, base[1] + 4, base[2] + z, "cobblestone", "crown");
// Permanent exterior access steps keep the pitched roof reachable without
// leaving owned temporary scaffolds behind.
pushCell(base[0] - 1, base[1], base[2] + 2, "oak_planks", "access-steps");
pushCell(base[0] - 1, base[1] + 1, base[2] + 3, "oak_planks", "access-steps");
pushCell(base[0] - 1, base[1] + 2, base[2] + 4, "oak_planks", "access-steps");
assert.equal(blueprintCells.length, 92);

const planTasks: TaskInput[] = [
  {
    id: "scout-log",
    kind: "scout",
    expected: "oak_log",
    target: [-15, -60, 0],
    area: scoutArea,
    skills: ["scout"],
    priority: 18,
  },
  {
    id: "gather-dirt",
    kind: "gather",
    product: "dirt",
    quantity: 3,
    area: gatherArea,
    skills: ["gather"],
    priority: 16,
  },
  {
    id: "deliver-dirt",
    kind: "deliver",
    product: "dirt",
    quantity: 3,
    target: chestPoint,
    area: depotArea,
    skills: ["deliver"],
    after: ["gather-dirt"],
    reservations: { chests: ["depot"] },
    priority: 14,
  },
  {
    id: "retrieve-dirt",
    kind: "retrieve",
    product: "dirt",
    quantity: 3,
    target: chestPoint,
    area: depotArea,
    skills: ["retrieve"],
    worker: "LabBuilder",
    after: ["deliver-dirt"],
    reservations: { stock: { dirt: 3 }, chests: ["depot"] },
    priority: 35,
  },
  {
    id: "build-floor",
    kind: "build",
    project: "waystation",
    section: "floor",
    area: floorArea,
    skills: ["build"],
    worker: "LabHelper",
    priority: 40,
  },
  {
    id: "build-frame-west",
    kind: "build",
    project: "waystation",
    section: "frame-west",
    area: westWallArea,
    skills: ["build"],
    after: ["build-floor"],
    priority: 30,
  },
  {
    id: "build-frame-east",
    kind: "build",
    project: "waystation",
    section: "frame-east",
    area: eastWallArea,
    skills: ["build"],
    after: ["build-floor"],
    priority: 30,
  },
  {
    id: "build-frame-center",
    kind: "build",
    project: "waystation",
    section: "frame-center",
    area: centerWallArea,
    skills: ["build"],
    after: ["build-floor"],
    priority: 26,
  },
  {
    id: "build-steps",
    kind: "build",
    project: "waystation",
    section: "access-steps",
    area: stepsArea,
    skills: ["build"],
    after: ["build-frame-west"],
    priority: 28,
  },
  {
    id: "build-roof",
    kind: "build",
    project: "waystation",
    section: "roof",
    area: roofArea,
    skills: ["build"],
    after: ["build-frame-west", "build-frame-east", "build-frame-center", "build-steps"],
    priority: 20,
  },
  {
    id: "build-crown",
    kind: "build",
    project: "waystation",
    section: "crown",
    area: crownArea,
    skills: ["build"],
    after: ["build-roof", "retrieve-dirt"],
    priority: 15,
  },
];

const teamConfig: TeamConfig = {
  version: 1,
  teamId: "multibot-lab",
  world: "multibot-lab",
  members: [
    {
      name: "LabMiner",
      profileId: "profile-lab-miner",
      privateStateKey: "state-lab-miner",
      role: "gatherer",
      skills: ["gather", "deliver", "scout", "inspect", "coordinate"],
      areas: [westEdit, depotEdit],
      home: [-12, -60, 0],
      dimension: "overworld",
      minHealth: 10,
      minFood: 8,
      night: true,
      chat: { persona: "steady miner", language: "en", radius: 64, enabled: true },
    },
    {
      name: "LabBuilder",
      profileId: "profile-lab-builder",
      privateStateKey: "state-lab-builder",
      role: "builder",
      skills: ["build", "retrieve", "inspect", "coordinate"],
      areas: [eastEdit, depotEdit, westEdit],
      home: [8, -60, 2],
      dimension: "overworld",
      minHealth: 10,
      minFood: 8,
      night: true,
      chat: { persona: "careful builder", language: "en", radius: 64, enabled: true },
    },
    {
      name: "LabHelper",
      profileId: "profile-lab-helper",
      privateStateKey: "state-lab-helper",
      role: "coordinator",
      skills: ["build", "inspect", "coordinate"],
      areas: [eastEdit],
      home: [8, -60, 5],
      dimension: "overworld",
      minHealth: 10,
      minFood: 8,
      night: true,
      chat: { persona: "calm coordinator", language: "en", radius: 64, enabled: true },
    },
  ],
  access: { owners: ["LabOwner"], authorized: [], allowGuestChat: false },
  shared: {
    editAreas: [westEdit, depotEdit, eastEdit],
    protectedAreas: [protectedArea],
    chests: [{ id: "depot", position: chestPoint, dimension: "overworld" }],
    overlapGap: 0,
  },
  policy: {
    allowSharedEdits: true,
    allowTransfers: true,
    allowLoans: true,
    allowExchange: true,
    maxTransferQuantity: 64,
    maxOfferQuantity: 64,
    maxLoanQuantity: 16,
    taskLeaseMs: 20000,
    memberTimeoutMs: 3000,
    transferTtlMs: 5000,
    reservationTtlMs: 5000,
    offerTtlMs: 5000,
    maxTasksPerPlan: 24,
    maxTotalTasks: 64,
    maxActiveTransfers: 16,
    maxOffers: 16,
    maxReservations: 16,
  },
  coordinator: {
    eligibleRoles: ["coordinator", "builder", "gatherer"],
    preferred: ["LabHelper", "LabBuilder", "LabMiner"],
    leaseMs: 3500,
  },
  chat: {
    rolePriority: ["owner", "coordinator", "builder", "gatherer", "crafter", "scout"],
  },
};

const configFile = join(dir, "team-config.json");
const runtimeFile = join(dir, "team-runtime.json");
writeFileSync(configFile, JSON.stringify(teamConfig, null, 2));
writeFileSync(
  runtimeFile,
  JSON.stringify(
    {
      server: {
        host: "127.0.0.1",
        port,
        version: "26.1",
        auth: "offline",
      },
      stateDir,
      heartbeatMs: 500,
      taskLeaseMs: 20000,
      blueprint: { project: "waystation", cells: blueprintCells },
      chatOptions: {
        conversationTtlMs: 20000,
        presenceTimeoutMs: 2500,
        fragmentWindowMs: 150,
        maxRounds: 4,
        maxBotMessagesPerMinute: 40,
        maxRepliesPerMinute: 40,
      },
      replyText: {
        LabMiner: "LabMiner ready: mining.",
        LabBuilder: "LabBuilder ready: building.",
        LabHelper: "LabHelper ready: coordinating.",
      },
      announceTaskDone: true,
      pollMs: 150,
    },
    null,
    2,
  ),
);

const board = new TeamBoard(join(stateDir, "team.db"));
board.init(teamConfig, {});
board.pauseTeam(true, { actor: "LabOwner", reason: "fixture setup" });
board.addPlan({
  id: "waystation-plan",
  title: "Shared original waystation hut",
  priority: 10,
  createdBy: "LabHelper",
  tasks: planTasks,
});

const identities = Object.fromEntries(
  teamConfig.members.map((m) => [
    m.name,
    { name: m.name, profileId: m.profileId } as MemberIdentity,
  ]),
) as Record<string, MemberIdentity>;

// ---------------------------------------------------------------------------
// Spawn three independently configured real Minecraft team clients
// ---------------------------------------------------------------------------
type AgentHandle = {
  member: string;
  child: ChildProcess;
  logPath: string;
  exited: boolean;
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
};
const agents = new Map<string, AgentHandle>();
function spawnAgent(member: string, env: Record<string, string> = {}) {
  const logPath = join(dir, `agent-${member}.log`);
  const fd = openSync(logPath, "a");
  const child = spawn(
    process.execPath,
    [
      join(projectRoot, "src/team-agent.ts"),
      "--config",
      configFile,
      "--runtime",
      runtimeFile,
      "--member",
      member,
    ],
    {
      cwd: projectRoot,
      env: { ...process.env, ...env },
      stdio: ["ignore", fd, fd],
    },
  );
  const handle: AgentHandle = {
    member,
    child,
    logPath,
    exited: false,
    exitCode: null,
    exitSignal: null,
  };
  child.once("exit", (code, signal) => {
    handle.exited = true;
    handle.exitCode = code;
    handle.exitSignal = signal;
  });
  agents.set(member, handle);
  return handle;
}
function agentLog(member: string): string {
  const path = join(dir, `agent-${member}.log`);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

let owner: mf.Bot | undefined;
let ownerReplies: Array<{ username: string; message: string; at: number }> = [];
let botProtocolMessages: Array<{ username: string; message: string; at: number }> = [];
let helperFailpointSeen = false;
let deliverFailpointSeen = false;
let deliverReviewHandled = false;
let deliverRestartEvents: Record<string, unknown> = {};
let retrieveFailpointSeen = false;
let retrieveReviewHandled = false;
let retrieveRestartEvents: Record<string, unknown> = {};
let boardClosed = false;

try {
  // Start the preferred coordinator first so the initial leader election is
  // deterministic, then join the two workers.
  spawnAgent("LabHelper", { CRAFTMIND_TEAM_DIE_AFTER_PLACEMENTS: "1" });
  await waitFor(
    () => agentLog("LabHelper").includes("TEAM_AGENT_READY"),
    "LabHelper ready",
    30000,
  );
  await delay(900);
  spawnAgent("LabMiner", {
    CRAFTMIND_TEAM_CHEST_CHUNK: "1",
    CRAFTMIND_TEAM_CHEST_DIE_AFTER: "1",
  });
  spawnAgent("LabBuilder", {
    CRAFTMIND_TEAM_CHEST_CHUNK: "1",
    CRAFTMIND_TEAM_CHEST_DIE_AFTER: "1",
  });
  for (const member of ["LabMiner", "LabBuilder"]) {
    await waitFor(
      () => agentLog(member).includes("TEAM_AGENT_READY"),
      `${member} ready`,
      30000,
    );
  }
  log("MULTIBOT_AGENTS_READY", { members: [...agents.keys()] });

  // Connect an external owner client for fixture setup, world verification and chat.
  owner = mf.createBot({
    host: "127.0.0.1",
    port,
    version: "26.1",
    username: "LabOwner",
    auth: "offline",
  });
  owner.loadPlugin(pf.pathfinder);
  await new Promise<void>((ok, fail) => {
    owner!.once("spawn", ok);
    owner!.once("error", fail);
  });
  await owner.waitForChunksToLoad();
  owner.on("chat", (username: string, message: string) => {
    if (username === "LabOwner") return;
    const entry = { username, message, at: Date.now() };
    if (teamConfig.members.some((m) => m.name === username)) {
      if (message.startsWith("[cm-bot]")) botProtocolMessages.push(entry);
      else ownerReplies.push(entry);
    } else {
      ownerReplies.push(entry);
    }
  });

  await cmd(
    [
      "forceload add -16 -8 20 10",
      "difficulty peaceful",
      "gamerule minecraft:spawn_mobs false",
      "time set noon",
      "fill 8 -60 -3 15 -53 7 air",
      "setblock -5 -60 0 chest",
      "setblock -15 -60 0 oak_log",
      "setblock -13 -60 -1 dirt",
      "setblock -13 -60 0 dirt",
      "setblock -13 -60 1 dirt",
      "tp LabMiner -9.5 -60 0.5",
      "tp LabBuilder 8.5 -60 1.5",
      "tp LabHelper 8.5 -60 6.5",
      "give LabMiner iron_pickaxe 1",
      "give LabMiner iron_shovel 1",
      "give LabBuilder oak_planks 80",
      "give LabBuilder oak_log 8",
      "give LabBuilder glass_pane 2",
      "give LabBuilder cobblestone 9",
      "give LabHelper oak_planks 4",
    ],
    1200,
  );
  await delay(1200); // let heartbeats/chat presence settle while tasks are paused

  // -------------------------------------------------------------------------
  // Multi-party chat arbitration while all agents are idle
  // -------------------------------------------------------------------------
  const sendAndCollect = async (
    text: string,
    expectedResponder: string,
    label: string,
  ) => {
    ownerReplies = [];
    owner!.chat(text);
    await waitFor(
      () => ownerReplies.length >= 1,
      `${label} reply`,
      8000,
      50,
    );
    await delay(1200);
    assert.equal(
      ownerReplies.length,
      1,
      `${label} expected exactly one reply, got ${JSON.stringify(ownerReplies)}`,
    );
    assert.equal(ownerReplies[0]!.username, expectedResponder, label);
    return ownerReplies[0]!;
  };
  const minerReply = await sendAndCollect(
    "LabMiner, status please",
    "LabMiner",
    "direct miner chat",
  );
  assert.match(minerReply.message, /LabMiner ready/);
  const builderReply = await sendAndCollect(
    "LabBuilder, status please",
    "LabBuilder",
    "direct builder chat",
  );
  assert.match(builderReply.message, /LabBuilder ready/);
  const groupReply = await sendAndCollect(
    "team, status please",
    "LabHelper",
    "group team chat",
  );
  assert.match(groupReply.message, /LabHelper ready/);
  log("MULTIBOT_CHAT_OK", {
    directMiner: minerReply.message,
    directBuilder: builderReply.message,
    group: groupReply.message,
    collisions: 0,
  });

  // -------------------------------------------------------------------------
  // Resume team work: gather -> deliver -> retrieve + shared build + failure
  // -------------------------------------------------------------------------
  board.resumeTeam({ actor: "LabOwner", reason: "fixture ready" });
  log("MULTIBOT_STARTED", { tasks: planTasks.length, cells: blueprintCells.length });
  const runDeadline = Date.now() + 240000;
  let lastSummary = "";
  while (Date.now() < runDeadline) {
    const status = board.status();
    const done = status.tasks.filter((t) => t.status === "done").length;
    const running = status.tasks
      .filter((t) => t.status === "running")
      .map((t) => `${t.id}@${t.worker}`)
      .join(",");
    const review = status.tasks
      .filter((t) => t.status === "review")
      .map((t) => `${t.id}@${t.worker}`)
      .join(",");
    const summary = `done=${done}/${status.tasks.length} running=${running} review=${review} coordinator=${status.coordinator?.member ?? "none"} helper=${status.members.find((m) => m.name === "LabHelper")?.status ?? "missing"}`;
    if (summary !== lastSummary) {
      lastSummary = summary;
      log("MULTIBOT_PROGRESS", {
        done,
        total: status.tasks.length,
        running: running || null,
        review: review || null,
        coordinator: status.coordinator?.member ?? null,
        helper: status.members.find((m) => m.name === "LabHelper")?.status ?? "missing",
      });
    }
    if (
      agentLog("LabHelper").includes("TEAM_LAB_FAILPOINT") &&
      !helperFailpointSeen
    ) {
      helperFailpointSeen = true;
      log("MULTIBOT_FAILPOINT_OBSERVED", { member: "LabHelper" });
    }
    if (
      !deliverFailpointSeen &&
      agentLog("LabMiner").includes("TEAM_LAB_CHEST_FAILPOINT")
    ) {
      deliverFailpointSeen = true;
      log("MULTIBOT_CHEST_FAILPOINT_OBSERVED", {
        member: "LabMiner",
        direction: "deliver",
      });
    }
    const deliverProbe = status.tasks.find((t) => t.id === "deliver-dirt");
    if (
      deliverFailpointSeen &&
      !deliverReviewHandled &&
      deliverProbe?.status === "review"
    ) {
      assert.ok(deliverProbe.checkpoint, "delivery checkpoint must survive restart");
      assert.equal(deliverProbe.checkpoint.direction, "deliver");
      assert.equal(deliverProbe.checkpoint.chestBefore, 0);
      assert.equal(deliverProbe.checkpoint.carriedBefore, 3);
      assert.equal(deliverProbe.checkpoint.worker, "LabMiner");
      // The chest lock stays with the quarantined task, and another worker or
      // generic reconciliation cannot discard the checkpoint.
      assert.equal(
        board.resumeChestTask(identities.LabBuilder!, { taskId: "deliver-dirt" }),
        undefined,
      );
      assert.equal(
        board.resumeChestTask(identities.LabHelper!, { taskId: "deliver-dirt" }),
        undefined,
      );
      assert.throws(
        () =>
          board.reassignTask("deliver-dirt", {
            to: "LabBuilder",
            evidence: "steal delivery handoff",
          }),
        /original worker/,
      );
      assert.throws(
        () =>
          board.reconcileTask(
            "deliver-dirt",
            "done",
            "free form delivery bypass",
          ),
        /checkpoint/,
      );
      assert.equal(
        status.tasks.find((t) => t.id === "retrieve-dirt")?.status,
        "pending",
        "dependent retrieval must wait for the quarantined delivery",
      );
      await waitFor(
        () => agents.get("LabMiner")?.exited === true,
        "LabMiner killed after first delivery chunk",
        5000,
      );
      const priorLog = agentLog("LabMiner").length;
      spawnAgent("LabMiner");
      await waitFor(
        () =>
          agentLog("LabMiner")
            .slice(priorLog)
            .includes("TEAM_AGENT_READY"),
        "LabMiner restarted for delivery recovery",
        30000,
      );
      deliverReviewHandled = true;
      deliverRestartEvents = {
        taskId: "deliver-dirt",
        checkpoint: deliverProbe.checkpoint,
        otherWorkerBlocked: true,
        genericReassignBlocked: true,
        replayBlocked: true,
        attemptsBeforeResume: deliverProbe.attempts,
        dependentStillPending: true,
      };
      log("MULTIBOT_CHEST_RESTART", deliverRestartEvents);
    }
    if (
      !retrieveFailpointSeen &&
      agentLog("LabBuilder").includes("TEAM_LAB_CHEST_FAILPOINT")
    ) {
      retrieveFailpointSeen = true;
      log("MULTIBOT_CHEST_FAILPOINT_OBSERVED", {
        member: "LabBuilder",
        direction: "retrieve",
      });
    }
    const retrieveProbe = status.tasks.find((t) => t.id === "retrieve-dirt");
    if (
      retrieveFailpointSeen &&
      !retrieveReviewHandled &&
      retrieveProbe?.status === "review"
    ) {
      assert.ok(retrieveProbe.checkpoint, "chest checkpoint must survive restart");
      assert.equal(retrieveProbe.checkpoint.direction, "retrieve");
      assert.equal(retrieveProbe.checkpoint.item, "dirt");
      assert.equal(retrieveProbe.checkpoint.chestBefore, 3);
      assert.equal(retrieveProbe.checkpoint.carriedBefore, 0);
      assert.equal(retrieveProbe.checkpoint.worker, "LabBuilder");
      // Another worker cannot resume or steal the journaled chest task, and
      // generic reconciliation/reassignment paths preserve the checkpoint.
      assert.equal(
        board.resumeChestTask(identities.LabMiner!, { taskId: "retrieve-dirt" }),
        undefined,
      );
      assert.equal(
        board.resumeChestTask(identities.LabHelper!, { taskId: "retrieve-dirt" }),
        undefined,
      );
      assert.throws(
        () =>
          board.reassignTask("retrieve-dirt", {
            to: "LabMiner",
            evidence: "steal chest handoff",
          }),
        /original worker/,
      );
      assert.throws(
        () =>
          board.reconcileTask(
            "retrieve-dirt",
            "done",
            "free form completion bypass",
          ),
        /checkpoint/,
      );
      assert.equal(status.holds.dirt, 3);
      await waitFor(
        () => agents.get("LabBuilder")?.exited === true,
        "LabBuilder killed after first chest chunk",
        5000,
      );
      const priorLog = agentLog("LabBuilder").length;
      spawnAgent("LabBuilder");
      await waitFor(
        () =>
          agentLog("LabBuilder")
            .slice(priorLog)
            .includes("TEAM_AGENT_READY"),
        "LabBuilder restarted for chest recovery",
        30000,
      );
      retrieveReviewHandled = true;
      retrieveRestartEvents = {
        taskId: "retrieve-dirt",
        checkpoint: retrieveProbe.checkpoint,
        otherWorkerBlocked: true,
        genericReassignBlocked: true,
        replayBlocked: true,
        attemptsBeforeResume: retrieveProbe.attempts,
      };
      log("MULTIBOT_CHEST_RESTART", retrieveRestartEvents);
    }
    if (status.tasks.every((t) => t.status === "done")) break;
    if (
      status.tasks.some((t) => t.status === "review") &&
      status.tasks.every((t) => t.status === "done" || t.status === "review")
    ) {
      // Give the coordinator a moment to recover reviewable idempotent tasks.
    }
    await delay(500);
  }
  await delay(1500);
  let status = board.status();
  assert.equal(
    status.tasks.filter((t) => t.status === "done").length,
    planTasks.length,
    `not all tasks completed: ${JSON.stringify(status.tasks.map((t) => [t.id, t.status, t.worker, t.detail]))}`,
  );
  assert.ok(helperFailpointSeen, "LabHelper failpoint did not trigger");
  assert.equal(
    status.members.find((m) => m.name === "LabHelper")?.status,
    "offline",
  );
  assert.ok(
    ["LabBuilder", "LabMiner"].includes(status.coordinator?.member ?? ""),
    `coordinator should fail over away from LabHelper: ${status.coordinator?.member}`,
  );
  const floorTask = status.tasks.find((t) => t.id === "build-floor")!;
  assert.ok(
    floorTask.attempts >= 2,
    `floor task was not reassigned after helper death: attempts=${floorTask.attempts}`,
  );
  assert.match(floorTask.evidence ?? "", /already verified 1|placed 24/);
  const history = board.history(200);
  assert.ok(
    history.some(
      (event) =>
        event.kind === "task-reassigned" &&
        event.detail.includes("build-floor"),
    ),
  );
  assert.ok(
    history.some(
      (event) =>
        event.kind === "coordinator-elected" &&
        event.member === "LabBuilder",
    ),
  );
  assert.equal(status.stock.dirt ?? 0, 0);
  assert.ok(
    Object.values(status.holds).every((count) => count === 0),
    `holds left after completion: ${JSON.stringify(status.holds)}`,
  );
  assert.ok(
    status.tasks.every((t) => t.status === "done"),
    "all shared tasks must finish",
  );
  assert.ok(deliverFailpointSeen, "delivery partial failpoint did not trigger");
  assert.ok(deliverReviewHandled, "delivery review recovery was not exercised");
  assert.ok(retrieveFailpointSeen, "retrieval partial failpoint did not trigger");
  assert.ok(retrieveReviewHandled, "chest review recovery was not exercised");
  for (const taskId of ["deliver-dirt", "retrieve-dirt"] as const) {
    const handoff = status.tasks.find((t) => t.id === taskId)!;
    assert.ok(
      handoff.attempts >= 2,
      `${taskId} was not resumed after worker crash: attempts=${handoff.attempts}`,
    );
    assert.equal(handoff.checkpoint?.verifiedMoved, 3);
    assert.equal(handoff.checkpoint?.verifiedRemaining, 0);
    assert.match(
      handoff.evidence ?? "",
      /3\/3|cumulative|checkpoint/,
    );
  }
  const chestEvents = board.history(400);
  for (const taskId of ["deliver-dirt", "retrieve-dirt"] as const) {
    assert.ok(
      chestEvents.some(
        (event) =>
          event.kind === "chest-checkpoint" && event.detail.includes(taskId),
      ),
      `${taskId} chest intent checkpoint event missing`,
    );
    assert.ok(
      chestEvents.some(
        (event) =>
          event.kind === "task-resume-chest" && event.detail.includes(taskId),
      ),
      `${taskId} same-worker chest resume event missing`,
    );
    assert.ok(
      chestEvents.some(
        (event) =>
          event.kind === "chest-verified" &&
          event.detail.includes(taskId) &&
          event.detail.includes("moved=3/3"),
      ),
      `${taskId} final cumulative checkpoint verification event missing`,
    );
  }
  log("MULTIBOT_TASKS_OK", {
    done: status.tasks.length,
    floorAttempts: floorTask.attempts,
    floorEvidence: floorTask.evidence,
    stock: status.stock,
    coordinator: status.coordinator?.member,
    helper: status.members.find((m) => m.name === "LabHelper")?.status,
  });

  // -------------------------------------------------------------------------
  // Strict world verification: all permanent cells, no foreign edits, chest 0
  // -------------------------------------------------------------------------
  await cmd("tp LabOwner 12.5 -60 8.5", 1200);
  await owner.waitForChunksToLoad().catch(() => {});
  const blueprintKeys = new Set(
    blueprintCells.map((cell) => cell.at.join(",")),
  );
  const mismatches: Array<{ at: Point; expected?: string; actual?: string }> = [];
  for (const cell of blueprintCells) {
    const actual = owner.blockAt(new Vec3(...cell.at))?.name;
    if (actual !== cell.name)
      mismatches.push({ at: cell.at, expected: cell.name, actual });
  }
  assert.deepEqual(
    mismatches.slice(0, 8),
    [],
    `strict blueprint mismatch: ${JSON.stringify(mismatches.slice(0, 8))}`,
  );
  const foreign: Array<{ at: Point; actual: string }> = [];
  for (let x = 10; x <= 14; x++)
    for (let y = -60; y <= -55; y++)
      for (let z = 0; z <= 4; z++) {
        const key = [x, y, z].join(",");
        if (blueprintKeys.has(key)) continue;
        const actual = owner.blockAt(new Vec3(x, y, z))?.name;
        if (actual !== "air" && actual !== "cave_air")
          foreign.push({ at: [x, y, z], actual: actual ?? "unknown" });
      }
  assert.deepEqual(foreign, [], `foreign edits inside house volume: ${JSON.stringify(foreign.slice(0, 8))}`);
  await cmd("tp LabOwner -4.5 -60 0.5", 900);
  const chestBlock = owner.blockAt(new Vec3(...chestPoint));
  assert.equal(chestBlock?.name, "chest");
  const chest = await owner.openContainer(chestBlock!);
  let chestDirt = 0;
  let chestItems = 0;
  try {
    const contents = chest.containerItems();
    chestItems = contents.reduce((sum, item) => sum + item.count, 0);
    chestDirt =
      contents
        .filter((item) => item.name === "dirt")
        .reduce((sum, item) => sum + item.count, 0);
  } finally {
    chest.close();
  }
  assert.equal(chestItems, 0, "shared chest should be empty after exact retrieve");
  assert.equal(chestDirt, 0, "shared chest should hold zero dirt after retrieve");
  // Independent server-side recipient inventory check after both partial resumes.
  await cmd(
    [
      "data get entity LabBuilder Inventory",
      "data get entity LabMiner Inventory",
    ],
    900,
  );
  const serverLog = readFileSync(resolve(dir, "test.log"), "utf8");
  const dataLines = serverLog
    .split(/\r?\n/)
    .filter((line) =>
      /(?:LabBuilder|LabMiner) has the following entity data/.test(line),
    );
  const recipientLine =
    dataLines.filter((line) => line.includes("LabBuilder has the following entity data")).at(-1) ?? "";
  const giverLine =
    dataLines.filter((line) => line.includes("LabMiner has the following entity data")).at(-1) ?? "";
  const dirtCount = (line: string) => {
    const entry = line.match(
      /\{[^}]*id:\s*"minecraft:dirt"[^}]*\}|\{[^}]*"minecraft:dirt"[^}]*\}/i,
    )?.[0];
    const count = entry?.match(/count:\s*(\d+)/i);
    return count ? Number(count[1]) : 0;
  };
  const recipientDirt = dirtCount(recipientLine);
  const giverDirt = dirtCount(giverLine);
  assert.equal(
    recipientDirt,
    3,
    "recipient should hold 3 dirt after resumed retrieve: " + recipientLine.slice(-400),
  );
  assert.equal(
    giverDirt,
    0,
    "delivery worker should hold no dirt after resumed delivery: " + giverLine.slice(-400),
  );
  log("MULTIBOT_WORLD_OK", {
    cells: blueprintCells.length,
    mismatches: 0,
    foreignEdits: 0,
    chestDirt,
    chestItems,
    recipientDirt,
    giverDirt,
  });

  // -------------------------------------------------------------------------
  // Shared knowledge provenance, validation, depletion and bounds isolation
  // -------------------------------------------------------------------------
  const knowledge = new KnowledgeStore(join(stateDir, "knowledge.db"), {
    config: teamConfig,
  });
  try {
    const builderIdentity = identities.LabBuilder!;
    const helperIdentity = identities.LabHelper!;
    const activeFacts = knowledge.getKnowledgeForMember(builderIdentity, {
      kinds: ["tree"],
    });
    const logFact = activeFacts.find(
      (fact) => fact.value === "oak_log" && fact.observer === "LabMiner",
    );
    assert.ok(logFact, `scout fact missing: ${JSON.stringify(activeFacts)}`);
    assert.equal(logFact.source, "observed");
    assert.equal(logFact.actionable, true);
    assert.equal(logFact.validated, false);
    const helperFacts = knowledge.getKnowledgeForMember(helperIdentity, {
      includeInactive: true,
    });
    assert.ok(
      !helperFacts.some((fact) => fact.id === logFact.id),
      "knowledge leaked outside receiver authorized area",
    );
    // Builder re-reads current world evidence and validates the shared fact.
    await cmd("tp LabOwner -12.5 -60 0.5", 500);
    assert.equal(owner.blockAt(new Vec3(-15, -60, 0))?.name, "oak_log");
    const confirmed = knowledge.validateKnowledge(logFact.id, builderIdentity, {
      status: "confirmed",
      detail: "builder re-read oak_log at -15,-60,0",
      source: "observed",
      confidence: 0.95,
    });
    assert.equal(confirmed.fact.status, "confirmed");
    assert.equal(confirmed.fact.lastValidatedBy, "LabBuilder");
    await cmd("setblock -15 -60 0 air", 700);
    assert.equal(owner.blockAt(new Vec3(-15, -60, 0))?.name, "air");
    const depleted = knowledge.validateKnowledge(logFact.id, builderIdentity, {
      status: "depleted",
      detail: "builder observed air after tree/log removed",
      source: "observed",
      confidence: 0.95,
    });
    assert.equal(depleted.fact.status, "depleted");
    assert.equal(depleted.fact.actionable, false);
    const freshAfterDepletion = knowledge.getKnowledgeForMember(
      builderIdentity,
      { kinds: ["tree"] },
    );
    assert.ok(!freshAfterDepletion.some((fact) => fact.id === logFact.id));
    const allAfterDepletion = knowledge.getKnowledgeForMember(
      builderIdentity,
      { kinds: ["tree"], includeInactive: true },
    );
    assert.equal(
      allAfterDepletion.find((fact) => fact.id === logFact.id)?.status,
      "depleted",
    );
    log("MULTIBOT_KNOWLEDGE_OK", {
      factId: logFact.id,
      observer: logFact.observer,
      confirmedBy: confirmed.fact.lastValidatedBy,
      finalStatus: depleted.fact.status,
      helperLeakBlocked: true,
    });
  } finally {
    knowledge.close();
  }

  // -------------------------------------------------------------------------
  // Post-failover group chat handoff + bounded bot protocol / no loop
  // -------------------------------------------------------------------------
  const finalReply = await sendAndCollect(
    "team, final status please",
    "LabBuilder",
    "post-failover group chat",
  );
  assert.match(finalReply.message, /LabBuilder ready/);
  await delay(1800);
  const protocolCount = botProtocolMessages.length;
  assert.ok(
    protocolCount >= 5 && protocolCount <= planTasks.length + 2,
    `bot protocol chatter should be bounded per task, got ${protocolCount}`,
  );
  await delay(1200);
  assert.equal(
    botProtocolMessages.length,
    protocolCount,
    "bot protocol chatter continued looping after tasks completed",
  );
  const helperExit = agents.get("LabHelper")!;
  assert.equal(helperExit.exited, true, "helper process should have been killed at failpoint");
  assert.ok(
    helperExit.exitSignal === "SIGKILL" || helperExit.exitCode !== 0,
    `helper exit unexpected: code=${helperExit.exitCode} signal=${helperExit.exitSignal}`,
  );
  log("MULTIBOT_CHAT_HANDOFF_OK", {
    responder: finalReply.username,
    botProtocolMessages: protocolCount,
    loopContinued: false,
  });

  log("MULTIBOT_OK", {
    version: "26.1",
    members: ["LabMiner", "LabBuilder", "LabHelper"],
    externalOwner: "LabOwner",
    tasksDone: status.tasks.length,
    cellsVerified: blueprintCells.length,
    duplicatePlacements: 0,
    foreignEdits: 0,
    reassignments: floorTask.attempts - 1,
    coordinator: status.coordinator?.member,
    chatsChecked: 4,
    chatCollisions: 0,
    knowledgeFact: "confirmed->depleted",
    botProtocolMessages: protocolCount,
    chestPartialRestart: {
      deliver: deliverRestartEvents,
      retrieve: retrieveRestartEvents,
    },
  });
} finally {
  for (const handle of agents.values()) {
    if (!handle.exited) {
      try {
        handle.child.kill("SIGTERM");
      } catch {}
    }
  }
  await delay(600);
  for (const handle of agents.values()) {
    if (!handle.exited) {
      try {
        handle.child.kill("SIGKILL");
      } catch {}
    }
  }
  try {
    owner?.quit();
  } catch {}
  if (!boardClosed) {
    try {
      board.close();
    } catch {}
    boardClosed = true;
  }
}
