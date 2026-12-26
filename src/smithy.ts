import pf from "mineflayer-pathfinder";
import { setTimeout as delay } from "node:timers/promises";
import { Vec3 } from "vec3";
import { xyz, type Point, type Box, pos, inside, air } from "./world.ts";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";
import { permitted, soil, type Land } from "./land.ts";
import { bill } from "./estate.ts";
import { createHash } from "node:crypto";
import { writeFileSync, readFileSync, existsSync, renameSync } from "node:fs";
export type Component = { at: Point; name: string; phase: string };
export type Stock = Record<string, number>;
const species = [
  "spruce",
  "dark_oak",
  "oak",
  "jungle",
  "birch",
  "acacia",
  "cherry",
  "mangrove",
];
export const choices = {
  post: species.map((w) => w + "_log"),
  panel: [
    "oak",
    "birch",
    "jungle",
    "spruce",
    "dark_oak",
    "acacia",
    "cherry",
    "mangrove",
  ].map((w) => w + "_planks"),
  stone: ["stone_bricks", "cobblestone", "andesite", "stone"],
  roof: [
    "deepslate_tiles",
    "deepslate_bricks",
    "cobbled_deepslate",
    "blackstone",
    "dark_oak_planks",
    "spruce_planks",
    "cobblestone",
  ],
  edge: [
    "polished_deepslate",
    "cobbled_deepslate",
    "stone_bricks",
    "cobblestone",
    "stone",
  ],
};
export type Palette = Record<keyof typeof choices, string>;
export const classic: Palette = {
  post: "spruce_log",
  panel: "oak_planks",
  stone: "stone_bricks",
  roof: "deepslate_tiles",
  edge: "polished_deepslate",
};
export const simple: Palette = {
  post: "jungle_log",
  panel: "jungle_planks",
  stone: "cobblestone",
  roof: "cobbled_deepslate",
  edge: "cobblestone",
};
export function precinct(e: Vec3): Box {
  return [...xyz(e.offset(-16, -1, -7)), ...xyz(e.offset(9, 14, 14))];
}
export function smithy(entry: Vec3, p: Palette = classic) {
  for (const key of Object.keys(choices) as (keyof Palette)[])
    if (!choices[key].includes(p[key]))
      throw Error("unsupported material " + key);
  const cells = new Map<string, Component>();
  const put = (
    x: number,
    y: number,
    z: number,
    name: string,
    phase: string,
  ) => {
    const at = xyz(entry.offset(x, y, z)),
      key = String(at);
    if (cells.has(key)) throw Error("duplicate " + key);
    cells.set(key, { at, name, phase });
  };
  const { post, panel, stone, roof, edge } = p;
  // The street faces north. A tall central hall, an open forge and a covered arcade.
  for (let y = 0; y < 5; y++)
    for (let z = 0; z <= 10; z++)
      for (let x = -6; x <= 6; x++) {
        const side = Math.abs(x) === 6;
        if (!side && z !== 0 && z !== 10) continue;
        if (
          y < 3 &&
          ((z === 0 && Math.abs(x) <= 1) ||
            (x === -6 && z >= 3 && z <= 5) ||
            (z === 10 && x === 0))
        )
          continue;
        const pillar = side ? z % 5 === 0 : Math.abs(x) % 4 === 2;
        const window =
          (y === 1 || y === 2) &&
          (side ? [2, 3, 7, 8].includes(z) : [3, 4].includes(Math.abs(x)));
        put(
          x,
          y,
          z,
          pillar
            ? post
            : y === 0
              ? stone
              : y === 4
                ? post
                : window
                  ? "glass"
                  : panel,
          "hall",
        );
      }
  for (let y = 0; y < 5; y++)
    for (const x of [-14, -10, -6, -2, 2, 6]) {
      put(x, y, -3, y === 0 ? stone : post, "arcade");
    }
  for (let y = 0; y < 5; y++)
    for (const z of [1, 6, 10]) put(-14, y, z, y === 0 ? stone : post, "forge");
  for (let x = -13; x <= -7; x++)
    for (let y = 0; y < 4; y++)
      put(
        x,
        y,
        10,
        y === 0 || y === 3 ? stone : x % 2 ? "glass" : post,
        "forge",
      );
  for (let z = 2; z <= 5; z++) put(-14, 0, z, stone, "forge");
  // A working hearth with two usable furnaces and a tall tapered masonry stack.
  for (let y = 0; y <= 13; y++) {
    const r = y < 4 || y === 12 ? 1 : 0;
    for (let x = -11 - r; x <= -11 + r; x++)
      for (let z = 4 - r; z <= 4 + r; z++) {
        if (y === 12 && x !== -11 && z !== 4) continue;
        put(
          x,
          y,
          z,
          y === 0 && z === 3 && x !== -11
            ? "furnace"
            : y === 12 || y === 3
              ? edge
              : stone,
          "chimney",
        );
      }
  }
  for (const [x, z, name] of [
    [-8, 1, "crafting_table"],
    [-8, 7, "chest"],
    [4, 8, "chest"],
    [4, 6, "crafting_table"],
  ] as const)
    put(x, 0, z, name, "workshop");
  // Rear stair and gallery give the builder permanent access to the eaves.
  for (let x = -1; x <= 7; x++)
    for (let y = 0; y <= Math.min(4, x + 1); y++)
      put(x, y, 12, y === 0 ? stone : panel, "stairs");
  for (let x = -15; x <= 7; x++)
    for (let z = -4; z < 0; z++)
      put(x, 5, z, z === -4 || x === -15 || x === 7 ? edge : roof, "canopy");
  for (let x = -15; x <= -8; x++)
    for (let z = 0; z <= 11; z++) {
      if (x === -11 && z === 4) continue;
      put(x, 5, z, x === -15 || z === 11 ? edge : roof, "forge-roof");
    }
  for (let y = 5; y <= 12; y++) {
    const w = 12 - y;
    for (let z = -1; z <= 11; z++) {
      if (y === 5 && z === -1) continue;
      for (const x of w ? [w, -w] : [0])
        put(x, y, z, z === -1 || z === 11 || !w ? edge : roof, "roof");
    }
    for (const z of [0, 10])
      for (let x = -w + 1; x < w; x++) {
        put(
          x,
          y,
          z,
          x === 0 || y === 5 || Math.abs(x) === w - 1
            ? post
            : (y === 7 || y === 8) && Math.abs(x) <= 2
              ? "glass"
              : panel,
          "gable",
        );
      }
  }
  for (const x of [-5, 5]) {
    put(x, 0, -6, stone, "court");
    put(x, 1, -6, "torch", "court");
    for (let z = 1; z < 10; z += 7) put(x, 0, z, "torch", "hall-light");
  }
  for (const x of [-13, -9]) put(x, 0, 9, "torch", "forge-light");
  for (const x of [-4, 4, -3, 3]) put(x, 0, -1, stone, "sill");
  for (const x of [-4, 4, -3, 3]) put(x, 1, -1, "oak_leaves", "sill");
  // Permanent stone stairs beside the hearth and a stepped chimney buttress.
  for (let step = 0; step < 3; step++)
    for (let y = 0; y <= step; y++)
      put(-13, y, 3 + step, stone, "hearth-steps");
  for (let step = 0; step < 5; step++)
    for (let y = 6; y <= 6 + step; y++)
      put(-12, y, 8 - step, stone, "buttress");
  // Order each layer from supports outwards. No unsupported diagonal placements.
  const out: Component[] = [],
    done = new Set<string>();
  for (let y = entry.y; y <= entry.y + 14; y++) {
    const layer = [...cells.values()].filter((c) => c.at[1] === y);
    while (layer.length) {
      const i = layer.findIndex(
        (c) => y === entry.y || support(c.at).some((q) => done.has(String(q))),
      );
      if (i < 0) throw Error("floating " + layer[0].at);
      const [c] = layer.splice(i, 1);
      out.push(c);
      if (
        !["torch", "chest", "crafting_table", "furnace", "oak_leaves"].includes(
          c.name,
        )
      )
        done.add(String(c.at));
    }
  }
  return out;
}
export function support([x, y, z]: Point): Point[] {
  return [
    [x, y - 1, z],
    [x - 1, y, z],
    [x + 1, y, z],
    [x, y, z - 1],
    [x, y, z + 1],
  ];
}
export function palette(stock: Stock) {
  const counts = bill(smithy(new Vec3(0, 0, 0)));
  const left = { ...stock },
    selected = { ...classic };
  for (const key of ["roof", "post", "panel", "stone", "edge"] as const) {
    const qty = counts[classic[key]];
    const options = [...choices[key]];
    const available = (n: string) => Math.min(qty, left[n] ?? 0);
    options.sort((a, b) => available(b) - available(a));
    const best = options[0];
    selected[key] = best;
    left[best] = Math.max(0, (left[best] ?? 0) - qty);
  }
  return selected;
}
export function requirements(plan: Component[], stock: Stock) {
  return Object.fromEntries(
    Object.entries(bill(plan))
      .map(([n, q]) => [n, Math.max(0, q - (stock[n] ?? 0))])
      .filter(([, q]) => Number(q) > 0),
  );
}
export function trestles(entry: Vec3) {
  const result: Point[] = [];
  function bridge(x: number, z: number, dx: number, dz: number, n: number) {
    for (let i = 0; i < n; i++) {
      const h = Math.min(2, i, n - 1 - i);
      for (let y = i < 3 || i >= n - 3 ? 0 : h; y <= h; y++)
        result.push(xyz(entry.offset(x + i * dx, y, z + i * dz)));
    }
  }
  bridge(-16, -5, 1, 0, 26);
  bridge(8, -3, 0, 1, 14);
  bridge(-16, -3, 0, 1, 14);
  bridge(-15, 12, 1, 0, 14);
  bridge(-2, -1, 1, 0, 5);
  result.push(xyz(entry.offset(-10, 4, 5)));
  return result;
}
export type Journal = {
  temporary?: Point[];
  origin: Point;
  palette: Palette;
  hash: string;
  built: number[];
};
export function bluePrint(origin: Point, p: Palette) {
  const plan = smithy(pos(origin), p);
  return {
    plan,
    hash: createHash("sha256").update(JSON.stringify(plan)).digest("hex"),
  };
}
export function review(
  sk: Skills,
  zones: Land,
  entry: Vec3,
  expected: Map<string, string>,
) {
  const box = precinct(entry);
  for (let x = box[0]; x <= box[3]; x++)
    for (let z = box[2]; z <= box[5]; z++)
      for (let y = box[1]; y <= box[4]; y++) {
        const point = new Vec3(x, y, z);
        if (!inside(sk.z.travel, point) || !permitted(zones, point, "estate"))
          throw Error("unreviewed site " + point);
        const name = sk.read(point),
          record = expected.get(String([x, y, z]));
        if (
          y === box[1]
            ? !soil.test(name ?? "")
            : record
              ? record !== name &&
                !(record === "dirt" && name === "grass_block")
              : !air(name)
        )
          throw Error("plot changed " + point + " " + name);
      }
}
export function works(
  sk: Skills,
  zones: Land,
  file: string,
  entry?: Point,
  materials?: Palette,
) {
  sk.b.pathfinder.movements.maxDropDown = 4;
  const saved: Journal | undefined = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : undefined;
  const origin = saved?.origin ?? entry,
    style = saved?.palette ?? materials;
  if (!origin || !style) throw Error("register smithy first");
  const { plan, hash } = bluePrint(origin, style);
  if (
    (entry && String(origin) !== String(entry)) ||
    (saved && saved.hash !== hash) ||
    (materials && bluePrint(origin, materials).hash !== hash)
  )
    throw Error("blueprint mismatch");
  const journal: Journal = saved ?? { origin, palette: style, hash, built: [] };
  const built = new Set(journal.built),
    expected = new Map<string, string>();
  for (const i of built) {
    if (!Number.isInteger(i) || !plan[i]) throw Error("bad checkpoint");
    expected.set(String(plan[i].at), plan[i].name);
  }
  const temporary = journal.temporary ?? (journal.temporary = []);
  const access = trestles(pos(origin));
  for (const q of temporary) {
    if (!access.some((a) => String(a) === String(q)) || expected.has(String(q)))
      throw Error("bad temporary block");
    expected.set(String(q), "dirt");
  }
  const verify = () => review(sk, zones, pos(origin), expected);
  const save = () => {
    writeFileSync(file + ".tmp", JSON.stringify(journal), { mode: 0o600 });
    renameSync(file + ".tmp", file);
  };
  verify();
  if (!saved) save();
  const remove = async () => {
    return await withControlLease(
      sk.b,
      sk.supervisor ?? supervisorForBot(sk.b),
      async (lease) => {
        const q = temporary.at(-1)!;
        const v = pos(q),
          b = sk.b;
        const valid = () =>
          ["dirt", "grass_block"].includes(sk.read(v) ?? "") &&
          permitted(zones, v, "estate");
        if (!valid()) throw Error("temporary block changed " + v);
        const goal = new pf.goals.GoalLookAtBlock(v, b.world, { reach: 4 });
        const end = goal.isEnd.bind(goal);
        goal.isEnd = (n) => (n.x !== v.x || n.z !== v.z || n.y <= v.y) && end(n);
        await runControlAction(b, () => sk.go(goal), { cleanup: "control" });
        const feet = b.entity.position.floored();
        const block = b.blockAt(v);
        if (
          !block ||
          !valid() ||
          (feet.x === v.x && feet.z === v.z && feet.y > v.y) ||
          !b.canDigBlock(block)
        )
          throw Error("unsafe scaffold removal " + v);
        const tool = b.pathfinder.bestHarvestTool(block);
        if (tool)
          await runControlAction(b, () => b.equip(tool, "hand"), {
            cleanup: "use",
          });
        sk.check();
        lease?.check();
        if (!valid()) throw Error("scaffold changed");
        await runControlAction(
          b,
          () => b.dig(block, true, "raycast"),
          { cleanup: "dig" },
        );
        await runControlAction(b, () => delay(150), { cleanup: "dig" });
        if (!air(sk.read(v))) throw Error("temporary block remains");
        temporary.pop();
        expected.delete(String(q));
        save();
      },
      { category: "dig", label: "smithy-remove" },
    );
  };
  const failures = new Map<number, number>();
  const todo = () =>
    plan.map((c, i) => ({ ...c, i })).filter((c) => !built.has(c.i));
  function candidates() {
    const pending = todo();
    const level = pending[0]?.at[1];
    const feet = sk.b.entity.position;
    const active = pending.filter(
      (c) =>
        c.at[1] === level &&
        (level === journal.origin[1] ||
          support(c.at).some(
            (q) =>
              expected.has(String(q)) &&
              sk.read(pos(q)) === expected.get(String(q)) &&
              ![
                "torch",
                "chest",
                "crafting_table",
                "furnace",
                "oak_leaves",
              ].includes(expected.get(String(q))!),
          )),
    );
    const cost = (c: (typeof active)[number]) =>
      (failures.get(c.i) ?? 0) * 100 +
      feet.distanceTo(pos(c.at).offset(0.5, 0.5, 0.5)) +
      (c.name === sk.b.heldItem?.name ? 0 : 1) -
      (c.phase === "chimney" &&
      c.at[0] === journal.origin[0] - 11 &&
      c.at[2] === journal.origin[2] + 4
        ? 50
        : 0);
    return active.sort((a, b) => cost(a) - cost(b));
  }
  return {
    verify,
    report: () => ({
      origin,
      palette: style,
      total: plan.length,
      built: built.size,
      temporary: temporary.length,
      access: access.length,
      missing: requirements(
        todo(),
        Object.fromEntries(
          sk.b.inventory.items().map((i) => [i.name, sk.count(i.name)]),
        ),
      ),
      next: candidates()[0],
    }),
    async step() {
      return await withControlLease(
        sk.b,
        sk.supervisor ?? supervisorForBot(sk.b),
        async (lease) => {
      sk.check();
      lease?.check();
      if (built.size === plan.length) {
        if (temporary.length) {
          await remove();
          return false;
        }
        verify();
        return true;
      }
      if (
        todo()[0].at[1] >= journal.origin[1] + 2 &&
        temporary.length < access.length &&
        (temporary.length < access.length - 1 ||
          sk.b.entity.position.floored().equals(pos(access.at(-1)!)))
      ) {
        const q = access[temporary.length],
          v = pos(q);
        if (!sk.count("dirt"))
          throw Error(
            "scaffold needs dirt " + (access.length - temporary.length),
          );
        if (!air(sk.read(v)) || !permitted(zones, v, "estate"))
          throw Error("scaffold obstructed " + v);
        const previous = sk.z.build;
        try {
          sk.z.build = precinct(pos(journal.origin));
          // Approach a horizontal run from the open end. Standing on the last block hides its face.
          if (
            v.y === journal.origin[1] + 2 &&
            air(sk.read(v.offset(0, -1, 0)))
          ) {
            const prev = pos(temporary.at(-1)!);
            const dir = v.minus(prev);
            if (
              sk.b.entity.position.y > journal.origin[1] + 0.5 &&
              sk.b.entity.position.distanceTo(v) < 5
            ) {
              const here = sk.b.entity.position.floored();
              for (const sign of [1, -1]) {
                const side = new Vec3(
                  here.x + sign * dir.z,
                  journal.origin[1],
                  here.z - sign * dir.x,
                );
                if (
                  !inside(sk.z.travel, side) ||
                  !soil.test(sk.read(side.offset(0, -1, 0)) ?? "") ||
                  ![0, 1, 2].every((y) => air(sk.read(side.offset(0, y, 0))))
                )
                  continue;
                await sk.go(new pf.goals.GoalBlock(...xyz(side)));
                const ahead = side.plus(dir.scaled(3));
                if (
                  [1, 2, 3].every(
                    (d) =>
                      [0, 1].every((y) =>
                        air(sk.read(side.plus(dir.scaled(d)).offset(0, y, 0))),
                      ) && inside(sk.z.travel, side.plus(dir.scaled(d))),
                  )
                )
                  await sk.go(new pf.goals.GoalBlock(...xyz(ahead)));
                break;
              }
            }
            for (const distance of [2, 1]) {
              const feet = new Vec3(
                v.x + dir.x * distance,
                journal.origin[1],
                v.z + dir.z * distance,
              );
              if (
                !inside(sk.z.travel, feet) ||
                !air(sk.read(feet)) ||
                !air(sk.read(feet.offset(0, 1, 0))) ||
                !soil.test(sk.read(feet.offset(0, -1, 0)) ?? "")
              )
                continue;
              if (
                sk.b.entity.position.distanceTo(feet.offset(0.5, 0, 0.5)) > 1.3
              )
                await sk.go(new pf.goals.GoalBlock(...xyz(feet)));
              break;
            }
          }
          if (
            sk.b.entity.position.floored().equals(v) &&
            expected.has(String(xyz(v.offset(0, -1, 0))))
          ) {
            const b = sk.b,
              below = b.blockAt(v.offset(0, -1, 0))!;
            await runControlAction(
              b,
              () => b.equip(b.registry.itemsByName.dirt.id, "hand"),
              { cleanup: "use" },
            );
            await runControlAction(
              b,
              () => b.lookAt(v.offset(0.5, 0, 0.5), true),
              { cleanup: "control" },
            );
            sk.check();
            lease?.check();
            b.setControlState("jump", true);
            try {
              for (let i = 0; i < 20 && b.entity.position.y < v.y + 1.01; i++)
                await runControlAction(b, () => delay(25), { cleanup: "control" });
              sk.check();
              if (b.entity.position.y < v.y + 1.01 || !air(sk.read(v)))
                throw Error("jump interrupted");
              await runControlAction(
                b,
                () => b.placeBlock(below, new Vec3(0, 1, 0)),
                { cleanup: "use" },
              );
            } finally {
              b.setControlState("jump", false);
            }
            await runControlAction(b, () => delay(350), { cleanup: "control" });
          } else await sk.place(v, "dirt");
          if (sk.read(v) !== "dirt") throw Error("scaffold rejected");
          temporary.push(q);
          expected.set(String(q), "dirt");
          save();
        } finally {
          sk.z.build = previous;
        }
        return false;
      }
      const c = candidates().find((c) => sk.count(c.name));
      if (!c)
        throw Error("required supplies " + JSON.stringify(bill(candidates())));
      if ((failures.get(c.i) ?? 0) >= 3)
        throw Error("no reachable work faces at " + c.at);
      const p = pos(c.at);
      if (built.size % 16 === 0) verify();
      if (!air(sk.read(p)) || !permitted(zones, p, "estate"))
        throw Error("occupied " + p);
      const previous = sk.z.build;
      try {
        sk.z.build = precinct(pos(origin));
        try {
          await sk.place(p, c.name);
          lease?.check();
        } catch (e) {
          if (e instanceof Error && e.name === "ControlStaleError") throw e;
          lease?.check();
          sk.check();
          if (!air(sk.read(p))) throw e;
          failures.set(c.i, (failures.get(c.i) ?? 0) + 1);
          console.log("REPLAN", c.at, String(e));
          return false;
        }
        if (sk.read(p) !== c.name) throw Error("unconfirmed " + p);
        built.add(c.i);
        expected.set(String(c.at), c.name);
        journal.built.push(c.i);
        save();
        if (built.size === plan.length) verify();
        return built.size === plan.length && !temporary.length;
      } finally {
        sk.z.build = previous;
      }
        },
        { category: "use", label: "smithy-step" },
      );
    },
  };
}
