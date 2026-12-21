import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { pauseTask, selectGallery } from "../src/workshop.ts";
import { MineRisk } from "../src/mine-risk.ts";

const base = new Vec3(-142, 63, 132);
const west = base.offset(-15, -48, 5);
const east = base.offset(9, -48, 5);
const dry = (p: Vec3) => p.equals(west) || p.equals(east);

test("failed descent changes gallery across slices and expires", () => {
  const skips = new Map<string, number>();
  const first = selectGallery(base, skips, dry, 0)!;
  assert.ok(first.p.equals(west));
  skips.set(first.key, 180000);
  assert.ok(selectGallery(base, skips, dry, 179999)?.p.equals(east));
  assert.ok(selectGallery(base, skips, dry, 180000)?.p.equals(west));
  assert.equal(
    selectGallery(base, skips, () => false),
    undefined,
  );
});

test("do not target the edge of a recently ambushed gallery", () => {
  let now = 0;
  const risk = new MineRisk(() => now);
  const escape = west.offset(0, 0, -5);
  risk.mark(escape);
  risk.mark(escape);
  const pick = () =>
    selectGallery(base, new Map(), (p) => dry(p) && !risk.dangerous(p, 6), now);
  assert.equal(risk.dangerous(west), false);
  assert.ok(pick()?.p.equals(east));
  assert.ok(risk.canStep(escape, escape.offset(1, 0, 0)));
  now += 600000;
  assert.ok(pick()?.p.equals(west));
});

test("long mine pauses allow indoor preparation but protect orders and fuel", () => {
  const stock = { charcoal: 2, coal: 1, stick: 5, torch: 12 };
  assert.equal(pauseTask(1000, false, false, 4, stock), undefined);
  assert.equal(pauseTask(90000, false, true, 4, stock), "entry");
  assert.equal(pauseTask(90000, true, true, 4, stock), undefined);
  assert.equal(pauseTask(90000, true, false, 4, stock), "reserve");
  assert.equal(
    pauseTask(90000, true, false, 4, { ...stock, torch: 16 }),
    undefined,
  );
  assert.equal(
    pauseTask(90000, true, false, 4, { ...stock, coal: 0 }),
    undefined,
  );
});
