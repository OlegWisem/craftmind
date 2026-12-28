import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Bot } from "mineflayer";
import { air, type Point } from "./world.ts";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
} from "./skills.ts";
import {
  ControlStaleError,
  type ControlLease,
  type ControlSupervisor,
} from "./supervisor.ts";
import {
  buildOrder,
  matchesHouseState,
  type CompiledCell,
  type HouseLayout,
  type ObservedState,
} from "./house.ts";

/** A smaller fragment of the whole medieval house build order. */
export type BuildPlan = {
  hash: string;
  cells: CompiledCell[];
  meta: CellMeta[];
  pairPrimary: Map<number, number>;
  pairSecondary: Map<number, number>;
};

export type FinishAction = "strip" | "open" | "toggle" | "plant";

export type CellMeta = {
  /** The item used for the initial placement (raw log for stripped cells). */
  item: string;
  /** Item consumed by a second interaction (plant inside a flower pot). */
  plantItem?: string;
  finish?: FinishAction;
  /** True when this cell is the second half of a door or bed. */
  secondary: boolean;
  primary?: number;
  /** For paired blocks, the index of the other half. */
  pair?: number;
};

export type BuildPending = {
  index: number;
  step: "place" | "finish" | "plant";
  item: string;
  before: number;
  finish?: FinishAction;
  plantItem?: string;
};

export type BuildJournal = {
  hash: string;
  verified: number[];
  pending?: BuildPending;
};

export type BuildCellState = { name: string; state: ObservedState };

export type HouseBuildIO = {
  allowed: (cell: CompiledCell) => boolean;
  read: (cell: CompiledCell) => BuildCellState | undefined;
  readAt: (p: Point) => BuildCellState | undefined;
  count: (item: string) => number;
  place: (cell: CompiledCell, item: string) => Promise<void>;
  finish: (cell: CompiledCell, action: FinishAction, item?: string) => Promise<void>;
  save: (journal: BuildJournal) => void;
  /** Temporarily skip a cell (old cabin awaiting demolition, missing stock). */
  deferred?: (cell: CompiledCell) => boolean;
  /** Skip placement candidates whose item is not currently obtainable. */
  available?: (item: string, cell: CompiledCell) => boolean;
  ensureItem?: (item: string, cell: CompiledCell) => Promise<boolean>;
  /** Lower values are preferred, Infinity excludes an unsafe pose. */
  priority?: (cell: CompiledCell, item: string) => number;
  /** Only work recorded in the scaffold journal may be removed here. */
  scaffold?: {
    owned: (cell: CompiledCell) => boolean;
    tracked?: (at:Point)=>boolean;
    detach?: (cell:CompiledCell)=>Promise<void>;
    remove: (cell: CompiledCell) => Promise<boolean>;
  };
  /** Ask the caller whether a failed placement without side effects may be skipped for this pass. */
  skipFailed?: (cell: CompiledCell, error: unknown) => boolean;
  /** Optional bot/supervisor for standalone leased execution. */
  bot?: Bot;
  supervisor?: ControlSupervisor;
};

export type HouseBuildControl = {
  bot?: Bot;
  supervisor?: ControlSupervisor;
};

export type BuildStepResult = {
  status: "progress" | "reconciled" | "complete" | "waiting" | "continue" | "skipped";
  action?: "place" | "finish" | "plant";
  cell?: CompiledCell;
  index?: number;
  item?: string;
  error?: string;
};

const RAW_STRIPPED = /^stripped_(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo)_(log|wood)$/;
// Neighbour-updated or naturally varying properties. They are still checked
// strictly by verifyHouse once the plan is complete.
const BUILD_DYNAMIC = new Set([
  "shape",
  "north",
  "east",
  "south",
  "west",
  "up",
  "in_wall",
  "side_chain",
  "power",
  "occupied",
  "distance",
  "age",
  "slot_0_occupied",
  "slot_1_occupied",
  "slot_2_occupied",
  "slot_3_occupied",
  "slot_4_occupied",
  "slot_5_occupied",
  "has_bottle_0",
  "has_bottle_1",
  "has_bottle_2",
]);
const SUPPORTLESS =
  /^(air|cave_air|void_air|water|lava|fire|soul_fire|short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|blue_orchid|wither_rose|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|red_tulip|orange_tulip|white_tulip|pink_tulip|sunflower|lilac|rose_bush|peony|sweet_berry_bush|.*_sapling|wheat|carrots|potatoes|beetroots|torch|wall_torch|.*_sign|.*_wall_sign|.*_banner|.*_wall_banner|lever|.*_button|.*_pressure_plate|.*_carpet|redstone_wire|tripwire|vine|glow_lichen|hanging_roots|spore_blossom)$/;

export function placementMeta(cell: CompiledCell): Omit<CellMeta, "secondary" | "primary" | "pair"> {
  const { name, state } = cell;
  if (name.startsWith("potted_"))
    return {
      item: "flower_pot",
      plantItem: name.slice("potted_".length),
      finish: "plant",
    };
  if (name.endsWith("_wall_sign"))
    return { item: name.replace("_wall_sign", "_sign") };
  if (name.endsWith("_wall_banner"))
    return { item: name.replace("_wall_banner", "_banner") };
  if (name === "sweet_berry_bush") return { item: "sweet_berries" };
  if (name === "wall_torch") return { item: "torch" };
  if (RAW_STRIPPED.test(name))
    return { item: name.replace(/^stripped_/, ""), finish: "strip" };
  if (name === "lever" && state.powered === "true")
    return { item: name, finish: "toggle" };
  if (
    state.open === "true" &&
    /_(trapdoor|fence_gate|door)$/.test(name)
  )
    return { item: name, finish: "open" };
  return { item: name };
}

function isPairCell(cell: CompiledCell) {
  return /_(door|bed)$/.test(cell.name);
}

function pairAnchor(cell: CompiledCell): { key: string; primary: Point } {
  const [x, y, z] = cell.at;
  if (cell.name.endsWith("_door")) {
    return {
      key: cell.name,
      primary: [x, cell.state.half === "upper" ? y - 1 : y, z],
    };
  }
  if (cell.state.part === "head") {
    const [dx, dz] =
      cell.state.facing === "north"
        ? [0, 1]
        : cell.state.facing === "south"
          ? [0, -1]
          : cell.state.facing === "east"
            ? [-1, 0]
            : [1, 0];
    return { key: cell.name, primary: [x + dx, y, z + dz] };
  }
  return { key: cell.name, primary: [x, y, z] };
}

export function houseLayoutHash(layout: HouseLayout) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        layout.project.id,
        layout.origin,
        layout.rotation,
        layout.palette,
        buildOrder(layout.cells).map((c) => [c.at, c.name, c.state, c.phase]),
      ]),
    )
    .digest("hex");
}

export function buildPlan(layout: HouseLayout): BuildPlan {
  const cells = buildOrder(layout.cells);
  const meta: CellMeta[] = cells.map((cell) => ({
    ...placementMeta(cell),
    secondary: false,
  }));
  const pairPrimary = new Map<number, number>();
  const pairSecondary = new Map<number, number>();
  const pairGroups = new Map<string, { items: { index: number; cell: CompiledCell }[]; key: string }>();
  for (const [i, cell] of cells.entries()) {
    if (!isPairCell(cell)) continue;
    const anchor = pairAnchor(cell);
    const key = anchor.key + ":" + anchor.primary.join(",");
    const group = pairGroups.get(key) ?? { items: [], key: anchor.key };
    group.items.push({ index: i, cell });
    pairGroups.set(key, group);
  }
  for (const [groupKey, group] of pairGroups) {
    if (group.items.length !== 2)
      throw Error("incomplete house pair " + groupKey);
    const primaryItem =
      group.items.find(({ cell }) =>
        cell.name.endsWith("_door")
          ? cell.state.half === "lower"
          : cell.state.part === "foot",
      ) ?? group.items.find(({ cell }) => {
        const anchor = pairAnchor(cell);
        const own = cell.at.join(",");
        return anchor.primary.join(",") === own;
      });
    if (!primaryItem) throw Error("house pair missing primary " + groupKey);
    const secondaryItem = group.items.find((x) => x.index !== primaryItem.index)!;
    const pIndex = primaryItem.index,
      sIndex = secondaryItem.index;
    meta[pIndex].secondary = false;
    meta[sIndex].secondary = true;
    meta[pIndex].primary = pIndex;
    meta[pIndex].pair = sIndex;
    meta[sIndex].primary = pIndex;
    meta[sIndex].pair = pIndex;
    pairPrimary.set(pIndex, sIndex);
    pairSecondary.set(sIndex, pIndex);
    // Make sure both halves have consistent placement data.
    if (primaryItem.cell.name !== secondaryItem.cell.name)
      throw Error("house pair material mismatch");
  }
  return {
    hash: houseLayoutHash(layout),
    cells,
    meta,
    pairPrimary,
    pairSecondary,
  };
}

export function initialBuildJournal(plan: BuildPlan): BuildJournal {
  return { hash: plan.hash, verified: [] };
}

export function loadBuildJournal(plan: BuildPlan, file: string): BuildJournal {
  if (!existsSync(file)) return initialBuildJournal(plan);
  const journal = JSON.parse(readFileSync(file, "utf8")) as BuildJournal;
  validateJournal(plan, journal);
  return journal;
}

export function saveBuildJournal(file: string, journal: BuildJournal) {
  writeFileSync(file + ".tmp", JSON.stringify(journal) + "\n", { mode: 0o600 });
  renameSync(file + ".tmp", file);
}

export function buildBill(layout: HouseLayout) {
  const plan = buildPlan(layout);
  const bill: Record<string, number> = {};
  const add = (name: string, n = 1) => {
    bill[name] = (bill[name] ?? 0) + n;
  };
  for (const [i, cell] of plan.cells.entries()) {
    const m = plan.meta[i];
    if (m.secondary) continue;
    add(m.item);
    if (m.plantItem) add(m.plantItem);
    // Doors and beds also consume the secondary cell, which is placed as
    // part of the same item. Keep a sanity check on the pair.
    if (plan.pairPrimary.has(i)) {
      const pairCell = plan.cells[plan.pairPrimary.get(i)!];
      if (pairCell.name !== cell.name) throw Error("house pair mismatch");
    }
  }
  return bill;
}

function primaryIndexOf(cell: CompiledCell, index: number, plan: BuildPlan) {
  return plan.pairSecondary.get(index) ?? index;
}

/** Compare a world cell with the plan while neighbours are still arriving. */
export function matchesBuildState(
  cell: CompiledCell,
  actualName: string,
  actualState?: ObservedState,
) {
  if (actualName !== cell.name) return false;
  return Object.entries(cell.state).every(([key, value]) => {
    if (BUILD_DYNAMIC.has(key)) return true;
    if (key === "powered" && cell.name !== "lever") return true;
    return actualState?.[key] != null && String(actualState[key]) === value;
  });
}

function matchesRawIntermediate(cell: CompiledCell, actual: BuildCellState) {
  const m = placementMeta(cell);
  if (m.finish !== "strip" || !actual.name) return false;
  if (actual.name !== m.item) return false;
  const axis = cell.state.axis;
  return !axis || String(actual.state.axis) === axis;
}

function matchesClosedIntermediate(cell: CompiledCell, actual: BuildCellState) {
  if (actual.name !== cell.name) return false;
  const state = actual.state;
  return Object.entries(cell.state).every(([key, value]) => {
    if (key === "open" || key === "powered") return true;
    if (BUILD_DYNAMIC.has(key)) return true;
    return state[key] != null && String(state[key]) === value;
  });
}

function matchesPlantPotIntermediate(cell: CompiledCell, actual: BuildCellState) {
  return cell.name.startsWith("potted_") && actual.name === "flower_pot";
}

export function isSupportName(name: string | undefined) {
  if (!name) return false;
  return !SUPPORTLESS.test(name) && !air(name);
}

/** Check that a planned cell currently has a legal neighbour or terrain face. */
export function cellHasSupport(
  cell: CompiledCell,
  readAt: (p: Point) => BuildCellState | undefined,
) {
  const [x, y, z] = cell.at;
  const read = (dx: number, dy: number, dz: number) =>
    readAt([x + dx, y + dy, z + dz]);
  const face = cell.state.face;
  const facing = cell.state.facing;
  const opposite: Record<string, [number, number, number]> = {
    north: [0, 0, 1],
    south: [0, 0, -1],
    west: [1, 0, 0],
    east: [-1, 0, 0],
  };
  const wallSupported =
    /_(wall_sign|wall_banner)$|^(wall_torch|ladder)$/.test(cell.name) ||
    ((/_button$/.test(cell.name) || cell.name === "lever" || cell.name === "grindstone") &&
      face === "wall");
  if (wallSupported && facing && opposite[facing]) {
    const [dx, dy, dz] = opposite[facing];
    return isSupportName(read(dx, dy, dz)?.name);
  }
  if (cell.name.startsWith("potted_")) return isSupportName(read(0, -1, 0)?.name);
  if (cell.name === "sweet_berry_bush") return isSupportName(read(0, -1, 0)?.name);
  if (/lantern$/.test(cell.name)) {
    const hanging = cell.state.hanging === "true";
    return isSupportName(read(0, hanging ? 1 : -1, 0)?.name);
  }
  if (/_chain$/.test(cell.name)) {
    if (cell.state.axis === "x")
      return isSupportName(read(1, 0, 0)?.name) || isSupportName(read(-1, 0, 0)?.name);
    if (cell.state.axis === "z")
      return isSupportName(read(0, 0, 1)?.name) || isSupportName(read(0, 0, -1)?.name);
    return isSupportName(read(0, 1, 0)?.name) || isSupportName(read(0, -1, 0)?.name);
  }
  if (
    /(_pressure_plate|_carpet|daylight_detector)$/.test(cell.name) ||
    cell.name === "composter" ||
    cell.name === "stonecutter" ||
    /_bed$/.test(cell.name)
  )
    return isSupportName(read(0, -1, 0)?.name);
  if (cell.name.endsWith("_door") && cell.state.half === "upper")
    return isSupportName(read(0, -1, 0)?.name);
  // Ordinary blocks and wall/ceiling decorations may use any face of an
  // already placed or natural neighbouring block.
  return [
    read(0, -1, 0),
    read(0, 1, 0),
    read(1, 0, 0),
    read(-1, 0, 0),
    read(0, 0, 1),
    read(0, 0, -1),
  ].some((v) => isSupportName(v?.name));
}

function cellLabel(cell: CompiledCell) {
  return cell.local.join(",") + " " + cell.name;
}

export type HouseVerification = {
  cells: number;
  matching: number;
  missing: number;
  conflicts: number;
  mismatched: number;
  complete: boolean;
  firstIssue?: string;
};

/** Strict final check: all block names, states and paired halves match. */
export function verifyHouse(
  layout: HouseLayout,
  io: Pick<HouseBuildIO, "allowed" | "read">,
  plan = buildPlan(layout),
): HouseVerification {
  let matching = 0,
    missing = 0,
    conflicts = 0,
    mismatched = 0;
  let firstIssue: string | undefined;
  for (const cell of plan.cells) {
    const issue = (kind: string) => {
      if (!firstIssue) firstIssue = kind + " " + cellLabel(cell);
    };
    if (!io.allowed(cell)) {
      conflicts++;
      issue("outside authorized");
      continue;
    }
    const actual = io.read(cell);
    if (!actual) {
      conflicts++;
      issue("unloaded");
      continue;
    }
    if (air(actual.name)) {
      missing++;
      issue("missing");
      continue;
    }
    if (actual.name !== cell.name) {
      conflicts++;
      issue("conflict " + actual.name);
      continue;
    }
    if (!matchesHouseState(cell, actual.state)) {
      mismatched++;
      issue("state");
      continue;
    }
    matching++;
  }
  return {
    cells: plan.cells.length,
    matching,
    missing,
    conflicts,
    mismatched,
    complete: matching === plan.cells.length,
    firstIssue,
  };
}

function validateJournal(plan: BuildPlan, journal: BuildJournal) {
  if (journal.hash !== plan.hash) throw Error("house plan changed");
  const valid = (i: number) =>
    Number.isSafeInteger(i) && i >= 0 && i < plan.cells.length;
  if (!Array.isArray(journal.verified) || !journal.verified.every(valid))
    throw Error("invalid house checkpoint");
  if (journal.verified.length !== new Set(journal.verified).size)
    throw Error("duplicate house checkpoint");
  const pending = journal.pending;
  if (pending) {
    if (
      !valid(pending.index) ||
      !["place", "finish", "plant"].includes(pending.step) ||
      typeof pending.item !== "string" ||
      !pending.item ||
      !Number.isSafeInteger(pending.before) ||
      pending.before < 0
    )
      throw Error("invalid house pending operation");
    const cell = plan.cells[pending.index];
    const meta = plan.meta[pending.index];
    if (meta.secondary) throw Error("pending house pair secondary");
    if (
      pending.step === "place" &&
      pending.item !== meta.item &&
      !(meta.finish === "strip" && pending.item === cell.name)
    )
      throw Error("invalid pending placement item");
    if (
      pending.step === "finish" &&
      (!["strip", "open", "toggle"].includes(pending.finish ?? "") ||
        pending.item !== meta.item || pending.finish !== meta.finish)
    )
      throw Error("invalid pending finish item");
    if (pending.step === "plant" && pending.item !== meta.plantItem)
      throw Error("invalid pending plant item");
  }
}

function recordVerified(journal: BuildJournal, index: number) {
  if (!journal.verified.includes(index)) journal.verified.push(index);
  journal.verified.sort((a, b) => a - b);
}

/** Return a list of all cells that currently match (for reconciliation). */
function scanWorld(plan: BuildPlan, journal: BuildJournal, io: HouseBuildIO) {
  for (const cell of plan.cells) {
    if (!io.allowed(cell)) throw Error("outside authorized house cell");
  }
  const actual = plan.cells.map((cell) => io.read(cell));
  if (actual.some((v) => v === undefined))
    throw Error("unloaded house cell " + plan.cells[actual.findIndex((v) => v === undefined)].local.join(","));
  const matching = actual.map(
    (a, i) =>
      !!a &&
      a.name === plan.cells[i].name &&
      matchesBuildState(plan.cells[i], a.name, a.state),
  );
  for (const [i, state] of actual.entries()) {
    if (matching[i] || air(state!.name) || io.deferred?.(plan.cells[i])) continue;
    if (state!.name==="cobblestone" && io.scaffold?.owned(plan.cells[i])) continue;
    const pending = journal.pending;
    if (pending && (pending.index === i || plan.pairSecondary.get(i) === pending.index)) {
      const cell = plan.cells[i],
        meta = plan.meta[i];
      const intermediate =
        (meta.finish === "strip" && matchesRawIntermediate(cell, state!)) ||
        (meta.finish === "plant" && matchesPlantPotIntermediate(cell, state!)) ||
        ((meta.finish === "open" || meta.finish === "toggle") &&
          matchesClosedIntermediate(cell, state!));
      if (intermediate) continue;
    }
    throw Error(
      "house cell conflict at " + cellLabel(plan.cells[i]) + " actual=" + state!.name,
    );
  }
  return { actual: actual as BuildCellState[], matching };
}

function reconcilePairState(
  plan: BuildPlan,
  journal: BuildJournal,
  actual: BuildCellState[],
  matching: boolean[],
  io?: Pick<HouseBuildIO, "deferred">,
) {
  for (const [primary, secondary] of plan.pairPrimary) {
    if (io?.deferred?.(plan.cells[primary]) || io?.deferred?.(plan.cells[secondary]))
      continue;
    const p = matching[primary],
      s = matching[secondary];
    if (p !== s && !(journal.pending && primaryIndexOf(plan.cells[primary], primary, plan) === journal.pending.index))
      throw Error(
        "house pair conflict at " +
          cellLabel(plan.cells[primary]) +
          " / " +
          cellLabel(plan.cells[secondary]),
      );
  }
}

function checkPendingPlace(
  plan: BuildPlan,
  journal: BuildJournal,
  io: HouseBuildIO,
  actual: BuildCellState[],
  matching: boolean[],
) {
  const pending = journal.pending!;
  const index = pending.index;
  const cell = plan.cells[index];
  const meta = plan.meta[index];
  const state = actual[index];
  const count = io.count(pending.item);
  const pairIndices = plan.pairPrimary.has(index)
    ? [index, plan.pairPrimary.get(index)!]
    : [index];
  const pairMatching = pairIndices.every((i) => matching[i]);
  if (pending.step === "place") {
    // Final target already appeared (the server accepted the placement even if
    // the acknowledgement was lost).
    if (pairMatching) {
      for (const i of pairIndices) recordVerified(journal, i);
      delete journal.pending;
      return "done" as const;
    }
    if (meta.finish === "strip" && pending.item === meta.item && matchesRawIntermediate(cell, state)) {
      journal.pending = {
        index,
        step: "finish",
        item: pending.item,
        before: pending.before,
        finish: "strip",
      };
      io.save(journal);
      return "finish" as const;
    }
    if (meta.finish === "plant" && matchesPlantPotIntermediate(cell, state)) {
      const plantItem = meta.plantItem!;
      journal.pending = {
        index,
        step: "plant",
        item: plantItem,
        before: io.count(plantItem),
        finish: "plant",
        plantItem,
      };
      io.save(journal);
      return "plant" as const;
    }
    if (
      (meta.finish === "open" || meta.finish === "toggle") &&
      matchesClosedIntermediate(cell, state)
    ) {
      journal.pending = {
        index,
        step: "finish",
        item: pending.item,
        before: pending.before,
        finish: meta.finish,
      };
      io.save(journal);
      return "finish" as const;
    }
    // Placement did not happen at all. Stock may still have changed while the
    // intent was paused (for example a safety-reflex block clutch consumes a
    // disposable material without touching this cell); reconcile the observed
    // count and retry this same placement.
    if (pairIndices.every((i) => air(actual[i].name))) {
      if (count !== pending.before) {
        console.log(
          "HOUSE_PENDING_RECONCILED",
          cellLabel(cell),
          pending.item,
          `${pending.before}->${count}`,
        );
        pending.before = count;
        io.save(journal);
      }
      return "place" as const;
    }
    throw Error(
      "house inventory or world needs reconciliation at " +
        cellLabel(cell) +
        " pending=" +
        pending.item +
        " count=" +
        count +
        " actual=" +
        state.name,
    );
  }
  if (pending.step === "finish") {
    if (pairMatching) {
      for (const i of pairIndices) recordVerified(journal, i);
      delete journal.pending;
      return "done" as const;
    }
    const intermediate =
      pending.finish === "strip"
        ? matchesRawIntermediate(cell, state)
        : matchesClosedIntermediate(cell, state);
    if (!intermediate)
      throw Error("house finish conflict at " + cellLabel(cell) + " actual=" + state.name);
    return "finish" as const;
  }
  if (pending.step === "plant") {
    if (pairMatching) {
      if (count !== pending.before - 1)
        throw Error("house plant inventory needs reconciliation at " + cellLabel(cell));
      recordVerified(journal, index);
      delete journal.pending;
      return "done" as const;
    }
    if (!matchesPlantPotIntermediate(cell, state))
      throw Error("house plant conflict at " + cellLabel(cell) + " actual=" + state.name);
    if (count !== pending.before)
      throw Error("house plant inventory needs reconciliation at " + cellLabel(cell));
    return "plant" as const;
  }
  throw Error("unknown house pending step");
}


/** An attachment survives only as long as its actual support. Do not
 * count a temporary deck as the final wall, floor or ceiling. */
export function attachmentSupport(cell:CompiledCell):Point|undefined {
  const [x,y,z]=cell.at;
  const {face,facing,hanging}=cell.state;
  if(face==="wall" || /_wall_(sign|banner)$/.test(cell.name)){
    if(facing==="east")return [x-1,y,z];
    if(facing==="west")return [x+1,y,z];
    if(facing==="south")return [x,y,z-1];
    if(facing==="north")return [x,y,z+1];
  }
  if(face==="ceiling" || hanging==="true")return [x,y+1,z];
  if(face==="floor" || /lantern$|_pressure_plate$|_carpet$|_bed$|^flower_pot$|^potted_/.test(cell.name) ||
    (cell.name.endsWith("_door") && cell.state.half==="lower"))return [x,y-1,z];
}

function nextCandidate(plan: BuildPlan, matching: boolean[], io: HouseBuildIO) {
  let best: { index: number; cell: CompiledCell; item: string; step: "place" } | undefined;
  let rank = Infinity;
  for (let index = 0; index < plan.cells.length; index++) {
    const cell = plan.cells[index], meta = plan.meta[index];
    if (matching[index] || meta.secondary || io.deferred?.(cell)) continue;
    if (meta.pair != null && (io.deferred?.(plan.cells[meta.pair]) || matching[meta.pair])) continue;
    const anchor=attachmentSupport(cell);
    if(anchor && io.scaffold?.tracked?.(anchor))continue;
    // A recovered stripped beam can go directly back in the wall.
    const shaped = meta.finish === "strip" &&
      (io.available?.(cell.name, cell) ?? io.count(cell.name) > 0);
    const item = shaped ? cell.name : meta.item;
    if ((io.available && !io.available(item, cell)) ||
        (meta.plantItem && !(io.available?.(meta.plantItem, cell) ?? io.count(meta.plantItem) > 0))) continue;
    if (!cellHasSupport(cell, io.readAt)) continue;
    const score = io.priority?.(cell, item) ?? index;
    if (score >= rank || !Number.isFinite(score)) continue;
    rank = score;
    best = { index, cell, item, step: "place" };
    if (!io.priority) break;
  }
  return best;
}

/** Inspect the same queue that will actually be executed. */
export function peekHouseBuild(
  layout: HouseLayout, journal: BuildJournal, io: HouseBuildIO, plan = buildPlan(layout),
) {
  validateJournal(plan, journal);
  const { actual, matching } = scanWorld(plan, journal, io);
  reconcilePairState(plan, journal, actual, matching, io);
  const p = journal.pending;
  if (p) return { index: p.index, cell: plan.cells[p.index], item: p.item, step: p.step };
  return nextCandidate(plan, matching, io);
}

/** At the start of a new slice the bank may already have taken the stack.
 * Forget only physically empty operations, never an intermediate or half a pair. */
export function recoverEmptyCells(plan:BuildPlan,journal:BuildJournal,
    io:Pick<HouseBuildIO,"read"|"allowed">) {
  validateJournal(plan,journal);
  const empty=(index:number)=>{
    const primary=plan.pairSecondary.get(index)??index;
    const pair=plan.pairPrimary.get(primary);
    return (pair==null?[primary]:[primary,pair]).every(i=>{
      const c=plan.cells[i];
      return io.allowed(c)&&air(io.read(c)?.name);
    });
  };
  const lost=journal.verified.filter(empty);
  const retry=journal.pending?.step==="place" && empty(journal.pending.index);
  if(retry)delete journal.pending;
  if(lost.length)journal.verified=journal.verified.filter(i=>!lost.includes(i));
  return {lost,retry};
}

/** Compare the journal with the world after a break. A block that is gone is
 * simply due again. `redo` are our own halves or misplaced blocks to take out
 * first; `conflicts` hold somebody else's block and are left alone. */
export function settleJournal(plan: BuildPlan, journal: BuildJournal, io: Pick<HouseBuildIO, "read" | "allowed" | "count">) {
  const before = journal.verified.length, pending = journal.pending;
  const own = new Set(journal.verified);
  const { lost, retry } = recoverEmptyCells(plan, journal, io);
  const redo: number[] = [], conflicts: number[] = [];
  plan.cells.forEach((cell, i) => {
    if (plan.meta[i].secondary) return;
    const other = plan.pairPrimary.get(i), pair = other === undefined ? [i] : [i, other];
    const seen = pair.map((n) => io.read(plan.cells[n]));
    if (seen.some((s) => !s)) throw Error("house volume not loaded");
    if (seen.every((s) => air(s!.name))) return;
    if (pair.every((n, k) => seen[k]!.name === plan.cells[n].name && matchesBuildState(plan.cells[n], seen[k]!.name, seen[k]!.state))) return;
    // Only names we would have put there ourselves can be ours.
    const ours = pair.every((n, k) => air(seen[k]!.name) || seen[k]!.name === plan.cells[n].name);
    const placed = pending?.index === i && pending.step === "place" && io.count(pending.item) === pending.before - 1;
    if (pending?.index === i && pending.step !== "place") return;
    if (ours && placed && plan.meta[i].finish) return;
    if (ours && (placed || pair.length > 1 && pair.some((n) => own.has(n)))) redo.push(i);
    else conflicts.push(i);
    if (pending?.index === i) delete journal.pending;
    journal.verified = journal.verified.filter((n) => !pair.includes(n));
  });
  return { lost, retry, redo, conflicts, changed: retry || journal.verified.length !== before || journal.pending !== pending };
}

/** A confirmed, self-placed block was removed but its drop was lost. */
export class HouseDropLost extends Error {}

/** Journal before each interaction. Restarting never buys a second item for
 * a placement that was already accepted or an unfinished interaction. */
export async function houseBuildStep(
  layout: HouseLayout,
  journal: BuildJournal,
  io: HouseBuildIO,
  plan = buildPlan(layout),
  control?: HouseBuildControl | ControlSupervisor,
): Promise<BuildStepResult> {
  const settings: HouseBuildControl =
    control && typeof (control as ControlSupervisor).acquire === "function"
      ? { supervisor: control as ControlSupervisor }
      : ((control as HouseBuildControl | undefined) ?? {});
  const bot = settings.bot ?? io.bot;
  const supervisor =
    settings.supervisor ??
    io.supervisor ??
    (bot ? supervisorForBot(bot) : undefined);
  if (!bot && !supervisor)
    return await buildHouseStep(layout, journal, io, plan, { supervisor });
  const actor = bot ?? (io as unknown as Bot);
  return await withControlLease(
    actor,
    supervisor,
    (lease) =>
      buildHouseStep(layout, journal, io, plan, { bot: actor, lease }),
    { category: "use", label: "house-build-step" },
  );
}

async function buildHouseStep(
  layout: HouseLayout,
  journal: BuildJournal,
  io: HouseBuildIO,
  plan: BuildPlan,
  control: {
    bot?: Bot;
    lease?: ControlLease;
    supervisor?: ControlSupervisor;
  } = {},
): Promise<BuildStepResult> {
  const bot = control.bot;
  const lease = control.lease;
  const act = async <T>(
    action: () => T | Promise<T>,
    cleanup: "use" | "dig" | "window" | "control",
  ): Promise<T> => {
    if (bot) return await runControlAction(bot, action, { cleanup });
    return await action();
  };
  lease?.check();
  validateJournal(plan, journal);
  const { actual, matching } = scanWorld(plan, journal, io);
  reconcilePairState(plan, journal, actual, matching, io);
  for (const index of journal.verified) {
    if (!matching[index]) throw Error("house verified block changed at " + cellLabel(plan.cells[index]));
  }
  const verified = matching.flatMap((ok, i) => ok ? [i] : []);
  if (verified.length !== journal.verified.length) {
    journal.verified = verified;
    io.save(journal);
  }

  const pending = journal.pending;
  if (!pending && journal.verified.length === plan.cells.length) {
    const strict = verifyHouse(layout, io, plan);
    return strict.complete ? { status: "complete" } :
      { status: "waiting", error: strict.firstIssue };
  }
  let next: "place" | "finish" | "plant" | "done" = "place";
  let index: number, item: string;
  if (pending) {
    index = pending.index;
    item = pending.item;
    next = checkPendingPlace(plan, journal, io, actual, matching);
    if (next === "done") {
      io.save(journal);
      return { status: "reconciled", cell: plan.cells[index], index, item };
    }
  } else {
    const candidate = nextCandidate(plan, matching, io);
    if (!candidate) return { status: "waiting", error: "no supported available cell" };
    ({ index, item } = candidate);
  }
  const cell = plan.cells[index], meta = plan.meta[index];
  const relevant = meta.pair == null ? [cell] : [cell, plan.cells[meta.pair]];
  if (relevant.some((c) => !io.allowed(c) || io.deferred?.(c))) {
    return { status: "waiting", error: "protected or deferred operation", cell, index, item };
  }
  const ensure = async (required: string) => {
    if (io.count(required) >= 1) return true;
    if (!io.ensureItem) throw Error("missing house item " + required + " for " + cellLabel(cell));
    return await act(() => io.ensureItem!(required, cell), "control") &&
      io.count(required) >= 1;
  };
  if (next === "place") {
    // A pot needs both items before starting. Never strand a whole run on
    // an empty pot and the missing second item.
    if (!pending && (!(await ensure(item)) ||
        (meta.plantItem && !(await ensure(meta.plantItem))))) {
      return { status: "skipped", error: "house stock missing", cell, index, item };
    }
    const before = io.count(item);
    if (before < 1 || (pending && before !== pending.before))
      throw Error("house inventory needs reconciliation " + item);
    // Replacing a recorded scaffold is the final preparation, after both
    // halves are safe and the replacement material is actually in hand.
    if (!pending && io.scaffold) {
      for (const c of relevant) {
        if (io.read(c)?.name!=="cobblestone" || !io.scaffold.owned(c)) continue;
        // Historic levers were placed early. Recover only a verified one
        // pointing at this exact scaffold, then rebuild it on the new beam.
        for(const i of journal.verified){
          const attached=plan.cells[i];
          if(attached.name!=="lever" || attachmentSupport(attached)?.join()!==c.at.join())continue;
          if(!io.scaffold.detach || !matching[i] || io.deferred?.(attached))
            return {status:"skipped",error:"scaffold inaccessible: attached lever",cell,index,item};
          await act(() => io.scaffold!.detach!(attached), "dig");
          if(!air(io.read(attached)?.name))throw Error("lever removal unconfirmed");
          journal.verified=journal.verified.filter(n=>n!==i);
          io.save(journal);
        }
        if (!await act(() => io.scaffold!.remove(c), "dig"))
          return {status:"skipped",error:"scaffold inaccessible",cell,index,item};
      }
    }
    // Taking materials may have required a trip to the bank.
    if (relevant.some((c) => !io.allowed(c) || io.deferred?.(c) || !air(io.read(c)?.name)) ||
        !cellHasSupport(cell, io.readAt)) {
      return { status: "waiting", error: "placement changed during withdrawal", cell, index, item };
    }
    journal.pending = { index, step: "place", item, before };
    io.save(journal);
    try {
      lease?.check();
      await act(() => io.place(cell, item), "use");
    } catch (error) {
      if (error instanceof ControlStaleError) throw error;
      lease?.check();
      const current = io.count(item);
      const lost = error instanceof HouseDropLost && current === before - 1;
      if ((current === before || lost) && relevant.every((c) => air(io.read(c)?.name)) &&
          io.skipFailed?.(cell, error)) {
        delete journal.pending;
        io.save(journal);
        return { status: "skipped", cell, index, item, error: String(error).slice(0, 240) };
      }
      throw error;
    }
    const after = scanWorld(plan, journal, io);
    next = checkPendingPlace(plan, journal, io, after.actual, after.matching);
    if (next === "done") {
      io.save(journal);
      return { status: "progress", action: "place", cell, index, item };
    }
    if (next === "place") throw Error("house operation unconfirmed at " + cellLabel(cell));
  }

  const op = journal.pending!;
  if (next === "plant" && io.count(op.item) < 1)
    return { status: "waiting", error: "plant missing", cell, index, item: op.item };
  const action = next === "plant" ? "plant" : op.finish!;
  lease?.check();
  await act(() => io.finish(cell, action, op.item), "use");
  lease?.check();
  const final = scanWorld(plan, journal, io);
  if (checkPendingPlace(plan, journal, io, final.actual, final.matching) !== "done")
    throw Error("house operation unconfirmed at " + cellLabel(cell));
  io.save(journal);
  return { status: pending ? "reconciled" : "progress", action: next, cell, index, item: op.item };
}

/** Verify that every planned cell can be reached through a support chain. */
export function supportFrontier(
  layout: HouseLayout,
  io: Pick<HouseBuildIO, "readAt">,
  plan = buildPlan(layout),
) {
  const placed = new Set<string>();
  const remaining = new Set(plan.cells.map((_, i) => i));
  const byAt = new Map(plan.cells.map((cell) => [cell.at.join(","), cell]));
  const readAt = (p: Point) => {
    const own = byAt.get(p.join(","));
    if (own && placed.has(p.join(",")))
      return { name: own.name, state: own.state };
    return io.readAt(p);
  };
  const unlocked: number[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const i of [...remaining]) {
      if (plan.meta[i].secondary) continue;
      if (cellHasSupport(plan.cells[i], readAt)) {
        remaining.delete(i);
        placed.add(plan.cells[i].at.join(","));
        const secondary = plan.pairPrimary.get(i);
        if (secondary != null) {
          remaining.delete(secondary);
          placed.add(plan.cells[secondary].at.join(","));
        }
        unlocked.push(i);
        changed = true;
      }
    }
  }
  return {
    unlocked: unlocked.length,
    remaining: [...remaining].map((i) => plan.cells[i]),
  };
}
