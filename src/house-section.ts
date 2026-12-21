import { createHash } from "node:crypto";
import { readFileSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { air } from "./world.ts";
import {
  buildOrder,
  matchesHouseState,
  type CompiledCell,
  type HouseLayout,
  type ObservedState,
} from "./house.ts";

export type Section = {
  id: string;
  hash: string;
  cells: CompiledCell[];
};

export function section(id: string, cells: CompiledCell[]): Section {
  if (
    !cells.length ||
    new Set(cells.map((c) => c.at.join())).size !== cells.length
  )
    throw Error("empty or overlapping house section");
  const hash = createHash("sha256")
    .update(JSON.stringify([id, cells]))
    .digest("hex");
  return { id, hash, cells };
}

// Optional material-pilot sections are selected by the owner from a blueprint.
// Local coordinates are mapped by the normal compilation and rotation path.
export function houseSections(layout: HouseLayout) {
  const sections = layout.project.sections;
  if (!sections) throw Error("No construction sections configured");
  const select = (points: number[][]) => {
    const keys = new Set(points.map(point => point.join()));
    const cells = layout.cells.filter(cell=>keys.has(cell.local.join()));
    if (cells.length !== keys.size) throw Error("Unknown construction section cell");
    return buildOrder(cells);
  };
  const panel = select(sections.wall);
  const beam = select(sections.beam);
  if (
    !panel.length ||
    !panel.every((c) => c.name === layout.palette.wall) ||
    !beam.length ||
    !beam.every(
      (c) =>
        c.name === "stripped_" + layout.palette.wood + "_log" &&
        c.state.axis === (layout.rotation % 180 ? "z" : "x"),
    )
  )
    throw Error("unexpected material pilot section");
  return { wall: section("wall", panel), beam: section("beam", beam) };
}

export type SectionJournal = {
  hash: string;
  verified: number[];
  pending?: { index: number; item: string; before: number };
};

export function loadSection(plan: Section, file: string): SectionJournal {
  if (!existsSync(file)) return { hash: plan.hash, verified: [] };
  const journal = JSON.parse(readFileSync(file, "utf8")) as SectionJournal;
  if (journal.hash !== plan.hash) throw Error("house section changed");
  return journal;
}

export function saveSection(file: string, journal: SectionJournal) {
  writeFileSync(file + ".tmp", JSON.stringify(journal) + "\n", { mode: 0o600 });
  renameSync(file + ".tmp", file);
}

export type SectionIO = {
  allowed: (cell: CompiledCell) => boolean;
  read: (
    cell: CompiledCell,
  ) => { name: string; state: ObservedState } | undefined;
  count: (item: string) => number;
  place: (cell: CompiledCell, item: string) => Promise<void>;
  finish?: (cell: CompiledCell, action: "strip" | "open") => Promise<void>;
  save: (journal: SectionJournal) => void;
};

function rawLog(cell: CompiledCell) {
  return /^stripped_(spruce|dark_oak)_log$/.test(cell.name)
    ? cell.name.slice("stripped_".length)
    : undefined;
}

function checkSection(plan: Section, journal: SectionJournal, io: SectionIO) {
  if (plan.hash !== journal.hash) throw Error("house section changed");
  const pending = journal.pending;
  const valid = (i: number) =>
    Number.isSafeInteger(i) && i >= 0 && i < plan.cells.length;
  if (
    !Array.isArray(journal.verified) ||
    !journal.verified.every(valid) ||
    (pending &&
      (!valid(pending.index) ||
        !Number.isSafeInteger(pending.before) ||
        pending.before <= 0 ||
        ![
          plan.cells[pending.index].name,
          rawLog(plan.cells[pending.index]),
        ].includes(pending.item)))
  )
    throw Error("invalid section checkpoint");
  const verified: number[] = [],
    missing: number[] = [];
  let finish: "strip" | "open" | undefined;
  for (const [i, cell] of plan.cells.entries()) {
    if (!io.allowed(cell)) throw Error("outside authorized section");
    const actual = io.read(cell);
    if (!actual) throw Error("unloaded section cell");
    const mine = pending?.index === i;
    if (
      mine &&
      io.count(pending.item) !== pending.before - Number(!air(actual.name))
    )
      throw Error("section inventory needs reconciliation");
    if (actual.name === cell.name && matchesHouseState(cell, actual.state)) {
      verified.push(i);
    } else if (air(actual.name) && !journal.verified.includes(i)) {
      missing.push(i);
    } else if (
      mine &&
      actual.name === rawLog(cell) &&
      pending.item === actual.name &&
      matchesHouseState(cell, actual.state)
    ) {
      finish = "strip";
    } else if (
      mine &&
      actual.name === cell.name &&
      cell.name.endsWith("_trapdoor") &&
      cell.state.open === "true" &&
      String(actual.state.open) === "false" &&
      matchesHouseState(cell, { ...actual.state, open: true })
    ) {
      finish = "open";
    } else throw Error("section conflict at " + cell.local.join(","));
  }
  return { verified, missing, finish };
}

// One operation per call. The caller supplies the authorized work area and
// placement mechanics. There is deliberately no removal or replace operation.
export async function sectionStep(
  plan: Section,
  journal: SectionJournal,
  io: SectionIO,
) {
  const current = checkSection(plan, journal, io);
  journal.verified = current.verified;
  if (journal.pending && current.verified.includes(journal.pending.index))
    delete journal.pending;
  if (current.finish) {
    if (!journal.pending || !io.finish)
      throw Error("section finishing skill missing");
    await io.finish(plan.cells[journal.pending.index], current.finish);
  } else {
    const index = journal.pending?.index ?? current.missing[0];
    if (index == null) {
      io.save(journal);
      return "complete";
    }
    const cell = plan.cells[index];
    const raw = rawLog(cell);
    const item =
      journal.pending?.item ?? (raw && !io.count(cell.name) ? raw : cell.name);
    const before = io.count(item);
    if (before < 1) throw Error("missing section item " + item);
    if (item === raw && !io.finish)
      throw Error("section finishing skill missing");
    journal.pending = { index, item, before };
    io.save(journal);
    await io.place(cell, item);
  }
  const after = checkSection(plan, journal, io);
  if (!after.finish && !after.verified.includes(journal.pending!.index))
    throw Error("section operation unconfirmed");
  if (current.finish && after.finish) throw Error("section finish unconfirmed");
  journal.verified = after.verified;
  if (!after.finish) delete journal.pending;
  io.save(journal);
  return after.verified.length === plan.cells.length ? "complete" : "progress";
}
