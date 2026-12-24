import { surfaceAt } from "./survey.ts";
import { plannedHouse } from "./house-plot.ts";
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
  settleDeath,
  type Death,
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
import { HomesteadBot } from "./homestead.ts";
import { ChatMemory } from "./chat-memory.ts";
import { Courtesy } from "./courtesy.ts";
import { guard } from "./defense.ts";
import { runtimePath } from "./runtime-state.ts";
import { Store } from "./store.ts";
import { inventory, Skills, stop } from "./skills.ts";
import { walkPauses } from "./walk.ts";
import { serveLive } from "./live-control.ts";
import { planMission, type Mission } from "./mission.ts";
import { failureCategory, failureDetail } from "./recovery.ts";
import { vanilla } from "./servers/adapter.ts";
import { amata } from "./servers/amata.ts";
import { denied, land, permitted } from "./land.ts";
import { inside, pos, xyz, zoneAround, type Zone, type Box } from "./world.ts";
import { maxCallsPerHour, type Profile } from "./profile.ts";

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
  let mission: Mission | undefined;
  let death: Death | undefined;
  const requestStop = () => {
    shutdown = true;
    paused = true;
    controller?.abort();
    currentHome?.halt();
    if (bot) stop(bot);
  };
  process.once("SIGINT", requestStop);
  process.once("SIGTERM", requestStop);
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
    const record = (action: string, result: string) => {
      mission!.history.push({ action, result: result.slice(0, 500) });
      mission!.history = mission!.history.slice(-32);
      save();
      db!.log(action, result);
    };
    configureProvider(await makeProvider(profile.ai));
    const advisor = new Advisor({
      model: profile.ai.model,
      maxCalls: maxCallsPerHour(profile),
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
      currentHome?.halt();
      controller?.abort();
      if (b.entity) {
        death = { at: Date.now(), position: xyz(b.entity.position) };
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
      reason: mission!.reason,
      history: mission!.history.slice(-8),
      position: b.entity ? xyz(b.entity.position) : null,
      health: b.health,
      food: b.food,
      inventory: b.entity ? inventory(b) : {},
      error,
      ai: advisor.status(),
    });
    control = await serveLive(runtimePath("control"), (command) => {
      if (command === "__state") return { ok: true, state: state() };
      if (command === "stop") {
        setTimeout(requestStop, 250);
        return { ok: true };
      }
      if (command === "halt") {
        paused = true;
        controller?.abort();
        currentHome?.halt();
        stop(b);
        return { ok: true };
      }
      if (command === "resume") {
        paused = false;
        if (mission!.status === "blocked") {
          mission!.status = "running";
          save();
        }
        if (currentHome) currentHome.halted = false;
        return { ok: true };
      }
      if (command.startsWith("task ") && command.slice(5).trim()) {
        if (
          busy ||
          (mission!.task && mission!.task.status === "running" && !paused)
        )
          return {
            ok: false,
            error: "Finish or pause the active task before replacing it",
          };
        goalChange = command.slice(5).trim();
        paused = false;
        return { ok: true };
      }
      return { ok: false, error: "Unknown command" };
    });
    if (server.authenticate)
      await server.authenticate(b, !!profile.server.register);
    const deadline = Date.now() + 90000;
    while (
      !shutdown &&
      (!b.entity || b.game?.gameMode !== "survival" || b.health <= 0) &&
      Date.now() < deadline
    )
      await delay(250);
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
    const savedZone = db.get<Zone | undefined>("zone", undefined);
    if (
      profile.server.randomTravel &&
      !profile.zone &&
      !savedZone &&
      !existsSync(runtimePath("home.json"))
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
    if (
      !inside(zone.travel, b.entity.position) ||
      b.game.dimension !== zone.dimension
    )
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
    const active = () =>
      connected &&
      !shutdown &&
      !paused &&
      b.health > 0 &&
      b.game.dimension === zone.dimension;
    const home = (currentHome = new HomesteadBot(b, active, server, zone));
    home.ai = advisor;
    home.goal = mission.goal;
    home.priorities = profile.priorities;
    home.preferredWood = profile.preferredWood;
    home.houseWish = profile.house;
    home.progression = profile.progression ?? "basic";
    home.nightPolicy = new NightPolicy(runtimePath("night-skip.json"));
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
        advisor.reply(text, {
          ...context,
          persona: profile.persona,
          botName: b.username,
          goal: mission!.goal,
        });
      home.greet = () => courtesy.greet();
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
      const executor = new Skills(b, structuredClone(zone), active);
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
    let failures = 0;
    let actionInFlight = "mission";
    let lastMissionRecovery = 0;
    let recentRecovery:
      | {
          failedAction: string;
          failure: string;
          action: string;
          reason: string;
          message: string;
        }
      | undefined;
    const consultMissionRecovery = async (
      failedAction: string,
      failureError: unknown,
      raw: string,
    ): Promise<boolean> => {
      if (
        profile.mode !== "homestead" ||
        !advisor ||
        !connected ||
        paused ||
        shutdown ||
        home.halted ||
        !home.ready()
      )
        return false;
      if (
        /OpenCode .* unavailable|invalid model response|mission planning stopped|ABORT_ERR|aborted/i.test(
          raw,
        )
      )
        return false;
      const now = Date.now();
      if (now - lastMissionRecovery < 45000) return false;
      lastMissionRecovery = now;
      const failure = failureCategory(failedAction, failureError);
      const detail = failureDetail(failureError);
      const state = home.load();
      const basePoint = pos(state.site.base);
      let advice;
      try {
        advice = await advisor.recover({
          failedAction,
          failure,
          detail,
          available: [
            "store",
            "audit",
            "farm",
            "home",
            "explore",
            "new-mine",
            "wait",
            "blocked",
          ],
          position: {
            distanceFromBase: Math.round(
              b.entity.position.distanceTo(basePoint),
            ),
            heightFromBase: Math.round(b.entity.position.y - basePoint.y),
            insideBuild: inside(zone.build, b.entity.position),
          },
          health: Math.round(b.health * 10) / 10,
          food: b.food,
          timeOfDay: Math.round(b.time.timeOfDay),
          slots: b.inventory.emptySlotCount(),
          carry: inventory(b),
          recent: mission?.history.slice(-5) ?? [],
          recoveryHistory: home.recoveryHistory.slice(-8),
        });
      } catch (recoveryError) {
        console.log(
          "RECOVERY_ERROR",
          failedAction,
          failure,
          failureDetail(recoveryError),
        );
        return false;
      }
      if (!advice) {
        console.log("RECOVERY_NO_ADVICE", failedAction, failure);
        return false;
      }
      console.log(
        "RECOVERY_ADVICE",
        JSON.stringify({
          failedAction,
          failure,
          action: advice.action,
          waitSeconds: advice.waitSeconds,
          reason: advice.reason.slice(0, 160),
          proposal: advice.proposal.slice(0, 160),
        }),
      );
      record(
        "recovery",
        `${failedAction} -> ${advice.action}: ${advice.reason.slice(0, 160)}`,
      );
      recentRecovery = {
        failedAction,
        failure,
        action: advice.action,
        reason: advice.reason.slice(0, 160),
        message: advice.message.slice(0, 160),
      };
      home.recoveryHistory = [
        ...home.recoveryHistory.slice(-19),
        {
          at: Date.now(),
          failedAction,
          failure,
          action: advice.action,
          outcome: "pending",
        },
      ];
      let applied = false;
      try {
        if (advice.action === "wait") {
          await delay(Math.max(5, Math.min(90, advice.waitSeconds)) * 1000);
          applied = true;
        } else if (advice.action === "home") {
          await home.returnHome(state);
          applied = true;
        } else if (advice.action === "store" || advice.action === "audit") {
          const { workshop } = await import("./workshop.ts");
          await workshop(
            home,
            ["store", "60"],
            (b.game as { minY?: number }).minY ?? -64,
          );
          applied = true;
        } else if (advice.action === "blocked") {
          console.log("RECOVERY_BLOCKED", failedAction, failure);
        } else {
          // Keep the recommendation for the next mission planning call instead
          // of immediately retrying the failed action unchanged.
          applied = true;
        }
      } catch (applyError) {
        console.log(
          "RECOVERY_ERROR",
          failedAction,
          failure,
          failureDetail(applyError),
        );
      }
      const last = home.recoveryHistory[home.recoveryHistory.length - 1];
      if (last) last.outcome = applied ? "applied" : "not-applied";
      return applied;
    };
    while (!shutdown) {
      // A server-side death can interrupt a pending task; never treat its lost
      // inventory as a completion. Recover only the latest death location.
      if (!paused && (death || b.health <= 0)) {
        busy = true;
        // The record that this attempt covers. A death during the attempt
        // replaces `death` and must survive it.
        const attempted = death;
        let outcome: RecoveryOutcome = "skipped";
        let retryDeath = false;
        try {
          if (b.health <= 0) {
            b.respawn();
            for (
              let i = 0;
              i < 80 && b.health <= 0 && !shutdown && !paused;
              i++
            )
              await delay(250);
          }
          if (!active()) throw Error("Respawn unavailable");
          home.halted = false;
          skills = makeSkills();
          if (
            death &&
            Date.now() - death.at < DEATH_WINDOW_MS &&
            inside(zone.travel, pos(death.position))
          ) {
            const where = pos(death.position);
            const safe = () => active() && b.health >= 10 && !skills.threat();
            if (safe()) {
              let teleported = false;
              if (
                server.graveTeleport &&
                b.entity.position.distanceTo(pos(death.position)) > 4
              ) {
                try {
                  await server.graveTeleport(b, death.position);
                  teleported = true;
                  await b.waitForChunksToLoad();
                  await delay(1200);
                } catch (teleportError) {
                  record("recovery", String(teleportError));
                }
              }
              if (!teleported)
                await skills.go(new pf.goals.GoalNear(...death.position, 5));
              const findGrave = () =>
                server.id === "amata"
                  ? recentGrave(
                      home.ownGraves(48),
                      where,
                      (p) =>
                        !inside(zone.travel, p) ||
                        !permitted(permissions, p, "home"),
                    )
                  : undefined;
              let grave = findGrave();
              if (server.id === "amata" && !grave)
                for (let i = 0; i < 8 && !grave; i++) {
                  await delay(500);
                  grave = findGrave();
                }
              if (grave?.chest) {
                const result = await home.recoverGrave(
                  grave.chest,
                  grave.sign,
                  safe,
                );
                outcome = result.remaining > 0 ? "failed" : "recovered";
              } else {
                const before = JSON.stringify(inventory(b));
                await home.collectDropsNear(where, 8, safe);
                if (JSON.stringify(inventory(b)) === before)
                  throw Error("grave location not confirmed");
                outcome = "recovered";
              }
            } else outcome = "unsafe";
          }
        } catch (e) {
          record("recovery", String(e));
          outcome = "failed";
          if (b.health <= 0) paused = true;
        } finally {
          const settled = settleDeath(attempted, death, outcome, Date.now());
          death = settled.keep;
          retryDeath = settled.retry;
          db.set("death", death ?? null);
          busy = false;
          if (mission.task) {
            record("replan", "Interrupted by death");
            mission.task = undefined;
            save();
          }
        }
        // Give a dangerous spot time to clear before the next attempt.
        if (retryDeath && !shutdown) await delay(5000);
      }
      if (goalChange) {
        failures = 0;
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
      if (paused || !connected || mission.status !== "running") {
        await delay(250);
        continue;
      }
      busy = true;
      actionInFlight = "mission";
      try {
        if (b.health < 6) throw Error("Health too low to continue safely");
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
        if (!mission.task) {
          mission.calls = mission.calls.filter((t) => Date.now() - t < 3600000);
          if (mission.calls.length >= maxCallsPerHour(profile)) {
            await delay(1000);
            continue;
          }
          mission.calls.push(Date.now());
          save();
          controller = new AbortController();
          const choice = await planMission(
            {
              goal: mission.goal,
              priorities: profile.priorities,
              inventory: inventory(b),
              health: b.health,
              food: b.food,
              time: b.time.timeOfDay,
              position: xyz(b.entity.position),
              history: mission.history,
              homestead: profile.mode === "homestead",
              home: existsSync(runtimePath("home.json")) ? home.load() : null,
              project: existsSync(projectFile)
                ? JSON.parse(readFileSync(projectFile, "utf8"))
                : (plannedHouse() ?? null),
              recovery: recentRecovery,
            },
            profile.ai.model,
            profile.mode === "homestead",
            AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]),
          );
          recentRecovery = undefined;
          controller = undefined;
          if (!active()) continue;
          if (choice.kind === "complete" || choice.kind === "blocked") {
            if (choice.kind === "complete") error = "";
            mission.status = choice.kind;
            mission.reason = choice.reason;
            save();
            continue;
          }
          if (choice.kind === "workshop") {
            actionInFlight = choice.action;
            const { workshop } = await import("./workshop.ts");
            await workshop(
              home,
              [choice.action, "60"],
              (b.game as { minY?: number }).minY ?? -64,
            );
            record(
              choice.action,
              `Slice finished; inventory ${JSON.stringify(inventory(b))}`,
            );
            failures = 0;
            continue;
          }
          mission.task = {
            id: Date.now(),
            goal: choice.reason,
            plan: choice.decision,
            status: "running",
            failures: 0,
          };
          save();
        }
        const task = mission.task;
        if (!task) continue;
        actionInFlight = task.plan?.action ?? "task";
        const executor =
          profile.mode === "homestead" ? home.skills(home.load()) : skills;
        const watch = guard(
          b,
          active,
          () => {
            home.emergencyRetreat();
            paused = true;
          },
          (p) => inside(zone.travel, p),
        );
        const prev = executor.guard;
        executor.guard = () => prev() && watch.ok();
        try {
          if (b.food < 16) await executor.eat();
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
            );
            mission.task = undefined;
          } else if (task.unchanged >= 8) {
            record(task.plan!.action, "No observable progress, re-plan");
            mission.task = undefined;
          }
          save();
          failures = 0;
          error = "";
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
        console.log("MISSION_RETRY", error);
        record("failure", error);
        if (await consultMissionRecovery(actionInFlight, e, raw)) {
          failures = 0;
          if (mission.task) mission.task.failures = 0;
          save();
          await delay(250);
          continue;
        }
        if (mission.task && ++mission.task.failures >= 3) {
          mission.task = undefined;
          save();
        }
        if (++failures >= 6) {
          mission.status = "blocked";
          mission.reason = error;
          save();
        }
        await delay(Math.min(30000, 1000 * 2 ** failures));
      } finally {
        busy = false;
      }
      await delay(250);
    }
  } finally {
    control?.close();
    if (bot) {
      stop(bot);
      bot.quit();
    }
    db?.db.close();
    rmSync(path, { force: true });
    process.off("SIGINT", requestStop);
    process.off("SIGTERM", requestStop);
  }
}
