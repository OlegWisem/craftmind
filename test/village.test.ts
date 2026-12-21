import test from "node:test";
import assert from "node:assert/strict";
import { Board, validate, type Village, type Order } from "../src/village.ts";
import type { Box } from "../src/world.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const all: Box = [-100, -64, -100, 100, 319, 100];
const a: Box = [0, 60, 0, 10, 75, 10],
  b: Box = [20, 60, 0, 30, 75, 10];
const vitals = { health: 20, food: 20, night: false };
function job(id: string, area: Box, extra: Partial<Order> = {}): Order {
  return {
    id,
    area,
    kind: "build",
    priority: 1,
    locks: [],
    after: [],
    stock: {},
    ...extra,
  };
}
function team(...orders: Order[]): Village {
  return {
    world: "test",
    people: ["One", "Two", "Three"].map((name, i) => ({
      name,
      areas: [all],
      skills: i < 2 ? ["build"] : ["farm"],
      night: i === 1,
      minFood: 12,
      minHealth: 15,
    })),
    protected: [],
    orders,
  };
}
test("two board connections serialize supply claims, resource release and dependencies", () => {
  const file = join(mkdtempSync(join(tmpdir(), "board-")), "state.db");
  const x = new Board(file),
    y = new Board(file);
  try {
    x.init(
      team(
        job("A", a, { stock: { oak_log: 8 } }),
        job("B", b, { stock: { oak_log: 5 } }),
        job("C", a, { after: ["A"] }),
      ),
      { oak_log: 12 },
    );
    const t = x.claim("One", vitals)!;
    assert.equal(y.status().free.oak_log, 4);
    assert.equal(y.claim("Two", vitals), undefined);
    assert.equal(x.claim("One", vitals), undefined);
    assert.equal(y.finish({ ...t, token: "forged" }, "invalid"), false);
    assert.ok(x.finish(t, "placed and verified"));
    assert.equal(x.finish(t, "duplicate"), false);
    assert.equal(y.claim("Two", vitals)?.id, "C");
    assert.equal(y.status().stock.oak_log, 4);
  } finally {
    x.close();
    y.close();
  }
});
test("overlapping work, common chest, nearby walkway and unqualified citizens excluded", () => {
  const x = new Board(":memory:");
  x.init(
    team(
      job("A", a, { locks: ["warehouse"] }),
      job("B", b, { locks: ["warehouse"] }),
      job("C", [12, 60, 3, 14, 65, 6]),
      job("D", b),
    ),
  );
  assert.equal(x.claim("Three", vitals), undefined);
  assert.equal(x.claim("One", { ...vitals, health: 14 }), undefined);
  assert.equal(x.claim("One", { ...vitals, night: true }), undefined);
  assert.equal(x.claim("One", vitals)?.id, "A");
  assert.equal(x.claim("Two", { ...vitals, night: true })?.id, "D");
  x.close();
});
test("expiry quarantines stock, manual reconciliation fences stale clients", () => {
  let now = 0;
  const x = new Board(":memory:", () => now);
  x.init(team(job("A", a, { stock: { dirt: 2 } })), { dirt: 2 });
  const t = x.claim("One", vitals, 1000)!;
  now = 1001;
  assert.equal(x.live(t), false);
  assert.equal(x.status().free.dirt, 0);
  assert.equal(x.status().jobs[0].status, "review");
  assert.equal(x.claim("Two", vitals), undefined);
  assert.throws(() => x.restock({ dirt: 20 }));
  x.reconcile("A", "pending", { dirt: 2 }, "checked site");
  const n = x.claim("Two", vitals)!;
  assert.ok(!x.finish(t, "stale"));
  assert.ok(x.pulse(n, "1/2"));
  x.pause(true);
  assert.ok(!x.live(n));
  assert.ok(!x.pulse(n, "late"));
  x.pause(false);
  assert.equal(x.claim("One", vitals), undefined);
  x.close();
});
test("no missing prerequisites, cycles, unsupported roles, protected plots or currency", () => {
  for (const config of [
    team(job("A", a, { after: ["B"] })),
    team(job("A", a, { after: ["A"] })),
    team(job("A", a, { kind: "repair" })),
    { ...team(job("A", a)), protected: [a] },
    team(job("A", a, { stock: { gold_nugget: 1 } })),
    team(job("A", a, { target: [20, 61, 1] })),
  ])
    assert.throws(() => validate(config));
  const x = new Board(":memory:");
  x.init(team(job("A", a)));
  assert.throws(() => x.add([job("A", b)]));
  assert.equal(x.status().jobs.length, 1);
  x.add([job("B", b)]);
  assert.equal(x.claim("One", vitals, 20000, [23, 60, 4])?.id, "B");
  x.close();
});
test("5000 sequential village decisions conserve inventory and never double-assign a bot", () => {
  const board = new Board(":memory:");
  board.init(
    team(
      ...Array.from({ length: 50 }, (_, i) =>
        job("task" + i, i % 2 ? a : b, { stock: { glass: 1 } }),
      ),
    ),
    { glass: 50 },
  );
  for (let i = 0; i < 50; i++) {
    const worker = i % 2 ? "One" : "Two";
    const t = board.claim(worker, vitals)!;
    for (let k = 0; k < 100; k++) {
      assert.ok(board.live(t));
      assert.equal(board.claim(worker, vitals), undefined);
    }
    assert.ok(board.finish(t, "confirmed"));
  }
  assert.equal(board.status().free.glass, 0);
  assert.equal(
    board.status().jobs.filter((j) => j.status === "done").length,
    50,
  );
  board.close();
});
