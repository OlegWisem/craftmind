import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { Box, Point } from "./world.ts";
import type { Stock } from "./smithy.ts";
export const kinds = [
  "build",
  "deliver",
  "retrieve",
  "gather",
  "farm",
  "inspect",
  "repair",
] as const;
export type Kind = (typeof kinds)[number];
export type Citizen = {
  name: string;
  skills: Kind[];
  areas: Box[];
  minHealth: number;
  minFood: number;
  night: boolean;
};
export type Order = {
  id: string;
  kind: Kind;
  area: Box;
  locks: string[];
  after: string[];
  stock: Stock;
  priority: number;
  worker?: string;
  target?: Point;
  product?: string;
  quantity?: number;
  expected?: string;
  project?: string;
};
export type Village = {
  world: string;
  people: Citizen[];
  orders: Order[];
  protected: Box[];
};
export type Vitals = { health: number; food: number; night: boolean };
export type Ticket = {
  id: string;
  worker: string;
  token: string;
  until: number;
  order: Order;
};
type Status = "pending" | "running" | "done" | "review" | "cancelled";
type Job = {
  order: Order;
  status: Status;
  attempts: number;
  worker?: string;
  token?: string;
  until?: number;
  detail?: string;
  progress?: string;
};
type State = { config: Village; paused: boolean; stock: Stock; jobs: Job[] };
const valid = (s: string) =>
  typeof s === "string" &&
  /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(s) &&
  !Object.hasOwn(Object.prototype, s);
const point = (p: number[]) =>
  Array.isArray(p) && p.length === 3 && p.every(Number.isSafeInteger);
const box = (b: Box) =>
  Array.isArray(b) &&
  b.length === 6 &&
  b.every(Number.isSafeInteger) &&
  b.slice(0, 3).every((n, i) => n <= b[i + 3]);
const contains = (a: Box, b: Box) =>
  [0, 1, 2].every((i) => a[i] <= b[i] && a[i + 3] >= b[i + 3]);
export const overlap = (a: Box, b: Box, gap = 0) =>
  [0, 1, 2].every((i) => a[i] <= b[i + 3] + gap && a[i + 3] + gap >= b[i]);
const checkStock = (stock: Stock) => {
  if (
    !stock ||
    typeof stock !== "object" ||
    Array.isArray(stock) ||
    Object.entries(stock).some(
      ([k, v]) =>
        !valid(k) || !Number.isSafeInteger(v) || v < 0 || k === "gold_nugget",
    )
  )
    throw Error("bad or reserved inventory");
};
export function validate(config: Village) {
  const { world, people, orders, protected: reserved } = config;
  if (
    !valid(world) ||
    !people.length ||
    !reserved.every(box) ||
    new Set(people.map((p) => p.name.toLowerCase())).size !== people.length ||
    new Set(orders.map((j) => j.id)).size !== orders.length
  )
    throw Error("invalid world or duplicate names");
  for (const p of people) {
    if (
      !valid(p.name) ||
      !/^\w{1,16}$/.test(p.name) ||
      !p.skills.every((k) => kinds.includes(k)) ||
      !p.areas.every(box) ||
      typeof p.night !== "boolean" ||
      ![p.minHealth, p.minFood].every(
        (v) => Number.isFinite(v) && v > 0 && v <= 20,
      )
    )
      throw Error("invalid profile " + p.name);
  }
  const complete = new Set<string>(),
    visiting = new Set<string>();
  function visit(id: string) {
    if (complete.has(id)) return;
    const job = orders.find((o) => o.id === id);
    if (!job || visiting.has(id))
      throw Error("missing dependency or cycle " + id);
    visiting.add(id);
    for (const dep of job.after) visit(dep);
    visiting.delete(id);
    complete.add(id);
  }
  for (const job of orders) {
    if (
      !valid(job.id) ||
      !kinds.includes(job.kind) ||
      !box(job.area) ||
      !Number.isSafeInteger(job.priority) ||
      !job.locks.every(valid) ||
      !Array.isArray(job.after) ||
      !people.some((p) => eligible(p, job))
    )
      throw Error("unassigned or invalid job " + job.id);
    if (
      (job.product && (!valid(job.product) || job.product === "gold_nugget")) ||
      (job.quantity !== undefined &&
        (!Number.isSafeInteger(job.quantity) ||
          job.quantity < 1 ||
          job.quantity > 256)) ||
      (job.project && !valid(job.project))
    )
      throw Error("bad order materials");
    if (
      job.target &&
      (!point(job.target) ||
        !contains(job.area, [...job.target, ...job.target]))
    )
      throw Error("target outside area");
    if (reserved.some((b) => overlap(job.area, b)))
      throw Error("protected area " + job.id);
    checkStock(job.stock);
    if (job.kind === "deliver" || job.kind === "retrieve") {
      const n = job.quantity ?? 1;
      if (
        !job.target ||
        !job.product ||
        !job.locks.includes("chest-" + job.target.join("_"))
      )
        throw Error("exact chest lock required");
      if (
        job.kind === "retrieve" &&
        (job.stock[job.product] !== n || Object.keys(job.stock).length !== 1)
      )
        throw Error("reserve exact withdrawal");
      if (job.kind === "deliver" && Object.keys(job.stock).length)
        throw Error("delivery cannot spend stock");
    }
    visit(job.id);
  }
}
function eligible(p: Citizen, o: Order) {
  return (
    (!o.worker || o.worker === p.name) &&
    p.skills.includes(o.kind) &&
    p.areas.some((a) => contains(a, o.area))
  );
}
const locked = (j: Job) => j.status === "running" || j.status === "review";
function available(s: State) {
  const free = { ...s.stock };
  for (const j of s.jobs.filter(locked))
    for (const [k, v] of Object.entries(j.order.stock))
      free[k] = (free[k] ?? 0) - v;
  return free;
}
function conflict(a: Order, b: Order) {
  return overlap(a.area, b.area, 2) || a.locks.some((k) => b.locks.includes(k));
}
// SQLite serializes the short read/modify/write transactions across local workers.
// Never hold a transaction open during a game action.
export class Board {
  private db: DatabaseSync;
  private clock: () => number;
  constructor(file: string, clock = Date.now) {
    this.clock = clock;
    this.db = new DatabaseSync(file);
    this.db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS village(id INTEGER PRIMARY KEY,body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,at INTEGER,kind TEXT,job TEXT,worker TEXT,detail TEXT)",
    );
  }
  close() {
    this.db.close();
  }
  private log(kind: string, j?: Job, detail = "") {
    this.db
      .prepare(
        "INSERT INTO events(at,kind,job,worker,detail) VALUES(?,?,?,?,?)",
      )
      .run(
        this.clock(),
        kind,
        j?.order.id ?? "",
        j?.worker ?? "",
        detail.slice(0, 240),
      );
  }
  init(config: Village, stock: Stock = {}) {
    validate(config);
    checkStock(stock);
    const state: State = {
      config,
      stock,
      paused: false,
      jobs: config.orders.map((order) => ({
        order,
        status: "pending",
        attempts: 0,
      })),
    };
    this.db
      .prepare("INSERT INTO village VALUES(1,?)")
      .run(JSON.stringify(state));
  }
  private tx<T>(fn: (s: State) => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("SELECT body FROM village WHERE id=1").get();
      if (!row) throw Error("initialize board first");
      const state: State = JSON.parse(String(row.body));
      for (const j of state.jobs)
        if (j.status === "running" && j.until! <= this.clock()) {
          j.status = "review";
          j.detail = "expired: verify world and stock";
          this.log("expired", j);
        }
      const result = fn(state);
      const body = JSON.stringify(state);
      if (body !== row.body)
        this.db.prepare("UPDATE village SET body=? WHERE id=1").run(body);
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  status() {
    return this.tx((s) => ({
      world: s.config.world,
      paused: s.paused,
      stock: s.stock,
      free: available(s),
      people: s.config.people,
      jobs: s.jobs.map(({ token, ...rest }) => rest),
    }));
  }
  add(orders: Order[]) {
    this.tx((s) => {
      const config = { ...s.config, orders: [...s.config.orders, ...orders] };
      validate(config);
      s.config = config;
      s.jobs.push(
        ...orders.map((order) => ({
          order,
          status: "pending" as const,
          attempts: 0,
        })),
      );
      this.log("enqueue", undefined, orders.map((j) => j.id).join(","));
    });
  }
  history() {
    return this.db
      .prepare("SELECT * FROM events ORDER BY seq DESC LIMIT 50")
      .all();
  }
  pause(value: boolean) {
    this.tx((s) => {
      s.paused = value;
      if (value)
        for (const j of s.jobs.filter((j) => j.status === "running")) {
          j.status = "review";
          j.detail = "paused, reconcile";
        }
      this.log(value ? "pause" : "resume");
    });
  }
  claim(worker: string, vitals: Vitals, ttl = 20000, position?: Point) {
    if (!Number.isSafeInteger(ttl) || ttl < 1000 || ttl > 120000)
      throw Error("bad lease duration");
    return this.tx((s) => {
      const p = s.config.people.find((p) => p.name === worker);
      if (!p) throw Error("unknown worker");
      if (
        s.paused ||
        !Number.isFinite(vitals.health) ||
        !Number.isFinite(vitals.food) ||
        typeof vitals.night !== "boolean" ||
        vitals.health < p.minHealth ||
        vitals.food < p.minFood ||
        (vitals.night && !p.night) ||
        s.jobs.some((j) => locked(j) && j.worker === worker)
      )
        return;
      const free = available(s);
      const j = s.jobs
        .filter(
          (j) =>
            j.status === "pending" &&
            eligible(p, j.order) &&
            (!position || contains(j.order.area, [...position, ...position])) &&
            j.order.after.every((id) =>
              s.jobs.some((d) => d.order.id === id && d.status === "done"),
            ) &&
            !s.jobs.some((a) => locked(a) && conflict(a.order, j.order)) &&
            Object.entries(j.order.stock).every(
              ([k, v]) => (free[k] ?? 0) >= v,
            ),
        )
        .sort(
          (a, b) =>
            b.order.priority - a.order.priority || a.attempts - b.attempts,
        )[0];
      if (!j) return;
      j.status = "running";
      j.worker = worker;
      j.token = randomUUID();
      j.until = this.clock() + ttl;
      j.attempts++;
      this.log("claim", j);
      return {
        id: j.order.id,
        worker,
        token: j.token,
        until: j.until,
        order: j.order,
      };
    });
  }
  private owns(j: Job, t: Ticket) {
    return (
      j.status === "running" &&
      j.order.id === t.id &&
      j.worker === t.worker &&
      j.token === t.token
    );
  }
  live(t: Ticket) {
    return this.tx((s) => !s.paused && s.jobs.some((j) => this.owns(j, t)));
  }
  pulse(t: Ticket, progress: string) {
    return this.tx((s) => {
      const j = s.jobs.find((j) => this.owns(j, t));
      if (!j || s.paused) return false;
      j.until = this.clock() + 20000;
      j.progress = progress.slice(0, 180);
      return true;
    });
  }
  finish(t: Ticket, detail: string) {
    if (!detail.trim()) throw Error("missing evidence");
    return this.tx((s) => {
      const j = s.jobs.find((j) => this.owns(j, t));
      if (!j || s.paused) return false;
      for (const [k, v] of Object.entries(j.order.stock))
        s.stock[k] = (s.stock[k] ?? 0) - v;
      if (j.order.kind === "deliver" && j.order.product) {
        const n = j.order.product;
        s.stock[n] = (s.stock[n] ?? 0) + (j.order.quantity ?? 1);
        checkStock(s.stock);
      }
      j.status = "done";
      j.detail = detail.slice(0, 240);
      this.log("done", j, j.detail);
      return true;
    });
  }
  block(t: Ticket, detail: string) {
    return this.tx((s) => {
      const j = s.jobs.find((j) => this.owns(j, t));
      if (!j) return false;
      j.status = "review";
      j.detail = detail.slice(0, 240);
      this.log("review", j, j.detail);
      return true;
    });
  }
  reconcile(
    id: string,
    next: "pending" | "done" | "cancelled",
    stock: Stock,
    reason: string,
  ) {
    checkStock(stock);
    this.tx((s) => {
      const job = s.jobs.find((j) => j.order.id === id);
      if (
        !job ||
        job.status !== "review" ||
        !["pending", "done", "cancelled"].includes(next) ||
        !reason.trim() ||
        s.jobs.some((j) => j.status === "running")
      )
        throw Error("review requires stopped workers and evidence");
      job.status = next;
      job.detail = reason.slice(0, 240);
      delete job.token;
      delete job.until;
      s.stock = stock;
      if (Object.values(available(s)).some((v) => v < 0))
        throw Error("other reservations would be lost");
      this.log("reconcile-" + next, job, reason);
    });
  }
  restock(stock: Stock) {
    checkStock(stock);
    this.tx((s) => {
      if (s.jobs.some(locked)) throw Error("active reservations");
      s.stock = stock;
      this.log("stock");
    });
  }
}
