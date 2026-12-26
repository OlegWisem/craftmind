// Strict starter-cabin world evidence for the natural lab. The observer path is
// read-only: this module derives the expected geometry from the saved home and
// evaluates independent block observations plus the controlled respawn probe.

import { air, house, stairs, type Cell, type Point } from "../src/world.ts";
import type { Decision } from "../src/brain.ts";

export type ObservedBlock = {
  name: string;
  state?: Record<string, unknown>;
};

export type StrictRead = (p: Point) => ObservedBlock | undefined;
export type ScaffoldBaseline = Record<string, string>;

export type StrictDecision = Pick<
  Decision,
  "action" | "item" | "count" | "wood" | "width" | "length" | "roof" | "site" | "radius" | "reason" | "proposal" | "message"
>;

export type StrictHome = {
  dimension?: string;
  timber?: boolean;
  claimed?: boolean;
  respawn?: boolean;
  bed?: number[];
  site?: {
    base?: number[];
    marker?: number[];
    wood?: string;
    score?: number;
  };
  job?: {
    status?: string;
    progress?: string;
    base?: number[];
    plan?: Partial<StrictDecision> & Record<string, unknown>;
    scaffold?: unknown[];
  };
};

export type StrictSurvey = {
  chosen?: {
    base?: number[];
    marker?: number[];
    wood?: string;
    reachable?: unknown;
  };
};

export type RespawnProbe = {
  performed: boolean;
  ok: boolean;
  dimensionBefore?: string;
  dimensionAfter?: string;
  dimensionSame?: boolean;
  bed?: Point;
  worldSpawn?: Point;
  respawn?: Point;
  distanceToBed?: number;
  worldSpawnDistanceToBed?: number;
  blockers?: string[];
  detail?: string;
  observedSubject?: Record<string, unknown>;
};

export type StrictGeometry = {
  ok: boolean;
  blockers: string[];
  base?: Point;
  wood?: string;
  cells: Cell[];
  scaffoldCells: Cell[];
  door?: { lower: Point; upper: Point; name: string };
};

export type StrictEvidence = {
  ok: boolean;
  blockers: string[];
  survey: {
    ok: boolean;
    blockers: string[];
    chosen?: StrictSurvey["chosen"];
  };
  claim: {
    ok: boolean;
    blockers: string[];
    dimension?: string;
    homeDimension?: string;
  };
  permanent: {
    ok: boolean;
    cells: number;
    matching: number;
    missing: number;
    mismatched: number;
    unloaded: number;
    blockers: string[];
  };
  door: {
    ok: boolean;
    name?: string;
    facing?: string;
    lower?: ObservedBlock;
    upper?: ObservedBlock;
    blockers: string[];
  };
  bed: {
    ok: boolean;
    name?: string;
    facing?: string;
    parts?: string[];
    at?: Point;
    other?: Point;
    blockers: string[];
  };
  scaffold: {
    ok: boolean;
    cells: number;
    clear: number;
    restored: number;
    remaining: number;
    foreign: number;
    unloaded: number;
    baselineMissing: number;
    ledger: number;
    blockers: string[];
  };
  respawn: {
    ok: boolean;
    flag: boolean;
    ack: boolean;
    ackMessage?: string;
    bedVerified: boolean;
    probe?: RespawnProbe;
    blockers: string[];
  };
};

function point(value: unknown): Point | undefined {
  return Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => Number.isSafeInteger(n))
    ? (value as Point)
    : undefined;
}

function samePoint(a: unknown, b: unknown) {
  const pa = point(a);
  const pb = point(b);
  return !!pa && !!pb && pa.every((n, i) => n === pb[i]);
}

const horizontal: Record<string, [number, number]> = {
  north: [0, -1],
  south: [0, 1],
  west: [-1, 0],
  east: [1, 0],
};

/** Derive the exact starter-cabin, scaffold and door geometry from home state. */
export function starterGeometry(home: StrictHome): StrictGeometry {
  const blockers: string[] = [];
  const base = point(home.job?.base);
  if (!base) blockers.push("job-base-missing");
  const plan = home.job?.plan;
  if (!plan) blockers.push("home-plan-missing");
  const width = Number(plan?.width);
  const length = Number(plan?.length);
  if (!Number.isSafeInteger(width) || width < 1) blockers.push("home-plan-width");
  if (!Number.isSafeInteger(length) || length < 1) blockers.push("home-plan-length");
  const wood = (plan?.wood ?? home.site?.wood) as string | undefined;
  if (typeof wood !== "string" || !/^[a-z_]+$/.test(wood))
    blockers.push("home-plan-wood");
  if (blockers.length || !base || !plan || !wood)
    return { ok: false, blockers: [...new Set(blockers)], cells: [], scaffoldCells: [] };
  const decision = {
    ...plan,
    action: "build",
    item: "none",
    count: 1,
    wood,
    width,
    length,
    roof: typeof plan.roof === "string" ? plan.roof : "stepped",
    site: Number(plan.site ?? 0),
    radius: Number(plan.radius ?? 28),
    reason: typeof plan.reason === "string" ? plan.reason : "Starter cabin",
    proposal: typeof plan.proposal === "string" ? plan.proposal : "",
    message: typeof plan.message === "string" ? plan.message : "",
  } as Decision;
  const cells = house(base, decision, !!home.timber);
  const scaffoldCells = stairs(base, decision, !!home.timber);
  const doorLower: Point = [
    base[0] + Math.floor(width / 2),
    base[1] + 1,
    base[2],
  ];
  const doorUpper: Point = [doorLower[0], doorLower[1] + 1, doorLower[2]];
  return {
    ok: true,
    blockers: [],
    base,
    wood,
    cells,
    scaffoldCells,
    door: { lower: doorLower, upper: doorUpper, name: `${wood}_door` },
  };
}

const respawnAckPattern =
  /respawn point set|точка возрождения|точка появления|теперь это твой дом|(?:дом|кровать).{0,35}(?:установлен|сохранен|привязан)/i;

export function evaluateStrictEvidence(args: {
  home: StrictHome | undefined;
  survey: StrictSurvey | undefined;
  read: StrictRead;
  baseline: ScaffoldBaseline;
  dimension?: string;
  respawnAck?: string;
  probe?: RespawnProbe;
  respawnDimensionMargin?: number;
  respawnBedMargin?: number;
}): StrictEvidence {
  const home = args.home ?? {};
  const geometry = starterGeometry(home);
  const surveyBlockers: string[] = [];
  const chosen = args.survey?.chosen;
  if (!home.site?.base || !home.site?.marker || !home.site?.wood)
    surveyBlockers.push("home-site-missing");
  if (!chosen) surveyBlockers.push("survey-chosen-missing");
  else {
    if (chosen.reachable !== true) surveyBlockers.push("survey-route-unproven");
    if (!samePoint(chosen.base, home.site?.base))
      surveyBlockers.push("survey-site-mismatch");
    if (!samePoint(chosen.marker, home.site?.marker))
      surveyBlockers.push("survey-marker-mismatch");
    if (chosen.wood !== home.site?.wood) surveyBlockers.push("survey-wood-mismatch");
  }
  if (!home.job?.plan) surveyBlockers.push("home-plan-missing");

  const claimBlockers: string[] = [];
  if (home.claimed !== true) claimBlockers.push("home-unclaimed");
  if (!home.dimension) claimBlockers.push("home-dimension-missing");
  if (!args.dimension) claimBlockers.push("observer-dimension-missing");
  if (home.dimension && args.dimension && home.dimension !== args.dimension)
    claimBlockers.push("home-dimension-mismatch");

  const permanentBlockers: string[] = [...geometry.blockers];
  let matching = 0,
    missing = 0,
    mismatched = 0,
    unloaded = 0;
  for (const cell of geometry.cells) {
    const actual = args.read(cell.at);
    if (!actual) unloaded++;
    else if (air(actual.name)) missing++;
    else if (actual.name !== cell.name) mismatched++;
    else matching++;
  }
  if (!geometry.ok) {
    // geometry blockers already describe why there is no plan to inspect.
  } else if (missing) permanentBlockers.push(`permanent-missing:${missing}`);
  if (mismatched) permanentBlockers.push(`permanent-mismatched:${mismatched}`);
  if (unloaded) permanentBlockers.push(`permanent-unloaded:${unloaded}`);

  const doorBlockers: string[] = [];
  let lower: ObservedBlock | undefined;
  let upper: ObservedBlock | undefined;
  let doorFacing: string | undefined;
  if (!geometry.door) doorBlockers.push("door-geometry-missing");
  else {
    lower = args.read(geometry.door.lower);
    upper = args.read(geometry.door.upper);
    if (!lower || !upper) doorBlockers.push("door-unloaded");
    else if (
      lower.name !== geometry.door.name ||
      upper.name !== geometry.door.name
    )
      doorBlockers.push("door-mismatched");
    else {
      const lf = String(lower.state?.half ?? "");
      const uf = String(upper.state?.half ?? "");
      const lface = String(lower.state?.facing ?? "");
      const uface = String(upper.state?.facing ?? "");
      doorFacing = lface;
      if (
        lf !== "lower" ||
        uf !== "upper" ||
        !["north", "south"].includes(lface) ||
        lface !== uface
      )
        doorBlockers.push("door-state-mismatch");
    }
  }

  const bedBlockers: string[] = [];
  let bedAt = point(home.bed);
  let bedOther: Point | undefined;
  let bedName: string | undefined;
  let bedFacing: string | undefined;
  const bedParts: string[] = [];
  if (!bedAt) bedBlockers.push("bed-record-missing");
  else {
    const actual = args.read(bedAt);
    if (!actual) bedBlockers.push("bed-unloaded");
    else if (!actual.name.endsWith("_bed")) bedBlockers.push("bed-mismatched");
    else {
      bedName = actual.name;
      bedFacing = String(actual.state?.facing ?? "");
      const part = String(actual.state?.part ?? "");
      const vector = horizontal[bedFacing];
      if (!vector || !["head", "foot"].includes(part)) {
        bedBlockers.push("bed-state-mismatch");
      } else {
        const sign = part === "foot" ? 1 : -1;
        bedOther = [
          bedAt[0] + vector[0] * sign,
          bedAt[1],
          bedAt[2] + vector[1] * sign,
        ];
        const other = args.read(bedOther);
        if (!other) bedBlockers.push("bed-unloaded");
        else {
          const otherPart = String(other.state?.part ?? "");
          const otherFacing = String(other.state?.facing ?? "");
          bedParts.push(part, otherPart);
          if (
            other.name !== bedName ||
            otherFacing !== bedFacing ||
            otherPart !== (part === "head" ? "foot" : "head")
          )
            bedBlockers.push("bed-mismatched");
        }
      }
    }
  }

  const scaffoldBlockers: string[] = [...geometry.blockers];
  const scaffold = home.job?.scaffold;
  const ledger = Array.isArray(scaffold) ? scaffold.length : 0;
  if (ledger) scaffoldBlockers.push(`scaffold-ledger:${ledger}`);
  let clear = 0,
    restored = 0,
    remaining = 0,
    foreign = 0,
    scaffoldUnloaded = 0,
    baselineMissing = 0;
  for (const cell of geometry.scaffoldCells) {
    const key = cell.at.join(",");
    const baseline = args.baseline[key];
    if (!(key in args.baseline)) baselineMissing++;
    const actual = args.read(cell.at);
    if (!actual) scaffoldUnloaded++;
    else if (air(actual.name)) clear++;
    else if (
      baseline !== undefined &&
      actual.name === baseline &&
      actual.name !== cell.name
    )
      restored++;
    else {
      if (actual.name === cell.name) remaining++;
      else foreign++;
    }
  }
  if (baselineMissing)
    scaffoldBlockers.push(`scaffold-baseline-missing:${baselineMissing}`);
  if (scaffoldUnloaded)
    scaffoldBlockers.push(`scaffold-unloaded:${scaffoldUnloaded}`);
  if (remaining) scaffoldBlockers.push(`scaffold-remaining:${remaining}`);
  if (foreign) scaffoldBlockers.push(`scaffold-foreign:${foreign}`);

  const respawnBlockers: string[] = [];
  if (home.respawn !== true) respawnBlockers.push("respawn-flag-missing");
  const ackMessage = args.respawnAck?.trim();
  const ack = !!ackMessage && respawnAckPattern.test(ackMessage);
  if (!ackMessage) respawnBlockers.push("respawn-ack-missing");
  else if (!ack) respawnBlockers.push("respawn-ack-unrecognized");
  if (bedBlockers.length) respawnBlockers.push("respawn-bed-unverified");
  const probe = args.probe;
  if (!probe?.performed) respawnBlockers.push("respawn-probe-pending");
  else {
    if (!probe.ok && probe.blockers?.length)
      respawnBlockers.push(...probe.blockers);
    else if (!probe.ok) respawnBlockers.push("respawn-probe-failed");
    const spawnMargin = args.respawnDimensionMargin ?? 64;
    const bedMargin = args.respawnBedMargin ?? 4;
    const bedPos = probe.bed ?? bedAt;
    if (!probe.worldSpawn) respawnBlockers.push("respawn-world-spawn-missing");
    else if (!bedPos) respawnBlockers.push("respawn-bed-position-missing");
    else {
      const dx = probe.worldSpawn[0] - bedPos[0];
      const dz = probe.worldSpawn[2] - bedPos[2];
      if (Math.hypot(dx, dz) < spawnMargin)
        respawnBlockers.push("respawn-spawn-margin");
    }
    if (!probe.respawn) respawnBlockers.push("respawn-point-missing");
    else if (!bedPos) respawnBlockers.push("respawn-bed-position-missing");
    else {
      const dx = probe.respawn[0] - bedPos[0];
      const dy = probe.respawn[1] - bedPos[1];
      const dz = probe.respawn[2] - bedPos[2];
      if (Math.hypot(dx, dz, dy) > bedMargin)
        respawnBlockers.push("respawn-not-near-bed");
    }
    if (probe.dimensionSame !== true)
      respawnBlockers.push("respawn-dimension-changed");
  }

  const dedupe = (items: string[]) => [...new Set(items)];
  surveyBlockers.splice(0, surveyBlockers.length, ...dedupe(surveyBlockers));
  claimBlockers.splice(0, claimBlockers.length, ...dedupe(claimBlockers));
  permanentBlockers.splice(0, permanentBlockers.length, ...dedupe(permanentBlockers));
  doorBlockers.splice(0, doorBlockers.length, ...dedupe(doorBlockers));
  bedBlockers.splice(0, bedBlockers.length, ...dedupe(bedBlockers));
  scaffoldBlockers.splice(0, scaffoldBlockers.length, ...dedupe(scaffoldBlockers));
  respawnBlockers.splice(0, respawnBlockers.length, ...dedupe(respawnBlockers));
  const blockers = dedupe([
    ...geometry.blockers,
    ...surveyBlockers,
    ...claimBlockers,
    ...permanentBlockers,
    ...doorBlockers,
    ...bedBlockers,
    ...scaffoldBlockers,
    ...respawnBlockers,
  ]);
  return {
    ok: blockers.length === 0,
    blockers,
    survey: { ok: surveyBlockers.length === 0, blockers: surveyBlockers, chosen },
    claim: {
      ok: claimBlockers.length === 0,
      blockers: claimBlockers,
      dimension: args.dimension,
      homeDimension: home.dimension,
    },
    permanent: {
      ok: geometry.ok && permanentBlockers.length === 0,
      cells: geometry.cells.length,
      matching,
      missing,
      mismatched,
      unloaded,
      blockers: permanentBlockers,
    },
    door: {
      ok: !!geometry.door && doorBlockers.length === 0,
      name: geometry.door?.name,
      facing: doorFacing,
      lower,
      upper,
      blockers: doorBlockers,
    },
    bed: {
      ok: !!bedAt && bedBlockers.length === 0,
      name: bedName,
      facing: bedFacing,
      parts: bedParts,
      at: bedAt,
      other: bedOther,
      blockers: bedBlockers,
    },
    scaffold: {
      ok: geometry.ok && scaffoldBlockers.length === 0,
      cells: geometry.scaffoldCells.length,
      clear,
      restored,
      remaining,
      foreign,
      unloaded: scaffoldUnloaded,
      baselineMissing,
      ledger,
      blockers: scaffoldBlockers,
    },
    respawn: {
      ok: respawnBlockers.length === 0,
      flag: home.respawn === true,
      ack,
      ackMessage,
      bedVerified: bedBlockers.length === 0 && !!bedAt,
      probe,
      blockers: respawnBlockers,
    },
  };
}
