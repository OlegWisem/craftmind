import { DatabaseSync } from "node:sqlite";
import type { Decision } from "./brain.ts";
import type { Point } from "./world.ts";
export type Job = {
  id: number;
  goal: string;
  status: "queued" | "running" | "done" | "blocked" | "cancelled";
  plan?: Decision;
  target?: number;
  unchanged?: number;
  base?: Point;
  progress?: string;
  failures: number;
  attempts?: number;
  visited?: Point[];
  scaffold?: Point[];
  error?: string;
};
export class Store {
  db: DatabaseSync;
  constructor(path = "state/game.db") {
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT);CREATE TABLE IF NOT EXISTS log(t INTEGER,kind TEXT,detail TEXT);CREATE INDEX IF NOT EXISTS times ON log(t)",
    );
  }
  get<T>(key: string, fallback: T): T {
    const r = this.db.prepare("select v from kv where k=?").get(key);
    return r ? JSON.parse(String(r.v)) : fallback;
  }
  set(key: string, value: unknown) {
    this.db
      .prepare("insert or replace into kv values(?,?)")
      .run(key, JSON.stringify(value));
  }
  log(kind: string, detail: string) {
    this.db
      .prepare("insert into log values(?,?,?)")
      .run(Date.now(), kind, detail.slice(0, 500));
  }
  recent(limit = 30) {
    return this.db
      .prepare("select * from log order by rowid desc limit ?")
      .all(limit);
  }
  calls() {
    return Number(
      this.db
        .prepare("select count(*) as n from log where kind='codex' and t>?")
        .get(Date.now() - 86400000)?.n,
    );
  }
  tokenTotals() {
    return this.db
      .prepare(
        `select json_extract(detail,'$.model') model,
        count(*) calls, sum(json_extract(detail,'$.input_tokens')) input,
        sum(json_extract(detail,'$.cached_input_tokens')) cached,
        sum(json_extract(detail,'$.output_tokens')) output
        from log where kind='tokens' and t>? group by model`,
      )
      .all(Date.now() - 86400000);
  }
  jobs() {
    return this.get<Job[]>("jobs", []);
  }
  enqueue(goal: string) {
    const jobs = this.jobs();
    const job: Job = {
      id: (jobs.at(-1)?.id ?? 0) + 1,
      goal,
      status: "queued",
      failures: 0,
    };
    this.set("jobs", [...jobs, job]);
    return job;
  }
  save(job: Job) {
    this.set(
      "jobs",
      this.jobs().map((j) => (j.id === job.id ? job : j)),
    );
  }
  next() {
    return this.jobs().find(
      (j) => j.status === "queued" || j.status === "running",
    );
  }
}
