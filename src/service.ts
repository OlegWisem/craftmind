import { Survival, checkHomestead, type Homestead } from "./survival.ts";
import { audit } from "./audit.ts";
import { createServer } from "node:http";
import { readFileSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { decide, line, models, localPlan } from "./brain.ts";
import { Store, type Job } from "./store.ts";
import { check, type Config, inside, pos, xyz, air, house } from "./world.ts";
import { inventory, Skills, stop } from "./skills.ts";
process.umask(0o077);
const survivalProfile = process.env.CRAFTMIND_PROFILE === "survival";
const c: Config & { homestead?: Homestead } = JSON.parse(
  readFileSync(survivalProfile ? "survival.json" : "config.json", "utf8"),
);
check(c);
const model = c.model ?? models[0];

const local =
  c.host === "127.0.0.1" && c.port === (survivalProfile ? 25577 : 25576);
if (!local) throw Error("Local trials only. Server rollout is pending.");
if (c.homestead && c.zone) checkHomestead(c.homestead, c.zone);
const db = new Store(survivalProfile ? "state/survival.db" : undefined);
let survival: Survival | undefined;
let survivalRetry = 0,
  protectedUntil = 0,
  lastAlert = 0;

let b: mf.Bot | undefined,
  s: Skills | undefined,
  phase = "starting",
  paused = db.get("paused", false),
  active = false,
  shutdown = false,
  epoch = 0;
let review = Date.now() + c.reviewMinutes * 60000,
  nextFailureReview = 0,
  retry = 0,
  brainRetry = 0,
  ai = false,
  failCount = 0,
  nextTalk = 0,
  initiative = Date.now() + 1800000,
  controller: AbortController | undefined;
let workingSince = 0;
let workEpoch = 0;
let emergency = false,
  retreat = 0,
  activity = "idle",
  lastChanged = "",
  lastReview = "",
  lastMessage: { name: string; text: string; t: number } | undefined;
const since = Date.now();
const monitoring = db.get("monitoring", since);
db.set("monitoring", monitoring);
function reports() {
  return [2, 24].map(
    (h) => db.get("audit" + h, null) ?? audit(db, monitoring, h),
  );
}
function checkpoint() {
  for (const hours of [2, 24]) {
    if (
      Date.now() >= monitoring + hours * 3600000 &&
      !db.get("audit" + hours, null)
    ) {
      const result = audit(db, monitoring, hours);
      db.set("audit" + hours, result);
      db.log("audit", JSON.stringify(result));
    }
  }
}
checkpoint();
setInterval(checkpoint, 60000);

function status() {
  const ready = b && s && phase === "ready";
  const visibleActivity =
    activity === "maintenance" && survival?.action ? survival.action : activity;
  return {
    phase,
    paused,
    activity: visibleActivity,
    ai,
    server: c.host + ":" + c.port,
    username: c.username,
    since,
    version: c.version,
    position: ready ? xyz(b!.entity.position) : null,
    health: ready ? b!.health : null,
    food: ready ? b!.food : null,
    inventory: ready ? inventory(b!) : {},
    job: db.next() ?? null,
    last: db.get<Job | null>("last", null) ?? db.jobs().at(-1),
    model,
    tokens: db.tokenTotals(),
    calls: db.calls(),
    dailyLimit: c.dailyCalls,
    talk: c.talk,
    survival: survival?.status(),
  };
}
function buildings() {
  if (!s || phase !== "ready") return [];
  return db
    .jobs()
    .filter((j) => j.base && j.plan)
    .slice(-5)
    .map((j) => {
      const plan = j.plan!,
        base = j.base!;
      const cells = house(base, plan).map((cell) => {
        const block = s!.read(pos(cell.at));
        const [x, y, z] = cell.at;
        return [
          x - base[0],
          y - base[1],
          z - base[2],
          block === cell.name
            ? block
            : !block
              ? "unknown"
              : air(block)
                ? "missing"
                : "conflict",
        ];
      });
      return {
        id: j.id,
        base,
        cells,
        width: plan.width,
        length: plan.length,
        roof: plan.roof,
      };
    });
}
function map() {
  if (!b || !s || phase !== "ready") return [];
  const center = b.entity.position.floored();
  const rows: string[] = [];
  for (let z = -12; z <= 12; z++) {
    let row = "";
    for (let x = -12; x <= 12; x++) {
      if (x === 0 && z === 0) {
        row += "@";
        continue;
      }
      const p = center.offset(x, 0, z),
        name = s.read(p);
      row += !name
        ? "?"
        : air(name)
          ? air(s.read(p.offset(0, -1, 0)))
            ? " "
            : "·"
          : name.includes("water")
            ? "~"
            : name.includes("log")
              ? "T"
              : name.includes("planks")
                ? "P"
                : name === "crafting_table"
                  ? "C"
                  : "#";
    }
    rows.push(row);
  }
  return rows;
}
function reset() {
  epoch++;
  controller?.abort();
  if (b && s) stop(b);
}
function command(cmd: string, arg: string) {
  if (cmd === "status") return status();
  if (cmd === "quarry" && survival && phase === "ready")
    return survival.quarrySurvey();
  if (cmd === "trees" && survival && phase === "ready")
    return survival.timberSurvey();
  if (cmd === "history") return db.recent(50);
  if (cmd === "report")
    return {
      status: status(),
      monitoring: reports(),
      currentSession: audit(
        db,
        since,
        Math.max(2, Math.ceil((Date.now() - since) / 3600000)),
      ),
      jobs: db.jobs().slice(-15),
      events: db.recent(15),
    };
  if (cmd === "inspect") return { ...status(), map: map(), zone: c.zone };
  if (cmd === "task") {
    if (!arg.trim() || arg.length > 1500) throw Error("goal length 1..1500");
    const j = db.enqueue(arg);
    db.log("task", String(j.id));
    brainRetry = retry = 0;
    return j;
  }
  if (cmd === "pause" || cmd === "resume") {
    paused = cmd === "pause";
    db.set("paused", paused);
    reset();
    retry = brainRetry = 0;
    db.log(cmd, "owner");
    return status();
  }
  if (cmd === "cancel" || cmd === "retry") {
    const j = db.jobs().find((j) => j.id === Number(arg));
    if (!j || !["queued", "running", "blocked"].includes(j.status))
      throw Error("invalid job id");
    reset();
    j.status = cmd === "cancel" ? "cancelled" : j.plan ? "running" : "queued";
    j.failures = 0;
    j.attempts = 0;
    j.error = undefined;
    j.unchanged = 0;
    if (j.plan?.action === "blocked") delete j.plan;
    db.save(j);
    db.log(cmd, arg);
    retry = brainRetry = 0;
    return j;
  }
  throw Error("unknown command");
}
const socket = survivalProfile ? "state/survival.sock" : "state/control.sock";
rmSync(socket, { force: true });
createServer((req, res) => {
  try {
    const u = new URL(req.url!, "http://local");
    res.end(
      JSON.stringify(
        command(u.pathname.slice(1), u.searchParams.get("arg") ?? ""),
      ),
    );
  } catch (e) {
    res.writeHead(400);
    res.end(JSON.stringify({ error: String(e) }));
  }
}).listen(socket);
createServer((req, res) => {
  if (
    req.headers.host !== "127.0.0.1:" + c.dashboardPort ||
    req.method !== "GET"
  ) {
    res.writeHead(403);
    res.end();
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  );
  if (req.url === "/status") {
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        ...status(),
        buildings: buildings(),
        map: map(),
        events: db.recent(8),
      }),
    );
    return;
  }
  const js = req.url === "/panel.js";
  res.setHeader(
    "Content-Type",
    js ? "text/javascript" : "text/html; charset=utf-8",
  );
  res.end(readFileSync(js ? "src/panel.js" : "src/panel.html"));
}).listen(c.dashboardPort, "127.0.0.1");
async function ask(data: Record<string, unknown>) {
  if (ai || Date.now() < brainRetry || db.calls() >= c.dailyCalls) return;
  ai = true;
  controller = new AbortController();
  const signal = controller.signal;
  db.log("codex", String(data.kind));
  const timeout = setTimeout(() => controller?.abort(), 95000);
  try {
    const { decision: answer, usage } = await decide(data, model, signal);
    if (usage)
      db.log("tokens", JSON.stringify({ model, kind: data.kind, ...usage }));
    if (signal.aborted) return;
    if (answer.proposal) db.log("proposal", answer.proposal);
    return answer;
  } catch (e) {
    if (!signal.aborted) {
      db.log("ai_error", String(e).slice(0, 100));
      brainRetry = Date.now() + 300000;
    }
  } finally {
    clearTimeout(timeout);
    ai = false;
  }
}
function block(j: Job, message: string) {
  j.status = "blocked";
  j.error = message;
  db.save(j);
  db.log("blocked", message);
  db.set("last", j);
}
async function plan(j: Job, kind: string) {
  const key = epoch;
  const d = await ask({
    kind,
    goal: j.goal,
    plan: j.plan,
    progress: j.progress,
    error: j.error,
    inventory: inventory(b!),
    health: b!.health,
    food: b!.food,
    sites: s!.candidates(7, 7),
    recent: db.recent(6).filter((r) => r.kind === "skill_error"),
  });
  if (key !== epoch || !d) return;
  db.log("decision", d.reason);
  if (d.action === "blocked") {
    block(j, d.reason);
    return;
  }
  if (kind === "task") {
    if (
      !["collect", "craft", "home", "build", "explore", "survive"].includes(
        d.action,
      )
    ) {
      block(j, "unsupported action");
      return;
    }
    j.plan = d;
    j.status = "running";
    review = Date.now() + c.reviewMinutes * 60000;
  } else {
    j.plan!.radius = d.radius;
    if (d.action === "home") retreat = Date.now() + 30000;
    if (d.action === "wait") retry = Date.now() + 60000;
  }
  db.save(j);
}
async function chat() {
  if (
    !c.talk ||
    !s ||
    !b ||
    paused ||
    ai ||
    Date.now() < nextTalk ||
    phase !== "ready"
  )
    return;
  const msg = lastMessage;
  if (msg && Date.now() - msg.t > 45000) {
    lastMessage = undefined;
    return;
  }
  if (
    !msg &&
    (Date.now() < initiative ||
      Object.keys(b.players).length < 2 ||
      !lastChanged)
  )
    return;
  lastMessage = undefined;
  const key = epoch;
  const memory = db.get<{ name: string; text: string; reply: string }[]>(
    "memory",
    [],
  );
  nextTalk = Date.now() + 60000;
  if (!msg) initiative = Date.now() + 1800000 + Math.random() * 3600000;
  const d = await ask({
    kind: msg ? "chat" : "initiative",
    persona: c.persona,
    msg,
    activity: lastChanged || db.next()?.goal,
    memory: memory.filter((m) => m.name === msg?.name).slice(-3),
  });
  if (
    !d ||
    key !== epoch ||
    d.action !== "say" ||
    !line(d.message) ||
    paused ||
    phase !== "ready" ||
    (msg && Date.now() - msg.t > 60000)
  )
    return;
  b.chat(line(d.message));
  db.log("said", line(d.message));
  if (msg)
    db.set(
      "memory",
      [
        ...memory,
        { name: msg.name, text: msg.text, reply: line(d.message) },
      ].slice(-60),
    );
}
async function run() {
  if (shutdown || !s || !b || paused || active || phase !== "ready" || !c.zone) return;
  if (
    !inside(c.zone.travel, b.entity.position) ||
    b.game.dimension !== c.zone.dimension
  ) {
    activity = "waiting for zone";
    return;
  }
  active = true;
  workingSince = Date.now();
  const key = epoch;
  workEpoch = key;
  const j = db.next();
  let isJob = false;
  try {
    if (survival) {
      if (emergency || retreat > Date.now()) {
        activity = "retreat";
        if (survival.secure) {
          await survival.enter();
          await delay(800);
        } else if (emergency) {
          protectedUntil = Date.now() + 20000;
          db.log("safety_logout", "danger before shelter");
          b.quit();
        }
        return;
      }
      if (Date.now() >= survivalRetry) {
        const supplies = new Set([j?.plan?.item ?? ""]);
        activity = survival.night ? "sheltering" : "maintenance";
        if (await survival.work(!!j, supplies)) {
          activity = survival.action;
          return;
        }
      }
      if (survival.night || (b.food < 9 && !survival.edible)) {
        activity = survival.night ? "sheltering" : "waiting for harvest";
        return;
      }
    } else if (emergency || b.food < 16 || retreat > Date.now()) {
      activity = "survival";
      if (b.food < 16 && (await s.eat())) {
        db.log("eat", "food " + b.food);
        return;
      }
      if (emergency || b.food < 8 || retreat > Date.now()) {
        if (b.entity.position.distanceTo(pos(c.zone.home)) > 2) await s.home();
        else if (b.food < 8 || emergency) activity = "sheltering";
        await delay(800);
        return;
      }
    }
    if (!j) {
      activity = "idle";
      return;
    }
    if (Date.now() < retry) {
      activity = "backoff";
      return;
    }
    if (!j.plan) {
      const local = localPlan(j.goal);
      if (local) {
        j.plan = local;
        j.status = "running";
        db.save(j);
        db.log("local_plan", String(j.id));
        return;
      }
      activity = "planning";
      if (ai || Date.now() < brainRetry || db.calls() >= c.dailyCalls) {
        activity = "waiting for AI";
        return;
      }
      void plan(j, "task").catch(() => db.log("plan_error", "task"));
      return;
    }
    if (
      ((Date.now() >= review && lastReview !== j.progress) ||
        (j.failures === 3 && !j.attempts && Date.now() >= nextFailureReview)) &&
      !ai &&
      Date.now() >= brainRetry &&
      db.calls() < c.dailyCalls
    ) {
      const reason = j.failures === 3 ? "failure" : "review";
      lastReview = j.progress ?? "";
      review = Date.now() + c.reviewMinutes * 60000;
      if (reason === "failure") {
        nextFailureReview = Date.now() + 15 * 60000;
        j.attempts = 1;
        db.save(j);
      }
      activity = "review";
      void plan(j, reason).catch(() => db.log("plan_error", reason));
      return;
    }
    if (activity === "review" && ai) return;
    isJob = true;
    j.status = "running";
    activity = j.plan.action;
    const save = () => {
      if (key === epoch) db.save(j);
    };
    const before = JSON.stringify([j.progress, inventory(b)]);
    const done = await s.step(j, save);
    if (key !== epoch) return;
    const after = JSON.stringify([j.progress, inventory(b)]);
    j.unchanged = !done && before === after ? (j.unchanged ?? 0) + 1 : 0;
    if (j.unchanged >= 8) throw Error("no measurable job progress");
    if (j.unchanged === 0) {
      j.failures = 0;
      j.error = undefined;
      j.attempts = 0;
    }

    if (done) {
      j.status = "done";
      db.log("done", j.goal);
      db.set("last", j);
    }
    lastChanged = j.goal + " " + (j.progress ?? "") + (done ? " done" : "");
    save();
  } catch (e) {
    if (key !== epoch) return;
    const error = (e instanceof Error ? e.message : "error").slice(0, 160);
    if (j && isJob) {
      j.failures++;
      j.error = error;
      db.log("skill_error", error);
      if (j.failures >= 6) block(j, error);
      else {
        db.save(j);
        retry = Date.now() + j.failures * 1200;
      }
    } else {
      db.log("survival_error", (survival?.action ?? activity) + ": " + error);
      if (survival) {
        survivalRetry = Date.now() + 3000;
        if (emergency && b.health <= 10) {
          protectedUntil = Date.now() + 30000;
          db.log("safety_logout", "retreat failed");
          b.quit();
        }
      } else await delay(2000);
    }
  } finally {
    active = false;
  }
}
function connect() {
  phase = "connecting";
  const bot = (b = mf.createBot({
    host: c.host,
    port: c.port,
    version: c.version,
    username: c.username,
    auth: "offline",
    hideErrors: true,
    respawn: true,
  }));
  bot.loadPlugin(pf.pathfinder);
  bot.on("error", (e) => db.log("network", e.name));
  bot.on("kicked", () => db.log("kicked", "server disconnect"));
  bot.on("death", () => {
    reset();
    phase = "dead";
    db.log("death", "respawn");
  });
  bot.on("respawn", () => {
    reset();
    phase = "transfer";
    s = undefined;
  });
  bot.on("spawn", async () => {
    phase = "loading";
    const current = epoch;
    try {
      await bot.waitForChunksToLoad();
      if (bot !== b || current !== epoch) {
        if (bot === b && phase === "loading") bot.quit();
        return;
      }
      if (!c.zone) {
        phase = "observe";
        return;
      }
      s = new Skills(
        bot,
        c.zone,
        () => b === bot && !paused && phase === "ready" && workEpoch === epoch,
      );
      survival = c.homestead ? new Survival(s, c.homestead, db) : undefined;
      phase = "ready";
      failCount = 0;
      emergency = false;
      db.log("spawn", JSON.stringify(xyz(bot.entity.position)));
    } catch {
      bot.quit();
    }
  });
  bot.on("physicsTick", () => {
    if (!s || paused || phase !== "ready" || bot !== b) return;
    if (s.read(bot.entity.position.offset(0, 1, 0)) === "water")
      bot.setControlState("jump", true);
    else if (!bot.pathfinder.isMoving() && bot.getControlState("jump"))
      bot.setControlState("jump", false);
    const risk = !survival?.inside && s.threat();
    if (
      survival &&
      survival.night &&
      active &&
      !["sheltering", "retreat"].includes(activity) &&
      !emergency &&
      Date.now() > lastAlert
    ) {
      lastAlert = Date.now() + 2500;
      if (bot.pathfinder.isMoving() || bot.targetDigBlock) {
        reset();
        db.log("night", "return to shelter");
      }
    }
    if (risk && !emergency) {
      reset();
      retreat = Date.now() + 10000;
      db.log("danger", "return home");
    }
    emergency = risk;
  });
  bot.on("chat", (name, text) => {
    if (
      c.talk &&
      phase === "ready" &&
      name !== bot.username &&
      text.toLowerCase().includes(bot.username.toLowerCase()) &&
      line(text)
    )
      lastMessage = { name, text, t: Date.now() };
  });
  bot.on("end", () => {
    if (b !== bot) return;
    reset();
    if (active && !shutdown) {
      process.exitCode = 1;
      setTimeout(() => {
        if (active) process.exit(1);
        else process.exitCode = 0;
      }, 1500);
    }
    phase = "disconnected";
    b = undefined;
    s = undefined;
    survival = undefined;
    lastMessage = undefined;
    db.log("disconnect", shutdown ? "shutdown" : "retry");
    if (!shutdown)
      setTimeout(
        connect,
        Math.max(
          protectedUntil - Date.now(),
          Math.min(120000, 3000 * 2 ** Math.min(6, failCount++)),
        ),
      );
  });
}
setInterval(() => {
  if (active && b && Date.now() - workingSince > 60000) {
    db.log("watchdog", "skill timeout");
    workingSince = Date.now();
    reset();
    b.quit();
  }
}, 5000);
setInterval(() => void run().catch(() => db.log("error", "tick")), 300);
setInterval(() => void chat().catch(() => db.log("error", "chat")), 2000);
setInterval(() => {
  if (s && b && phase === "ready") {
    db.log(
      "snapshot",
      JSON.stringify({
        p: xyz(b.entity.position),
        hp: b.health,
        food: b.food,
        activity: paused ? "paused" : status().activity,
        inv: inventory(b),
      }),
    );
    db.set("map", map());
  }
}, 60000);
process.on("SIGTERM", () => {
  shutdown = true;
  reset();
  b?.quit();
  setTimeout(() => process.exit(0), 400);
});
connect();
