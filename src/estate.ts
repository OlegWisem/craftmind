import { runtimePath } from "./runtime-state.ts";
import { Vec3 } from "vec3";
import { air, inside, xyz, pos, type Box, type Point } from "./world.ts";
import { permitted, soil, type Land } from "./land.ts";
import {
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
type Cell = { at: Point; name: string; phase: string };
type Read = (p: Vec3) => string | undefined;
type Style = {
  windows: "panoramic" | "small" | "timber";
  flowers: ("poppy" | "dandelion")[];
};

export function cottageStyle(
  count: (name: string) => number,
  quarry: boolean,
): Style {
  const glass = count("glass") + count("sand");
  const flowers: Style["flowers"] = [];
  // Mirrored pairs only. Leave empty beds when the walk yielded no flowers.
  const pairs = {
    poppy: Math.floor(count("poppy") / 2),
    dandelion: Math.floor(count("dandelion") / 2),
  };
  while (flowers.length < 4 && (pairs.poppy || pairs.dandelion)) {
    const kind = pairs.poppy > pairs.dandelion ? "poppy" : "dandelion";
    flowers.push(kind);
    pairs[kind]--;
  }
  return {
    windows:
      glass >= 34 ? "panoramic" : quarry || glass >= 8 ? "small" : "timber",
    flowers,
  };
}

// Without a style the historical blueprint and placement indices stay intact.
export function cottage(entry: Vec3, wood: string, style?: Style) {
  const plan: Cell[] = [];
  const put = (x: number, y: number, z: number, name: string, phase: string) =>
    plan.push({ at: xyz(entry.offset(x, y, z)), name, phase });
  const log = wood + "_log",
    plank = wood + "_planks";
  // Ground is retained. The doorway sits at the same height as the garden.
  for (let y = 0; y < 4; y++)
    for (let z = 0; z <= 10; z++)
      for (let x = -4; x <= 4; x++) {
        if (Math.abs(x) !== 4 && z !== 0 && z !== 10) continue;
        if (x === 0 && z === 0 && y < 2) continue;
        const post = Math.abs(x) === 4 && z % 5 === 0;
        const window =
          (y === 1 || y === 2) &&
          (Math.abs(x) === 4
            ? [2, 3, 7, 8].includes(z)
            : [2, 3].includes(Math.abs(x)));
        const glazed =
          window &&
          (!style ||
            style.windows === "panoramic" ||
            (style.windows === "small" &&
              y === 1 &&
              (Math.abs(x) === 4 ? z === 3 || z === 7 : Math.abs(x) === 2)));
        const trim = style?.windows === "timber" && window && y === 2;
        put(
          x,
          y,
          z,
          post
            ? log
            : glazed
              ? "glass"
              : y === 0 || trim
                ? "cobblestone"
                : plank,
          "walls",
        );
      }
  // Projecting porch, beams and a walkable stepped gable.
  for (const x of [-2, 2])
    for (let y = 0; y < 4; y++)
      put(x, y, -2, y === 0 ? "cobblestone" : log, "porch");
  for (const z of [-2, -1])
    for (let x = -2; x <= 2; x++) put(x, 4, z, plank, "porch");
  // Permanent rear stairs provide roof access without temporary excavation.
  for (let x = -5; x <= -2; x++)
    for (let y = 0; y <= x + 5; y++)
      put(x, y, 12, y === 0 ? "cobblestone" : plank, "stairs");
  for (let x = -1; x <= 4; x++)
    for (let y = 0; y <= 3; y++)
      put(x, y, 12, y === 0 ? "cobblestone" : plank, "terrace");
  // Bridge the one-block gap between the terrace and the wall. Leave three
  // blocks of headroom under the overhang for the finished return route.
  if (style) put(-1, 3, 11, plank, "terrace");
  for (let i = 0; i <= 4; i++) {
    const w = 4 - i,
      y = 4 + i;
    for (const z of [0, 10])
      for (let x = -w; x <= w; x++)
        put(
          x,
          y,
          z,
          Math.abs(x) === w
            ? "cobblestone"
            : x === 0 && i === 1 && (!style || style.windows === "panoramic")
              ? "glass"
              : plank,
          "gable",
        );
    for (const x of w === 0 ? [0] : [-w, w]) {
      for (let z = 1; z < 10; z++) put(x, y, z, plank, "roof");
      for (const z of [-1, 11]) put(x, y, z, "cobblestone", "roof");
    }
    if (!i)
      for (const x of [-5, 5])
        for (const z of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, -1, 11])
          put(x, y, z, "cobblestone", "eaves");
  }
  put(0, 0, 0, wood + "_door", "entry");
  for (const [x, z] of [
    [-3, 1],
    [3, 9],
    [-3, 9],
    [3, 1],
  ])
    put(
      style ? Math.sign(x) * 2 : x,
      0,
      style ? (z === 1 ? 2 : 8) : z,
      "torch",
      "light",
    );
  for (const sign of [-1, 1]) {
    put(sign * 2, 0, -5, "cobblestone", "garden");
    put(sign * 2, 1, -5, "torch", "garden");
    for (const [i, [x, z]] of [
      [3, -2],
      [4, -1],
      [4, -3],
      [3, -4],
    ].entries()) {
      const flower = style ? style.flowers[i] : x === 4 ? "poppy" : "dandelion";
      if (flower) put(x * sign, 0, z, flower, "garden");
    }
  }
  if (!style) return plan;
  // At ground level the player cannot click the top of a two-block wall.
  // Build a staircase first, light the room while open, and hang porch posts
  // from the canopy. Each canopy row attaches to the previous one.
  const phase = (name: string) => plan.filter((c) => c.phase === name);
  return [
    ...phase("stairs").sort((a, b) => a.at[1] - b.at[1]),
    ...phase("terrace"),
    ...phase("light"),
    ...phase("walls"),
    ...plan.filter((c) => ["gable", "roof", "eaves"].includes(c.phase)),
    ...phase("porch").reverse(),
    ...phase("entry"),
    ...phase("garden"),
  ];
}
export function bill(cells: Cell[]) {
  const items: Record<string, number> = {};
  for (const { name } of cells) items[name] = (items[name] ?? 0) + 1;
  return items;
}
export function estateBox(e: Vec3): Box {
  return [...xyz(e.offset(-6, -1, -6)), ...xyz(e.offset(6, 9, 12))];
}
// The porch faces north. Its two pillars and the garden lights leave three
// straight lanes open. Outside the lot we only observe, never pave or dig.
function approach(entry: Vec3, read: Read, zones: Land, travel: Box) {
  const depth = Math.min(3, entry.z - 6 - travel[2]);
  // The travel boundary itself can be the garden gate.
  if (!depth) return 0;
  let best = -Infinity,
    width = 0;
  const allowed = (p: Vec3) =>
    inside(travel, p) && !zones.protected.some((box) => inside(box, p));
  for (const x of [0, -1, 1]) {
    let previous = entry.offset(x, 0, -6);
    let score = x === 0 ? 2 : 0;
    for (let d = 1; d <= depth; d++) {
      let next: Vec3 | undefined;
      for (const dy of [0, 1, -1]) {
        const feet = previous.offset(0, dy, -1);
        const ground = feet.offset(0, -1, 0),
          head = feet.offset(0, 1, 0);
        if (![feet, ground, head].every(allowed)) continue;
        const surface = read(ground) ?? "";
        const path = /^(dirt_path|cobblestone|gravel|stone_bricks)$/.test(
          surface,
        );
        if (!path && !soil.test(surface) && surface !== "stone") continue;
        if (!air(read(feet)) || !air(read(head))) continue;
        if (dy) {
          const jump = (dy > 0 ? previous : feet).offset(0, 2, 0);
          if (!allowed(jump) || !air(read(jump))) continue;
        }
        next = feet;
        score += (path ? 4 : 0) + (dy ? -2 : 1);
        break;
      }
      if (!next) break;
      previous = next;
      if (d === depth) {
        width++;
        best = Math.max(best, score);
      }
    }
  }
  return best + width;
}

export function checkLot(
  entry: Vec3,
  read: Read,
  zones: Land,
  travel: Box,
  plan: Cell[],
  placed: number,
) {
  const box = estateBox(entry);
  // Check the finished route too, while the lot is still empty. A future
  // block in the aisle or above a player's feet would seal the entrance.
  for (const cell of plan) {
    const [x, y, z] = cell.at;
    if (
      x !== entry.x ||
      z < entry.z - 6 ||
      z > entry.z + 1 ||
      y < entry.y ||
      y > entry.y + 1
    )
      continue;
    if (z !== entry.z || y !== entry.y || !cell.name.endsWith("_door"))
      throw Error("estate conflict in doorway");
  }
  const recorded = new Map(
    plan.slice(0, placed).map((c) => [pos(c.at).toString(), c.name]),
  );
  for (let x = box[0]; x <= box[3]; x++)
    for (let z = box[2]; z <= box[5]; z++)
      for (let y = box[1]; y <= box[4]; y++) {
        const p = new Vec3(x, y, z);
        if (!inside(travel, p) || !permitted(zones, p, "estate"))
          throw Error("outside reviewed estate " + p);
        const n = read(p),
          expected = recorded.get(p.toString());
        if (y === box[1]) {
          if (!soil.test(n ?? "")) throw Error("uneven or built ground " + p);
        } else if (
          expected
            ? expected !== n
            : !air(n) &&
              !(
                p.equals(entry.offset(0, 1, 0)) &&
                n === recorded.get(entry.toString()) &&
                n?.endsWith("_door")
              )
        )
          throw Error("estate conflict " + p);
      }
  if (
    recorded.get(entry.toString())?.endsWith("_door") &&
    read(entry.offset(0, 1, 0)) !== recorded.get(entry.toString())
  )
    throw Error("estate conflict above door");
  if (placed === 0 && !Number.isFinite(approach(entry, read, zones, travel)))
    throw Error("estate conflict: inaccessible porch");
}
export function estate(sk: Skills, zones: Land, wood: string, entry?: Vec3) {
  const file = runtimePath("estate.json");
  const saved:
    { entry: Point; wood: string; placed: number; style?: Style } | undefined =
    existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  if (!entry && !saved) throw Error("survey estate first");
  const origin = entry ?? pos(saved!.entry);
  const state = saved ?? {
    entry: xyz(origin),
    wood,
    placed: 0,
    style: cottageStyle(sk.count, zones.quarry.length > 0),
  };
  const style = state.style;
  if (
    style !== undefined &&
    (!style ||
      !["small", "timber", "panoramic"].includes(style.windows) ||
      !Array.isArray(style.flowers) ||
      style.flowers.length > 4 ||
      style.flowers.some((n) => n !== "poppy" && n !== "dandelion"))
  )
    throw Error("estate style mismatch");
  const plan = cottage(origin, wood, style);
  if (
    !pos(state.entry).equals(origin) ||
    state.wood !== wood ||
    !Number.isInteger(state.placed) ||
    state.placed < 0 ||
    state.placed > plan.length
  )
    throw Error("estate record mismatch");
  const verify = () =>
    checkLot(origin, sk.read, zones, sk.z.travel, plan, state.placed);
  verify();
  const save = () => {
    writeFileSync(file + ".tmp", JSON.stringify(state) + "\n", { mode: 0o600 });
    renameSync(file + ".tmp", file);
  };
  if (!saved) save();
  return {
    report: () => ({
      entry: state.entry,
      style,
      placed: state.placed,
      total: plan.length,
      next: plan[state.placed],
      materials: bill(plan.slice(state.placed)),
    }),
    async step() {
      return await withControlLease(
        sk.b,
        sk.supervisor ?? supervisorForBot(sk.b),
        async (lease) => {
          verify();
          lease?.check();
          const cell = plan[state.placed];
          if (!cell) return true;
          const p = pos(cell.at);
          if (!sk.count(cell.name)) throw Error("estate needs " + cell.name);
          const original = sk.z.build;
          try {
            sk.z.build = estateBox(origin);
            await sk.place(p, cell.name);
            lease?.check();
            if (sk.read(p) !== cell.name) throw Error("unconfirmed placement");
            state.placed++;
            save();
          } finally {
            sk.z.build = original;
          }
          return state.placed === plan.length;
        },
        { category: "use", label: "estate-step" },
      );
    },
  };
}

// Search only pre-reviewed space. Limit work per survey in dense builds.
export function chooseEntry(
  origin: Vec3,
  read: Read,
  zones: Land,
  travel: Box,
) {
  const candidates: { p: Vec3; score: number }[] = [];
  for (const box of zones.estate) {
    for (
      let x = Math.max(box[0], travel[0]) + 6;
      x <= Math.min(box[3], travel[3]) - 6;
      x++
    )
      for (
        let z = Math.max(box[2], travel[2]) + 6;
        z <= Math.min(box[5], travel[5]) - 12;
        z++
      )
        for (
          let y = Math.max(box[1] + 1, travel[1] + 1, origin.y - 4);
          y <= Math.min(box[4] - 9, travel[4] - 9, origin.y + 4);
          y++
        ) {
          const p = new Vec3(x, y, z);
          if (
            zones.protected.some(
              (b) =>
                x - 6 <= b[3] &&
                x + 6 >= b[0] &&
                y - 1 <= b[4] &&
                y + 9 >= b[1] &&
                z - 6 <= b[5] &&
                z + 12 >= b[2],
            )
          )
            continue;
          if (!soil.test(read(p.offset(0, -1, 0)) ?? "") || !air(read(p)))
            continue;
          const access = approach(p, read, zones, travel);
          if (!Number.isFinite(access)) continue;
          const score =
            access - p.distanceTo(origin) - 2 * Math.abs(y - origin.y);
          candidates.push({ p, score });
        }
  }
  candidates.sort((a, b) => b.score - a.score);
  for (const { p } of candidates.slice(0, 128)) {
    try {
      checkLot(p, read, zones, travel, [], 0);
      return p;
    } catch (error) {
      if (
        !/outside reviewed|uneven or built|estate conflict/.test(String(error))
      )
        throw error;
    }
  }
  throw Error("no clear reviewed estate site");
}
