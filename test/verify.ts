import mf from "mineflayer";
import { Store } from "../src/store.ts";
import {
  house,
  stairs,
  diff,
  pos,
  inside,
  type Config,
  xyz,
} from "../src/world.ts";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
const db = new Store();
const j = db.jobs().find((j) => j.id === Number(process.argv[2] ?? 1));
assert.ok(j?.base && j.plan);
const c: Config = JSON.parse(readFileSync("lab.json", "utf8"));
const b = mf.createBot({
  host: "127.0.0.1",
  port: 25576,
  version: "26.1",
  username: "LabInspector",
  auth: "offline",
});
try {
  await new Promise<void>((ok, fail) => {
    b.once("spawn", ok);
    b.once("error", fail);
  });
  await b.waitForChunksToLoad();
  await delay(500);
  const base = j.base,
    d = j.plan,
    cells = house(base, d);
  const read = (v: ReturnType<typeof pos>) => b.blockAt(v, false)?.name;
  const delta = diff(cells, read);
  const access = stairs(base, d).filter((c) => read(pos(c.at)) !== "air");
  console.log({
    base,
    expected: cells.length,
    missing: delta.todo.length,
    conflicts: delta.conflict.length,
    unloaded: delta.unknown.length,
    scaffold: access.length,
  });
  const [x, y, z] = base;
  for (let dy = 0; dy <= (d.roof === "flat" ? 4 : 5); dy++) {
    const layer = [];
    for (let k = 0; k < d.length + 1; k++) {
      let row = "";
      for (let i = 0; i < d.width; i++) {
        const v = pos([x + i, y + dy, z + k]);
        const n = read(v);
        row +=
          n === "air"
            ? "."
            : n === "cobblestone"
              ? "#"
              : n?.endsWith("_log")
                ? "T"
                : n?.endsWith("_planks")
                  ? "P"
                  : "?";
        if (n !== "air") assert.ok(inside(c.zone!.build, v), String(xyz(v)));
      }
      layer.push(row);
    }
    console.log(dy, layer.join(" "));
  }
  assert.deepEqual(delta, { todo: [], unknown: [], conflict: [] });
  assert.equal(access.length, 0);
  for (let h = 1; h <= 2; h++)
    assert.equal(read(pos([x + Math.floor(d.width / 2), y + h, z])), "air");
} finally {
  b.quit();
  db.db.close();
}
