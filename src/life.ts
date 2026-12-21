import { MineRisk } from "./mine-risk.ts";
import type { Advice } from "./brain.ts";
import { priorities, type Situation } from "./initiative.ts";

type Ask = (context: Record<string, unknown>) => Promise<Advice | undefined>;
type Observation = {
  action: string;
  result: "changed" | "blocked" | "unchanged";
  reason?: string;
};
export type Options = {
  situation: Situation;
  required: string;
  ordered?: boolean;
  target?: string;
  building: boolean;
  picks: number;
  canMineDiamond?: boolean;
  armor: (string | undefined)[];
  rebuilt: boolean;
};

// Only offer skills with a runnable executor. Survival and production prerequisites
// have priority over discretionary projects, even when advice arrives late.
export function choices(x: Options) {
  const s = x.situation,
    a = x.required;
  const allowed = (k: string) =>
    !((k === "mine" || k === "new-mine") && x.picks <= 0) &&
    !(k === "deep" && (x.picks <= 0 || x.canMineDiamond === false));
  const work = priorities(s).filter(allowed);
  const fallback = work.length ? work : ["audit"];
  const hungry = !s.allowRisk && (
    a === "hungry" || s.food < 12 ||
    (s.health < 16 && s.food < 18 && !s.pantryEmpty));
  if (hungry) {
    const foodWork = fallback.filter((k) =>
      ["farm", "store", "audit"].includes(k),
    );
    if (s.pantryEmpty && s.meals === 0)
      return foodWork.length ? foodWork : ["defer"];
    return [...new Set(["hungry", ...foodWork])];
  }
  if (s.slots < 5) return ["store", "audit"];
  let options = fallback;
  if (x.ordered || a === "rebuild") {
    options = options.filter(
      (k) => !["mine", "deep", "new-mine", "explore", "plan-house", "garden"].includes(k),
    );
    if (!options.length) options = [s.deep ? "store" : "audit"];
  }
  if (x.target?.startsWith("iron_"))
    options = options.filter((k) => !["plan-house", "deep"].includes(k));
  if (!x.ordered && x.building && !s.deep && !x.target?.startsWith("iron_"))
    options = ["build", ...options];
  if (a === "rebuild") {
    const alternatives = options.filter((k) =>
      [
        "lighting",
        "garden",
        "timber",
        "mine",
        "lights",
        "farm",
        "store",
        "audit",
      ].includes(k),
    );
    return [...new Set(["rebuild", ...alternatives, ...options])];
  }
  if (a === "shelter" || a === "hungry") return [...new Set(options)];
  if (a === "finish") return [...new Set(options)];
  if (["mine", "deep"].includes(a)) {
    let list = options.filter((k) => k !== "shelter");
    if (allowed(a)) list = [a, ...list];
    return [...new Set(list)];
  }
  return [...new Set([a, ...options])];
}

export class Life {
  readonly risk: MineRisk;
  cuts = 0;
  private unchanged = new Map<string, number>();
  private retryAt = 0;
  private nextCleanup = 0;
  cleanupDue() {
    return this.clock() >= this.nextCleanup;
  }
  noteCleanup() {
    this.nextCleanup = this.clock() + 30000;
  }
  resetSearch() {
    this.search = undefined;
  }
  private search?: { item: string; best: number; since: number; cuts: number };
  private objective = "";
  private stoneTarget = 0;
  reserveStone(carried: number, missing: number) {
    this.stoneTarget = carried + missing;
  }
  needsStone(carried: number) {
    if (carried >= this.stoneTarget) this.stoneTarget = 0;
    return this.stoneTarget > 0;
  }
  // Count useful yield separately from excavation. Torches, tool wear, trips
  // to storage and movement must not reset a fruitless expedition.
  miningStrategy(
    item: string,
    count: number,
    onExhaustion: "resupply" | "relocate" = "resupply",
  ) {
    const now = this.clock();
    if (!this.search || this.search.item !== item || count > this.search.best)
      this.search = { item, best: count, since: now, cuts: this.cuts };
    const elapsed = now - this.search.since;
    const dug = this.cuts - this.search.cuts;
    if (elapsed >= 600000 || dug >= 160) {
      this.search = undefined;
      if (onExhaustion === "relocate") return "relocate";
      this.failed(
        item === "diamond" ? "deep" : "mine",
        "frontier without yield",
      );
      return "resupply";
    }
    return elapsed >= 180000 || dug >= 24 ? "branches" : "survey";
  }
  readonly mineMemory = {
    branches: new Map<string, number>(),
    survey: new Map<string, number>(),
    faces: new Map<string, number>(),
    caves: new Set<string>(),
  };
  readonly bank: Record<string, number> = {};
  inventoryKnown = false;
  private pantryUntil = 0;
  private project?: {
    action: string;
    item: string;
    target: number;
    expires: number;
  };
  private completed = 0;
  private pending = false;
  private suggested?: Advice;
  private nextAsk = 0;
  private generation = 0;
  reset() {
    this.generation++;
    this.pending = false;
    this.recent = [];
    this.stoneTarget = 0;
    this.risk.clear();
    this.search = undefined;
    this.objective = "";
    this.unchanged.clear();
    this.cuts = this.retryAt = this.nextCleanup = 0;
    this.incident = false;
    this.nextLight = 0;
    for (const memory of Object.values(this.mineMemory)) memory.clear();
    this.previous = undefined;
    this.suggested = undefined;
    this.project = undefined;
    this.goal = "";
    this.nextAsk = 0;
    this.cooldown.clear();
    this.inventoryKnown = false;
    this.pantryUntil = 0;
    for (const k of Object.keys(this.bank)) delete this.bank[k];
  }
  private cooldown = new Map<string, number>();
  private recent: Observation[] = [];
  private previous?: { action: string; stamp: string };
  private clock: () => number;
  private incident = false;
  private nextLight = 0;
  goal = "";
  constructor(clock = Date.now) {
    this.clock = clock;
    this.risk = new MineRisk(clock);
  }
  mineEscape(point: { x: number; y: number; z: number }) {
    const encounters = this.risk.mark(point);
    this.generation++;
    this.pending = false;
    this.suggested = undefined;
    this.project = undefined;
    this.goal = "";
    this.previous = undefined;
    this.remember({ action: "mine", result: "blocked", reason: "hazard" });
    if (encounters >= 2) {
      for (const action of ["mine", "deep"])
        this.cooldown.set(action, this.clock() + 120000);
    }
    return encounters;
  }
  danger() {
    this.incident = true;
  }
  pantryKnownEmpty() {
    return this.clock() < this.pantryUntil;
  }
  notePantryEmpty(ms = 300000) {
    this.pantryUntil = this.clock() + ms;
  }
  pantryChanged() {
    this.pantryUntil = 0;
  }
  lightingDue() {
    return this.incident && this.clock() >= this.nextLight;
  }
  lightingChecked(success: boolean) {
    this.incident = !success;
    this.nextLight = this.clock() + (success ? 120000 : 30000);
  }
  status() {
    return {
      goal: this.goal,
      objective: this.objective,
      stoneTarget: this.stoneTarget,
      search: this.search,
      avoidedSites: this.risk.status(),
      cuts: this.cuts,
      deferredUntil: this.retryAt,
      cooldowns: Object.fromEntries(
        [...this.cooldown].filter(([, until]) => until > this.clock()),
      ),
      project: this.project,
      completed: this.completed,
      planning: this.pending,
      perimeter: this.incident,
      pantryEmpty: this.pantryKnownEmpty(),
      recent: this.recent.slice(-5),
    };
  }
  private remember(item: Observation) {
    this.recent.push(item);
    if (this.recent.length > 12) this.recent.shift();
  }
  // Only share known categories. Path errors may include coordinates,
  // server messages and other text that must not enter the advisor prompt.
  failed(action: string, error?: unknown) {
    if (this.project?.action === action) {
      this.project = undefined;
      this.goal = "";
    }
    this.previous = undefined;
    const reasons: [RegExp, string][] = [
      [/protected|conflict|claim|unverified|outside/i, "protected"],
      [/water|lava|unsafe|gravel/i, "hazard"],
      [/food|bread|hungry/i, "food"],
      [/pickaxe|durable pick|need stone|tool/i, "tool"],
      [/torch|coal|fuel|charcoal/i, "fuel"],
      [/wood|log|plank|stick/i, "wood"],
      [/chest|storage|inventory/i, "storage"],
      [/missed|route|path|reachable|frontier|walk/i, "route"],
    ];
    const reason = reasons.find(([pattern]) =>
      pattern.test(String(error)),
    )?.[1];
    this.remember({ action, result: "blocked", reason });
    const exhaustedForest =
      action === "timber" && /no isolated reachable tree/i.test(String(error));
    this.cooldown.set(
      action,
      Math.max(
        this.cooldown.get(action) ?? 0,
        this.clock() + (exhaustedForest ? 600000 : 90000),
      ),
    );
    this.suggested = undefined;
    this.nextAsk = Math.min(this.nextAsk, this.clock() + 5000);
  }
  choose(x: Options, stamp: string, ask?: Ask) {
    if (x.ordered) {
      this.generation++;
      this.pending = false;
      this.suggested = undefined;
      this.goal = "";
    }
    const priorObjective = this.objective;
    this.objective =
      !x.ordered && this.stoneTarget
        ? "rebuild"
        : (x.target ?? (x.required === "rebuild" ? "rebuild" : "initiative"));
    if (priorObjective && priorObjective !== this.objective) {
      this.generation++;
      this.pending = false;
      this.suggested = undefined;
      this.project = undefined;
      this.goal = "";
      this.nextAsk = 0;
    }
      const now = this.clock();
    if (this.previous) {
      const { action, stamp: prior } = this.previous;
      const changed = prior !== stamp;
      this.remember({ action, result: changed ? "changed" : "unchanged" });
      const stalls = changed ? 0 : (this.unchanged.get(action) ?? 0) + 1;
      this.unchanged.set(action, stalls);
      // Mining has an independent yield budget spanning surveys and movement.
      if (stalls >= 2 && action !== "mine" && action !== "deep")
        this.cooldown.set(action, now + 60000);
      if (action === "audit") this.cooldown.set(action, now + 300000);
    }
    const possible = choices(x);
    if (!possible.length) possible.push("audit");
    if (x.situation.deep && !possible.includes("store")) possible.push("store");

    if (possible.includes("defer"))
      this.cooldown.set("defer", this.pantryUntil || now + 1500);
    const available = possible.filter(
      (a) => a !== "defer" && (this.cooldown.get(a) ?? 0) <= now,
    );
    this.retryAt = 0;
    if (!available.length) {
      this.previous = undefined;
      this.project = this.suggested = undefined;
      this.goal = "";
      this.retryAt = Math.min(...possible.map((a) => this.cooldown.get(a)!));
      return "defer";
    }
    const count = (item: string) => {
      if (item === "__log")
        return [
          ...Object.entries(x.situation.carry),
          ...Object.entries(x.situation.bank),
        ]
          .filter(([name]) => name.endsWith("_log"))
          .reduce((sum, [, n]) => sum + n, 0);
      return (x.situation.carry[item] ?? 0) + (x.situation.bank[item] ?? 0);
    };
    let action = available[0] ?? "audit";
    const discretionary =
      !x.ordered &&
      !this.stoneTarget &&
      ["mine", "deep", "finish", "rebuild"].includes(x.required) &&
      !["hungry", "store"].includes(action);
    if (this.project) {
      const p = this.project;
      if (count(p.item) >= p.target) {
        this.completed++;
        console.log("LIFE_COMPLETE", p.item, p.target);
        this.project = undefined;
        this.goal = "";
        this.nextAsk = Math.min(this.nextAsk, now + 2000);
      } else if (
        !discretionary ||
        now >= p.expires ||
        (this.cooldown.get(p.action) ?? 0) > now
      ) {
        this.project = undefined;
        this.goal = "";
      } else if (discretionary && available.includes(p.action))
        action = p.action;
    }
    const plan = this.suggested;
    if (plan && !x.ordered) {
      this.suggested = undefined;
      const advisory =
        discretionary || (!this.stoneTarget && plan.action === action);
      if (
        advisory &&
        !this.project &&
        available.includes(plan.action) &&
        [
          "mine",
          "deep",
          "timber",
          "lights",
          "store",
          "farm",
          "forge",
          "build",
          "rebuild",
          "new-mine",
          "explore",
        ].includes(plan.action)
      ) {
        const items: Record<string, string> = {
          mine: "raw_iron",
          deep: "diamond",
          timber: "__log",
          lights: "torch",
        };
        const item = items[plan.action];
        if (item && plan.amount)
          this.project = {
            action: plan.action,
            item,
            target: count(item) + plan.amount,
            expires: now + 600000,
          };
        action = plan.action;
        this.goal = (plan.message || plan.reason).slice(0, 180);
        console.log("LIFE_GOAL", JSON.stringify({ action, goal: this.goal }));
      }
    }
    if (
      !this.project &&
      this.previous?.action !== action &&
      action !== plan?.action
    )
      this.goal = "";
    this.previous = { action, stamp };
    if (
      ask &&
      !x.ordered &&
      !this.stoneTarget &&
      !this.project &&
      !this.pending &&
      now >= this.nextAsk &&
      available.length &&
      action !== "shelter" &&
      action !== "hungry"
    ) {
      const generation = this.generation;
      this.pending = true;
      this.nextAsk = now + 30000;
      void ask({
        kind: "next",
        ...x,
        avoidedSites: this.risk.status(),
        available,
        recent: this.recent.slice(),
        perimeter: this.incident,
      })
        .then((a) => {
          if (
            a &&
            generation === this.generation &&
            available.includes(a.action)
          )
            this.suggested = a;
        })
        .catch(() => {})
        .finally(() => {
          if (generation === this.generation) this.pending = false;
        });
    }
    return action;
  }
}
