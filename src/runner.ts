import { surfaceAt } from "./survey.ts";
import { plannedHouse, plannedHouseEvidence } from "./house-plot.ts";
import type { Server } from "node:http";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { NightPolicy, nightChatIntent } from "./night-policy.ts";
import { chatText, publicMessage } from "./courtesy.ts";
import { addressedTo, serverNotice } from "./chat-origin.ts";
import { recentGrave } from "./graves.ts";
import type { Point } from "./world.ts";
import {
  DEATH_WINDOW_MS,
  deathAccounting,
  deathExpired,
  inventorySnapshot,
  recordRecovered,
  settleDeath,
  type Death,
  type ItemStack,
  type RecoveryOutcome,
} from "./death-record.ts";
import type { ServerAdapter } from "./servers/adapter.ts";
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { configureProvider, makeProvider } from "./ai-provider.ts";
import { Advisor } from "./advisor.ts";
import { localPlan, type Decision } from "./brain.ts";
import {
  completionEvidence,
  taskOperationId,
  workOperationId,
  type CompletionProjectIdentity,
  type CompletionRecord,
} from "./completion.ts";
import { HomeReturnError, HomesteadBot } from "./homestead.ts";
import { clearLeafPocket, climbDown } from "./climb-down.ts";
import { ChatMemory } from "./chat-memory.ts";
import { Courtesy } from "./courtesy.ts";
import { guard } from "./defense.ts";
import { runtimePath } from "./runtime-state.ts";
import { Store } from "./store.ts";
import {
  inventory,
  Skills,
  stop,
  withScopedLease,
} from "./skills.ts";
import { walkPauses } from "./walk.ts";
import { createControlSupervisor } from "./supervisor.ts";
import { serveLive } from "./live-control.ts";
import type { Mission, MissionChoice, WorkshopAction } from "./mission.ts";
import { SkillRegistry } from "./skill-library.ts";
import {
  SkillRequestQueue,
  executeSkillRequest,
  parseSkillCommand,
  type HomesteadSkillHomeLike,
  type QueuedSkillRequest,
  type SkillRunRecord,
} from "./skill-runner.ts";
import { updateWork, type WorkResult } from "./work-plan.ts";
import { miningOrder } from "./mining-order.ts";
import { selectFood } from "./expedition.ts";
import { failureCategory, failureDetail } from "./recovery.ts";
import { vanilla } from "./servers/adapter.ts";
import { amata } from "./servers/amata.ts";
import { denied, land, permitted } from "./land.ts";
import { inside, pos, xyz, zoneAround, type Zone, type Box } from "./world.ts";
import { maxCallsPerHour, shouldStartRandomTravel, type Profile } from "./profile.ts";

function privateZone(bot: mf.Bot): Zone {
  const [x, spawnY, z] = xyz(bot.entity.position);
  const floor = (bot.game as { minY?: number }).minY ?? -64;
  const top = floor + ((bot.game as { height?: number }).height ?? 384) - 1;
  // A player may appear on top of a tree.
  const read = (p: Vec3) => bot.blockAt(p, false)?.name;
  const y = surfaceAt(read, x, z, spawnY, spawnY - 48, new Set()) ?? spawnY;
  const bounds = (radius: number, lower: number, upper: number): Box => [
    x - radius,
    Math.max(floor, lower),
    z - radius,
    x + radius,
    Math.min(top, upper),
    z + radius,
  ];
  return {
    travel: bounds(1000, floor, top),
    mine: bounds(1000, floor, top),
    // Room to look for a home around the start, from valleys to hills.
    build: bounds(128, y - 48, y + 64),
    home: [x, spawnY, z],
    dimension: bot.game.dimension,
  };
}

function rtpZone(bot: mf.Bot): Zone {
  const center = xyz(bot.entity.position);
  const [x, spawnY, z] = center;
  const floor = (bot.game as { minY?: number }).minY ?? -64;
  const top = floor + ((bot.game as { height?: number }).height ?? 384) - 1;
  const read = (p: Vec3) => bot.blockAt(p, false)?.name;
  const y = surfaceAt(read, x, z, spawnY, spawnY - 48, new Set()) ?? spawnY;
  return zoneAround(center, y, bot.game.dimension, floor, top);
}

export async function runProfile(profile: Profile) {
  process.umask(0o077);
  const path = runtimePath("runner.pid");
  const identity = JSON.stringify([
    profile.server.host,
    profile.server.port,
    profile.server.version,
    profile.server.adapter,
    profile.username,
  ]);
  if (existsSync(path)) {
    const pid = Number(readFileSync(path, "utf8"));
    let running = false;
    if (Number.isSafeInteger(pid) && pid > 0)
      try {
        process.kill(pid, 0);
        running = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
      }
    if (running) throw Error("This profile already has an active runner");
    rmSync(path);
  }
  writeFileSync(path, String(process.pid), { flag: "wx", mode: 0o600 });
  let bot: mf.Bot | undefined;
  let viewerServer: Server | undefined;
  let viewerUrl = "";
  let control: Awaited<ReturnType<typeof serveLive>> | undefined;
  let db: Store | undefined;
  let shutdown = false;
  let paused = false;
  let connected = false;
  let busy = false;
  let error = "";
  let goalChange: string | undefined;
  let currentHome: HomesteadBot | undefined;
  let controller: AbortController | undefined;
  let recoveryController: AbortController | undefined;
  let mission: Mission | undefined;
  let death: Death | undefined;
  let nextHomeAttemptAt = 0;
  const supervisor = createControlSupervisor();
  const skillRegistry = new SkillRegistry();
  const skillQueue = new SkillRequestQueue();
  type ActiveSkill = {
    request: QueuedSkillRequest;
    startedAt: number;
    controller: AbortController;
  };
  let currentSkill: ActiveSkill | undefined;
  const cancelSkillWork = (reason: string) => {
    const cleared = skillQueue.clear();
    const current = currentSkill;
    if (current && !current.controller.signal.aborted)
      current.controller.abort(new Error(reason));
    return { cleared, cancelledCurrent: !!current };
  };
  const skillStatus = () => ({
    queued: skillQueue.list().map((request) => ({
      id: request.id,
      skillId: request.skillId,
      params: request.params,
      source: request.source,
      requestedAt: request.requestedAt,
    })),
    current: currentSkill
      ? {
          id: currentSkill.request.id,
          skillId: currentSkill.request.skillId,
          params: currentSkill.request.params,
          source: currentSkill.request.source,
          requestedAt: currentSkill.request.requestedAt,
          startedAt: currentSkill.startedAt,
        }
      : undefined,
    last: mission?.lastSkill,
  });
  let stopLifecycleHalted = false;
  const reviewIntervalMs = (() => {
    const configured = Number(process.env.CRAFTMIND_REVIEW_MS ?? 300000);
    return Number.isFinite(configured) && configured >= 1000
      ? configured
      : 300000;
  })();
  const workSliceSeconds = (() => {
    const configured = Number(process.env.CRAFTMIND_FIXTURE_WORK_SLICE ?? 60);
    return Number.isFinite(configured) && configured >= 1
      ? Math.min(60, Math.floor(configured))
      : 60;
  })();
  let plannerState: {
    state: string;
    detail?: string;
    reason?: string;
    retryAt?: number;
    cause?: string;
    updatedAt: number;
  } = { state: "ready", updatedAt: Date.now() };
  const setPlannerState = (
    state: string,
    data: Omit<Partial<typeof plannerState>, "state" | "updatedAt"> = {},
  ) => {
    plannerState = { state, ...data, updatedAt: Date.now() };
    console.log(
      "PLANNER_STATE",
      JSON.stringify({
        state,
        ...(data.detail ? { detail: data.detail } : {}),
        ...(data.reason ? { reason: data.reason } : {}),
        ...(data.retryAt ? { retryAt: data.retryAt } : {}),
        ...(data.cause ? { cause: data.cause } : {}),
      }),
    );
  };
  const requestStop = (source = "control") => {
    cancelSkillWork(source);
    if (!shutdown) {
      console.log("SESSION_STOP", source);
      if (!stopLifecycleHalted) supervisor.halt(source);
      stopLifecycleHalted = true;
    }
    shutdown = true;
    paused = true;
    controller?.abort();
    recoveryController?.abort();
    currentHome?.halt();
    if (bot) stop(bot);
  };
  const onInterrupt = () => requestStop("SIGINT");
  const onTerminate = () => requestStop("SIGTERM");
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onTerminate);
  try {
    db = new Store(runtimePath("mission.db"));
    const previousIdentity = db.get<string>("identity", "");
    if (previousIdentity && previousIdentity !== identity)
      throw Error(
        "Profile state belongs to another server or player; use a new profile",
      );
    db.set("identity", identity);
    mission = db.get<Mission>("mission", {
      goal: profile.goal,
      status: "running",
      history: [],
      calls: [],
    });
    if (db.get("configuredGoal", profile.goal) !== profile.goal)
      mission = {
        goal: profile.goal,
        status: "running",
        history: [],
        calls: mission.calls,
      };
    db.set("configuredGoal", profile.goal);
    db.set("mission", mission);
    const save = () => db!.set("mission", mission);
    const record = (
      action: string,
      result: string,
      meta?: Partial<
        Pick<
          CompletionRecord,
          | "plan"
          | "target"
          | "progress"
          | "taskStatus"
          | "operationId"
          | "taskId"
          | "project"
          | "subject"
        >
      >,
    ) => {
      const entry = {
        action,
        result: result.slice(0, 500),
        goal: mission!.goal,
        ...(meta ?? {}),
      };
      const lastEntry = mission!.history.at(-1);
      if (!(
        action === "defer" &&
        lastEntry?.action === "defer" &&
        lastEntry.result === entry.result
      )) {
        mission!.history.push(entry);
      }
      if (mission!.history.length > 48) {
        const newest = mission!.history.slice(-48);
        const pinned = mission!.history
          .slice(0, -48)
          .filter((item) =>
            /^Verified completion:/.test(item.result) &&
            (item.action === "farm" || item.action === "collect"))
          .slice(-4);
        mission!.history = [...pinned, ...newest];
      }
      save();
      db!.log(action, result);
      if (result.startsWith("Verified completion:"))
        setPlannerState("verified progress", {
          detail: result.slice(0, 180),
        });
    };
    configureProvider(await makeProvider(profile.ai));
    const advisor = new Advisor({
      model: profile.ai.model,
      maxCalls: maxCallsPerHour(profile),
      initialCalls: mission.calls,
      saveCalls: (calls) => {
        mission!.calls = calls;
        save();
      },
    });
    const loadModule = async (path: string) =>
      (await import(pathToFileURL(resolve(path)).href)).default;
    const server: ServerAdapter = profile.adapterModule
      ? await loadModule(profile.adapterModule)
      : profile.server.adapter === "amata"
        ? amata
        : vanilla;
    if (!server?.id)
      throw Error("Server adapter must export a default ServerAdapter object");
    const client: typeof mf = profile.clientModule
      ? await loadModule(profile.clientModule)
      : mf;
    const pathfinder: typeof pf = profile.pathfinderModule
      ? await loadModule(profile.pathfinderModule)
      : pf;
    mkdirSync(runtimePath("minecraft-auth"), { recursive: true, mode: 0o700 });
    const b = (bot = client.createBot({
      host: profile.server.host,
      port: profile.server.port,
      version: profile.server.version,
      username: profile.username,
      auth: profile.server.auth,
      profilesFolder: runtimePath("minecraft-auth"),
      hideErrors: true,
      respawn: false,
    }));
    b.loadPlugin(pathfinder.pathfinder);
    server.prepare?.(b);
    b.on("error", (e) => {
      error = e.message;
      console.error("CONNECTION_ERROR", e.message);
    });
    b.on("end", () => {
      cancelSkillWork("connection ended");
      if (!shutdown) {
        console.log("SESSION_STOP", "connection ended");
        if (!stopLifecycleHalted) supervisor.halt("connection ended");
        stopLifecycleHalted = true;
      }
      connected = false;
      shutdown = true;
      currentHome?.halt();
      controller?.abort();
    });
    b.on("spawn", () => {
      const m = new pathfinder.Movements(b);
      m.canDig = false;
      m.allowParkour = false;
      m.allow1by1towers = false;
      b.pathfinder.setMovements(m);
    });
    b.on("resourcePack", () => {
      if (profile.server.acceptResourcePack) b.acceptResourcePack();
    });
    b.on("death", () => {
      cancelSkillWork("player died");
      supervisor.death("player died");
      currentHome?.halt();
      controller?.abort();
      if (b.entity) {
        let carried: ItemStack[] | undefined;
        try {
          carried = inventorySnapshot(
            Object.entries(inventory(b)).map(([name, count]) => ({ name, count })),
          );
        } catch {
          carried = undefined;
        }
        death = {
          at: Date.now(),
          position: xyz(b.entity.position),
          ...(carried?.length ? { inventory: carried } : {}),
        };
        db!.set("death", death);
      }
      if (profile.autoRespawn === false) paused = true;
      record(
        "death",
        "Player died; recover the latest authorized death site when possible",
      );
    });
    b.on("messagestr", (message, origin) => {
      if (origin === "system" && serverNotice(message, origin) && denied(message)) {
        paused = true;
        cancelSkillWork("server denied edit");
        supervisor.halt("server denied edit");
        currentHome?.halt();
        controller?.abort();
        stop(b);
        record("permission", "Server denied an edit; paused");
      }
    });
    const state = () => ({
      connected,
      paused,
      busy,
      goal: mission!.goal,
      status: mission!.status,
      task: mission!.task,
      suspendedTask: mission!.suspendedTask,
      work: mission!.work,
      activity: currentHome?.activity,
      control: supervisor.snapshot(),
      homesteadWork: currentHome?.workStatus(),
      planning: !!controller,
      planner: plannerState,
      reason: mission!.reason,
      history: mission!.history.slice(-8),
      position: b.entity ? xyz(b.entity.position) : null,
      health: b.health,
      food: b.food,
      graveRecovery: death
        ? {
            attempts: death.tries ?? 0,
            retryAt: death.retryAt,
            accounting: deathAccounting(death, deathExpired(death, Date.now())),
          }
        : undefined,
      inventory: b.entity ? inventory(b) : {},
      stored: currentHome?.life.inventoryKnown ? currentHome.life.bank : undefined,
      error,
      ai: advisor.status(),
      skill: skillStatus(),
      viewer: viewerUrl || undefined,
    });
    control = await serveLive(runtimePath("control"), (command) => {
      if (command === "__state") return { ok: true, state: state() };
      if (command === "stop") {
        cancelSkillWork("control stop");
        if (!stopLifecycleHalted && !shutdown && !supervisor.closed) {
          supervisor.halt("control stop");
          stopLifecycleHalted = true;
        }
        setTimeout(requestStop, 250);
        return { ok: true };
      }
      if (command === "halt") {
        paused = true;
        cancelSkillWork("control halt");
        if (!shutdown) supervisor.halt("control halt");
        controller?.abort();
        currentHome?.halt();
        stop(b);
        return { ok: true };
      }
      if (command === "resume") {
        paused = false;
        nextHomeAttemptAt = 0;
        if (mission!.status === "blocked") {
          mission!.status = "running";
          delete mission!.reason;
          save();
        }
        if (currentHome) {
          currentHome.halted = false;
          currentHome.resetHomeReturn();
        }
        return { ok: true };
      }
      if (command.startsWith("task ") && command.slice(5).trim()) {
        if (
          busy ||
          currentSkill ||
          (mission!.task && mission!.task.status === "running" && !paused)
        )
          return {
            ok: false,
            error: "Finish or pause the active task before replacing it",
          };
        goalChange = command.slice(5).trim();
        cancelSkillWork("goal replaced");
        supervisor.replaceTask(`goal: ${goalChange}`);
        paused = false;
        return { ok: true };
      }
      // Chosen behavior: live skill requests are accepted when the runner is
      // awake/connected and no mission task/work is active. They are queued
      // (bounded) and executed at the next safe checkpoint in the main loop.
      // Active task/work is rejected instead of paused or clobbered.
      if (command === "skill" || command.startsWith("skill ")) {
        let parsed: ReturnType<typeof parseSkillCommand>;
        try {
          parsed = parseSkillCommand(command);
        } catch (failure) {
          return {
            ok: false,
            error: failure instanceof Error ? failure.message : String(failure),
          };
        }
        if (!skillRegistry.has(parsed.skillId))
          return {
            ok: false,
            error: `Unknown skill "${parsed.skillId}"; use a registered built-in skill id`,
          };
        if (!connected || shutdown || paused || !currentHome)
          return {
            ok: false,
            error:
              "Runner is not active; resume and connect before requesting a skill",
          };
        if (b.health <= 0)
          return {
            ok: false,
            error: "Player is not alive; wait for respawn before requesting a skill",
          };
        if (currentSkill)
          return {
            ok: false,
            error: `Skill "${currentSkill.request.skillId}" is already running`,
          };
        if (mission!.task || mission!.work)
          return {
            ok: false,
            error:
              "Runner is busy with an active task/work; finish or pause it before running a skill",
          };
        const queued = skillQueue.enqueue({
          skillId: parsed.skillId,
          ...(parsed.params !== undefined ? { params: parsed.params } : {}),
          source: "control",
          reason: "Live control skill request",
        });
        if (!queued.ok) return { ok: false, error: queued.error };
        return {
          ok: true,
          output: `Queued skill ${parsed.skillId} (${queued.position}/${skillQueue.limit})`,
        };
      }
      return { ok: false, error: "Unknown command" };
    });
    if (server.authenticate)
      await server.authenticate(b, !!profile.server.register);
    const deadline = Date.now() + 90000;
    let lastRespawn = 0;
    while (
      !shutdown &&
      (!b.entity || b.game?.gameMode !== "survival" || b.health <= 0) &&
      Date.now() < deadline
    ) {
      // Rejoining after a death can leave the player waiting on the server's
      // respawn screen. Ask once a second instead of timing out as unavailable.
      if (b.entity && b.health <= 0 && Date.now() - lastRespawn > 1000) {
        lastRespawn = Date.now();
        try {
          b.respawn();
        } catch {}
      }
      await delay(250);
    }
    if (
      shutdown ||
      !b.entity ||
      b.game?.gameMode !== "survival" ||
      b.health <= 0
    )
      throw Error(
        "Survival world unavailable; finish any server onboarding first",
      );
    await b.waitForChunksToLoad();
    connected = true;
    if (profile.viewer) {
      try {
        const moduleName = "prismarine-viewer";
        type ViewerStart = (
          bot: mf.Bot,
          settings: {
            port?: number;
            host?: string;
            firstPerson?: boolean;
            viewDistance?: number;
          },
        ) => Server;
        const loaded = (await import(moduleName)) as {
          mineflayer?: ViewerStart;
          default?: { mineflayer?: ViewerStart; supportedVersions?: string[] };
          supportedVersions?: string[];
        };
        const startViewer = loaded.mineflayer ?? loaded.default?.mineflayer;
        if (typeof startViewer !== "function")
          throw Error("prismarine-viewer is unavailable");
        const supported = loaded.supportedVersions ?? loaded.default?.supportedVersions ?? [];
        const viewerVersion = supported.includes(profile.server.version)
          ? profile.server.version
          : (supported.at(-1) ?? profile.server.version);
        // prismarine-viewer rejects future protocol versions in the browser
        // even when the packet/chunk shape is compatible. Emit its newest
        // supported frontend protocol while keeping the real bot untouched.
        const viewerBot = new Proxy(b, {
          get(target, prop) {
            if (prop === "version") return viewerVersion;
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
          set(target, prop, value) {
            (target as unknown as Record<PropertyKey, unknown>)[prop] = value;
            return true;
          },
        });
        const host = profile.viewer.host ?? "127.0.0.1";
        const port = profile.viewer.port ?? 3007;
        const firstPerson = profile.viewer.firstPerson ?? true;
        const viewDistance = profile.viewer.viewDistance ?? 6;
        const started = startViewer(viewerBot, {
          port,
          host,
          firstPerson,
          viewDistance,
        }) as unknown as {
          listening?: boolean;
          once?: (event: string, listener: (e: Error) => void) => void;
          off?: (event: string, listener: (e: Error) => void) => void;
          on?: (event: string, listener: (e: Error) => void) => void;
          close?: () => void;
        };
        if (started && typeof started.listening === "boolean") {
          if (!started.listening && started.once && started.on) {
            await new Promise<void>((resolve, reject) => {
              const onError = (e: Error) => reject(e);
              started.once!("error", onError);
              started.once!("listening", () => {
                started.off?.("error", onError);
                resolve();
              });
            });
          }
          started.on?.("error", (e) => console.error("VIEWER_ERROR", e.message));
        } else if (started && typeof started.close !== "function") {
          throw Error("prismarine-viewer did not start");
        }
        viewerServer = started as unknown as Server;
        // prismarine-viewer's mineflayer adapter returns bot.viewer rather than
        // the underlying http.Server; it starts listening synchronously.
        await delay(100);
        viewerUrl = `http://${host.includes(":") ? `[${host}]` : host}:${port}/`;
        console.log(
          "VIEWER",
          JSON.stringify({
            url: viewerUrl,
            firstPerson,
            viewDistance,
            protocolVersion: viewerVersion,
          }),
        );
      } catch (e) {
        console.error(
          "VIEWER_ERROR",
          e instanceof Error ? e.message : String(e),
        );
        if (viewerServer?.listening) viewerServer.close();
        viewerServer = undefined;
      }
    }
    const savedZone = db.get<Zone | undefined>("zone", undefined);
    if (
      shouldStartRandomTravel(
        profile,
        savedZone,
        existsSync(runtimePath("home.json")),
      )
    ) {
      if (!server.randomTravel)
        throw Error("Server adapter does not support configured random travel");
      const from = xyz(b.entity.position);
      await server.randomTravel(b);
      await b.waitForChunksToLoad();
      if (!b.entity || b.health <= 0 || b.game?.gameMode !== "survival")
        throw Error("Survival world unavailable after random travel");
      const to = xyz(b.entity.position);
      db.set("randomTravel", { from, to, at: Date.now() });
      console.log("RANDOM_TRAVEL", JSON.stringify({ from, to }));
    }
    const zone =
      profile.zone ??
      db.get<Zone>("zone", profile.server.randomTravel ? rtpZone(b) : privateZone(b));
    db.set("zone", zone);
    const inZone = () =>
      inside(zone.travel, b.entity.position) && b.game.dimension === zone.dimension;
    const homeFile = runtimePath("home.json");
    const canReturnHome = () =>
      profile.mode === "homestead" && !!server.homeCommand && existsSync(homeFile);
    if (!inZone() && !canReturnHome())
      throw Error("Player is outside the authorized zone or dimension");
    const landFile = runtimePath("land.json");
    const configuredLand =
      profile.land ??
      (existsSync(landFile)
        ? land(landFile)
        : {
            protected: [],
            forest: [zone.mine],
            quarry: [zone.mine],
            // The permanent house may use the owner's authorized building area.
            estate: [zone.build],
          });
    writeFileSync(
      landFile,
      JSON.stringify({
        ...configuredLand,
        bounds: { build: zone.build, mine: zone.mine },
      }),
      { mode: 0o600 },
    );
    const awake = () => connected && !shutdown && !paused && b.health > 0;
    const active = () => awake() && b.game.dimension === zone.dimension;
    const home = (currentHome = new HomesteadBot(b, active, server, zone));
    home.supervisor = supervisor;
    home.ai = advisor;
    home.goal = mission.goal;
    home.priorities = profile.priorities;
    home.preferredWood = profile.preferredWood;
    home.houseWish = profile.house;
    home.progression = profile.progression ?? "basic";
    home.nightPolicy = new NightPolicy(runtimePath("night-skip.json"), profile.stayAwake === true);
    death = db.get<typeof death>("death", death);
    const projectFile = runtimePath("house-project.json");
    if (profile.project && !existsSync(projectFile)) {
      const project = JSON.parse(readFileSync(profile.project, "utf8"));
      if (typeof project.blueprint !== "string")
        throw Error("Configured project requires a blueprint path");
      project.blueprint = resolve(project.blueprint);
      writeFileSync(projectFile, JSON.stringify(project, null, 2), {
        mode: 0o600,
      });
    }
    if (profile.chat) {
      const courtesy = new Courtesy(
        b,
        active,
        new ChatMemory(runtimePath("chat-memory.json")),
        1500,
      );
      courtesy.aiReply = (text, context) =>
        withScopedLease(
          supervisor,
          {
            owner: "runner",
            category: "chat",
            label: "chat",
            optional: true,
          },
          async (lease, signal) => {
            const pending = advisor.reply(text, {
              ...context,
              persona: profile.persona,
              botName: b.username,
              goal: mission!.goal,
            });
            if (signal.aborted) {
              lease?.check();
              return undefined;
            }
            const reply = await new Promise<
              Awaited<ReturnType<Advisor["reply"]>>
            >((resolve, reject) => {
              const onAbort = () => {
                try {
                  lease?.check();
                  reject(new Error("chat lease ended"));
                } catch (failure) {
                  reject(failure);
                }
              };
              signal.addEventListener("abort", onAbort, { once: true });
              pending.then(
                (value) => {
                  signal.removeEventListener("abort", onAbort);
                  resolve(value);
                },
                (failure) => {
                  signal.removeEventListener("abort", onAbort);
                  reject(failure);
                },
              );
            });
            if (signal.aborted || !lease?.isCurrent()) return undefined;
            lease.check();
            return reply;
          },
        );
      home.greet = () => courtesy.greet(false);
      walkPauses.set(b, () =>
        courtesy.needsAttention() ? home.greet : undefined,
      );
      b.on("messagestr", (message, origin) => {
        const clean = chatText(message);
        const q = publicMessage(clean, b.username);
        // Amata relays player chat as formatted system lines with a time
        // prefix ("23:32 [Амата] Name: text"). Do not require the raw line to
        // start with "[" before stripping colors/time prefixes.
        if (
          origin !== "chat" &&
          !q &&
          !/^(?:\d{2}:\d{2}\s+)?\[(?:Амата|Сайт)\]/iu.test(clean)
        )
          return;
        const intent =
          q && addressedTo(q.text, b.username) && nightChatIntent(q.text);
        if (intent === "hold") home.nightPolicy?.requested(q!.name);
        else if (intent === "allow") home.nightPolicy?.released(q!.name);
        if (q)
          console.log(
            "CHAT_IN",
            JSON.stringify({
              origin,
              from: q.name,
              channel: /\[Сайт\]/iu.test(clean) ? "web" : "game",
              length: q.text.length,
            }),
          );
        courtesy.message(clean, active, home.activity, home.away);
      });
    }
    const permissions = land();
    const makeSkills = () => {
      const executor = new Skills(b, structuredClone(zone), active, supervisor);
      executor.canChange = (p) => permitted(permissions, p, "home");
      executor.canHarvestAt = (p) =>
        inside(zone.mine, p) && permitted(permissions, p, "quarry");
      return executor;
    };
    let skills = makeSkills();
    console.log(
      "READY",
      JSON.stringify({
        username: b.username,
        goal: mission.goal,
        position: xyz(b.entity.position),
      }),
    );
    const homestead = profile.mode === "homestead";
    const workshop = homestead ? (await import("./workshop.ts")).workshop : undefined;
    const floor = (b.game as { minY?: number }).minY ?? -64;
    let actionInFlight = "mission";
    let nextPlanAt = 0;
    let nextMaintenanceAt = 0;
    let nextReviewAt = Date.now() + reviewIntervalMs;
    let nextRecoveryAt = 0;
    let preparedPlan: MissionChoice | undefined;
    let sessionFailures = 0;
    let workFailures = 0;
    const cooldown = new Map<string, number>();
    let recovery: { action: string; category: string; detail: string; suggestion?: string } | undefined;
    const keyOf = (choice: MissionChoice) => {
      if (choice.kind === "workshop") return choice.action;
      if (choice.kind === "skill") return `skill:${choice.skillId}`;
      if (choice.kind !== "task") return choice.kind;
      const { action, item, site } = choice.decision;
      return action === "build" ? `build:${site}` : `${action}:${item}`;
    };
    const readJSON = <T>(file: string): T | undefined =>
      existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as T : undefined;
    const projectEvidence = (materials = false) => {
      const configured = readJSON<{
        status?: string;
        phase?: string;
        procurementTargets?: Record<string, number>;
        execution?: { next?: string };
      }>(projectFile);
      if (configured) return {
        kind: "configured",
        status: configured.status,
        phase: configured?.phase,
        placed: readJSON<{ verified?: unknown[] }>(runtimePath("house-build.json"))?.verified?.length ?? 0,
        procurementTargets: configured.procurementTargets,
        next: configured.execution?.next,
      };
      const design = plannedHouse();
      return design && {
        kind: "designed",
        status: design.status,
        ...plannedHouseEvidence(design, b, permissions,
          materials ? usefulStock(home.life.inventoryKnown) : undefined),
      };
    };
    const projectIdentity = (): CompletionProjectIdentity | undefined => {
      const configured = readJSON<{
        id?: string;
        title?: string;
      }>(projectFile);
      if (configured?.id)
        return {
          id: configured.id,
          ...(configured.title ? { name: configured.title } : {}),
          kind: "configured",
        };
      const design = plannedHouse() as
        | {
            id?: string;
            brief?: Record<string, unknown>;
            origin?: number[];
          }
        | undefined;
      if (design?.id) {
        const brief = design.brief ?? {};
        const name = [brief.style, brief.wood, brief.stone ? "stone" : undefined]
          .filter((value) => typeof value === "string" && value)
          .join(" ");
        return {
          id: design.id,
          ...(name ? { name } : {}),
          kind: "designed",
        };
      }
      if (existsSync(runtimePath("home.json"))) {
        try {
          const state = home.load();
          if (state?.job) {
            const plan = state.job.plan;
            return {
              id: `starter:${(state.site?.base ?? []).join(",")}`,
              name:
                state.job.goal ||
                [plan?.reason, plan?.proposal].filter(Boolean).join(" ") ||
                "starter cabin",
              kind: "starter",
            };
          }
        } catch {}
      }
      return undefined;
    };
    const planIdentity = (
      plan: Decision | undefined,
    ): CompletionProjectIdentity | undefined => {
      if (!plan || plan.action !== "build") return undefined;
      const name = [plan.reason, plan.proposal]
        .filter((part) => typeof part === "string" && part.trim())
        .join(" ");
      return {
        id: `plan:${plan.site}:${plan.width}x${plan.length}:${plan.wood}:${plan.roof}`,
        ...(name ? { name } : {}),
        kind: "task-plan",
      };
    };
    const planContext = () => ({
      goal: mission!.goal,
      priorities: profile.priorities,
      inventory: inventory(b),
      stored: home.life.inventoryKnown ? home.life.bank : undefined,
      health: b.health,
      food: b.food,
      time: b.time.timeOfDay,
      position: xyz(b.entity.position),
      history: mission!.history,
      suspendedTask: mission!.suspendedTask,
      homestead,
      home: homestead && existsSync(runtimePath("home.json")) ? home.load() : null,
      project: projectEvidence(true),
      recovery,
      coolingDown: [...cooldown].filter(([, until]) => until > Date.now()).map(([key]) => key),
      lastSkill: mission!.lastSkill
        ? {
            skillId: mission!.lastSkill.skillId,
            status: mission!.lastSkill.status,
            ok: mission!.lastSkill.ok,
            result: mission!.lastSkill.result,
            ...(mission!.lastSkill.error
              ? { error: mission!.lastSkill.error }
              : {}),
          }
        : undefined,
    });
    const startPlanning = () => {
      if (controller || preparedPlan) return;
      if (Date.now() < nextPlanAt) {
        if (plannerState.state !== "deferred/backoff")
          setPlannerState("deferred/backoff", {
            cause: plannerState.state,
            retryAt: Math.max(nextPlanAt, advisor.retryAfter),
          });
        return;
      }
      const snapshot = planContext();
      const direct = localPlan(snapshot.goal);
      if (direct) {
        const evidence = completionEvidence(
          { reason: direct.reason },
          mission!.goal,
          mission!.history,
          inventory(b),
          { plan: direct },
        );
        if (evidence.confirmed) {
          const receipt = [...mission!.history].reverse().find(({ result }) =>
            result.startsWith("Verified completion:"));
          preparedPlan = {
            kind: "complete",
            reason: receipt?.result ?? `Verified completion: ${evidence.detail}`,
          };
          setPlannerState("deferred/backoff", { cause: "local-complete" });
          return;
        }
        const choice = { kind: "task", decision: direct, reason: direct.reason } as const;
        if ((cooldown.get(keyOf(choice)) ?? 0) <= Date.now()) {
          preparedPlan = choice;
          setPlannerState("ready", { detail: "local task" });
          return;
        }
      }
      const planning = new AbortController();
      controller = planning;
      setPlannerState("planning", { detail: "mission" });
      const token = supervisor.snapshot();
      let leased = false;
      void withScopedLease(
        supervisor,
        {
          owner: "runner",
          category: "model",
          label: "mission",
          signal: planning.signal,
          optional: true,
        },
        async (lease, signal) => {
          leased = true;
          const choice = await advisor.mission(snapshot, homestead, signal);
          if (
            planning.signal.aborted ||
            !lease?.isCurrent() ||
            !supervisor.isCurrent(token) ||
            !active() ||
            mission!.goal !== snapshot.goal
          ) {
            const reason = planning.signal.aborted
              ? "aborted"
              : !lease?.isCurrent()
                ? "lease-stale"
                : !supervisor.isCurrent(token)
                  ? "epoch-changed"
                  : !active()
                    ? "inactive"
                    : "goal-changed";
            setPlannerState("unsafe to resume", { reason });
            return;
          }
          preparedPlan = choice ?? (
            homestead && snapshot.goal === profile.goal && snapshot.project &&
            (cooldown.get("auto") ?? 0) <= Date.now()
              ? { kind: "workshop", action: "auto", reason: "Continue the configured house and its supplies" }
              : undefined
          );
          if (!choice) {
            const invalid = /invalid model response|invalid plan/i.test(
              advisor.lastError,
            );
            const failureState = invalid ? "invalid plan" : "provider unavailable";
            const retryAt = Date.now() + 15000;
            nextPlanAt = retryAt;
            error = invalid
              ? "Invalid mission plan; local survival remains active"
              : "Provider unavailable; local survival remains active";
            setPlannerState(failureState, {
              detail: advisor.lastError.slice(0, 180),
              retryAt: Math.max(retryAt, advisor.retryAfter),
            });
          } else {
            error = "";
            setPlannerState("ready", { detail: `planned ${choice.kind}` });
          }
        },
      ).finally(() => {
        if (!leased) nextPlanAt = Date.now() + 2000;
        if (controller === planning) controller = undefined;
      });
    };
    const requestRecovery = (action: string, failure: unknown) => {
      recovery = { action, category: failureCategory(action, failure), detail: failureDetail(failure) };
      if (!homestead || recoveryController || Date.now() < nextRecoveryAt ||
          !existsSync(runtimePath("home.json"))) return;
      const request = recovery;
      const snapshot = planContext();
      const abort = new AbortController();
      recoveryController = abort;
      nextRecoveryAt = Date.now() + 45000;
      const token = supervisor.snapshot();
      let leased = false;
      void withScopedLease(
        supervisor,
        {
          owner: "runner",
          category: "model",
          label: "recovery",
          signal: abort.signal,
          optional: true,
        },
        async (lease, signal) => {
          leased = true;
          const advice = await advisor.recover({
            failedAction: request.action,
            failure: request.category,
            detail: request.detail,
            available: ["store", "audit", "farm", "explore", "new-mine", "blocked"],
            stock: snapshot.inventory,
            stored: snapshot.stored,
            recent: snapshot.history.slice(-5),
          }, signal);
          if (
            advice &&
            !abort.signal.aborted &&
            request === recovery &&
            supervisor.isCurrent(token) &&
            lease?.isCurrent()
          ) {
            request.suggestion = advice.action;
            record("recovery", `${request.category}: ${advice.action}`);
          }
        },
      ).finally(() => {
        if (!leased) nextRecoveryAt = Date.now() + 5000;
        if (recoveryController === abort) recoveryController = undefined;
      });
    };
    const idle = async () => {
      const watch = guard(
        b,
        active,
        () => home.emergencyRetreat(),
        (point) => inside(zone.travel, point),
        undefined,
        undefined,
        { supervisor },
      );
      try {
        watch.tick();
        if (!watch.ok()) {
          await watch.resolve();
        } else if (active()) {
          if (b.food < 20) await skills.eat();
          await home.greet?.();
        }
      } catch (failure) {
        if (active()) console.log("IDLE_SAFETY", failureCategory("idle", failure));
      } finally {
        watch.close();
      }
      await delay(250);
    };
    const maintain = async () => {
      if (!workshop || skills.threat() || Date.now() < nextMaintenanceAt) return;
      nextMaintenanceAt = Date.now() + 5000;
      actionInFlight = "maintenance";
      await workshop(home, ["maintain", "5"], floor);
    };
    const usefulStock = (includeBank: boolean) => {
      const counts = inventory(b);
      if (includeBank) {
        for (const [name, quantity] of Object.entries(home.life.bank)) {
          counts[name] = (counts[name] ?? 0) + quantity;
        }
      }
      return counts;
    };
    const runWork = async (action: WorkshopAction): Promise<WorkResult> => {
      const before = projectEvidence();
      const hadAudit = home.life.inventoryKnown;
      const carried = usefulStock(false);
      const stock = usefulStock(hadAudit);
      let reported: WorkResult | undefined;
      await workshop!(home, [action, String(workSliceSeconds)], floor, { report: (result) => {
        if (!reported || result.status === "complete" || result.status === "blocked" ||
            (result.status === "progress" && reported.status !== "blocked"))
          reported = result;
      } });
      if (reported?.status === "complete" || reported?.status === "blocked") return reported;
      const after = projectEvidence();
      const isHouse = action === "house" || action === "house-build" || action === "rebuild";
      if (isHouse && /^(done|complete|completed)$/.test(after?.status ?? ""))
        return { status: "complete", detail: "Building executor verified the project" };
      if (["house-report", "survey", "light-home", "pickup"].includes(action))
        return { status: "complete", detail: `Finished ${action}` };
      if (after?.placed !== undefined && after.placed > (before?.placed ?? 0))
        return { status: "progress", detail: `House ${after.phase ?? ""}, ${after.placed} verified blocks` };
      if (after?.phase && after.phase !== before?.phase)
        return { status: "progress", detail: `House entered phase ${after.phase}` };
      const comparableBank = hadAudit && home.life.inventoryKnown;
      const current = usefulStock(comparableBank);
      const baseline = comparableBank ? stock : carried;
      const gains = Object.entries(current).filter(([item, n]) => n > (baseline[item] ?? 0) &&
        (action !== "mine" && action !== "deep" || item === (action === "mine" ? "raw_iron" : "diamond")));
      if (gains.length) {
        const detail = gains.slice(0, 5).map(([item, n]) => `+${n - (baseline[item] ?? 0)} ${item}`).join(", ");
        return { status: ["timber", "forge"].includes(action) ? "complete" : "progress", detail };
      }
      return reported ?? { status: "running", detail: `No verified gain during ${home.activity || action}` };
    };
    while (!shutdown) {
      // A server-side death can interrupt a pending task; never treat its lost
      // inventory as a completion. Recover only the latest death location.
      if (!paused && (b.health <= 0 || death && Date.now() >= (death.retryAt ?? 0))) {
        busy = true;
        const attempted = death;
        let outcome: RecoveryOutcome = "skipped";
        let recoveryBefore: Record<string, number> | undefined;
        const allowed = (p: Vec3) =>
          inside(zone.travel, p) && !permissions.protected.some((box) => inside(box, p));
        const safe = () => active() && death === attempted &&
          allowed(b.entity.position) && b.health >= 8 && !skills.threat();
        try {
          if (b.health <= 0) {
            b.respawn();
            for (let i = 0; i < 80 && b.health <= 0 && !shutdown && !paused; i++)
              await delay(250);
          }
          if (!active()) throw Error("Respawn unavailable");
          home.halted = false;
          skills = makeSkills();
          const descendReady = () =>
            active() && !paused && death === attempted;
          const descendAllowed = (p: Vec3) =>
            inside(zone.build, p) &&
            !permissions.protected.some((box) => inside(box, p));
          try {
            await climbDown(b, descendReady, descendAllowed);
          } catch (descendError) {
            if (!active() || paused) throw descendError;
            record("recovery", failureDetail(descendError));
          }
          try {
            await clearLeafPocket(b, descendReady, descendAllowed);
          } catch (pocketError) {
            if (!active() || paused) throw pocketError;
            record("recovery", failureDetail(pocketError));
          }
          if (attempted) recoveryBefore = inventory(b);
          if (attempted && Date.now() >= (attempted.retryAt ?? 0) &&
              Date.now() - attempted.at < DEATH_WINDOW_MS && allowed(pos(attempted.position))) {
            const where = pos(attempted.position);
            if (!safe()) {
              outcome = "unsafe";
            } else {
              actionInFlight = "grave";
              record("recovery", "Recovering items from the latest death");
              if (server.graveTeleport && b.entity.position.distanceTo(where) > 8) {
                try {
                  await server.graveTeleport(b, attempted.position, safe);
                } catch (failure) {
                  record("recovery", failureDetail(failure));
                }
              }
              if (!safe()) throw Error("Grave approach unsafe");
              const findGrave = () => recentGrave(home.ownGraves(48), where, (p) => !allowed(p));
              let grave = server.id === "amata" ? findGrave() : undefined;
              if (!grave) await home.approachRecovery(where, 5, safe);
              if (server.id === "amata") {
                for (let i = 0; i < 8 && !grave && safe(); i++) {
                  grave = findGrave();
                  if (!grave) await delay(500);
                }
              }
              if (grave?.chest) {
                const result = await home.recoverGrave(grave.chest, grave.sign, safe);
                outcome = result.remaining > 0 ? "failed" : "recovered";
                record("recovery", `Grave stacks taken ${result.taken}, remaining ${result.remaining}`);
              } else {
                const result = await home.collectDropsNear(where, 8, safe, allowed);
                if (!result.gained && !result.remaining)
                  throw Error("No grave or item pickup confirmed");
                outcome = result.remaining > 0 ? "failed" : "recovered";
                record("recovery", result.remaining > 0
                  ? `Dropped items taken ${result.gained}, remaining stacks ${result.remaining}`
                  : "Recovered dropped items");
              }
              home.life.inventoryKnown = false;
              home.life.resetSearch();
              if (outcome === "failed" && workshop && safe() &&
                  b.inventory.emptySlotCount() === 0 && existsSync(runtimePath("home.json"))) {
                const state = home.load();
                if (b.entity.position.distanceTo(pos(state.site.marker)) > 12)
                  await home.returnHome(state, "store grave cargo");
                await workshop(home, ["store", "20"], floor);
              }
            }
          }
        } catch (failure) {
          outcome = active() && !safe() ? "unsafe" : "failed";
          record("recovery", failureDetail(failure));
          if (active() && b.health <= 5 && skills.threat() && existsSync(runtimePath("home.json"))) {
            try {
              await home.returnHome(home.load(), "critical health at grave");
            } catch (retreatError) {
              record("recovery", failureDetail(retreatError));
            }
          }
        } finally {
          // A manual halt leaves the retry budget intact.
          if (!paused && !shutdown && attempted && Date.now() >= (attempted.retryAt ?? 0)) {
            let accounted = attempted;
            if (recoveryBefore && death === attempted && active()) {
              try {
                const after = inventory(b);
                const gained: ItemStack[] = [];
                for (const [name, count] of Object.entries(after)) {
                  const delta = count - (recoveryBefore[name] ?? 0);
                  if (delta > 0) gained.push({ name, count: delta });
                }
                if (gained.length) accounted = recordRecovered(attempted, gained);
              } catch {
                // Keep the pre-attempt snapshot if the inventory changed state.
              }
            }
            const settled = settleDeath(attempted, death, outcome, Date.now());
            if (
              settled.keep &&
              death === attempted &&
              accounted !== attempted &&
              accounted.recovered
            )
              settled.keep = { ...settled.keep, recovered: accounted.recovered };
            death = settled.keep;
            db.set("death", death ?? null);
            if (death && death.at === attempted?.at && death.retryAt)
              record("recovery", `Grave retry in ${Math.ceil((death.retryAt - Date.now()) / 1000)}s`);
            else if (!death) {
              const account = deathAccounting(
                accounted,
                outcome === "failed" || outcome === "unsafe",
              );
              record(
                "recovery",
                (outcome === "failed" || outcome === "unsafe"
                  ? "Grave recovery retry budget exhausted"
                  : "Grave recovery settled") +
                  `; recovered ${account.totals.recovered}/${account.totals.carried}` +
                  `, missing ${account.totals.missing}, expired ${account.totals.expired}`,
              );
            }
          }
          busy = false;
        }
      }
      if (goalChange) {
        cancelSkillWork("goal changed");
        controller?.abort();
        recoveryController?.abort();
        preparedPlan = undefined;
        recovery = undefined;
        nextPlanAt = 0;
        nextHomeAttemptAt = 0;
        nextReviewAt = Date.now() + reviewIntervalMs;
        workFailures = sessionFailures = 0;
        cooldown.clear();
        home.halted = false;
        mission = {
          goal: goalChange,
          status: "running",
          history: [],
          calls: mission.calls,
        };
        home.goal = goalChange;
        goalChange = undefined;
        save();
      }
      if (awake() && !inZone()) {
        preparedPlan = undefined;
        controller?.abort();
        recoveryController?.abort();
        if (mission.status === "running" && Date.now() >= nextHomeAttemptAt) {
          busy = true;
          try {
            if (!canReturnHome()) throw Error("Outside the authorized zone with no home command");
            await home.returnHome(home.load(), "outside authorized zone", awake);
            nextHomeAttemptAt = 0;
            error = "";
            record("home", "Return to the authorized zone confirmed");
          } catch (failure) {
            if (!awake()) continue;
            error = failure instanceof Error ? failure.message : String(failure);
            if (failure instanceof HomeReturnError && failure.retryAt) {
              nextHomeAttemptAt = failure.retryAt;
              record("recovery", error);
            } else {
              mission.status = "blocked";
              mission.reason = error;
              record("failure", error);
            }
          } finally {
            busy = false;
          }
        }
        if (!inZone()) {
          await delay(1000);
          continue;
        }
      }
      if (!active()) {
        if (paused || shutdown || b.health <= 0)
          cancelSkillWork("runner inactive");
        preparedPlan = undefined;
        await delay(250);
        continue;
      }
      // Safe skill checkpoint: awake/active, no active mission task/work and
      // not already running a skill. Halt/stop/death/goal changes clear the
      // queue and abort the current request through its supervisor lease.
      if (
        !currentSkill &&
        skillQueue.size > 0 &&
        !mission.task &&
        !mission.work
      ) {
        const request = skillQueue.dequeue();
        if (request) {
          const controller = new AbortController();
          const activeSkill: ActiveSkill = {
            request,
            startedAt: Date.now(),
            controller,
          };
          currentSkill = activeSkill;
          actionInFlight = `skill:${request.skillId}`;
          busy = true;
          let skillRecord: SkillRunRecord;
          try {
            skillRecord = await executeSkillRequest({
              request,
              bot: b,
              supervisor,
              home: home as unknown as HomesteadSkillHomeLike,
              skills: skills as unknown as Parameters<
                typeof executeSkillRequest
              >[0]["skills"],
              registry: skillRegistry,
              signal: controller.signal,
              check: () => {
                if (!active()) throw Error("Runner is not active");
                if (home.halted) throw Error("Homestead is halted");
                if (b.health <= 0) throw Error("Player is dead");
              },
            });
          } catch (failure) {
            const message =
              failure instanceof Error
                ? failure.message
                : String(failure);
            skillRecord = {
              id: request.id,
              skillId: request.skillId,
              ...(request.params !== undefined
                ? { params: request.params }
                : {}),
              source: request.source,
              ...(request.reason !== undefined
                ? { reason: request.reason }
                : {}),
              status: "failed",
              ok: false,
              result: `skill_failed: ${message}`.slice(0, 500),
              error: {
                code: "skill_failed",
                message: message.slice(0, 300),
              },
              steps: [],
              startedAt: activeSkill.startedAt,
              finishedAt: Date.now(),
              durationMs: Math.max(0, Date.now() - activeSkill.startedAt),
            };
          } finally {
            if (currentSkill === activeSkill) currentSkill = undefined;
            busy = false;
            actionInFlight = "mission";
          }
          mission.lastSkill = skillRecord;
          save();
          if (skillRecord.ok) {
            record(
              `skill:${skillRecord.skillId}`,
              `Verified completion: ${skillRecord.result}`,
              { operationId: `skill:${skillRecord.id}` },
            );
            error = "";
          } else {
            record(
              `skill:${skillRecord.skillId}`,
              `Skill ${skillRecord.skillId} ${skillRecord.status}: ${skillRecord.result}`,
            );
            if (skillRecord.error?.code === "timeout")
              cooldown.set(
                `skill:${skillRecord.skillId}`,
                Date.now() + 120000,
              );
            else if (skillRecord.status === "failed")
              cooldown.set(
                `skill:${skillRecord.skillId}`,
                Date.now() + 120000,
              );
          }
          await delay(250);
          continue;
        }
      }
      if (mission.status !== "running") {
        await idle();
        continue;
      }
      busy = true;
      actionInFlight = "mission";
      try {
        if (b.health < 6) {
          actionInFlight = "heal";
          let healed = false;
          if (
            profile.mode === "homestead" &&
            existsSync(runtimePath("home.json"))
          ) {
            const state = home.load();
            const healer = home.skills(state);
            const basePoint = pos(state.site.base);
            try {
              if (b.entity.position.distanceTo(basePoint) > 16 &&
                  (healer.threat() || !selectFood(b) && b.food < 18))
                await home.returnHome(state, "emergency healing or food resupply");
            } catch (homeError) {
              console.log("LOW_HEALTH_HOME_SKIP", failureCategory("heal", homeError));
            }
            if (workshop && state.respawn && state.claimed && state.job.status === "done" &&
                !selectFood(b) && b.food < 18 && !healer.threat() && Date.now() >= nextMaintenanceAt) {
              nextMaintenanceAt = Date.now() + 15000;
              await workshop(home, ["maintain", "5"], floor);
            }
            const until = Date.now() + 60000;
            while (active() && Date.now() < until && b.health < 8) {
              if (healer.threat()) break;
              if (b.food < 20) {
                const ate = await healer.eat().catch(() => false);
                if (!ate && b.food < 18) break;
              }
              await delay(1000);
              if (b.health >= 8) {
                healed = true;
                break;
              }
            }
            if (healed)
              record(
                "heal",
                `Recovered to ${Math.round(b.health * 10) / 10} health, ${b.food} food`,
              );
          }
          if (!healed && b.health < 6)
            throw Error("Health too low to continue safely");
        }
        if (profile.mode === "homestead") {
          actionInFlight = "home";
          // A new home is surveyed once; an established one is never moved.
          if (!existsSync(runtimePath("home.json"))) await home.choose(0);
          let state = home.load();
          if (!state.claimed) {
            await home.claim();
            state = home.load();
          }
          home.refreshSurvey();
          if (state.job.status === "blocked")
            throw Error("Home construction blocked; inspect home state");
          if (state.job.status !== "done" || !state.respawn) {
            await home.run(60, true);
            continue;
          }
        }
        const workWaiting = (mission.work?.retryAt ?? 0) > Date.now();
        const reviewing = homestead && mission.work &&
          (mission.work.action === "auto" || workWaiting) && Date.now() >= nextReviewAt;
        if (!mission.task && (!mission.work || reviewing)) startPlanning();
        const atCheckpoint = !reviewing || workWaiting || (() => {
          const state = home.load();
          return !state.farmPass && !state.mineTrip &&
            b.entity.position.distanceTo(pos(state.site.base)) <= 18;
        })();
        if (preparedPlan && !mission.task && !atCheckpoint) {
          if (
            plannerState.state !== "unsafe to resume" ||
            plannerState.reason !== "waiting for safe checkpoint"
          )
            setPlannerState("unsafe to resume", {
              reason: "waiting for safe checkpoint",
            });
        }
        if (preparedPlan && !mission.task && atCheckpoint) {
          const choice = preparedPlan;
          preparedPlan = undefined;
          nextReviewAt = Date.now() + reviewIntervalMs;
          const missingProject = choice.kind === "workshop" &&
            ["house-build", "house-report"].includes(choice.action) && !existsSync(projectFile);
          if (missingProject || (cooldown.get(keyOf(choice)) ?? 0) > Date.now()) {
            if (missingProject) cooldown.set(keyOf(choice), Date.now() + 120000);
            record("defer", missingProject ? "Requested house project is missing" : "Recently blocked action is cooling down");
            nextPlanAt = Date.now() + 10000;
          } else if (choice.kind === "blocked") {
            if (!mission.work) {
              mission.reason = choice.reason;
              nextPlanAt = Date.now() + 60000;
              record("defer", choice.reason);
            }
          } else if (choice.kind === "complete") {
            const confirmation = completionEvidence(
              choice,
              mission.goal,
              mission.history,
              inventory(b),
              { plan: localPlan(mission.goal) },
            );
            if (confirmation.confirmed) {
              mission.status = "complete";
              mission.reason = choice.reason;
              mission.work = mission.suspendedTask = undefined;
              error = "";
              save();
              continue;
            }
            setPlannerState("deferred/backoff", {
              cause: "completion-rejected",
              detail: confirmation.detail,
            });
            record(
              "defer",
              "Completion claim needs a verified goal milestone or inventory evidence: " +
                confirmation.detail,
            );
            nextPlanAt = Date.now() + 10000;
          } else if (choice.kind === "workshop") {
            if (mission.work?.action !== choice.action) {
              const now = Date.now();
              mission.work = { action: choice.action, reason: choice.reason,
                startedAt: now, lastProgressAt: now, stalledSlices: 0 };
              workFailures = 0;
              record("plan", choice.reason);
            }
          } else if (choice.kind === "skill") {
            if (!skillRegistry.has(choice.skillId)) {
              cooldown.set(keyOf(choice), Date.now() + 120000);
              record("defer", `Unknown skill "${choice.skillId}"`);
              nextPlanAt = Date.now() + 10000;
            } else {
              const queued = skillQueue.enqueue({
                skillId: choice.skillId,
                ...(choice.params !== undefined
                  ? { params: choice.params }
                  : {}),
                source: "mission",
                reason: choice.reason,
              });
              if (queued.ok) {
                record(
                  "plan",
                  `Queued skill ${choice.skillId}: ${choice.reason}`,
                );
                nextPlanAt = Date.now() + 10000;
                if (!mission.work) continue;
              } else {
                cooldown.set(keyOf(choice), Date.now() + 120000);
                record("defer", queued.error);
                nextPlanAt = Date.now() + 10000;
              }
            }
          } else if (choice.kind === "task") {
            mission.work = undefined;
            const suspended = mission.suspendedTask;
            if (suspended?.plan && suspended.plan.action === choice.decision.action &&
                suspended.plan.item === choice.decision.item &&
                (miningOrder([{ ...suspended, status: "running" }]) ||
                  suspended.plan.count === choice.decision.count &&
                  suspended.plan.site === choice.decision.site)) {
              mission.task = { ...suspended, status: "running", failures: 0, unchanged: 0, error: undefined };
              mission.suspendedTask = undefined;
            } else {
              mission.task = { id: Date.now(), goal: choice.reason, plan: choice.decision,
                status: "running", failures: 0 };
            }
            workFailures = 0;
            save();
          }
        }
        if (mission.work) {
          const work = mission.work;
          if ((work.retryAt ?? 0) > Date.now()) {
            if (work.action !== "farm") await maintain();
            await idle();
            continue;
          }
          actionInFlight = work.action;
          const workId = workOperationId(work);
          const result = await runWork(work.action);
          if (!active()) continue;
          const settled = updateWork(work, result);
          const detail = `${result.status}: ${result.detail}`;
          if (mission.history.at(-1)?.result !== detail)
            record(work.action, detail, { operationId: workId });
          else save();
          if (result.status === "complete" && !["house-report", "survey", "light-home", "pickup"].includes(work.action)) {
            const project = ["house", "house-build", "rebuild"].includes(work.action)
              ? projectIdentity()
              : undefined;
            record(work.action, `Verified completion: ${result.detail}`, {
              taskStatus: "done",
              operationId: workId,
              ...(project ? { project } : {}),
            });
          }
          if (result.status === "progress" || result.status === "complete") {
            error = "";
            workFailures = 0;
          }
          if (settled) {
            if (result.status !== "complete") {
              cooldown.set(work.action, Date.now() + 120000);
              requestRecovery(work.action, result.detail);
            }
            mission.work = undefined;
            save();
          }
          await delay(250);
          continue;
        }
        const task = mission.task;
        if (!task) {
          await maintain();
          await idle();
          continue;
        }
        actionInFlight = task.plan?.action ?? "task";
        if (workshop && miningOrder([task])) {
          const previous = task.progress;
          await workshop(home, ["auto", "60"], floor, { job: task, save });
          if (!active()) continue;
          if (task.status === "done") {
            record(actionInFlight, `Verified completion: ${task.progress}`, {
              plan: task.plan,
              target: task.target,
              progress: task.progress,
              taskStatus: "done",
              operationId: taskOperationId(task.id),
              taskId: task.id,
              project: planIdentity(task.plan),
            });
            mission.task = undefined;
          } else if (task.status === "blocked") {
            cooldown.set(keyOf({ kind: "task", decision: task.plan!, reason: task.goal }), Date.now() + 120000);
            record(actionInFlight, task.error ?? "Mining blocked", {
              operationId: taskOperationId(task.id),
              taskId: task.id,
            });
            requestRecovery(actionInFlight, task.error ?? "Mining blocked");
            mission.suspendedTask = task;
            mission.task = undefined;
          } else if (previous !== task.progress) {
            record(actionInFlight, task.progress ?? "Mining in progress", {
              operationId: taskOperationId(task.id),
              taskId: task.id,
            });
            error = "";
          }
          save();
          continue;
        }
        if (workshop && !selectFood(b) && (b.food < 12 || b.health < 14 && b.food < 18) &&
            Date.now() >= nextMaintenanceAt) {
          actionInFlight = "maintenance";
          nextMaintenanceAt = Date.now() + 5000;
          await workshop(home, ["maintain", "12"], floor);
          continue;
        }
        const executor = homestead ? home.skills(home.load()) : skills;
        const watch = guard(
          b,
          active,
          () => {
            home.emergencyRetreat();
            paused = true;
          },
          (p) => inside(zone.travel, p),
          undefined,
          undefined,
          { supervisor },
        );
        const prev = executor.guard;
        executor.guard = () => prev() && watch.ok();
        try {
          if (b.food < 20) await executor.eat();
          if (watch.ok()) await home.greet?.();
          const before = JSON.stringify([
            inventory(b),
            task.progress,
            task.visited,
            task.scaffold,
            task.base,
          ]);
          const done = await executor.step(task, save);
          if (!active()) continue;
          const after = JSON.stringify([
            inventory(b),
            task.progress,
            task.visited,
            task.scaffold,
            task.base,
          ]);
          task.unchanged =
            before === after && !done ? (task.unchanged ?? 0) + 1 : 0;
          if (done) {
            record(
              task.plan!.action,
              `Verified completion: ${task.progress ?? task.goal}`,
              {
                plan: task.plan,
                target: task.target,
                progress: task.progress,
                taskStatus: "done",
                operationId: taskOperationId(task.id),
                taskId: task.id,
                project: planIdentity(task.plan),
              },
            );
            mission.task = undefined;
          } else if (task.unchanged >= 8) {
            record(task.plan!.action, "No observable progress, re-plan");
            cooldown.set(keyOf({ kind: "task", decision: task.plan!, reason: task.goal }), Date.now() + 120000);
            requestRecovery(actionInFlight, "No observable progress");
            task.error = "No observable progress";
            task.status = "blocked";
            mission.suspendedTask = task;
            mission.task = undefined;
          }
          save();
          sessionFailures = 0;
          error = "";
        } catch (failure) {
          if (!watch.ok() && active()) await watch.resolve();
          throw failure;
        } finally {
          executor.guard = prev;
          watch.close();
        }
      } catch (e) {
        if (shutdown || paused) continue;
        const raw = e instanceof Error ? e.message : String(e);
        if (death && Date.now() - death.at < 15000 && /ABORT_ERR|aborted/i.test(raw))
          continue;
        error = /Unexpected token|not valid JSON|invalid model response/i.test(raw)
          ? "invalid model response"
          : raw.replace(/[<>｜]/g, "").slice(0, 200);
        if (mission.history.at(-1)?.result !== error) {
          console.log("MISSION_RETRY", error);
          record("failure", error);
        }
        requestRecovery(actionInFlight, e);
        if (mission.task && actionInFlight === mission.task.plan?.action && ++mission.task.failures >= 3) {
          const task = mission.task;
          cooldown.set(keyOf({ kind: "task", decision: task.plan!, reason: task.goal }), Date.now() + 120000);
          task.status = "blocked";
          task.error = error;
          mission.suspendedTask = task;
          mission.task = undefined;
          save();
        } else if (mission.work && actionInFlight === mission.work.action && ++workFailures >= 2) {
          cooldown.set(mission.work.action, Date.now() + 120000);
          mission.work = undefined;
          workFailures = 0;
          save();
        } else if (!mission.task && !mission.work && actionInFlight === "home" && ++sessionFailures >= 6) {
          mission.status = "blocked";
          mission.reason = error;
          save();
        }
        if (/no safe route down from the canopy|climb down stopped/.test(error))
          await delay(1500);
        await idle();
      } finally {
        busy = false;
      }
      await delay(250);
    }
  } finally {
    cancelSkillWork("runner closed");
    shutdown = true;
    supervisor.close();
    controller?.abort();
    recoveryController?.abort();
    control?.close();
    if (bot) {
      const closeViewer = (
        bot as unknown as { viewer?: { close?: () => void } }
      ).viewer?.close;
      if (closeViewer) closeViewer();
      else if (viewerServer?.listening) viewerServer.close();
      stop(bot);
      bot.quit();
    }
    db?.db.close();
    rmSync(path, { force: true });
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onTerminate);
  }
}
