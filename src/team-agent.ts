#!/usr/bin/env node
/**
 * Independent multi-bot team agent entry point.
 *
 * Usage:
 *   node src/team-agent.ts --config team.json --runtime runtime.json --member LabMiner
 *
 * Each process opens its own Mineflayer connection and shares only the durable
 * team/knowledge/chat SQLite files under the runtime state directory. Private
 * profile/provider configuration stays in the caller's existing profile setup.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import { Vec3 } from "vec3";
import pf from "mineflayer-pathfinder";
import {
  TeamBoard,
  type MemberIdentity,
  type TeamConfig,
} from "./team.ts";
import { KnowledgeStore } from "./team-knowledge.ts";
import { TeamChatArbiter, type TeamChatOptions } from "./team-chat.ts";
import {
  TeamBotRuntime,
  type TeamBlueprint,
  type TeamRuntimeOptions,
} from "./team-runtime.ts";
import { inside, type Box } from "./world.ts";

type TeamAgentRuntimeConfig = {
  server: {
    host: string;
    port: number;
    version: string;
    auth?: "offline" | "microsoft";
  };
  stateDir?: string;
  heartbeatMs?: number;
  taskLeaseMs?: number;
  blueprint?: TeamBlueprint;
  chatOptions?: TeamChatOptions;
  replyText?: Record<string, string>;
  announceTaskDone?: boolean;
  pollMs?: number;
  chestChunkSize?: number;
};

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function fail(message: string): never {
  console.error("TEAM_AGENT_ERROR", message);
  process.exit(1);
}

function bounded(text: unknown, max = 300): string {
  const value = String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  return value.length <= max ? value : value.slice(0, max - 3) + "...";
}

const configPath = arg("--config");
const runtimePath = arg("--runtime");
const memberName = arg("--member");
if (!configPath || !runtimePath || !memberName)
  fail(
    "usage: team-agent.ts --config <team.json> --runtime <runtime.json> --member <Name>",
  );
if (!/^[A-Za-z0-9_]{3,16}$/.test(memberName))
  fail("invalid member name");

const config = JSON.parse(
  readFileSync(resolve(configPath), "utf8"),
) as TeamConfig;
const runtimeConfig = JSON.parse(
  readFileSync(resolve(runtimePath), "utf8"),
) as TeamAgentRuntimeConfig;
const member = config.members.find((entry) => entry.name === memberName);
if (!member) fail(`member ${memberName} is not in team config`);
const stateDir = resolve(runtimeConfig.stateDir ?? join("state", "team"));
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const board = new TeamBoard(join(stateDir, "team.db"));
const normalized = board.getConfig();
const resolvedMember = normalized.members.find(
  (entry) => entry.name === member.name,
);
if (!resolvedMember) fail("member missing from initialized team board");
const memberInfo = resolvedMember!;
const identity: MemberIdentity = {
  name: resolvedMember.name,
  profileId: resolvedMember.profileId,
};
const privateStateKey = memberInfo.privateStateKey;
const knowledge = new KnowledgeStore(join(stateDir, "knowledge.db"), {
  config: normalized,
});
const chat = new TeamChatArbiter(
  join(stateDir, "chat.db"),
  normalized,
  runtimeConfig.chatOptions ?? {},
);

let shutdown = false;
let bot: mf.Bot | undefined;
let runtime: TeamBotRuntime | undefined;
let connected = false;
const stopFlag = () => shutdown || !connected;

function log(kind: string, data: Record<string, unknown> = {}) {
  console.log("TEAM_AGENT", kind, JSON.stringify(data));
}

const travelBoxes = memberInfo.areas;
const travel: Box | undefined = travelBoxes.length
  ? (() => {
      const out = [...travelBoxes[0]!] as Box;
      for (const box of travelBoxes.slice(1)) {
        for (let i = 0; i < 3; i++) {
          out[i] = Math.min(out[i]!, box[i]!);
          out[i + 3] = Math.max(out[i + 3]!, box[i + 3]!);
        }
      }
      return out;
    })()
  : undefined;
const inTravel = (point: { x: number; y: number; z: number }) =>
  !travel || inside(travel, new Vec3(point.x, point.y, point.z));
const canEdit = (point: { x: number; y: number; z: number }) => {
  const p = new Vec3(point.x, point.y, point.z);
  return (
    memberInfo.areas.some((area) => inside(area, p)) &&
    normalized.shared.editAreas.some((area) => inside(area, p)) &&
    !normalized.shared.protectedAreas.some((area) => inside(area, p))
  );
};
const canHarvest = (point: { x: number; y: number; z: number }) =>
  canEdit(point);

async function cleanup(reason: string, exitCode?: number) {
  if (shutdown) return;
  shutdown = true;
  try {
    runtime?.stop(reason);
  } catch {}
  try {
    if (bot) {
      bot.removeAllListeners("end");
      bot.quit();
    }
  } catch {}
  // Give the server a brief moment to process the disconnect before closing DBs.
  await delay(150);
  try {
    chat.close();
  } catch {}
  try {
    knowledge.close();
  } catch {}
  try {
    board.close();
  } catch {}
  if (exitCode !== undefined) process.exit(exitCode);
}

process.once("SIGTERM", () => void cleanup("SIGTERM", 0));
process.once("SIGINT", () => void cleanup("SIGINT", 0));

async function main() {
  if (!runtimeConfig?.server || typeof runtimeConfig.server.port !== "number")
    fail("runtime config missing server");
  bot = mf.createBot({
    host: runtimeConfig.server.host,
    port: runtimeConfig.server.port,
    version: runtimeConfig.server.version,
    username: identity.name,
    auth: runtimeConfig.server.auth ?? "offline",
    respawn: false,
    hideErrors: true,
  });
  bot.loadPlugin(pf.pathfinder);
  bot.on("error", (error) => {
    log("error", { member: memberName, error: bounded(error.message) });
  });
  bot.on("end", () => {
    connected = false;
    log("end", { member: memberName });
    void cleanup("connection-ended");
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("connection timeout waiting for spawn")),
      45000,
    );
    bot!.once("spawn", () => {
      clearTimeout(timer);
      resolve();
    });
    bot!.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  await bot.waitForChunksToLoad();
  if (!bot.entity || bot.game?.gameMode !== "survival" || bot.health <= 0)
    throw Error("survival player unavailable");
  connected = true;
  const autoMove = new pf.Movements(bot);
  autoMove.canDig = false;
  autoMove.allowParkour = false;
  autoMove.allow1by1towers = false;
  bot.pathfinder.setMovements(autoMove);

  const options: TeamRuntimeOptions = {
    board,
    identity,
    privateStateKey,
    bot,
    active: () =>
      connected &&
      !shutdown &&
      !!bot?.entity &&
      bot.health > 0 &&
      bot.game.dimension === memberInfo.dimension,
    zone: {
      ...(travel ? { travel } : {}),
      ...(memberInfo.home ? { home: memberInfo.home } : {}),
      dimension: memberInfo.dimension,
    },
    knowledge,
    chat,
    ...(runtimeConfig.blueprint ? { blueprint: runtimeConfig.blueprint } : {}),
    heartbeatMs: runtimeConfig.heartbeatMs ?? 750,
    taskLeaseMs: runtimeConfig.taskLeaseMs ?? 15000,
    allowed: inTravel,
    canChange: canEdit,
    canHarvestAt: canHarvest,
    announceTaskDone: runtimeConfig.announceTaskDone !== false,
    ...(runtimeConfig.chestChunkSize !== undefined
      ? { chestChunkSize: runtimeConfig.chestChunkSize }
      : {}),
    reply: (_decision, _speaker, _text) =>
      runtimeConfig.replyText?.[identity.name] ??
      `${identity.name}: acknowledged`,
    log: (kind, data) => log(kind, { member: identity.name, ...(data ?? {}) }),
  };
  runtime = new TeamBotRuntime(options);
  const chunkSize = Number(
    process.env.CRAFTMIND_TEAM_CHEST_CHUNK ??
      runtime.options.chestChunkSize ??
      64,
  );
  if (Number.isFinite(chunkSize) && chunkSize >= 1)
    runtime.options.chestChunkSize = Math.min(64, Math.floor(chunkSize));
  const dieAfterChunk = Number(
    process.env.CRAFTMIND_TEAM_CHEST_DIE_AFTER ?? 0,
  );
  if (Number.isFinite(dieAfterChunk) && dieAfterChunk > 0) {
    runtime.options.onChestChunk = (event) => {
      if (event.moved >= dieAfterChunk) {
        log("TEAM_LAB_CHEST_FAILPOINT", {
          member: identity.name,
          taskId: event.taskId,
          direction: event.direction,
          moved: event.moved,
          remaining: event.remaining,
          epoch: event.epoch,
        });
        process.kill(process.pid, "SIGKILL");
      }
    };
  }
  const dieAfter = Number(process.env.CRAFTMIND_TEAM_DIE_AFTER_PLACEMENTS ?? 0);
  if (Number.isFinite(dieAfter) && dieAfter > 0) {
    runtime.options.onPlacement = (event) => {
      if (event.placed >= dieAfter) {
        log("TEAM_LAB_FAILPOINT", {
          member: identity.name,
          taskId: event.taskId,
          section: event.section,
          placed: event.placed,
        });
        // Simulate an abrupt builder/process loss after a verified placement.
        process.kill(process.pid, "SIGKILL");
      }
    };
  }
  runtime.start();
  log("TEAM_AGENT_READY", {
    member: identity.name,
    profileId: identity.profileId,
    position: [
      Math.floor(bot.entity.position.x),
      Math.floor(bot.entity.position.y),
      Math.floor(bot.entity.position.z),
    ],
  });
  await runtimeLoop();
  await cleanup("loop-ended");
}

async function runtimeLoop() {
  if (!runtime) return;
  const pollMs = Math.max(50, Math.min(5000, runtimeConfig.pollMs ?? 200));
  while (!shutdown && connected && runtime && !runtime.stopped) {
    if (!runtime.options.active()) {
      await delay(pollMs);
      continue;
    }
    try {
      const result = await runtime.claimAndRunOne();
      if (!result) await delay(pollMs);
      else await delay(Math.min(pollMs, 100));
    } catch (error) {
      log("loop_error", { member: memberName, error: bounded(error) });
      await delay(Math.min(1500, pollMs * 2));
    }
  }
}

main().catch(async (error) => {
  log("fatal", { member: memberName, error: bounded(error) });
  try {
    runtime?.stop("fatal");
  } catch {}
  try {
    bot?.quit();
  } catch {}
  process.exitCode = 1;
  await cleanup("fatal", 1);
});
