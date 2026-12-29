import { runtimePath } from "./runtime-state.ts";
import {
  session, materialReadiness, cargoItems, deliveredCargo, purpose, destination,
  horizontal, waypoints, observe, dusk, radius, type Resource,
} from "./scouting.ts";
import { depletedMarks, noteDepleted } from "./survey-store.ts";
import { collectOre, observeLatePickups, orePath } from "./ore-pickup.ts";
import { routeOre, RouteOre, oreForPick } from "./route-ore.ts";
import { miningOrder, observeOrder, orderFailure, shortIronOreDetour } from "./mining-order.ts";
import type { Job } from "./store.ts";
import { fieldMeals, pantryMeals, tripStock, observeTrip, type WorkResult } from "./work-plan.ts";
import {
  selectFood,
  choosePick,
  expendableStack,
  overflowDrops,
  shortfall,
  expeditionPick,
  storageCapacity,
} from "./expedition.ts";
import { chestTransferDeltas, countChestItems } from "./chest-transfer.ts";
import { composterShape } from "./recipes.ts";
import { works, classic, simple, palette, smithy, trestles } from "./smithy.ts";
import { estate, cottage, bill, chooseEntry, cottageStyle } from "./estate.ts";
import {
  renovationNeeds,
  rebuildPlan,
  buildOrder,
  bill as rebuildBill,
} from "./rebuild.ts";
import {
  analyzeSite,
  billItems,
  compileHouse,
  loadBlueprint,
  loadHouseProject,
  materialDeficits,
  saveHouseProject,
  totalItems,
  type HouseProject,
} from "./house.ts";
import { freeStock, supplyStep, type Supplies } from "./house-supplies.ts";
import {
  buildPlan,
  isSupportName,
  loadBuildJournal, recoverEmptyCells,
  matchesBuildState,
  saveBuildJournal,
  verifyHouse,
} from "./house-build.ts";
import { placeHouseCell, runHouseBuildSlice, runtimeHouseReader } from "./house-place.ts";
import { checkBuilder, dryStand, reachHouseBlock, sight, walkHouse } from "./house-approach.ts";
import { harvestHomeCrop } from "./house-farm.ts";
import { houseTripGoal, observeRoofTrip, roofDrop, safeMaterialTrip, startRoofTrip } from "./house-procurement.ts";
import { extendAccess, removeScaffold } from "./house-access.ts";
import { deckOpenings, removableSupport, scaffoldBook, temporaryCell } from "./house-scaffold.ts";
import { inspectKiln,readKiln,saveKiln,type Kiln } from "./house-furnace.ts";
import { productionPlan,productionStock,sameRecipe,type Operation,type Batch } from "./house-production.ts";
import { describeOptions, designOptionsSlowly, supplyFrom } from "./house-brief.ts";
import { groundWork, grown } from "./house-ground.ts";
import { dryRun } from "./house-schedule.ts";
import { badPlots, buildPlannedHouse, choosePlotSlowly, designLayout, plannedHouse, plannedNeeds, savePlannedHouse } from "./house-plot.ts";
import { png, renderHouse, sheet } from "./house-preview.ts";
import { houseRecipes, nextBatch, productionBill } from "./house-production.ts";
import type { Box } from "./world.ts";
import { constructionQueue, constructionSite, houseRemainder, houseRetries, inConstruction, insideClaim, requiresClaim } from "./house-site.ts";
import { clearSite, nearHouse } from "./house-clearance.ts";
import { migrateBuildJournal, previousSurvivalLayout, survivalLayout } from "./house-survival.ts";
import { basinInReach, fetchWater } from "./irrigation.ts";
import { CROP_BLOCKS, CROP_LIST, cropFor, tendCrop, tendWheat, pickup } from "./survival.ts";
import { homeArea, stationSites, type HomesteadBot } from "./homestead.ts";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import {
  inventory,
  Skills,
  withMoveLease,
  withControlLease,
  runControlAction,
  runWithControlLease,
} from "./skills.ts";
import { ControlStaleError, type ControlLease } from "./supervisor.ts";
import type { Recovery } from "./brain.ts";
import { failureCategory, failureDetail } from "./recovery.ts";
import { air, house, inside, pos, xyz, type Point } from "./world.ts";

import {
  gear,
  gearReadyAtHome,
  upgrades,
  remaining,
  affordableDiamond,
  supplyPlan,
  recipeSupply,
  decide,
  canRestockFromChests,
  needsDiamondRestock,
  type Target,
} from "./progression.ts";
export function cabinCellKeys(
  state: {
    site?: { base?: Point };
    job?: { plan?: Parameters<typeof house>[1] };
    timber?: boolean;
  },
  key = (p: Point) => p.join(","),
) {
  const keys = new Set<string>();
  if (!state?.site?.base || !state?.job?.plan) return keys;
  for (const cell of house(state.site.base, state.job.plan, !!state.timber))
    keys.add(key(cell.at));
  return keys;
}

export { gear } from "./progression.ts";
import {
  denied,
  land,
  permitted,
  clearArea,
  cavePath,
  rock,
  directions,
} from "./land.ts";
import { alignTo, face, walkGoal, walkLegs } from "./walk.ts";
import { entityTexts } from "./graves.ts";
import { isNight, durable, hostile } from "./survival-policy.ts";
import { safeBed } from "./defense.ts";
import { eatOnce } from "./meal.ts";
import { optionalFoodTripDue } from "./food-policy.ts";
import { appendFileSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { food } from "./skills.ts";
import { getMemory } from "./memory.ts";
import {
  minePlan,
  mineFloorReader,
  mineFaceHazard,
  freshMinePath,
  miningLevel,
  savedFreshStartValid,
  mineRoute,
  mineCells,
  torchNeeded,
  torchPlacements,
  torchClearance,
  torchLightThreshold,
  type MinePlan,
} from "./mining.ts";
export { mineRoute } from "./mining.ts";

// Cool down a whole gallery, not a single stand that can move by one block.
// Entries live in the session's survey map and expire across campaign slices.
export function selectGallery(
  base: Vec3,
  skipped: Map<string, number>,
  safe: (p: Vec3) => boolean,
  now = Date.now(),
) {
  const centers = [
    base.offset(-15, -48, 5),
    base.offset(9, -48, 5),
    base.offset(-35, -48, 5),
    base.offset(-23, -44, 0),
  ];
  for (const center of centers) {
    const key = "hub:" + center.toString();
    if ((skipped.get(key) ?? 0) > now) continue;
    let best: Vec3 | undefined;
    let distance = Infinity;
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -7; dx <= 7; dx++)
        for (let dz = -7; dz <= 7; dz++) {
          const d = dx * dx + dy * dy + dz * dz;
          if (d >= distance) continue;
          const p = center.offset(dx, dy, dz);
          if (!safe(p)) continue;
          best = p;
          distance = d;
        }
    if (best) return { p: best, key };
  }
}

export function pauseTask(
  waitMs: number,
  indoors: boolean,
  reserved: boolean,
  slots: number,
  stock: Record<string, number>,
) {
  if (waitMs < 15000) return;
  if (!indoors) return "entry";
  if (
    !reserved && slots >= 2 &&
    (stock.torch ?? 0) < 16 && (stock.stick ?? 0) > 4 &&
    (stock.coal ?? 0) + (stock.charcoal ?? 0) > 2
  ) return "reserve";
}

const oreDrop: Record<string, string> = {
  iron: "raw_iron",
  gold: "raw_gold",
  copper: "raw_copper",
  diamond: "diamond",
  coal: "coal",
  lapis: "lapis_lazuli",
  emerald: "emerald",
  redstone: "redstone",
};

export async function workshop(
  home: HomesteadBot,
  args: string[],
  floor = 0,
  options?: { job?: Job; save?: () => void; report?: (result: WorkResult) => void },
) {
  home.activity = args[0] ?? "status";
  const state = home.load(),
    b = home.bot;
  const memory = getMemory();
  const houseProjectFile = runtimePath("house-project.json");
  const journey = session(home.life, Number(memory.getKV("scout-round") ?? 0));
  for (const [key, { until }] of Object.entries(depletedMarks()))
    journey.delays.set(key, Math.max(until, journey.delays.get(key) ?? 0));
  for (const [key, expiry] of journey.delays)
    if (expiry <= Date.now()) journey.delays.delete(key);
  const houseSkipped = journey.delays;
  const houseProject = existsSync(houseProjectFile)
    ? JSON.parse(readFileSync(houseProjectFile, "utf8"))
    : undefined;
  const replacesCabin = houseProject?.replaceOldCabin === true;
  const rebuilding = replacesCabin && inConstruction(houseProject);
  // An explicitly configured construction project controls construction priorities.
  // Do not grind iron or diamonds for armour upgrades while the project is
  // still under construction; iron/wood are gathered only for house demand.
  const constructionOnly = rebuilding;
  if(rebuilding && houseProject.plot.marker.join()===state.site.marker.join()){
    state.farmExclusion=compileHouse(houseProject,loadBlueprint(houseProject.blueprint)).bounds;
  }
  const sectionProject = replacesCabin && !!houseProject.sections &&
    !!houseProject.blueprint && ["survey-and-stocktake", "acquisition-and-preparation"].includes(houseProject.phase);
  const selectedHouseWood = houseProject?.palette?.wood
    ? (houseProject.palette.wood.selected ?? houseProject.palette.wood.preferred)
    : undefined;
  const beamLog = sectionProject ? selectedHouseWood + "_log" : undefined;
  let reserved = sectionProject
    ? (houseProject.execution?.supplies as Supplies | undefined)?.reserved
    : undefined;
  const order = args[0] === "auto"
    ? miningOrder(options?.job ? [options.job] : state.tasks)
    : undefined;
  const shortRawOrder = order?.item === "raw_iron" && order.amount <= 3;
  const saveOrder = () => options?.job ? options.save?.() : home.save(state);
  const report = (status: WorkResult["status"], detail: string) =>
    options?.report?.({ status, detail });
  if (!state.claimed || !state.respawn || state.job.status !== "done")
    throw Error("finished home required");
  home.halted = false;
  const s = home.skills(state),
    base = pos(state.site.base),
    door = base.offset(2, 1, 0);
  // Only crops may use the additional confirmed claim. The wider house
  // envelope does not confer any rights on the farm or the quarry.
  const farmSkills:typeof s=Object.create(s);
  if(rebuilding && state.farmExclusion && houseProject.plot.marker.join()===state.site.marker.join()){
    const [x0,z0,x1,z1]=houseProject.plot.knownHorizontalBounds;
    farmSkills.z={...s.z,build:[x0,s.z.build[1],z0,x1,s.z.build[4],z1]};
  }
  // Restrict digging to the route and exposed ore within the local mining zone.
  const zones = land();
  const protectedAt = (p: Vec3) =>
    zones.protected.some((box) => inside(box, p));
  const wildNatural = (p: Vec3) =>
    !protectedAt(p) && !inside(s.z.build, p) && inside(s.z.travel, p) && (!home.allowedZone || ["forest","quarry"].some(use=>permitted(zones,p,use as "forest"|"quarry")));
  if (args[0] === "auto" && !home.allowedZone) {
    Object.assign(s.z.travel, [
      base.x - radius,
      floor + 1,
      base.z - radius,
      base.x + radius,
      base.y + 128,
      base.z + radius,
    ]);
    const moves = b.pathfinder.movements;
    const neighbors = moves.getNeighbors.bind(moves);
    moves.getNeighbors = (node) =>
      neighbors(node).filter((n) => {
        const p = new Vec3(n.x, n.y, n.z);
        return horizontal(p, base) < radius;
      });
  }
  const dryPath = (path: readonly pf.Move[]) =>
    path.every((n) => {
      const v = new Vec3(n.x, n.y, n.z).floored();
      return (
        !n.toBreak.length &&
        !n.toPlace.length &&
        horizontal(v, base) < 998 &&
        [-1, 0, 1].every((d) => {
          const q = v.offset(0, d, 0),
            name = home.read(q);
          return (
            name &&
            !/^(lava|water|fire|magma_block|powder_snow|campfire|cactus|sweet_berry_bush)$/.test(
              name,
            )
          );
        })
      );
    });
  const naturalShore = (p: Vec3) => {
    for (let x = -2; x <= 2; x++)
      for (let z = -2; z <= 2; z++)
        for (let y = -1; y <= 2; y++) {
          const v = p.offset(x, y, z),
            n = home.read(v);
          if (
            !n ||
            !wildNatural(v) ||
            !(
              air(n) ||
              /^(grass_block|short_grass|tall_grass|water|clay|sand|dirt|gravel|stone|seagrass|sugar_cane|melon|sweet_berry_bush|vine|(?:oak|birch|spruce|dark_oak|jungle|acacia)_(?:log|leaves)|fern|podzol|moss_block)$/.test(
                n,
              )
            )
          )
            return false;
        }
    return true;
  };
  const benchSite = base.offset(1, 1, 2);
  const hasBench = () => home.read(benchSite) === "crafting_table" ||
    !!(rebuilding && s.workbench && home.read(s.workbench)==="crafting_table");
  s.z.mine[1] = Math.max(home.allowedZone?.mine[1] ?? floor + 1, floor+1);
  s.z.travel[1] = Math.max(home.allowedZone?.travel[1] ?? floor + 1, floor+1);
  const chests = [base.offset(1, 1, 5), base.offset(3, 1, 5)];
  // Every additional chest is recorded only after a confirmed placement.
  function refreshChests() {
    // Keep only chests that actually stand in the world: the original two
    // default positions may have been removed (e.g. old cabin demolition) and
    // a stale list blocks storage scanning forever.
    const found: Vec3[] = [];
    const add = (p: Vec3) => {
      if (home.read(p) !== "chest" || !permitted(zones, p, "home")) return;
      if (!found.some((v) => v.equals(p))) found.push(p);
    };
    for (const lower of [base.offset(1, 1, 5), base.offset(3, 1, 5)]) {
      add(lower);
      add(lower.offset(0, 1, 0));
    }
    for (const point of state.storage ?? []) {
      const p = pos(point);
      if (inside(s.z.build, p)) add(p);
    }
    chests.length = 0;
    chests.push(...found);
  }
  const chestAccess = async (p: Vec3) => {
    if (!rebuilding && p.x >= base.x && p.x <= base.x + 4 && p.z >= base.z && p.z <= base.z + 6) {
      await enter();
      // Stand on a free room cell next to the chest; a single fixed waypoint
      // breaks when a chest or block occupies it.
      const spots = [
        base.offset(2, 1, 4), base.offset(1, 1, 4), base.offset(3, 1, 4),
        base.offset(2, 1, 5), base.offset(2, 1, 3),
      ];
      const stand = spots.find((q) => !q.equals(p) && air(home.read(q)) &&
        air(home.read(q.offset(0, 1, 0)))) ?? base.offset(2, 1, 4);
      await walk(stand);
    } else {
      if (insideRoom()) await leaveRoom();
      else if (b.entity.position.distanceTo(base) > 16)
        await home.returnHome(state);
      // GoalLookAtBlock can time out around a half-built shell. Walk to a
      // clear adjacent stand instead and open the chest from there.
      const stands: Vec3[] = [];
      for (const [dx, dz] of [
        [1, 0], [-1, 0], [0, 1], [0, -1],
        [1, 1], [1, -1], [-1, 1], [-1, -1],
      ])
        for (const dy of [0, -1, 1]) {
          const feet = p.offset(dx, dy, dz);
          const at = home.read(feet),
            head = home.read(feet.offset(0, 1, 0)),
            ground = b.blockAt(feet.offset(0, -1, 0));
          if (!at || !head || !air(at) || !air(head)) continue;
          if (!ground || ground.boundingBox !== "block") continue;
          if (["water", "lava", "fire", "magma_block"].includes(ground.name))
            continue;
          if (feet.distanceTo(pos(state.site.marker)) > 24) continue;
          stands.push(feet);
        }
      const tryStands = async () => {
        stands.sort(
          (a, c) =>
            a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
        );
        for (const feet of stands) {
          const goal = new pf.goals.GoalNear(
            feet.x + 0.5, feet.y, feet.z + 0.5, 0.35,
          );
          try {
            if (!(await s.reachable(goal, true, 1800))) continue;
            await walkWithSupervisor(goal, () => s.check(), { timeoutMs: 12000 });
            return;
          } catch (error) {
            if (/stopped|outside zone/.test(String(error))) throw error;
          }
        }
        throw Error("chest stand unreachable " + xyz(p));
      };
      await tryStands();
    }
  };
  function serviceSpots(underFloor=false) {
    refreshChests();
    const plots = home.field(state, s);
    const ledger=runtimePath("house-scaffolds.json");
    const temporary=new Set<string>(rebuilding && existsSync(ledger)?
      JSON.parse(readFileSync(ledger,"utf8")).blocks.map((entry:{at:Point})=>entry.at.join()):[]);
    const future = inConstruction(houseProject) ? currentHouse().layout.bounds : undefined;
    const available: Vec3[] = [];
    const marker = pos(state.site.marker);
    for (let x = -8; x <= 8; x++)
      for (let z = -8; z <= 8; z++)
        for (let y = -2; y <= 2; y++) {
          const p = marker.offset(x, y, z);
          const inFoot = !!future && p.x >= future[0] && p.x <= future[3] &&
            p.z >= future[2] && p.z <= future[5];
          // Workshop cells normally stay outside the future footprint; a
          // timber stripping spot may use the old ground floor beneath it
          // when the exterior border is full of chests and scaffolding.
          if (inFoot && (!underFloor || p.y >= future![1])) continue;
          if (rebuilding && !insideClaim(houseProject, p)) continue;
          if(temporary.has(xyz(p.offset(0,-1,0)).join()))continue;
          if (!inside(s.z.build, p) || !permitted(zones, p, "home") ||
              !permitted(zones, p.offset(0, -1, 0), "home") ||
              !permitted(zones, p.offset(0, 1, 0), "home") ||
              !air(home.read(p)) || !air(home.read(p.offset(0, 1, 0))) ||
              !/^(grass_block|dirt|stone|sand|cobblestone)$/.test(home.read(p.offset(0, -1, 0)) ?? "") ||
              (p.x >= base.x - 1 && p.x <= base.x + 5 && p.z >= base.z - 2 && p.z <= base.z + 7) ||
              plots.some((v) => v.x === p.x && v.z === p.z &&
                (home.read(v) === "wheat" || home.read(v.offset(0, -1, 0)) === "farmland")) ||
              chests.some((v) => horizontal(v, p) < 2) ||
              [marker, ...(state.bed ? [pos(state.bed)] : [])].some((v) => horizontal(v, p) < 2)) continue;
          available.push(p);
        }
    available.sort((a, c) => a.distanceTo(base) - c.distanceTo(base));
    return available;
  }
  async function expandStorage(){
    if (home.read(benchSite) !== "crafting_table") {
      if (!s.count("crafting_table")) {
        if (!(await ensurePlanks(4))) return;
        await s.craft("crafting_table");
      }
      if (s.count("crafting_table")) {
        try {
          if (!air(home.read(benchSite.offset(0, -1, 0)))) {
            await s.place(benchSite, "crafting_table");
            console.log("BASE_BENCH", xyz(benchSite));
            refreshStations();
          }
        } catch (error) {
          console.log("BASE_BENCH_SKIP", String(error).slice(0, 100));
        }
      }
    }
    const available: Vec3[] = [];
    for (let dx = 1; dx <= 3; dx++)
      for (let dz = 1; dz <= 5; dz++) {
        const p = base.offset(dx, 1, dz);
        if (
          // Keep the doorway and the central aisle from the door clear.
          !(dx === 2 && dz <= 3) &&
          air(home.read(p)) && air(home.read(p.offset(0, 1, 0))) &&
          b.blockAt(p.offset(0, -1, 0))?.boundingBox === "block" &&
          !p.equals(benchSite) &&
          !available.some((v) => v.equals(p)) &&
          inside(s.z.build, p) && permitted(zones, p, "home") &&
          !(state.bed && horizontal(pos(state.bed), p) < 2) &&
          !home.field(state, s).some((v) => v.x === p.x && v.z === p.z && (home.read(v) === "wheat" || home.read(v.offset(0, -1, 0)) === "farmland"))
        ) available.push(p);
      }
    for (const p of serviceSpots()) {
      if (!available.some((v) => v.equals(p))) available.push(p);
    }
    console.log("STORAGE_CANDIDATES", available.length);
    for (const p of available.slice(0, 12)) {
      if (!s.count("chest")) {
        if (home.read(benchSite) !== "crafting_table") return;
        if (!(await ensurePlanks(8))) {
          const available = spendable();
          const stock = logSpecies(available) ?? plankSpecies(available);
          if (!stock) return;
          const name = (available[stock + "_log"] ?? 0) > 0 ? stock + "_log" : stock + "_planks";
          await withdraw(name, name.endsWith("_log") ? 2 : 8, undefined, true);
          if (!(await ensurePlanks(8))) return;
        }
        await craft("chest");
      }
      try {
        const interior = p.x >= base.x && p.x <= base.x + 4 &&
          p.z >= base.z && p.z <= base.z + 6;
        if (interior) await enter();
        else if (insideRoom()) await leaveRoom();
        await s.place(p, "chest");
        if (home.read(p) !== "chest") throw Error("storage placement unconfirmed");
        (state.storage ??= []).push(xyz(p));
        home.save(state);
        refreshChests();
        console.log("STORAGE_EXTRA_CHEST", xyz(p));
        return p;
      } catch (error) {
        s.check();
        console.log("STORAGE_SKIP", String(error).slice(0, 120));
      }
    }
  }

  const furnaces = [base.offset(1, 1, 3), base.offset(3, 1, 3)];
  if(rebuilding && state.kilnAt)furnaces[0]=pos(state.kilnAt);
  const homeFurnace = () =>
    furnaces.find((p) => home.read(p) === "furnace") ??
    furnaces.find((p) => air(home.read(p))) ??
    furnaces[0];
  const wood = state.site.wood;
  let safeWork = 0;
  let manualGuardOff = false;
  async function safeTask<T>(fn: () => Promise<T>): Promise<T> {
    safeWork++;
    try {
      return await fn();
    } finally {
      safeWork--;
    }
  }
  const woodSpecies = ["jungle", "oak", "spruce", "birch", "acacia", "dark_oak"];
  const countSuffix = (suffix: "log" | "planks", src = inventory(b)) =>
    woodSpecies.reduce((sum, w) => sum + (src[w + "_" + suffix] ?? 0), 0);
  const anyLogs = (src = inventory(b)) => countSuffix("log", src);
  const anyPlanks = (src = inventory(b)) => countSuffix("planks", src);
  const logSpecies = (src = inventory(b)) =>
    woodSpecies.find((w) => (src[w + "_log"] ?? 0) > 0);
  const plankSpecies = (src = inventory(b)) =>
    woodSpecies.find((w) => (src[w + "_planks"] ?? 0) > 0);
  const walkWithSupervisor = async (
    goal: pf.goals.Goal,
    check: () => void,
    options: Parameters<typeof walkGoal>[3] = {},
    label = "move",
  ): Promise<void> => {
    await withMoveLease(
      b,
      home.supervisor ?? s.supervisor,
      async (lease) => {
        const guarded = () => {
          check();
          lease?.check();
        };
        guarded();
        await walkGoal(b, goal, guarded, { ...options, lease });
        guarded();
      },
      { label },
    );
  };
  const supervisorOf = () => home.supervisor ?? s.supervisor;
  const withLease = <T>(
    category: string,
    label: string,
    run: (lease: ControlLease | undefined) => Promise<T>,
  ): Promise<T> =>
    withControlLease(b, supervisorOf(), run, { category, label });
  const openContainerLeased = (block: any) =>
    runControlAction(b, () => b.openContainer(block), {
      cleanup: "window",
      onLate: (w: any) => {
        try {
          w?.close?.();
        } catch {}
      },
    });
  const openFurnaceLeased = (block: any) =>
    runControlAction(b, () => b.openFurnace(block), {
      cleanup: "window",
      onLate: (w: any) => {
        try {
          w?.close?.();
        } catch {}
      },
    });
  const collectOreLeased = (
    sk: Skills,
    at: Vec3,
    item: string,
    before: number,
    ok: (p: Vec3) => boolean,
  ) =>
    withLease("dig", "quarry", (lease) =>
      runWithControlLease(
        b,
        lease,
        () => collectOre(sk, at, item, before, ok),
        { cleanup: "dig" },
      ),
    );
  async function robustWalk(goal: pf.goals.Goal): Promise<void> {
    s.check();
    await withMoveLease(
      b,
      home.supervisor ?? s.supervisor,
      async (lease) => {
        const check = () => {
          s.check();
          lease?.check();
        };
        check();
        await walkLegs(b, goal, check);
        await walkGoal(b, goal, check, {
          timeoutMs: 40000,
          lease,
          log: (...args) => console.log("WALK", ...args),
        });
        check();
      },
      { label: "walk" },
    );
  }
  s.go = robustWalk;
  const walk = async (p: Vec3, r = 0) =>
    s.go(new pf.goals.GoalNear(p.x + 0.5, p.y, p.z + 0.5, r));
  const insideRoom = () => {
    if(rebuilding)return false;
    const p = b.entity.position.floored().minus(base);
    return p.x >= 1 && p.x <= 3 && p.z >= 1 && p.z <= 5 && p.y === 1;
  };
  // The fixed middle of the tiny room can be occupied by the bed or another
  // station. Pick the nearest free standable interior cell instead.
  const walkInside = async (preferred = base.offset(2, 1, 3)) => {
    let best: Vec3 | undefined, bestDistance = Infinity;
    for (let x = 1; x <= 3; x++)
      for (let z = 1; z <= 5; z++) {
        const p = base.offset(x, 1, z);
        if (!air(home.read(p)) || !air(home.read(p.offset(0, 1, 0)))) continue;
        const floor = home.read(p.offset(0, -1, 0));
        if (!floor || floor === "water" || floor === "lava") continue;
        const distance = p.distanceTo(preferred);
        if (distance < bestDistance) {
          best = p;
          bestDistance = distance;
        }
      }
    if (best) await walk(best);
  };

  async function readContainerCounts(p: Vec3, reach = 4) {
    return withLease("window", "container-read", (lease) =>
      readContainerCountsOnLease(p, reach, lease),
    );
  }
  async function readContainerCountsOnLease(
    p: Vec3,
    reach = 4,
    lease?: ControlLease,
  ) {
    const name = home.read(p);
    if (
      !name ||
      !/(chest|barrel|shulker_box|hopper|dispenser|dropper)$/.test(name)
    )
      return undefined;
    const block = b.blockAt(p);
    if (!block) return undefined;
    if (b.currentWindow) b.closeWindow(b.currentWindow);
    if (b.entity.position.distanceTo(p) > reach) {
      try {
        await walk(p, 2);
      } catch {
        return undefined;
      }
    }
    if (b.currentWindow || s.threat() || home.halted) return undefined;
    let counts: Record<string, number> | undefined;
    lease?.check();
    const w = await openContainerLeased(block);
    try {
      await delay(160);
      lease?.check();
      counts = {};
      for (let i = 0; i < w.inventoryStart; i++) {
        const item = w.slots[i];
        if (!item) continue;
        counts[item.name] = (counts[item.name] ?? 0) + item.count;
      }
    } finally {
      try {
        b.closeWindow(w);
      } catch {}
      await delay(140);
    }
    return counts;
  }

  async function runHouseSurvey() {
    const project = loadHouseProject(houseProjectFile);
    const blueprint = loadBlueprint(
      project.blueprint,
    );
    const layout = inConstruction(project) ? survivalLayout(compileHouse(project,blueprint)) : compileHouse(project, blueprint);
    if (
      b.entity.position.distanceTo(pos(state.site.marker)) > 16 ||
      b.entity.position.y < base.y - 1
    )
      await home.returnHome(state);
    const oldCells = house(state.site.base, state.job.plan!, !!state.timber);
    const oldBlocks = new Map<string, string>();
    for (const cell of oldCells) {
      const p = pos(cell.at);
      if (home.read(p) === cell.name) oldBlocks.set(p.toString(), cell.name);
    }
    const site = analyzeSite(layout, home.read, zones, oldBlocks,
      (p) => b.blockAt(p)?.getProperties());

    // Read all reachable storage near the plot. Counts are merged with the
    // carried inventory for the stocktake, while the raw chest contents are
    // retained for item reconciliation after relocation.
    const containers: { at: number[]; items: Record<string, number> }[] = [];
    const seen = new Set<string>();
    refreshChests();
    const containerSpots = chests.slice();
    for (const p of containerSpots) {
      const key = p.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      if (b.entity.position.distanceTo(p) > 5.5) {
        // Walk through the cabin door when needed; survey is best-effort and
        // one unreachable chest must not discard the rest of the stocktake.
        try {
          if (!s.threat()) await chestAccess(p);
        } catch {}
      }
      try {
        const items = await readContainerCounts(p, 4.5);
        if (items)
          containers.push({ at: [p.x, p.y, p.z], items });
      } catch (error) {
        console.log("HOUSE_CHEST_SKIP", String(error).slice(0, 120));
      }
    }
    const stock: Record<string, number> = { ...inventory(b) };
    for (const c of containers)
      for (const [name, count] of Object.entries(c.items))
        stock[name] = (stock[name] ?? 0) + count;
    const remainder = inConstruction(project) ? houseRemainder(buildPlan(layout),runtimeHouseReader(b,layout,zones)) : undefined;
    const needs = remainder?.items ?? billItems(layout.cells);
    const deficits = materialDeficits(needs, stock);

    // Scan only the loaded area around the plot for candidate raw sources.
    const origin = new Vec3(...layout.origin);
    const matchBlocks = (names: string[]) =>
      names
        .map((n) => b.registry.blocksByName[n]?.id)
        .filter((id): id is number => id != null);
    const find = (names: string[], maxDistance = 64, count = 2000) => {
      const ids = matchBlocks(names);
      if (!ids.length) return [] as Vec3[];
      return b.findBlocks({
        point: origin,
        matching: ids,
        maxDistance,
        count,
      });
    };
    const darkWoodNames = [layout.palette.wood + "_log"];
    const darkLogs = find(darkWoodNames, 64, 400);
    const soilNames =
      /^(grass_block|dirt|podzol|rooted_dirt|coarse_dirt|mycelium|mud|moss_block)$/;
    const naturalDarkRoots = darkLogs.filter((p) =>
      soilNames.test(home.read(p.offset(0, -1, 0)) ?? ""),
    );
    const darkSaplings = find(
      [layout.palette.wood + "_sapling"],
      64,
      400,
    );
    // Smooth basalt (amethyst geodes) is not an approved roof material even
    // though its colour is dark; only the palette agreed in the plan counts.
    const roofNames = [
      "cobbled_deepslate",
      "deepslate",
      "deepslate_bricks",
      "polished_deepslate",
      "blackstone",
      "polished_blackstone_bricks",
      "polished_blackstone",
    ];
    const roofFound = find(roofNames, 64, 1000);
    const clayFound = find(["clay"], 64, 500);
    const sandFound = find(["sand"], 64, 500);
    const gravelFound = find(["gravel"], 64, 500);
    const inQuarry = (p: Vec3) =>
      zones.quarry.some((box) => inside(box, p));
    const exposedSurface = (p: Vec3) => {
      const above = home.read(p.offset(0, 1, 0)) ?? "";
      return (
        (air(above) || above === "short_grass" || above === "snow") &&
        !directions.some((d) => home.read(p.plus(d)) === "lava")
      );
    };
    const otherFound = {
      clay: clayFound.length,
      sand: sandFound.length,
      gravel: gravelFound.length,
      quarry: {
        sand: sandFound.filter(inQuarry).length,
        sandAccessible: sandFound.filter(
          (p) => inQuarry(p) && exposedSurface(p),
        ).length,
        clay: clayFound.filter(inQuarry).length,
        clayAccessible: clayFound.filter(
          (p) => inQuarry(p) && exposedSurface(p),
        ).length,
        gravel: gravelFound.filter(inQuarry).length,
      },
    };
    const forestLogs = find(
      ["oak_log", "jungle_log", "birch_log", "spruce_log", "dark_oak_log", "acacia_log"],
      64,
      1000,
    ).filter((p) => permitted(zones, p, "forest"));
    const roofStock = roofNames.reduce(
      (sum, name) => sum + (stock[name] ?? 0),
      0,
    );
    const procurementHave: Record<string, number> = {
      dark_wood_logs: (stock[layout.palette.wood + "_log"] ?? 0) +
        (stock[layout.palette.wood === "spruce" ? "dark_oak_log" : "spruce_log"] ?? 0),
      other_wood_logs: Object.entries(stock)
        .filter(
          ([name]) =>
            name.endsWith("_log") &&
            name !== layout.palette.wood + "_log" &&
            name !== "spruce_log" &&
            name !== "dark_oak_log",
        )
        .reduce((sum, [, n]) => sum + n, 0),
      diorite: stock.diorite ?? 0,
      roof_stone: roofStock,
      cobblestone_for_bricks: stock.cobblestone ?? 0,
      andesite: stock.andesite ?? 0,
      granite: stock.granite ?? 0,
      clay_blocks:
        (stock.clay ?? 0) + Math.floor((stock.clay_ball ?? 0) / 4),
      sand: stock.sand ?? 0,
      dirt_for_mud: stock.dirt ?? 0,
      wheat_for_mud: stock.wheat ?? 0,
      iron_ingots_for_lighting_and_stonecutter:
        (stock.iron_ingot ?? 0) + (stock.raw_iron ?? 0),
      iron_ingots_for_two_anvils: stock.iron_ingot ?? 0,
      temporary_dirt: stock.dirt ?? 0,
      ladders: stock.ladder ?? 0,
      torches: stock.torch ?? 0,
    };
    const procurementTargets = (project.procurementTargets ?? {}) as Record<
      string,
      number
    >;
    const procurementDeficits: Record<string, number> = {};
    for (const [key, target] of Object.entries(procurementTargets)) {
      const missing = target - (procurementHave[key] ?? 0);
      if (missing > 0) procurementDeficits[key] = missing;
    }
    const blockers: string[] = [];
    if (!site.loaded) blockers.push("chunks_not_loaded");
    if (site.protectedConflict) blockers.push("protected_conflict");
    if (site.conflict) blockers.push("planned_cell_conflicts:" + site.conflict);
    if (containers.length !== containerSpots.length) blockers.push("storage_incomplete");
    if (layout.rotation !== 0 || !site.roadZ.length) blockers.push("road_orientation_unconfirmed");
    if (layout.bounds[4] > s.z.build[4]) blockers.push("above_build_limit");
    const [bx0,bz0,bx1,bz1] = project.plot.buildBounds ?? project.plot.knownHorizontalBounds;
    if (layout.cells.some(({at:[x,,z]}) => x < bx0 || x > bx1 || z < bz0 || z > bz1))
      blockers.push("outside_reviewed_build_area");
    if (layout.cells.some(c => requiresClaim(c.name) && !insideClaim(project, pos(c.at))) ||
        containerSpots.some(p => !insideClaim(project, p)) ||
        (state.bed && !insideClaim(project, pos(state.bed))))
      blockers.push("bed_or_chest_outside_claim");
    if (Object.keys(site.hazards).length) blockers.push("liquids_in_volume");
    if (site.approachBlocked)
      blockers.push("porch_approach_obstructed:" + site.approachBlocked);
    if (!project.palette.wood.selected && !naturalDarkRoots.length && !darkSaplings.length)
      blockers.push("dark_wood_source_unconfirmed");
    if (!roofFound.length && roofStock < 240)
      blockers.push("roof_stone_source_unconfirmed");
    if (!otherFound.quarry.clayAccessible)
      blockers.push("clay_not_found_in_reviewed_quarry");
    if (!forestLogs.length)
      blockers.push("reviewed_forest_has_no_standing_logs");
    if (!project.plot.confirmedOrigin) blockers.push("confirm_claim_height_and_final_origin");
    if (Object.keys(deficits).length) blockers.push("materials_not_ready");

    const survey = {
      at: new Date().toISOString(),
      origin: layout.origin,
      rotation: layout.rotation,
      size: layout.size,
      bounds: layout.bounds,
      palette: layout.palette,
      loaded: site.loaded,
      unknown: site.unknown,
      plan: {
        cells: layout.cells.length,
        matching: site.matching,
        empty: site.empty,
        conflict: site.conflict,
        oldCabin: site.oldCabin,
        byPhase: site.byPhase,
        obstacles: site.obstacles,
        hazards: site.hazards,
      },
      terrain: site.terrain,
      protectedConflict: site.protectedConflict,
      outsideClaimHorizontal: site.outsideClaimHorizontal,
      roadZ: site.roadZ,
      approachBlocked: site.approachBlocked,
      resources: {
        radius: 64,
        darkWood: {
          logs: darkLogs.length,
          naturalRoots: naturalDarkRoots.length,
          saplings: darkSaplings.length,
          byName: darkLogs.reduce(
            (acc, p) => {
              const name = home.read(p) ?? "unknown";
              acc[name] = (acc[name] ?? 0) + 1;
              return acc;
            },
            {} as Record<string, number>,
          ),
        },
        roofStone: {
          found: roofFound.length,
          names: roofNames,
          byName: roofFound.reduce(
            (acc, p) => {
              const name = home.read(p) ?? "unknown";
              acc[name] = (acc[name] ?? 0) + 1;
              return acc;
            },
            {} as Record<string, number>,
          ),
        },
        other: otherFound,
        forest: {
          logsInReviewedZones: forestLogs.length,
          byName: forestLogs.reduce(
            (acc, p) => {
              const name = home.read(p) ?? "unknown";
              acc[name] = (acc[name] ?? 0) + 1;
              return acc;
            },
            {} as Record<string, number>,
          ),
        },
      },
      containers,
      stock,
      needs,
      itemTotal: totalItems(needs),
      deficits,
      procurement: {
        targets: procurementTargets,
        have: procurementHave,
        deficits: procurementDeficits,
      },
      blockers,
    };
    project.survey = survey;
    if (containers.length && containers.length===containerSpots.length && site.loaded && !remainder?.unknown) project.stocktake = {
      at: survey.at,
      stock,
      containersRead: containers.length,
      itemNeeds: needs,
      deficits,
      procurementHave,
      procurementDeficits,
    };
    project.plot.candidateBounds = layout.bounds;
    project.plot.candidateMainDoorLower = layout.mainDoorLower;
    project.status = "in_progress";
    if (project.stages?.length) {
      const stage = project.stages.find(
        (s) => s.id === "survey-and-stocktake",
      );
      if (stage && stage.status === "pending") stage.status = "in_progress";
    }
    project.execution = {
      ...(project.execution ?? {}),
      lastSurveyAt: survey.at,
      surveyBlockers: blockers,
    };
    saveHouseProject(project, houseProjectFile);
    console.log(
      "HOUSE_SURVEY",
      JSON.stringify({
        at: survey.at,
        origin: layout.origin,
        rotation: layout.rotation,
        bounds: layout.bounds,
        palette: layout.palette,
        plan: survey.plan,
        terrain: site.terrain,
        protectedConflict: site.protectedConflict,
        outsideClaimHorizontal: site.outsideClaimHorizontal,
        roadZ: site.roadZ,
        approachBlocked: site.approachBlocked,
        resources: survey.resources,
        containersRead: containers.length,
        stockItems: Object.keys(stock).length,
        needsItems: totalItems(needs),
        deficits: Object.keys(deficits).length,
        procurementDeficits,
        blockers,
      }),
    );
    return survey;
  }
  const emptyHand = async () => {
    const slot = b.inventory.slots.slice(36, 45).findIndex((i) => !i);
    if (slot >= 0) b.setQuickBarSlot(slot);
    else if (b.inventory.emptySlotCount() > 0) await b.unequip("hand");
    else {
      const safe = b.inventory.slots
        .slice(36, 45)
        .findIndex(
          (i) => i?.name.endsWith("_pickaxe") || i?.name.endsWith("_sword"),
        );
      if (safe < 0) throw Error("no free hand");
      b.setQuickBarSlot(safe);
    }
    await delay(150);
  };
  async function toggle(open: boolean) {
    const block = b.blockAt(door);
    if (block?.name !== wood + "_door") throw Error("missing door");
    const moved = () => b.blockAt(door)?.getProperties().open === open;
    if (moved()) return;
    await emptyHand();
    // The answer can be late. Look again before clicking once more, since a
    // second click on a door that did move would undo the first.
    for (let attempt = 0; attempt < 2; attempt++) {
      s.check();
      await runControlAction(b, () => b.activateBlock(b.blockAt(door) ?? block), { cleanup: "use" });
      await delay(450);
      for (let i = 0; i < 25 && !moved(); i++) await delay(100);
      if (moved()) return;
    }
    throw Error("door did not move");
  }
  function doorAimX() {
    let aimX = door.x + 0.5;
    const doorBlock = b.blockAt(door);
    for (const shape of doorBlock?.shapes ?? []) {
      const [x1, , , x2] = shape;
      if (x2 - x1 < 0.99) {
        // The open leaf occupies one side edge of the doorway; aim through
        // the middle of the remaining free width, away from its collision.
        const free = x1 > 0.5 ? x1 / 2 : (x2 + 1) / 2;
        aimX = door.x + free;
      }
    }
    return aimX;
  }
  async function enterInner() {
    // A replacement has no legacy doorway. Each station and chest has its
    // own approach; a cached "inside" coordinate no longer proves shelter.
    if(rebuilding){
      if(b.entity.position.distanceTo(base)>16)await home.returnHome(state);
      return;
    }
    if (!insideRoom()) {
      const rel = b.entity.position.floored().minus(base);
      if (rel.y === 1 && rel.z === 0 && rel.x >= 1 && rel.x <= 3) {
        // Already standing in the doorway: step straight into the room.
        await face(b, Math.PI);
        b.setControlState("forward", true);
        try {
          for (let i = 0; i < 12 && !insideRoom(); i++) await delay(45);
        } finally {
          b.clearControlStates();
        }
        await delay(150);
      }
    }
    if (!insideRoom()) {
      await walk(door.offset(0, -1, -1));
      if (b.blockAt(door)?.getProperties().open) await toggle(false);
      await toggle(true);
      // The open door panel occupies a thin strip at one side of the doorway.
      // Aim through the middle of the free part and align tightly before
      // walking straight in; combined motion+look packets are rejected by the
      // server with position corrections, so yaw stays fixed while moving.
      const aimX = doorAimX();
      for (let attempt = 0; attempt < 3; attempt++) {
        await alignTo(
          b,
          aimX,
          door.z - 0.62,
          () => s.check(),
          0.075,
          7000,
        );
        if (!b.blockAt(door)?.getProperties().open) await toggle(true);
        await face(b, Math.PI);
        try {
          const until = Date.now() + 3200;
          while (Date.now() < until) {
            s.check();
            const p = b.entity.position;
            if (p.z > door.z + 1.75) break;
            b.setControlState("forward", true);
            b.setControlState(
              "jump",
              b.entity.onGround && p.y < door.y - 0.05,
            );
            await delay(45);
          }
        } finally {
          b.clearControlStates();
        }
        await delay(220);
        if (insideRoom()) break;
        if (!insideRoom() && attempt < 2) {
          await walk(door.offset(0, -1, -1));
        }
      }
      if (!insideRoom()) throw Error("entrance blocked");
    }
    await toggle(false);
  }
  async function enter() {
    return safeTask(() =>
      withMoveLease(
        b,
        home.supervisor ?? s.supervisor,
        () => enterInner(),
        { label: "enter" },
      ),
    );
  }
  async function exitInner() {
    if (!insideRoom()) return;
    // From the far end of the room the door is out of reach.
    if (b.entity.position.distanceTo(door.offset(0.5, 0, 0.5)) > 2.8)
      await walk(door.offset(0, 0, 1));
    if (!b.blockAt(door)?.getProperties().open) await toggle(true);
    const aimX = doorAimX();
    for (let attempt = 0; attempt < 3 && insideRoom(); attempt++) {
      await alignTo(b, aimX, door.z + 1.6, () => s.check(), 0.075, 7000);
      if (!b.blockAt(door)?.getProperties().open) await toggle(true);
      await face(b, 0);
      try {
        const until = Date.now() + 3200;
        while (Date.now() < until) {
          s.check();
          const p = b.entity.position;
          if (!insideRoom() && p.z < door.z - 0.1) break;
          b.setControlState("forward", true);
          await delay(45);
        }
      } finally {
        b.clearControlStates();
      }
      await delay(220);
    }
    if (insideRoom() || b.entity.position.z >= door.z - 0.1)
      throw Error("exit blocked");
    if (b.blockAt(door)?.getProperties().open) await toggle(false);
  }
  async function leaveRoom() {
    return safeTask(() =>
      withMoveLease(
        b,
        home.supervisor ?? s.supervisor,
        () => exitInner(),
        { label: "leave-room" },
      ),
    );
  }
  async function setDoorFromInside(open: boolean) {
    const block = b.blockAt(door);
    if (!block || String(block.getProperties?.().open) === String(open))
      return String(block?.getProperties?.().open) === String(open);
    // Do not call s.check() here: the shelter path also runs from the defense
    // resolver while the guard is intentionally paused.
    try {
      await alignTo(b, door.x + 0.5, door.z + 1.45, () => {}, 0.15, 4000);
    } catch {}
    const current = b.blockAt(door);
    if (current && String(current.getProperties?.().open) !== String(open)) {
      try {
        await runControlAction(b, () => b.activateBlock(current), { cleanup: "use" });
        await delay(450);
      } catch {}
    }
    return String(b.blockAt(door)?.getProperties?.().open) === String(open);
  }
  async function closeDoorInside() {
    return await setDoorFromInside(false);
  }
  async function openDoorInside() {
    return await setDoorFromInside(true);
  }
  async function shelterAtHome() {
    if (rebuilding || !home.ready() || home.halted) return false;
    if (b.entity.position.y < base.y - 7) return false;
    if (!insideRoom()) {
      if (b.health > 6) return false;
      try {
        await home.returnHome(state, "emergency shelter");
      } catch {
        return false;
      }
      await delay(200);
      if (!insideRoom()) return false;
      await closeDoorInside();
      return true;
    }
    // Already inside: only an actually open door is a shelter change. Never
    // report "sheltered" repeatedly while a visible mob stays outside.
    if (String(b.blockAt(door)?.getProperties?.().open) === "true")
      return await closeDoorInside();
    return false;
  }
  async function craftInner(name: string) {
    return withLease("window", "craft", (lease) =>
      craftInnerOnLease(name, lease),
    );
  }
  function carriedComposterShape() {
    const id = b.registry.itemsByName.composter?.id;
    if (id == null) return;
    return composterShape(b.recipesAll(id, null, true), b.inventory.items());
  }
  async function craftInnerOnLease(name: string, lease?: ControlLease) {
    refreshStations();
    const indoor = !rebuilding && hasBench();
    if (indoor) {
      await enter();
      await walk(benchSite.offset(1, 0, 0));
    } else {
      if (insideRoom()) await leaveRoom();
      if (s.workbench) await s.approach(s.workbench, 3.4);
    }
    await emptyHand();
    const bench = indoor
      ? b.blockAt(benchSite)
      : s.workbench && b.blockAt(s.workbench);
    const shape = bench && (
      b.recipesFor(b.registry.itemsByName[name].id, null, 1, bench)[0]?.inShape ??
      (name === "composter" ? carriedComposterShape() : undefined)
    );
    if (!bench || !shape)
      throw Error("missing shaped recipe " + name);
    const before = s.count(name);
    s.check();
    lease?.check();
    await runControlAction(b, () => b.activateBlock(bench, new Vec3(indoor ? 1 : -1, 0, 0)), { cleanup: "use" });
    for (let i = 0; i < 30 && !b.currentWindow; i++) {
      lease?.check();
      await runControlAction(b, () => delay(100));
    }
    const w = b.currentWindow;
    if (!w || !String(w.type).startsWith("minecraft:crafting"))
      throw Error("workbench unavailable");
    try {
      await delay(350);
      const groups = new Map<number, number[]>();
      for (const [y, row] of shape.entries())
        for (const [x, ingredient] of row.entries()) {
          if (ingredient.id < 0) continue;
          const slots = groups.get(ingredient.id) ?? [];
          slots.push(1 + x + y * 3);
          groups.set(ingredient.id, slots);
        }
      for (const [id, slots] of groups) {
        while (slots.length) {
          const item = w.findInventoryItem(id, null, false);
          if (!item) throw Error("missing " + id);
          const source = item.slot;
          const amount = Math.min(item.count, slots.length);
          s.check();
          await runControlAction(b, () => b.clickWindow(source, 0, 0), { cleanup: "window" });
          await delay(120);
          for (const slot of slots.splice(0, amount)) {
            s.check();
            await runControlAction(b, () => b.clickWindow(slot, 1, 0), { cleanup: "window" });
            await delay(120);
          }
          if (w.selectedItem) await runControlAction(b, () => b.clickWindow(source, 0, 0), { cleanup: "window" });
          await delay(180);
        }
      }
      await delay(450);
      if (w.slots[0]?.name !== name)
        throw Error(
          "unexpected result " +
            w.slots
              .slice(0, 10)
              .map((i) => i?.name)
              .join(","),
        );
      s.check();
      await runControlAction(b, () => b.putAway(0), { cleanup: "window" });
      await delay(500);
    } finally {
      if (b.currentWindow === w) b.closeWindow(w);
    }
    await delay(400);
    if (s.count(name) <= before) throw Error("craft unconfirmed " + name);
    if (name === "bread" && mode === "auto") {
      home.life.pantryChanged();
      record("farm", "bread", s.count(name) - before);
    }
  }
  async function craft(name: string) {
    return safeTask(() => craftInner(name));
  }
  // Batch crafting at the verified workbench for house material preparation.
  // Ten-plus separate one-item crafts would spend most of the night reopening
  // the same window; mineflayer reuses the open table for one recipe stack.
  async function craftBatch(name: string, times: number, expected?:Operation) {
    return withLease("window", "craft-batch", (lease) =>
      craftBatchOnLease(name, times, expected, lease),
    );
  }
  async function craftBatchOnLease(
    name: string,
    times: number,
    expected?: Operation,
    lease?: ControlLease,
  ) {
    const count = Math.max(0, Math.floor(times));
    if (!count) return 0;
    const info = b.registry.itemsByName[name];
    if (!info) throw Error("unknown batch item " + name);
    if (!s.workbench) refreshStations();
    const indoor = !rebuilding && hasBench();
    if (indoor) {
      await enter();
      await walk(benchSite.offset(1, 0, 0));
    } else {
      if (insideRoom()) await leaveRoom();
      if (s.workbench) await s.approach(s.workbench, 3.4);
    }
    await emptyHand();
    const bench = indoor
      ? b.blockAt(benchSite)
      : s.workbench && b.blockAt(s.workbench);
    const recipes = bench ? b.recipesFor(info.id,null,1,bench) : [];
    const recipe = expected ? recipes.find(r=>sameRecipe(r,expected,id=>b.registry.items[id]?.name)) : recipes[0];
    if (!bench || !recipe)
      throw Error("missing batch recipe " + name + " at workbench");
    const perCraft = recipe.result?.count ?? 1;
    // Convert both shaped and shapeless recipes to crafting-grid slots.
    const groups = new Map<number, number[]>();
    if (recipe.inShape) {
      for (const [y, row] of recipe.inShape.entries())
        for (const [x, ingredient] of row.entries()) {
          if (ingredient.id < 0) continue;
          const slots = groups.get(ingredient.id) ?? [];
          slots.push(1 + x + y * 3);
          groups.set(ingredient.id, slots);
        }
    } else {
      let gridSlot = 1;
      for (const ingredient of recipe.ingredients ?? []) {
        if (ingredient.id < 0) continue;
        const slots = groups.get(ingredient.id) ?? [];
        slots.push(gridSlot++);
        groups.set(ingredient.id, slots);
      }
    }
    if (!groups.size) throw Error("empty recipe " + name);
    if (b.inventory.emptySlotCount() < 2)
      throw Error("inventory full before batch craft " + name + " free=" + b.inventory.emptySlotCount());
    const before = s.count(name);
    s.check();
    lease?.check();
    await runControlAction(b, () => b.activateBlock(bench, new Vec3(indoor ? 1 : -1, 0, 0)), { cleanup: "use" });
    for (let i = 0; i < 30 && !b.currentWindow; i++) {
      lease?.check();
      await runControlAction(b, () => delay(100));
    }
    const w = b.currentWindow;
    if (!w || !String(w.type).startsWith("minecraft:crafting"))
      throw Error("workbench unavailable for " + name);
    let done = 0;
    try {
      await delay(320);
      for (let n = 0; n < count; n++) {
        if(expected)checkBuilder(s);
        for (const [id, slots] of groups) {
          s.check();
          const positions = [...slots];
          while (positions.length) {
            const item = w.findInventoryItem(id, null, false);
            if (!item) throw Error("missing ingredient " + id + " for " + name);
            const source = item.slot;
            const amount = Math.min(item.count, positions.length);
            await runControlAction(b, () => b.clickWindow(source, 0, 0), { cleanup: "window" });
            await delay(90);
            for (const slot of positions.splice(0, amount)) {
              await runControlAction(b, () => b.clickWindow(slot, 1, 0), { cleanup: "window" });
              await delay(90);
            }
            if (w.selectedItem) await runControlAction(b, () => b.clickWindow(source, 0, 0), { cleanup: "window" });
            await delay(110);
          }
        }
        await delay(380);
        if (w.slots[0]?.name !== name)
          throw Error(
            "unexpected craft result for " + name + ": " +
              (w.slots[0]?.name ?? "empty") + " at batch " + (n + 1),
          );
        if (w.slots[0]?.count!==perCraft) throw Error("unexpected batch output "+name);
        s.check();
        await runControlAction(b, () => b.putAway(0), { cleanup: "window" });
        await delay(340);
        done++;
        s.check();
      }
    } catch (error) {
      console.log("HOUSE_CRAFT_PARTIAL", name, done + "/" + count, String(error).slice(0, 180));
      throw error;
    } finally {
      if (b.currentWindow === w) {
        try { b.closeWindow(w); } catch {}
      }
      await delay(220);
    }
    try { await s.settleCursor(); } catch {}
    const gained = s.count(name) - before;
    console.log("HOUSE_CRAFT", name, "batches", done, "gain", gained, "total", s.count(name));
    if (gained < done * perCraft)
      throw Error(
        "batch craft short " + name + " gained=" + gained +
          " expected=" + done * perCraft,
      );
    return gained;
  }
  async function useHouseFurnace(
    p: Vec3,
    fn: (f: any) => Promise<void>,
  ) {
    return withLease("window", "house-furnace", async (lease) => {
    if (!insideRoom()) {
      if (b.entity.position.distanceTo(p) > 14) await home.returnHome(state);
      try { await enter(); } catch {}
    }
    if (b.entity.position.distanceTo(p.offset(0.5, 1.2, 0.5)) > 4) {
      await s.approach(p, 3.4);
    }
    await emptyHand();
    s.check();
    const block = b.blockAt(p);
    if (!block || block.name !== "furnace")
      throw Error("house furnace missing " + xyz(p));
    const furnace = await openFurnaceLeased(block);
    try {
      await runWithControlLease(b, lease, () => fn(furnace), {
        cleanup: "window",
      });
    } finally {
      try { await furnace.close(); } catch {}
      await delay(220);
    }
    });
  }
  function missingArmorIron(){
    const costs={head:5,torso:8,legs:7,feet:4};
    return (Object.keys(costs) as (keyof typeof costs)[]).reduce(
      (n,slot)=>n+(/^(iron|diamond|netherite)_/.test(worn(slot)??"")?0:costs[slot]),0);
  }
  const kilnFile=runtimePath("house-furnace.json");
  async function serviceKiln(start?:Batch) {
    const p=furnaces[0];
    const prior=readKiln(kilnFile,xyz(p));
    if(prior && prior.readyAt>Date.now())return;
    if(!prior&&!start)return;
    const stock=combinedHouseStock();
    const fuel=["coal","charcoal"].find(n=>(stock[n]??0)>0);
    const input=prior?.input??Object.keys(start!.ingredients)[0];
    const amount=prior?.amount??Math.min(start!.batches,fuel?(stock[fuel]??0)*8:0);
    if(!amount)return;
    const receipt:Kiln=prior??{at:xyz(p),input,item:start!.item,amount,readyAt:0};
    if(!prior) {
      if(!fuel || !await pullHouseItem(input,amount) ||
         !await pullHouseItem(fuel,Math.ceil(amount/8))) return;
    }
    let task:string|undefined;
    await useHouseFurnace(p,async f=>{
      const inspect=()=>inspectKiln(receipt,{
        input:f.inputItem(),result:f.outputItem(),fuel:f.fuelItem(),burning:f.fuel>0,
      });
      if(!prior){
        if(f.inputItem()||f.outputItem()||f.fuelItem())return;
        saveKiln(kilnFile,receipt);
        checkBuilder(s);
        await f.putInput(b.registry.itemsByName[input].id,null,amount);
        await delay(300);
        if(inspect()==="empty") throw Error("unconfirmed furnace input");
        task="smelt:"+receipt.item+":"+amount;
      }
      let status=inspect();
      if(status==="refuel"){
        const count=Math.ceil(f.inputItem().count/8);
        if(!fuel||s.count(fuel)<count) {
          receipt.readyAt=Date.now()+15000;
          saveKiln(kilnFile,receipt);
          task="need-fuel";
          return;
        }
        checkBuilder(s);
        await f.putFuel(b.registry.itemsByName[fuel].id,null,count);
        await delay(300);
        status=inspect();
        if(status==="refuel")throw Error("unconfirmed house fuel");
        task="smelt:"+receipt.item+":"+amount;
      }
      if(status==="collect"){
        const before=s.count(receipt.item);
        checkBuilder(s);
        await f.takeOutput();
        await delay(300);
        if(inspect()!=="empty" || s.count(receipt.item)-before!==amount)
          throw Error("unconfirmed house smelt collection");
        task="collect:"+receipt.item+":"+amount;
        saveKiln(kilnFile);
      }else if(status==="empty"){
        // Interrupted before putting input or after taking output. A new
        // physical inventory and a new bill decide whether to restart.
        saveKiln(kilnFile);
        home.life.inventoryKnown=false;
      }else{
        receipt.readyAt=Date.now()+Math.max(1,f.inputItem()?.count??1)*10000;
        saveKiln(kilnFile,receipt);
      }
    });
    if(task==="need-fuel"){
      if(fuel) await pullHouseItem(fuel,Math.min(stock[fuel]??0,Math.ceil(amount/8)));
      return;
    }
    return task;
  }

  function houseDemand(allow?:(op:Operation)=>boolean){
    const {layout,plan,reader,site}=currentHouse();
    const stock=productionStock(combinedHouseStock(),constructionOnly?0:missingArmorIron()+3);
    return productionPlan(layout,plan,reader,stock,
      c=>site.protectedAccess(pos(c.at))||site.ramp(c,reader.readAt),allow);
  }

  // Activate the completed bedroom before removing the temporary bed.
  // Never infer success from a closed menu, or from the previous respawn flag.
  async function moveRespawn(){
    return withLease("window", "respawn", (lease) =>
      moveRespawnOnLease(lease),
    );
  }
  async function moveRespawnOnLease(lease?: ControlLease){
    const {plan,reader,layout,site}=currentHouse();
    const halted=()=>home.halted||!home.ready()||dusk(b.time.timeOfDay);
    const confirmed=(i:number)=>{
      const c=plan.cells[i],a=reader.read(c);
      return a && matchesBuildState(c,a.name,a.state) && site.claimed(pos(c.at)) &&
        site.allowed(pos(c.at)) && [1,2].every(y=>air(home.read(pos(c.at).offset(0,y,0))));
    };
    if(!state.bed || !state.respawn)return;
    const active=pos(state.bed);
    const old=state.retiredBed;
    if(old){
      const p=pos(old);
      if(!home.read(active)?.endsWith("_bed") || !safeBed(b,active) ||
        !site.allowed(p) || !inside(s.z.build,p) || layout.cells.some(c=>pos(c.at).equals(p)))return;
      if(home.read(p)==="red_bed"){
        await reachHouseBlock(s,p,site.allowed,halted,()=>true,true);
        const block=b.blockAt(p);
        checkBuilder(s,halted);
        if(!block || block.name!=="red_bed" || !b.canDigBlock(block) || !safeBed(b,active))return;
        await runControlAction(b, () => b.dig(block,true), { cleanup: "dig" });
        await delay(350);
      }
      if(!air(home.read(p)))return;
      delete state.retiredBed;
      home.save(state);
      return "retire-bed";
    }
    if(!nearHouse(active,layout.bounds,0)||home.read(active)!=="red_bed")return;
    for(const [i,j] of plan.pairPrimary){
      const c=plan.cells[i],p=pos(c.at);
      if(c.name!=="white_bed"||!confirmed(i)||!confirmed(j)||!safeBed(b,p))continue;
      if(!directions.some(d=>dryStand(b,p.plus(d),site.allowed)))continue;
      await reachHouseBlock(s,p,site.allowed,halted,()=>true,true);
      if(!confirmed(i)||!confirmed(j)||!safeBed(b,p))return;
      const block=b.blockAt(p)!;
      await emptyHand();
      checkBuilder(s,halted);
      await runControlAction(b, () => b.activateBlock(block), { cleanup: "use" });
      for(let k=0;k<24&&!b.currentWindow;k++)await delay(100);
      const menu=b.currentWindow;
      if(!menu)return;
      let accepted=false;
      const ack=(text:string,origin:string)=>{
        if(origin==="system" && /теперь это твой дом: сюда вернёшься после смерти|ты и так здесь живёшь/i.test(text))accepted=true;
      };
      try{
        if(menu.inventoryStart!==9 || menu.slots[1]?.name!=="white_bed" ||
          menu.slots[3]?.name!=="oak_door" || !safeBed(b,p,menu))return;
        checkBuilder(s,halted);
        b.on("messagestr",ack);
        await runControlAction(b, () => b.clickWindow(3,0,0), { cleanup: "window" });
        for(let k=0;k<25&&!accepted;k++)await delay(100);
      }finally{
        b.off("messagestr",ack);
        if(b.currentWindow===menu)b.closeWindow(menu);
      }
      if(!accepted || !confirmed(i)||!confirmed(j))throw Error("bed binding not confirmed");
      state.retiredBed=state.bed;
      state.bed=c.at;
      home.save(state);
      return "bind-bedroom";
    }
  }

  async function stripShelfLog(item:string){
    return withLease("use", "strip-timber", (lease) =>
      stripShelfLogOnLease(item, lease),
    );
  }
  async function stripShelfLogOnLease(item:string, lease?: ControlLease){
    const raw=item.replace(/^stripped_/,"");
    if(!/_(log|wood)$/.test(raw) || !s.count(raw))throw Error("missing shelf timber");
    const {site}=currentHouse();
    const halted=()=>home.halted||!home.ready()||dusk(b.time.timeOfDay);
    checkBuilder(s,halted);
    const stripReady=(q:Vec3)=>site.allowed(q)&&!site.protectedAccess(q) &&
      directions.some(d=>dryStand(b,q.plus(d),site.allowed));
    const sideSupport=(q:Vec3)=>directions.some(d=>{
      const block=b.blockAt(q.plus(d));
      return !!block && block.boundingBox==="block" && isSupportName(block.name);
    });
    const p=serviceSpots(true).filter(stripReady)
      .sort((a,c)=>Number(sideSupport(c))-Number(sideSupport(a)) ||
        a.distanceTo(b.entity.position)-c.distanceTo(b.entity.position))[0];
    if(!p){
      const normal=serviceSpots();
      const under=serviceSpots(true);
      console.log("STRIP_SPOTS",JSON.stringify({normal:normal.length,under:under.length,
        sample:under.slice(0,10).map(q=>[xyz(q),site.allowed(q),site.protectedAccess(q),
          directions.some(d=>dryStand(b,q.plus(d),site.allowed)),
          home.read(q.offset(0,-1,0)),home.read(q),home.read(q.offset(0,1,0))])}));
      throw Error("need clear timber work area");
    }
    const before=s.count(item), logs=s.count(raw);
    const axe=b.inventory.items().find(i=>i.name.endsWith("_axe")&&durable(i));
    if(!axe)throw Error("need axe for shelves");
    console.log("STRIP_TRY", JSON.stringify({at:xyz(p), raw, logs, item, pos:xyz(b.entity.position)}));
    await s.place(p,raw);
    await delay(180);
    console.log("STRIP_PLACED", JSON.stringify({at:xyz(p), read:home.read(p), rawCount:s.count(raw), expected:logs-1, itemCount:s.count(item)}));
    if(home.read(p)!==raw || s.count(raw)!==logs-1)throw Error("timber placement unconfirmed");
    await runControlAction(b, () => b.equip(axe,"hand"), { cleanup: "use" });
    checkBuilder(s,halted);
    const block=b.blockAt(p);
    if(!block||block.name!==raw)throw Error("timber changed");
    await runControlAction(b, () => b.activateBlock(block), { cleanup: "use" });
    await delay(450);
    const stripped=b.blockAt(p);
    checkBuilder(s,halted);
    if(!stripped || stripped.name!==item || !b.canDigBlock(stripped))throw Error("timber strip unconfirmed");
    await runControlAction(b, () => b.dig(stripped,true), { cleanup: "dig" });
    await delay(400);
    if(s.count(item)===before)
      await collectOreLeased(s,p,item,before,q=>dryStand(b,q,site.stand));
    if(!air(home.read(p))||s.count(item)!==before+1)throw Error("shelf timber pickup unconfirmed");
    return "strip:"+item;
  }
  async function produceHouseMaterial(){
    checkBuilder(s);
    // Chests and the verified workbench are at the old base. Do not try to
    // reach them from a roof deck while a slice happens to start up there.
    if(b.entity.position.distanceTo(base)>8 || Math.abs(b.entity.position.y-base.y)>5) {
      await home.returnHome(state);
      await delay(250);
      checkBuilder(s);
    }
    if(!home.life.inventoryKnown)await houseRefreshBank();
    if(!home.life.inventoryKnown)throw Error("house stocktake incomplete");
    if(b.inventory.emptySlotCount()<3) {
      await storeGoodsInner(false);
      if(!home.life.inventoryKnown || b.inventory.emptySlotCount()<3)return;
    }
    // Timber frames and shelves need a durable axe; without it every
    // oak_wood/stripped_* placement stalls with "no axe for stripping".
    if(!b.inventory.items().some(i=>i.name.endsWith("_axe")&&durable(i))){
      const bankAxe=["diamond_axe","iron_axe","stone_axe","wooden_axe"]
        .find(n=>(bank[n]??0)>0);
      if(bankAxe)await pullHouseItem(bankAxe,1);
      if(!b.inventory.items().some(i=>i.name.endsWith("_axe")&&durable(i)) &&
         s.count("cobblestone")>=3 && await ensureSticks(2)){
        s.wood=plankSpecies()??wood;
        await craft("stone_axe");
      }
      if(b.inventory.items().some(i=>i.name.endsWith("_axe")&&durable(i)))
        return "craft:axe";
    }
    const collected=await serviceKiln();
    if(collected)return collected;
    if(!home.life.inventoryKnown)return;
    // The owner supplied iron blocks for the house. Minecraft lets one block
    // be crafted back into nine ingots, so do that before ever planning a
    // raw-iron mining trip for lanterns, chains, cauldron or stonecutter.
    if(s.count("iron_block")>0 || (bank.iron_block??0)>0){
      const probe=houseDemand();
      const rawIron=probe.raw.raw_iron??0;
      if(rawIron>0){
        const available=s.count("iron_block")+(bank.iron_block??0);
        const needBlocks=Math.min(available,Math.ceil(rawIron/9));
        if(needBlocks>0){
          if(s.count("iron_block")<needBlocks &&
             !await pullHouseItem("iron_block",needBlocks))
            throw Error("house iron_block unavailable");
          const have=Math.min(needBlocks,s.count("iron_block"));
          if(have>0){
            const gained=await craftBatch("iron_ingot",have,{
              kind:"craft",item:"iron_ingot",output:9,ingredients:{iron_block:1},
            });
            if(gained===have*9)return "uncraft:iron_ingot:"+gained;
          }
        }
      }
    }
    const stock=combinedHouseStock();
    const kiln=readKiln(kilnFile,xyz(furnaces[0]));
    const demand=houseDemand(op=>{
      if((journey.delays.get("make:"+op.item)??0)>Date.now())return false;
      if(op.kind==="smelt")return !kiln && !!(stock.coal||stock.charcoal);
      if(op.kind==="strip")return /_(log|wood)$/.test(op.item) && b.inventory.items().some(i=>i.name.endsWith("_axe")&&durable(i));
      return true;
    });
    const batch=demand.next;
    console.log("HOUSE_DEMAND",JSON.stringify({remaining:demand.goals,raw:demand.raw,next:batch??null}));
    if(!batch)return;
    const {item,batches,ingredients}=batch;
    try {
      if(batch.kind==="smelt")return await serviceKiln(batch);
      for(const [name,n] of Object.entries(ingredients))
        if(!await pullHouseItem(name,n*batches))throw Error("house supply changed "+name);
      if(batch.kind==="strip")return await stripShelfLog(item);
      const before=inventory(b);
      checkBuilder(s);
      const gained=await craftBatch(item,batches,batch);
      if(gained!==batches*batch.output || Object.entries(ingredients).some(
          ([name,n])=>(before[name]??0)-s.count(name)!==n*batches))
        throw Error("house craft needs reconciliation "+item);
      return "crafted:"+item+":"+gained;
    } catch(error) {
      journey.delays.set("make:"+item,Date.now()+120000);
      home.life.inventoryKnown=false;
      throw error;
    }
  }
  function combinedHouseStock() {
    const stock:Record<string,number>={...bank};
    for(const [item,count] of Object.entries(inventory(b))) stock[item]=(stock[item]??0)+count;
    return stock;
  }
  function currentHouse(project = loadHouseProject(houseProjectFile)) {
    const source = compileHouse(project,loadBlueprint(project.blueprint));
    const layout = survivalLayout(source);
    const plan = buildPlan(layout);
    const site = constructionSite(layout,state,zones);
    const reader = runtimeHouseReader(b,layout,zones);
    return {project,source,layout,plan,site,reader};
  }

  const houseUnavailableItems = new Set<string>();
  async function pullHouseItem(item:string, want:number) {
    for(let i=0;i<16 && s.count(item)<want;i++) {
      const before=s.count(item);
      if(!await withdrawInner(item,want-before,undefined,true)) break;
      if(s.count(item)<=before) throw Error("unconfirmed house withdrawal " + item);
    }
    return s.count(item)>=want;
  }
  async function houseEnsureItem(item:string,want:number) {
    if(s.count(item)>0) return true;
    if(b.inventory.emptySlotCount()<2)return false;
    if(!insideRoom() && b.entity.position.distanceTo(base)>8) await home.returnHome(state);
    await pullHouseItem(item,Math.max(1,Math.min(want,bank[item]??0,32)));
    if(s.count(item)<1) houseUnavailableItems.add(item);
    if (insideRoom()) await leaveRoom();
    return s.count(item)>0;
  }

  function constructionJournal() {
    const {source,layout,plan,site,reader}=currentHouse();
    const halted = () => home.halted || !home.ready() ||
      (b.time.timeOfDay >= 12000 && b.time.timeOfDay < 23000);
    const journalFile = runtimePath("house-build.json");
    const original=buildPlan(source);
    const previous=buildPlan(previousSurvivalLayout(source));
    if(existsSync(journalFile) && JSON.parse(readFileSync(journalFile,"utf8")).hash===original.hash)
      migrateBuildJournal(original,previous,journalFile,reader);
    const migrated = migrateBuildJournal(previous,plan,journalFile,reader);
    if(migrated!=null)console.log("HOUSE_JOURNAL_UPGRADE",migrated);
    const journal = loadBuildJournal(plan,journalFile);
    const scaffoldFile=runtimePath("house-scaffolds.json");
    if(plan.cells.some(c=>!reader.allowed(c)||!reader.read(c)))throw Error("house volume not loaded");
    const recovery=recoverEmptyCells(plan,journal,reader);
    if(recovery.lost.length||recovery.retry){
      saveBuildJournal(journalFile,journal);
      console.log("HOUSE_REQUEUE",JSON.stringify(recovery));
    }
    const book=scaffoldBook(scaffoldFile,{
      layout,plan,source:original,previous,journal,site,read:reader.readAt,count:()=>s.count("cobblestone"),
    });
    const work={s,layout,site,reader,book,halted};
    return {layout,plan,site,reader,halted,journalFile,journal,book,work};
  }

  // Whole containers remain registered until a second inspection confirms
  // they are empty. If a move is interrupted, the carried goods are still
  // ours and the next audit sees both ends of the transfer.
  async function relocateServices(){
    const {layout,site,reader}=currentHouse();
    const planned=new Set(layout.cells.map(c=>c.at.join()));
    const conflicts=(p:Vec3)=>planned.has(xyz(p).join())||planned.has(xyz(p.offset(0,1,0)).join());
    const check=()=>checkBuilder(s,()=>home.halted||!home.ready()||dusk(b.time.timeOfDay));
    check();
    if(state.storage?.some(at=>conflicts(pos(at))&&air(home.read(pos(at))))){
      state.storage=state.storage.filter(at=>!conflicts(pos(at))||!air(home.read(pos(at))));
      home.save(state);
      home.life.inventoryKnown=false;
      return "recheck-storage";
    }
    refreshChests();
    refreshStations();
    for(const name of ["crafting_table","furnace"] as const){
      const key=name==="furnace"?"kilnAt":"workbenchAt";
      const at=state[key];
      if(at && home.read(pos(at))===name)continue;
      if(name==="furnace" && existsSync(kilnFile))return;
      if(!s.count(name) && bank[name])await pullHouseItem(name,1);
      if(!s.count(name)){
        if(name==="crafting_table"){
          if(!await ensurePlanks(4))return;
          s.wood=plankSpecies()??wood;
          await s.craft(name);
        }else{
          if(!await pullHouseItem("cobblestone",8))return;
          await craft(name);
        }
      }
      if(!s.count(name))return;
      const spots=serviceSpots();
      for(const p of spots.slice(0,6)){
        try {
          check();
          await s.place(p,name);
        }catch(error){
          check();
          if(home.read(p)!==name){console.log("STATION_SKIP",xyz(p),String(error).slice(0,100)); continue;}
        }
        if(home.read(p)!==name)continue;
        state[key]=xyz(p);
        if(name==="furnace")furnaces[0]=p;
        home.save(state);
        refreshStations();
        return "relocate:"+name;
      }
      throw Error("no clear station outside house");
    }
    const original=[benchSite,base.offset(1,1,3),base.offset(3,1,3)];
    const obstructing=[...original,...chests].filter(p=>conflicts(p) && site.allowed(p) &&
      inside(s.z.build,p) &&
      !layout.cells.some(c=>pos(c.at).equals(p)&&c.name===home.read(p)));
    for(const p of obstructing){
      const name=home.read(p);
      if(!name || !(chests.some(q=>q.equals(p))?name==="chest":
        p.equals(benchSite)?name==="crafting_table":name==="furnace"))continue;
      if(!air(home.read(p.offset(0,1,0))))continue;
      const safe=()=>removableSupport(p,reader.readAt,[b.entity.position,...Object.values(b.entities)
        .filter(e=>e.isValid&&(e.type==="player"||e.type==="mob")).map(e=>e.position)]);
      if(!safe())continue;
      const tool=b.inventory.items().find(i=>i.name.endsWith(name==="furnace"?"_pickaxe":"_axe") && durable(i));
      if(!tool)continue;
      await reachHouseBlock(s,p,q=>site.allowed(q)&&!q.equals(p.offset(0,1,0)),()=>dusk(b.time.timeOfDay));
      const block=b.blockAt(p);
      if(!block||block.name!==name)continue;
      if(name==="chest"){
        if(block.getProperties().type!=="single")continue;
        await emptyHand();
        const chest=await openContainerLeased(block);
        let moved=0;
        try{
          if(chest.inventoryStart!==27)continue;
          for(let guard=0;guard<80;guard++){
            const items=chest.containerItems();
            if(!items.length)break;
            if(b.inventory.emptySlotCount()<2)break;
            const item=items[0];
            check();
            const before=s.count(item.name);
            home.life.inventoryKnown=false;
            try{
              await runControlAction(b, () => chest.withdraw(item.type,item.metadata,item.count), { cleanup: "window" });
            }catch(error){
              console.log("STORE_MOVE_SKIP",item.name,String(error).slice(0,80));
              break;
            }
            await delay(180);
            const left=chest.containerItems().filter(i=>i.name===item.name)
              .reduce((n,i)=>n+i.count,0);
            const gained=s.count(item.name)-before;
            if(gained<=0 && left>=item.count)break;
            moved+=Math.max(0,Math.min(item.count,gained || item.count-left));
          }
          if(!moved && chest.containerItems().length)throw Error("make room for storage move");
        }finally{chest.close();}
        if(moved){
          await storeGoodsInner(false);
          return "move-stock:"+moved;
        }
      }else if(name==="furnace"){
        if(existsSync(kilnFile))continue;
        const furnace=await openFurnaceLeased(block);
        try{
          if(furnace.inputItem()||furnace.outputItem()||furnace.fuelItem()||furnace.fuel>0)continue;
        }finally{furnace.close();}
      }
      await runControlAction(b, () => b.equip(tool,"hand"), { cleanup: "use" });
      check();
      const current=b.blockAt(p);
      if(!current||current.stateId!==block.stateId || !safe() || !b.canDigBlock(current))continue;
      await runControlAction(b, () => b.dig(current,true), { cleanup: "dig" });
      await delay(350);
      if(!air(home.read(p)))throw Error("service removal unconfirmed");
      if(name==="chest"){
        state.storage=state.storage?.filter(at=>!pos(at).equals(p));
        home.save(state);
        refreshChests();
        home.life.inventoryKnown=false;
      }
      return "remove-old:"+name;
    }
  }

  async function prepareSite(until:number) {
    if(!rebuilding)throw Error("no confirmed replacement project");
    // Ground clearance must never be attempted from a roof deck or far away:
    // pathfinder cannot descend the temporary stairs reliably and burns the
    // whole slice on path timeout/noPath. /home returns to the confirmed bed.
    if(b.entity.position.distanceTo(base)>10 ||
       Math.abs(b.entity.position.y-base.y)>2)await home.returnHome(state);
    const {layout,site,reader}=currentHouse();
    const halted=()=>home.halted||!home.ready()||dusk(b.time.timeOfDay);
    return clearSite({home,state,s,layout,site,reader,halted,deadline:until,cooldowns:journey.delays,
      dirt:async()=>{
        if(s.count("dirt")>0)return true;
        if(await pullHouseItem("dirt",Math.min(16,bank.dirt||1)))return true;
        return await pullHouseItem("dirt",1);
      }});
  }

  async function runConstruction(seconds:number) {
    if(rebuilding && (!state.cabinCleared || state.siteFill)) {
      const prep=await prepareSite(Date.now()+seconds*1000);
      if(prep.remaining || state.siteFill)throw Error("cabin clearance pending "+prep.remaining);
    }
    const {layout,plan,site,reader,halted,journalFile,journal,book,work}=constructionJournal();
    checkBuilder(s,halted);
    if(!site.stand(b.entity.position)) await home.returnHome(state);
    if(!home.life.inventoryKnown) await houseRefreshBank();
    if(!journal.pending && b.inventory.emptySlotCount()<2 &&
        (journey.delays.get("house-unload")??0)<=Date.now()){
      journey.delays.set("house-unload",Date.now()+90000);
      await storeGoodsInner(false);
    }
    if(!home.life.inventoryKnown)throw Error("house stocktake incomplete");
    if (insideRoom()) await leaveRoom();
    await dress();
    checkBuilder(s,halted);
    const owned=(c:typeof plan.cells[number])=>!!book.role(c.at);
    const retries = houseRetries(runtimePath("house-skips.json"));
    retries.save(Date.now());
    houseUnavailableItems.clear();
    const count=(name:string)=>s.count(name);
    const planned=new Set(plan.cells.map(c=>c.at.join()));
    const queue=constructionQueue(site,reader,{
      coversDeck:c=>{
        const below=xyz(pos(c.at).offset(0,-1,0));
        return planned.has(below.join()) && book.role(below)==="deck";
      },
      cooling:c=>retries.active(c),here:()=>b.entity.position,
      count:name=>count(name)+(b.inventory.emptySlotCount()>=2?(bank[name]??0):0),
      relocated:()=>false,scaffold:owned,
      pending:()=>journal.pending && plan.cells[journal.pending.index],
    });
    const remaining = houseRemainder(plan,reader);
    if(remaining.unknown) throw Error("house volume not loaded");
    const result = await runHouseBuildSlice({
      bot:b,skills:s,layout,plan,journalFile,journal,zones,
      deferred:(c)=>queue.deferred(c) ||
        (journey.delays.get("stuck-finish:"+plan.cells.indexOf(c))??0)>Date.now(),
      priority:queue.priority,
      scaffold:{owned,tracked:at=>!!book.role(at),detach:async c=>{
        const p=pos(c.at);
        if(c.name!=="lever" || !site.allowed(p) || site.protectedAccess(p))throw Error("protected attachment");
        await reachHouseBlock(s,p,site.stand,halted,()=>true,true);
        const block=b.blockAt(p);
        checkBuilder(s,halted);
        if(!block || !b.canDigBlock(block) || !matchesBuildState(c,block.name,block.getProperties()))
          throw Error("changed attachment");
        await runControlAction(b, () => b.dig(block,true), { cleanup: "dig" });
        await delay(350);
      },remove:async c=>{
        const p=pos(c.at);
        const ok=await removeScaffold(work,c.at);
        if(!ok){
          const actors=[b.entity.position,...Object.values(b.entities)
            .filter(e=>e.isValid&&(e.type==="player"||e.type==="mob")).map(e=>e.position)];
          console.log("SCAFFOLD_REMOVE_FAIL",c.local.join(","),c.name,JSON.stringify({
            at:c.at,role:book.role(c.at),allowed:site.allowed(p),protected:site.protectedAccess(p),
            safe:removableSupport(p,reader.readAt,actors),above:reader.readAt(xyz(p.offset(0,1,0))),
            below:reader.readAt(xyz(p.offset(0,-1,0))),"pos":xyz(b.entity.position),
          }));
        }
        return ok;
      }},
      available:item=>!houseUnavailableItems.has(item) &&
        (count(item)>0 || (b.inventory.emptySlotCount()>=2 && (bank[item]??0)>0)),
      allowedStand:site.stand,
      skipFailed:(cell,error)=>retries.skip(cell,error),
      onSkipped:(cell,error)=>{
        if(/scaffold inaccessible/.test(String(error)))retries.skip(cell,error);
        console.log("HOUSE_SKIPPED",cell.local.join(","),cell.name,String(error).slice(0,160));
      },
      ensureItem:item=>houseEnsureItem(item,remaining.items[item]??remaining.items["stripped_"+item]??1),
      onAttempt:text=>console.log("HOUSE_PLACE",text),
      onProgress:r=>{
        if(r.status==="progress" && r.cell)retries.reopen(r.cell.at);
        if(r.status==="progress"||r.status==="reconciled")
          console.log("HOUSE_STEP", JSON.stringify({status:r.status,action:r.action,index:r.index,item:r.item,local:r.cell?.local}));
      },
      halted,
    },seconds);
    retries.save(Date.now());
    if(result.status==="waiting" && /no supported available cell/i.test(String(result.error??""))){
      // Every remaining supported cell hit a temporary skip (scaffold/path).
      // Clear only the skip cache so the next pass can reconsider them; the
      // build journal and verified cells are untouched.
      try{writeFileSync(runtimePath("house-skips.json"),"{}\n");}catch{}
      console.log("HOUSE_SKIPS_CLEARED");
    }
    const verification=verifyHouse(layout,reader,plan);
    const temporary=book.entries().length;
    console.log("HOUSE_BUILD",JSON.stringify({result,verification,temporary,byPhase:houseRemainder(plan,reader).byPhase}));
    return {result,verification,temporary};
  }

  async function unburyOneStep() {
    checkBuilder(s);
    const {plan,site,reader,halted,journal,book,journalFile}=constructionJournal();
    if(journal.pending || !state.cabinCleared) return;
    let attempts=0;
    if(!home.life.inventoryKnown) await houseRefreshBank();
    if(!home.life.inventoryKnown) return;
    const atIndex=new Map(plan.cells.map((cell,i)=>[cell.at.join(","),i]));
    const dirs=[[0,1,0],[0,-1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]];
    const simple=(i:number)=>{
      const m=plan.meta[i];
      return !m.secondary && !m.finish && !m.plantItem && m.pair==null;
    };
    for(let i=0;i<plan.cells.length;i++){
      const cell=plan.cells[i];
      if(!simple(i) || book.role(cell.at)!=="deck") continue;
      if(reader.read(cell)?.name!=="cobblestone") continue;
      const item=plan.meta[i].item;
      const aboveAt=[cell.at[0],cell.at[1]+1,cell.at[2]] as [number,number,number];
      const ai=atIndex.get(aboveAt.join(","));
      if(ai==null || !simple(ai) || !journal.verified.includes(ai)) continue;
      const cover=plan.cells[ai],coverItem=plan.meta[ai].item;
      if(!/^(polished_diorite|oak_stairs|oak_planks|jungle_planks)$/.test(cover.name) ||
         site.protectedAccess(pos(cell.at)) || site.protectedAccess(pos(cover.at)) ||
         !site.allowed(pos(cover.at)) || !site.allowed(pos(cell.at)))continue;
      const key="unbury:"+cell.at.join();
      if((journey.delays.get(key)??0)>Date.now())continue;
      const coverNow=reader.read(cover);
      if(!coverNow || !matchesBuildState(cover,coverNow.name,coverNow.state)) continue;
      // Only fully enclosed deck cubes need this two-step recovery.
      if(!dirs.every(([dx,dy,dz])=>isSupportName(reader.readAt(
        [cell.at[0]+dx,cell.at[1]+dy,cell.at[2]+dz])?.name))) continue;
      if(!(s.count(item)>=1 || (bank[item]??0)>=1)) continue;
      if(!(s.count(coverItem)>=1+(coverItem===item?1:0) || (bank[coverItem]??0)>=(coverItem===item?2:1))) continue;
      if(++attempts>2)return;
      journey.delays.set(key,Date.now()+180000);
      try {
        if(!insideRoom() && b.entity.position.distanceTo(base)>12) await home.returnHome(state);
        if(s.count(item)<1 && !await pullHouseItem(item,1)) continue;
        if(s.count(coverItem)<(coverItem===item?2:1) &&
           !await pullHouseItem(coverItem,coverItem===item?2:1)) continue;
        if(s.count(item)<1 || s.count(coverItem)<(coverItem===item?2:1)) continue;
        const coverPos=pos(cover.at);
        const tool=b.inventory.items().find(t=>durable(t) &&
          t.name.endsWith(cover.name==="polished_diorite"?"_pickaxe":"_axe"));
        if(!tool)continue;
        await reachHouseBlock(s,coverPos,feet=>site.stand(feet)&&!feet.equals(coverPos.offset(0,1,0)),halted);
        await runControlAction(b, () => b.equip(tool,"hand"), { cleanup: "use" });
        checkBuilder(s,halted);
        const coverBlock=b.blockAt(coverPos);
        const actors=[b.entity.position,...Object.values(b.entities)
          .filter(e=>e.isValid&&(e.type==="player"||e.type==="mob")).map(e=>e.position)];
        if(!coverBlock || !matchesBuildState(cover,coverBlock.name,coverBlock.getProperties()) ||
          !b.canDigBlock(coverBlock) || !b.canSeeBlock(coverBlock) ||
          reader.read(cell)?.name!=="cobblestone" || !removableSupport(coverPos,reader.readAt,actors))continue;
        // Only expose the deck. The normal journalled builder handles both
        // the replacement and restoring this cover after any interruption.
        await runControlAction(b, () => b.dig(coverBlock,true), { cleanup: "dig" });
        await delay(300);
        if(!air(reader.readAt(cover.at)?.name)) throw Error("unbury cover not removed");
        recoverEmptyCells(plan,journal,reader);
        saveBuildJournal(journalFile,journal);
        const retries=houseRetries(runtimePath("house-skips.json"));
        retries.reopen(cell.at);
        retries.save(Date.now());
        console.log("UNBURY_OPEN",cell.at,cover.at);
        return "unbury:"+cell.local.join(",");
      } catch(error) {
        checkBuilder(s,halted);
        console.log("UNBURY_SKIP",cell.local.join(","),cell.name,String(error).slice(0,180));
      }
    }
  }

  async function houseAccessStep() {
    checkBuilder(s);
    const {work,book,journal,plan,reader,layout,site}=constructionJournal();
    if(journal.pending)return;
    const finished=plan.cells.every(c=>{
      const a=reader.read(c);
      return a && matchesBuildState(c,a.name,a.state);
    });
    const roof=plan.cells.filter(c=>c.phase==="roof");
    const roofDone=roof.every(c=>reader.read(c)?.name===c.name ||
      (site.ramp(c,reader.readAt)&&c.name.endsWith("_slab")));
    const order={support:0,deck:1,access:2,ramps:3,pile:4,bridge:5};
    const recorded=book.entries();
    const planned=new Set(plan.cells.map(c=>c.at.join()));
    const targets=recorded.filter(e=>!planned.has(e.at.join()) &&
      (finished || (roofDone && ["access","ramps"].includes(e.role))))
      .sort((a,b)=>order[a.role]-order[b.role] || b.at[1]-a.at[1]);
    if(!finished){
      for(const at of deckOpenings(layout,recorded,reader.readAt))
        targets.push({at,role:"deck"});
    }
    let attempts=0;
    for(const entry of targets){
      const key="remove:"+entry.at.join();
      if((journey.delays.get(key)??0)>Date.now())continue;
      journey.delays.set(key,Date.now()+180000);
      if(await removeScaffold(work,entry.at)){
        const retries=houseRetries(runtimePath("house-skips.json"));
        retries.reopen(entry.at);
        retries.save(Date.now());
        return "remove:"+entry.role;
      }
      if(++attempts>=3)break;
    }
    if(!finished && !attempts && recorded.some(e=>e.role==="deck"&&planned.has(e.at.join()))){
      const opened=await unburyOneStep();
      if(opened)return opened;
    }
    if(finished||roofDone)return;
    const stock=combinedHouseStock();
    const high=roof.some(c=>c.local[1]>=16 && air(reader.read(c)?.name) &&
      (stock[c.name]??0)>0);
    if(!high || !site.stand(b.entity.position))return;
    if(!s.count("cobblestone") && !await houseEnsureItem("cobblestone",32))return;
    if (insideRoom()) await leaveRoom();
    if(await extendAccess(work))return "extend:roof";
  }
  const houseRefreshBank = async () =>
    withLease("window", "house-bank", async (lease) => {
    home.life.inventoryKnown = false;
    if (!insideRoom() && b.entity.position.distanceTo(base)>8) await home.returnHome(state);
    refreshChests();
    const receipts: Record<string, number> = {};
    let opened = 0;
    for (const p of chests.slice()) {
      const block = b.blockAt(p);
      if (block?.name !== "chest" || !permitted(zones, p, "home")) continue;
      await chestAccess(p);
      await emptyHand();
      s.check();
      lease?.check();
      const chest = await openContainerLeased(block);
      try {
        const contents = chest.containerItems();
        for (const item of contents)
          receipts[item.name] = (receipts[item.name] ?? 0) + item.count;
        memory.noteContainer(
          ...xyz(p),
          contents.map((i) => ({ name: i.name, count: i.count })),
          contents.length,
        );
        opened++;
      } finally {
        try { chest.close(); } catch {}
      }
      await delay(160);
    }
    if (opened>0 && opened===chests.length) {
      for (const key of Object.keys(bank)) delete bank[key];
      Object.assign(bank, receipts);
      home.life.inventoryKnown = true;
    }
    if (insideRoom()) {
      await home.returnHome(state);
      await delay(300);
    }
    console.log("HOUSE_BANK", JSON.stringify({ opened, chests: chests.length, kinds: Object.keys(receipts).length }));
    return opened;
  });
  const insideRoomAt = (p: Vec3) => {
    const r = p.floored().minus(base);
    return r.x >= 1 && r.x <= 3 && r.z >= 1 && r.z <= 5 && r.y === 1;
  };
  async function gatherHomeWheat(limit:number,radius=24,maxSeconds=35){
    if(!state.farm?.length||b.health<16||s.threat()||dusk(b.time.timeOfDay))return;
    for(const item of ["wheat_seeds","carrot","potato","beetroot_seeds"]){
      const stored=bank[item]??0;
      if(!s.count(item) && stored>0)
        await pullHouseItem(item,Math.min(stored,16));
    }
    if (insideRoom()) await leaveRoom();
    else if (b.entity.position.distanceTo(base) > 15) await home.returnHome(state);
    const house=inConstruction(houseProject)?currentHouse():undefined;
    const allowed=(p:Vec3)=>inside(farmSkills.z.build,p)&&permitted(zones,p,"home");
    const result=await harvestHomeCrop({
      skills:farmSkills,plots:state.farm,allowed,cooldowns:journey.delays,limit,radius,origin:base,
      crop:"mixed",
      clear:house?(p)=>nearHouse(p,house.layout.bounds):undefined,
      halted:()=>home.halted||!home.ready()||dusk(b.time.timeOfDay),
      deadline:Date.now()+1000*maxSeconds,
    });
    if(result.gained>0)home.life.pantryChanged();
    console.log("CROPS_DONE",JSON.stringify({...result,wheat:s.count("wheat"),seeds:s.count("wheat_seeds"),carrot:s.count("carrot"),potato:s.count("potato"),beetroot:s.count("beetroot")}));
    return result;
  }

  async function bedMenu(option: "white_bed" | "oak_door") {
    return withLease("use", "bed-menu", (lease) =>
      bedMenuOnLease(option, lease),
    );
  }
  async function bedMenuOnLease(
    option: "white_bed" | "oak_door",
    lease?: ControlLease,
  ) {
    if(!state.bed || !safeBed(b,pos(state.bed)))return false;
    if (b.entity.position.distanceTo(pos(state.bed))>10) {
      await home.returnHome(state);
      if(!safeBed(b,pos(state.bed)))return false;
    }
    const ids = Object.entries(b.registry.blocksByName)
      .filter(([name]) => name.endsWith("_bed"))
      .map(([, def]) => def.id);
    if (!ids.length) return false;
    let spots = b.findBlocks({
      matching: ids,
      maxDistance: 12,
      count: 8,
      useExtraInfo: (block) => {
        // The verified bed from home.json may stand outside the tiny cabin
        // box (the old bed is several blocks west of the base). The custom
        // bed menu only opens from that bed, so look around the whole plot.
        const saved =
          state.bed != null && block.position.distanceTo(pos(state.bed)) <= 1
            ? true
            : insideRoomAt(block.position);
        return saved && permitted(zones, block.position, "home");
      },
    }).sort(
      (a, c) =>
        a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
    );
    if (!spots.length || !safeBed(b, spots[0])) return false;
    // The bed may be at the old home corner while the bot waits inside the
    // newer cabin. Server interaction reach is ~4 blocks, so teleport to the
    // verified home point first instead of silently failing to open the menu.
    if (spots[0].distanceTo(b.entity.position) > 3.5) {
      await home.returnHome(state);
      await delay(250);
      spots = b.findBlocks({
        matching: ids,
        maxDistance: 12,
        count: 8,
        useExtraInfo: (block) =>
          (state.bed != null &&
            block.position.distanceTo(pos(state.bed)) <= 1
            ? true
            : insideRoomAt(block.position)) &&
          permitted(zones, block.position, "home"),
      }).sort(
        (a, c) =>
          a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
      );
      if (!spots.length) return false;
    }
    const block = b.blockAt(spots[0]);
    if (!block || !safeBed(b, spots[0])) return false;
    s.check();
    await runControlAction(b, () => b.activateBlock(block), { cleanup: "use" });
    for (let i = 0; i < 30 && !b.currentWindow && !b.isSleeping; i++) await delay(100);
    const w = b.currentWindow;
    if (!w) {
      // Vanilla servers put the player to sleep directly without a menu.
      for (let i = 0; i < 15 && !b.isSleeping; i++) await delay(100);
      return !!b.isSleeping;
    }
    try {
      const slot = w.slots.findIndex((item) => item?.name === option);
      if (slot < 0 || !safeBed(b, spots[0], w)) return false;
      s.check();
      await runControlAction(b, () => b.clickWindow(slot, 0, 0), { cleanup: "window" });
      await delay(500);
      return true;
    } finally {
      if (b.currentWindow === w) b.closeWindow(w);
    }
  }
  let heldNoticeAt = 0;
  // Actions that stay at the lit base and are safe to continue at night.
  const nightHomeActions = new Set(["forge", "bench", "spare", "lights", "store", "audit", "farm", "bake"]);
  async function sleepThroughNight() {
    return withLease("use", "sleep", () => sleepThroughNightOnLease());
  }
  async function sleepThroughNightOnLease() {
    try {
      const before = b.time.timeOfDay;
      // A recent public-chat request can forbid skipping the night for several
      // nights. Stay awake at the base (defended by the routine) until the
      // restriction expires or chat explicitly allows skipping again.
      const nightPolicy = home.nightPolicy;
      if (nightPolicy) {
        nightPolicy.observe(before);
        if (nightPolicy.hold()) {
          if (Date.now() - heldNoticeAt > 60000) {
            heldNoticeAt = Date.now();
            console.log("SLEEP_HELD", JSON.stringify(nightPolicy.status()));
          }
          return false;
        }
      }
      if (before < 12000 || !(await bedMenu("white_bed"))) return false;
      for (let i = 0; i < 80; i++) {
        s.check();
        if (b.time.timeOfDay < before && b.time.timeOfDay < 4000) return true;
        if (b.health < 16 || s.threat() || (state.bed && !safeBed(b,pos(state.bed)))) {
          if(b.isSleeping)await b.wake().catch(()=>{});
          return false;
        }
        await delay(200);
      }
      return !isNight(b.time.timeOfDay);
    } catch (error) {
      console.log("SLEEP_SKIP", String(error));
      return false;
    }
  }
  async function placeInner(p: Vec3, name: string) {
    return withLease("use", "place", (lease) =>
      placeInnerOnLease(p, name, lease),
    );
  }
  async function placeInnerOnLease(
    p: Vec3,
    name: string,
    lease?: ControlLease,
  ) {
    await enter();
    const occupied = home.read(p) ?? "air";
    if (
      !permitted(zones, p, "home") ||
      !inside(s.z.build, p) ||
      (!air(occupied) &&
        !/^(torch|wall_torch|short_grass|fern)$/.test(occupied)) ||
      home.read(p.offset(0, -1, 0)) !== wood + "_planks"
    )
      throw Error("workstation site occupied");
    if (!air(occupied)) {
      const clutter = b.blockAt(p);
      if (!clutter) throw Error("workstation site occupied");
      s.check();
      await runControlAction(b, () => b.dig(clutter, true), { cleanup: "dig" });
      await delay(300);
      if (!air(home.read(p))) throw Error("workstation site occupied");
    }
    await walk(base.offset(2, 1, p.z - base.z - 1));
    const item = b.inventory.items().find((i) => i.name === name);
    if (!item) throw Error("missing " + name);
    await runControlAction(b, () => b.equip(item, "hand"), { cleanup: "use" });
    s.check();
    const support = b.blockAt(p.offset(0, -1, 0));
    if (!support) throw Error("workstation support missing");
    await b.lookAt(p.offset(0.5, 0.5, 0.5), true);
    await delay(140);
    await runControlAction(b, () => b.placeBlock(support, new Vec3(0, 1, 0)), { cleanup: "use" });
    await delay(350);
    if (home.read(p) !== name) throw Error("placement unconfirmed");
    console.log("PLACED", name, xyz(p));
  }
  async function place(p: Vec3, name: string) {
    return safeTask(() => placeInner(p, name));
  }
  const bank = home.life.bank;
  const spendable = () => reserved ? freeStock(bank, reserved) : bank;
  const unavailable = new Set<string>();
  s.choosePlanks = (quantity: number) => {
    const inv = inventory(b);
    for (const w of [wood, ...woodSpecies]) {
      if ((inv[w + "_planks"] ?? 0) >= quantity) return w + "_planks";
    }
    const withPlanks = plankSpecies(inv);
    if (withPlanks) return withPlanks + "_planks";
    const withLogs = logSpecies(inv);
    if (withLogs) return withLogs + "_planks";
    return wood + "_planks";
  };
  async function ensurePlanks(need = 2) {
    let guard = 0;
    while (anyPlanks() < need && guard++ < 8) {
      const sp = logSpecies();
      if (!sp) break;
      s.wood = sp;
      await s.craft(sp + "_planks");
    }
    return anyPlanks() >= need;
  }
  async function ensureSticks(need = 2) {
    let guard = 0;
    while (s.count("stick") < need && guard++ < 8) {
      let sp = woodSpecies.find((w) => s.count(w + "_planks") >= 2);
      if (!sp) {
        const logs = logSpecies();
        if (logs) {
          s.wood = logs;
          await s.craft(logs + "_planks");
          sp = woodSpecies.find((w) => s.count(w + "_planks") >= 2);
        }
      }
      if (!sp) {
        if (anyPlanks() >= 2) break;
        if (!(await ensurePlanks(2))) break;
        sp = woodSpecies.find((w) => s.count(w + "_planks") >= 2);
      }
      if (!sp) break;
      s.wood = sp;
      await craft("stick");
    }
    return s.count("stick") >= need;
  }
  const soilPattern = /^(grass_block|dirt|podzol|rooted_dirt|coarse_dirt|mycelium)$/;
  const logNamePattern = /^(oak|spruce|birch|jungle|acacia|dark_oak)_log$/;
  const rawMeatPattern = /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/;
  const cookedFrom: Record<string, string> = {
    beef: "cooked_beef",
    porkchop: "cooked_porkchop",
    mutton: "cooked_mutton",
    chicken: "cooked_chicken",
    rabbit: "cooked_rabbit",
    cod: "cooked_cod",
    salmon: "cooked_salmon",
  };
  const bestWeapon = () => {
    const score = (name: string) => {
      const [tier, kind] = name.split("_");
      const tiers = [
        "netherite",
        "diamond",
        "iron",
        "stone",
        "golden",
        "wooden",
      ].indexOf(tier);
      const kinds: Record<string, number> = { sword: 30, axe: 20, pickaxe: 10 };
      return (kinds[kind] ?? 0) + (10 - tiers);
    };
    return b.inventory
      .items()
      .filter((i) => /^(netherite|diamond|iron|stone|golden|wooden)_(sword|axe|pickaxe)$/.test(i.name) && durable(i))
      .sort((a, c) => score(c.name) - score(a.name))[0];
  };
  async function cookRaw() {
    const kinds = Object.keys(cookedFrom).filter((n) => s.count(n) > 0);
    if (!kinds.length) return 0;
    const fuel =
      s.count("coal") +
      s.count("charcoal") +
      anyPlanks() +
      anyLogs() +
      Math.floor(s.count("stick") / 2);
    if (!fuel) return 0;
    if (b.entity.position.distanceTo(base) > 10) await home.returnHome(state);
    await enter();
    if(!rebuilding)await walkInside();
    await emptyHand();
    s.furnaceSite = homeFurnace();
    let cooked = 0;
    for (const raw of kinds) {
      for(let attempts=0; s.count(raw)>0 && cooked<6 && attempts<10; attempts++) {
        s.check();
        const before=s.count(cookedFrom[raw]);
        await s.smelt(cookedFrom[raw], raw);
        cooked+=Math.max(0,s.count(cookedFrom[raw])-before);
      }
    }
    console.log("COOKED", cooked, inventory(b));
    return cooked;
  }
  // A badly hurt bot with no food cannot heal above the natural-regeneration
  // threshold (food 18) and the normal health >=15 hunting rule deadlocks it.
  // Allow a cautious emergency hunt with armor/weapon until food is found.
  const emergencyHuntHealth = () =>
    b.inventory
      .items()
      .some((i) => food.has(i.name) || i.name === "rotten_flesh")
      ? 15
      : 8;
  async function huntAnimals(targetKills = 2, local = false, minHealth = 15) {
    const huntCheck = () => {
      s.check();
      if (dusk(b.time.timeOfDay) || b.health < minHealth)
        throw Error("unsafe hunt");
    };
    huntCheck();
    if (!local) {
      if (insideRoom()) await leaveRoom();
      else if (b.entity.position.y < base.y) await home.returnHome(state);
    }
    const weapon = bestWeapon();
    if (!weapon && !local && b.health < 16) throw Error("no weapon to hunt");
    const huntable = /^(cow|pig|sheep|chicken|rabbit|mooshroom)$/;
    const meatCount = () =>
      b.inventory
        .items()
        .filter((i) => rawMeatPattern.test(i.name))
        .reduce((n, i) => n + i.count, 0);
    const before = meatCount();
    let killed = 0;
    const end = Math.min(Date.now() + 75000, deadline);
    const roam = [[18,28],[42,18],[62,10],[-19,26],[-19,-24],[21,2],[-28,38]].map(([dx,dz]) => [base.x+dx,base.z+dz]).filter(
      ([x, z]) =>
        inside(s.z.travel, new Vec3(x, base.y, z)) &&
        !zones.protected.some((box) => inside(box, new Vec3(x, base.y, z))),
    );
    let roamIndex = local ? roam.length : 0;
    const missed = new Set<number>();
    for (
      let attempt = 0;
      attempt < 10 && killed < targetKills && Date.now() < end;
      attempt++
    ) {
      huntCheck();
      if (b.food < 12 && selectFood(b)) await s.eat();
      let animals = Object.values(b.entities)
        .filter(
          (e) =>
            e !== b.entity &&
            e.isValid &&
            !missed.has(e.id) &&
            e.position &&
            huntable.test(e.name ?? "") &&
            (journey.delays.get("animal:" + e.id) ?? 0) <= Date.now() &&
            e.position.distanceTo(b.entity.position) < 48 &&
            inside(s.z.travel, e.position) &&
            !zones.protected.some((box) => inside(box, e.position)),
        )
        .sort(
          (a, c) =>
            a.position.distanceTo(b.entity.position) -
            c.position.distanceTo(b.entity.position),
        );
      if (!animals.length && roamIndex < roam.length) {
        const [x, z] = roam[journey.hunt++ % roam.length];
        roamIndex++;
        try {
          await walkWithSupervisor(
            new pf.goals.GoalNearXZ(x, z, 3),
            () => huntCheck(),
            {
              acceptPath: dryPath,
              searchMs: 450,
              timeoutMs: 18000,
              log: (...a) => console.log("WALK", ...a),
            },
            "hunt",
          );
        } catch (error) {
          if (/stopped|outside zone/.test(String(error))) throw error;
        }
        await delay(350);
        animals = Object.values(b.entities)
          .filter(
            (e) =>
              e !== b.entity &&
              e.isValid &&
              !missed.has(e.id) &&
              e.position &&
              huntable.test(e.name ?? "") &&
              (journey.delays.get("animal:" + e.id) ?? 0) <= Date.now() &&
              e.position.distanceTo(b.entity.position) < 48 &&
              inside(s.z.travel, e.position) &&
              !zones.protected.some((box) => inside(box, e.position)),
          )
          .sort(
            (a, c) =>
              a.position.distanceTo(b.entity.position) -
              c.position.distanceTo(b.entity.position),
          );
      }
      const animal = animals[0];
      if (!animal) {
        if (local) break;
        continue;
      }
      const prior = meatCount();
      missed.add(animal.id);
      journey.delays.set("animal:" + animal.id, Date.now() + 90000);
      const tool = bestWeapon() ?? weapon;
      if (tool && (!b.heldItem || b.heldItem.slot !== tool.slot))
        await runControlAction(b, () => b.equip(tool, "hand"), { cleanup: "use" });
      try {
        await walkWithSupervisor(
          new pf.goals.GoalNear(
            animal.position.x,
            animal.position.y,
            animal.position.z,
            2,
          ),
          () => huntCheck(),
          {
            acceptPath: dryPath,
            searchMs: 450,
            timeoutMs: 15000,
            log: (...a) => console.log("WALK", ...a),
          },
          "hunt",
        );
      } catch (error) {
        if (/stopped|outside zone/.test(String(error))) throw error;
      }
      const chaseUntil = Math.min(end, Date.now() + 8000);
      let nextHit = 0;
      while (
        animal.isValid &&
        !protectedAt(animal.position) &&
        Date.now() < chaseUntil
      ) {
        huntCheck();
        const dist = animal.position.distanceTo(b.entity.position);
        if (dist > 2.85) {
          try {
            await walkWithSupervisor(
              new pf.goals.GoalNear(
                animal.position.x,
                animal.position.y,
                animal.position.z,
                1.5,
              ),
              () => huntCheck(),
              { acceptPath: dryPath, searchMs: 450, timeoutMs: 2200 },
              "hunt",
            );
          } catch (error) {
            huntCheck();
            break;
          }
          await delay(80);
          continue;
        }
        b.clearControlStates();
        await b.lookAt(
          animal.position.offset(0, (animal.height ?? 1) * 0.85, 0),
          true,
        );
        const now = Date.now();
        if (now >= nextHit && b.entityAtCursor(3) === animal) {
          b.attack(animal);
          nextHit = now + (tool?.name.endsWith("_axe") ? 1100 : 650);
          console.log("HUNT_HIT", animal.name, Math.round(animal.health ?? 0));
        }
        await delay(70);
      }
      if (animal.isValid && meatCount() === prior) continue;
      if (!animal.isValid) killed++;
      await delay(450);
      for (let pick = 0; pick < 8 && meatCount() <= prior; pick++) {
        if (!animal.isValid) killed = Math.max(killed, 1);
        const drop = b.nearestEntity(
          (e) =>
            e.name === "item" &&
            e.position.distanceTo(b.entity.position) < 12 &&
            rawMeatPattern.test(e.getDroppedItem()?.name ?? ""),
        );
        if (!drop) {
          await delay(250);
          continue;
        }
        try {
          await walkWithSupervisor(
            new pf.goals.GoalNear(
              drop.position.x,
              drop.position.y,
              drop.position.z,
              0.8,
            ),
            () => huntCheck(),
            { acceptPath: dryPath, searchMs: 450, timeoutMs: 4000 },
            "hunt",
          );
        } catch (error) {
          if (/stopped|outside zone/.test(String(error))) throw error;
        }
        await delay(350);
      }
      if (meatCount() >= before + 4) break;
    }
    await delay(300);
    const gained = meatCount() - before;
    console.log("HUNT", killed, gained, inventory(b));
    if (gained <= 0) throw Error("no meat from hunt");
    return gained;
  }
  async function collectSand(target = 8) {
    if (insideRoom()) await leaveRoom();
    else if (b.entity.position.y < base.y - 5) await home.returnHome(state);
    const before = s.count("sand");
    // Dry-top shoreline sand is safe to take from land; collectBlockDrop uses
    // the shoreline-aware reachability check. The older s.collect path rejects
    // any block touching water and used to stall the cottage glass supply.
    try {
      await collectBlockDrop(
        "sand",
        "sand",
        before + target,
        (p: Vec3) => permitted(zones, p, "quarry") && !inside(s.z.build, p),
      );
    } catch (error) {
      if (s.count("sand") <= before)
        console.log("SAND_DRY_SKIP", String(error).slice(0, 120));
    }
    if (s.count("sand") > before) {
      console.log("SAND", before, s.count("sand"));
      return;
    }
    const oldHarvest = s.canHarvestAt;
    const oldRadius = s.radius;
    s.canHarvestAt = (p: Vec3) =>
      permitted(zones, p, "quarry") && !inside(s.z.build, p);
    s.radius = 40;
    try {
      for (let i = 0; i < 40 && s.count("sand") < before + target; i++) {
        s.check();
        if (b.food < 16) await s.eat();
        if (b.food < 10) throw Error("food depleted");
        const count = s.count("sand");
        await s.collect("sand");
        if (s.count("sand") === count) break;
      }
    } finally {
      s.canHarvestAt = oldHarvest;
      s.radius = oldRadius;
    }
    console.log("SAND", before, s.count("sand"));
    if (s.count("sand") <= before)
      throw Error("no reachable dry sand in reviewed quarry");
  }

  // Gather blocks that drop a different item (clay -> clay_ball) or generic
  // surface materials in reviewed quarry zones. Keeps a per-block skip cache
  // so one unreachable shore block cannot block the whole acquisition slice.
  async function collectBlockDrop(
    blockName: string,
    itemName: string,
    targetCarried: number,
    allowed: (p: Vec3) => boolean = (p) =>
      permitted(zones, p, "quarry") && !inside(s.z.build, p),
    range = 48,
    origin: Vec3 = pos(state.site.marker),
  ) {
    if (insideRoom()) await leaveRoom();
    else if (!journey.trip && b.entity.position.y < base.y - 5) await home.returnHome(state);
    const count = () =>
      b.inventory
        .items()
        .filter((i) => i.name === itemName)
        .reduce((n, i) => n + i.count, 0);
    const before = count();
    const id = b.registry.blocksByName[blockName]?.id;
    if (id == null) throw Error("unknown block " + blockName);
    const faces = [
      new Vec3(1, 0, 0),
      new Vec3(-1, 0, 0),
      new Vec3(0, 0, 1),
      new Vec3(0, 0, -1),
      new Vec3(0, 1, 0),
    ];
    const startedAt = Date.now();
    for (
      let round = 0;
      round < 20 && !dusk(b.time.timeOfDay) &&
      count() < targetCarried &&
      Date.now() - startedAt < 45000;
      round++
    ) {
      s.check();
      if (b.food < 16) await s.eat();
      if (b.food < 10 && !["wheat_seeds", "melon_slice"].includes(itemName)) throw Error("food depleted");
      const candidates = b.findBlocks({
        point: origin,
        matching: id,
        maxDistance: range,
        count: 64,
        useExtraInfo: (block) => {
          const p = block.position;
          if (!allowed(p)) return false;
          if ((houseSkipped.get("drop:" + p.toString()) ?? 0) > Date.now())
            return false;
          if (s.skipped.get(p.toString()) && (s.skipped.get(p.toString()) ?? 0) > Date.now())
            return false;
          // Dry-top shoreline sand/clay is safe to take while standing on
          // land next to water; only reject lava beside it and blocks whose
          // top is submerged. Pathfinder already keeps the feet out of water.
          return (
            faces.some((d) => air(home.read(p.plus(d)))) &&
            !["water", "lava"].includes(home.read(p.offset(0, 1, 0)) ?? "") &&
            !directions.some(
              (d) => home.read(p.plus(d)) === "lava",
            ) &&
            !["water", "lava"].includes(home.read(p) ?? "")
          );
        },
      });
      candidates.sort(
        (a, c) =>
          a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
      );
      if (!candidates.length) {
        console.log("GATHER_NONE", blockName, count(), targetCarried);
        break;
      }
      const p = candidates[0];
      try {
        const walkMs = Math.min(
          24000,
          Math.max(6000, Math.ceil(b.entity.position.distanceTo(p) * 180)),
        );
        await walkWithSupervisor(
          new pf.goals.GoalLookAtBlock(p, b.world, { reach: 4.1 }),
          () => s.check(),
          { acceptPath: dryPath, timeoutMs: walkMs, log: (...a) => console.log("WALK", ...a) },
          "gather",
        );
        s.check();
        const block = b.blockAt(p);
        if (!block || block.name !== blockName) throw Error("block changed");
        const tool = b.pathfinder.bestHarvestTool(block);
        if (tool) await runControlAction(b, () => b.equip(tool, "hand"), { cleanup: "use" });
        await b.lookAt(p.offset(0.5, 0.5, 0.5), true);
        await delay(120);
        if (!b.canDigBlock(block)) throw Error("cannot dig " + blockName);
        const beforeDig = count();
        await runControlAction(b, () => b.dig(block, true, "raycast"), { cleanup: "dig" });
        await delay(300);
        if (!air(home.read(p))) throw Error("dig rejected " + blockName);
        for (let tries = 0; tries < 18 && count() < targetCarried; tries++) {
          const drop = b.nearestEntity(
            (e) =>
              e.name === "item" &&
              e.position.distanceTo(p) < 5 &&
              e.getDroppedItem()?.name === itemName,
          );
          if (!drop) {
            if (tries > 4) break;
            await delay(160);
            continue;
          }
          const dest = drop.position.floored();
          if (
            inside(s.z.travel, dest) &&
            (air(home.read(dest)) || home.read(dest) === itemName)
          ) {
            try {
              await walk(dest, 0);
            } catch {}
          }
          await delay(220);
          if (count() > before) break;
        }
        if (count() <= beforeDig) {
          houseSkipped.set("drop:" + p.toString(), Date.now() + 120000);
          console.log("GATHER_MISS", blockName, xyz(p));
        } else console.log("GATHER", blockName, itemName, count());
      } catch (error) {
        houseSkipped.set("drop:" + p.toString(), Date.now() + 120000);
        console.log(
          "GATHER_SKIP",
          blockName,
          xyz(p),
          String(error).slice(0, 120),
        );
        await delay(100);
      }
    }
    console.log("GATHERED", blockName, itemName, before, count());
    if (count() <= before)
      throw Error("no reachable " + blockName + " in reviewed area");
  }

  async function harvestTree(preferred?: string, wild = false, scouted = false): Promise<void> {
    return withLease("dig", "timber", (lease) =>
      harvestTreeOnLease(preferred, wild, scouted, lease),
    );
  }
  async function harvestTreeOnLease(
    preferred?: string,
    wild = false,
    scouted = false,
    lease?: ControlLease,
  ): Promise<void> {
    if (insideRoom()) await leaveRoom();
    if (Date.now() >= deadline) return;
    const skipped = s.skipped;
    const protectedCells = cabinCellKeys(state);
    const isProtectedCell = (p: Vec3) =>
      protectedCells.has(`${p.x},${p.y},${p.z}`);
    const roots: { root: Vec3; species: string }[] = [];
    for (const species of preferred ? [preferred] : woodSpecies) {
      const logId = b.registry.blocksByName[species + "_log"]?.id;
      if (logId == null) continue;
      const allowedRoot = (p: Vec3) =>
        !isProtectedCell(p) && (
          wild
            ? wildNatural(p) &&
              Math.abs(p.y - b.entity.position.y) <= 24
            : inside(s.z.travel, p) && permitted(zones, p, "forest")
        );
      const searchPoint = b.entity.position;
      const searchRadius = wild ? 32 : 64;
      const found = b.findBlocks({
        point: searchPoint,
        matching: logId,
        maxDistance: searchRadius,
        count: wild ? 128 : 64,
        useExtraInfo: (block) => {
          const p = block.position;
          return (
            allowedRoot(p) &&
            (skipped.get(p.toString()) ?? 0) <= Date.now()
          );
        },
      });
      for (const p of found) roots.push({ root: p, species });
      for (const bpos of memory.findBlocks(
        species + "_log",
        { x: searchPoint.x, y: searchPoint.y, z: searchPoint.z },
        searchRadius,
      )) {
        const p = new Vec3(bpos.x, bpos.y, bpos.z);
        if (
          home.read(p) === species + "_log" &&
          allowedRoot(p) &&
          (skipped.get(p.toString()) ?? 0) <= Date.now() &&
          !roots.some((r) => r.root.equals(p))
        )
          roots.push({ root: p, species });
      }
    }
    roots.sort(
      (a, c) =>
        a.root.distanceTo(b.entity.position) -
        c.root.distanceTo(b.entity.position),
    );
    let lastError: unknown;
    const tried = new Set<string>();
    for (const { root, species } of roots) {
      s.check();
      if(wild && dusk(b.time.timeOfDay)) throw Error("dusk");
      if(tried.size>=12 || Date.now()>deadline) break;
      if ((skipped.get(root.toString())??0)>Date.now()) continue;
      const logName = species + "_log";
      const leafName = species + "_leaves";
      const comp: Vec3[] = [];
      const seen = new Set<string>([root.toString()]);
      const queue: Vec3[] = [root];
      while (queue.length && comp.length < 96) {
        const v = queue.shift()!;
        if (home.read(v) !== logName) continue;
        comp.push(v);
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++)
            for (let dz = -1; dz <= 1; dz++) {
              if (!dx && !dy && !dz) continue;
              const n = v.offset(dx, dy, dz);
              const key = n.toString();
              if (seen.has(key)) continue;
              if (home.read(n) === logName) {
                seen.add(key);
                queue.push(n);
              }
            }
      }
      if (!comp.length || comp.length >= 96) {
        for(const v of comp) skipped.set(v.toString(),Date.now()+600000);
        console.log("TREE_SKIP", xyz(root), "component");
        continue;
      }
      const compKey = [...comp].map((p) => p.toString()).sort().join("|");
      if (tried.has(compKey)) continue;
      tried.add(compKey);
      if (comp.some(isProtectedCell)) {
        for (const v of comp)
          skipped.set(v.toString(), Date.now() + 600000);
        console.log("TREE_SKIP", xyz(root), "cabin");
        continue;
      }
      const baseLog = comp.reduce((a, c) =>
        c.y < a.y || (c.y === a.y && c.x < a.x) ? c : a,
      );
      if(wild && !/^(dirt|grass_block|podzol|rooted_dirt|coarse_dirt|moss_block)$/.test(home.read(baseLog.offset(0,-1,0))??"")) {
        for(const v of comp) skipped.set(v.toString(),Date.now()+600000);
        continue;
      }
      let standY = baseLog.y;
      for (let y = baseLog.y - 1; y >= baseLog.y - 14; y--) {
        const name = home.read(new Vec3(baseLog.x, y, baseLog.z)) ?? "";
        if (
          name &&
          name !== "air" &&
          !/_(log|leaves)$/.test(name) &&
          name !== "vine" &&
          name !== "water"
        ) {
          standY = y + 1;
          break;
        }
      }
      const anchor = new Vec3(baseLog.x, standY, baseLog.z);
      const reachableTop = Math.max(...comp.map((v) => v.y)) + 0.5;
      // One boost block raises the eye by at most one block. Isolated canopy
      // logs high above the ground are leftovers of earlier cuts, not trees.
      if (reachableTop - (anchor.y + 1.62) > 5.3) {
        for (const v of comp) skipped.set(v.toString(), Date.now() + 600000);
        console.log("TREE_SKIP", xyz(anchor), "too high");
        continue;
      }
      let ok = true;
      for (const v of comp) {
        if (
          wild
            ? !wildNatural(v)
            : !permitted(zones, v, "forest") ||
              !inside(s.z.travel, v) ||
              !inside(s.z.mine, v)
        ) {
          ok = false;
          break;
        }
        for (let dx = -1; dx <= 1 && ok; dx++)
          for (let dy = -1; dy <= 1 && ok; dy++)
            for (let dz = -1; dz <= 1; dz++) {
              const n = v.offset(dx, dy, dz);
              if (
                logNamePattern.test(home.read(n) ?? "") &&
                !comp.some((c) => c.equals(n))
              ) {
                ok = false;
                break;
              }
            }
      }
      if (!ok) {
        for (const v of comp) skipped.set(v.toString(), Date.now() + 300000);
        console.log("TREE_SKIP", xyz(anchor), "bounds");
        continue;
      }
      const leavesId = b.registry.blocksByName[leafName]?.id;
      const natural =
        leavesId != null &&
        comp.some(
          (v) =>
            b.findBlocks({
              point: v,
              matching: leavesId,
              maxDistance: 4,
              count: 1,
              useExtraInfo: (block) =>
                block.getProperties().persistent === false,
            }).length > 0,
        );
      if (!natural) {
        for(const v of comp) skipped.set(v.toString(),Date.now()+600000);
        console.log("TREE_SKIP", xyz(anchor), "leaves");
        continue;
      }
      const stands: pf.goals.Goal[] = [];
      for (const d of directions)
        for (let dy = -1; dy <= 2; dy++) {
          const stand = anchor.plus(d).offset(0, dy, 0);
          if (inside(s.z.travel, stand) && !protectedAt(stand) &&
              air(home.read(stand)) && air(home.read(stand.offset(0, 1, 0))) &&
              solidFloor(stand.offset(0, -1, 0)))
            stands.push(new pf.goals.GoalBlock(...xyz(stand)));
        }
      const goals = new pf.goals.GoalCompositeAny(stands);
      if (!stands.length || !(await s.reachable(goals, true, 2500))) {
        console.log("TREE_SKIP", xyz(anchor), "path");
        for (const v of comp) skipped.set(v.toString(), Date.now() + 120000);
        continue;
      }
      let tempBlock: Vec3 | undefined;
      let boostName: string | undefined;
      try {
        console.log("TREE_TRY", xyz(anchor), comp.length);
        await s.go(goals, Math.max(1000, Math.min(12000, deadline - Date.now())), 2500);
        const maxCenterY = Math.max(...comp.map((v) => v.y)) + 0.5;
        if (maxCenterY - (anchor.y + 1.62) > 4.3) {
          const item = b.inventory
            .items()
            .find((i) => ["cobblestone", "dirt"].includes(i.name));
          if (item) {
            for (const d of [
              new Vec3(1, 0, 0),
              new Vec3(-1, 0, 0),
              new Vec3(0, 0, 1),
              new Vec3(0, 0, -1),
            ]) {
              const cell = anchor.plus(d);
              if (!inside(s.z.travel, cell) || !(wild ? wildNatural(cell) : permitted(zones, cell, "forest")))
                continue;
              const below = home.read(cell.offset(0, -1, 0)) ?? "";
              if (!/^(grass_block|dirt|stone|gravel|sand|podzol|coarse_dirt)$/.test(below))
                continue;
              const cellName = home.read(cell) ?? "";
              if (
                !["air", "short_grass", "fern"].includes(cellName) ||
                !air(home.read(cell.offset(0, 1, 0)))
              )
                continue;
              try {
                if (cellName !== "air") {
                  const plant = b.blockAt(cell);
                  if (plant) await runControlAction(b, () => b.dig(plant, true), { cleanup: "dig" });
                }
                await s.go(
                  new pf.goals.GoalNear(cell.x + 0.5, anchor.y, cell.z + 0.5, 1.5),
                );
                await runControlAction(b, () => b.equip(item, "hand"), { cleanup: "use" });
                s.check();
                const support = b.blockAt(cell.offset(0, -1, 0));
                if (!support) continue;
                await b.lookAt(support.position.offset(0.5, 1, 0.5), true);
                await delay(120);
                await runControlAction(b, () => b.placeBlock(support, new Vec3(0, 1, 0)), { cleanup: "use" });
                await delay(250);
                if (home.read(cell) === item.name) {
                  boostName = item.name;
                  tempBlock = cell;
                  console.log("TREE_BOOST", xyz(cell));
                  break;
                }
              } catch (error) {
                console.log("TREE_BOOST_SKIP", xyz(cell), String(error));
              }
            }
          }
        }
        const beforeLogs = s.count(logName);
        let harvested = 0;
        let missed = 0;
        const sorted = [...comp].sort(
          (a, c) => a.y - c.y || a.distanceTo(anchor) - c.distanceTo(anchor),
        );
        for (const v of sorted) {
          s.check();
          const closeThreat = Object.values(b.entities).some((e: any) =>
            e.isValid &&
            /^(creeper|zombie|drowned|skeleton|spider|witch|pillager|vindicator|ravager|enderman|slime|phantom)$/.test(e.name ?? "") &&
            e.position.distanceTo(b.entity.position) < (e.name === "creeper" ? 15 : 10),
          );
          if (closeThreat) throw Error("threat during tree");
          if (b.food < 16) await s.eat();
          if (b.food < 10) throw Error("food depleted");
          if(wild && dusk(b.time.timeOfDay)) throw Error("dusk");
          const block = b.blockAt(v);
          if (!block || block.name !== logName) {
            if (air(home.read(v))) continue;
            throw Error("tree changed");
          }
          const center = v.offset(0.5, 0.5, 0.5);
          let eye = b.entity.position.offset(0, 1.62, 0);
          if (eye.distanceTo(center) > 4.4 || !b.canSeeBlock(block)) {
            try {
              await s.go(new pf.goals.GoalNear(v.x, anchor.y, v.z, 1));
            } catch {}
          }
          eye = b.entity.position.offset(0, 1.62, 0);
          if (eye.distanceTo(center) > 4.4 && tempBlock) {
            try {
              await s.go(
                new pf.goals.GoalNear(
                  tempBlock.x + 0.5,
                  tempBlock.y + 1,
                  tempBlock.z + 0.5,
                  0.3,
                ),
              );
            } catch {}
          }
          eye = b.entity.position.offset(0, 1.62, 0);
          if (eye.distanceTo(center) > 4.4) {
            missed++;
            console.log("TREE_LOG_FAR", xyz(v), eye.distanceTo(center));
            continue;
          }
          let reached = false;
          for (let attempt = 0; attempt < 24; attempt++) {
            s.check();
            await b.lookAt(center, true);
            await delay(100);
            const hit = b.blockAtCursor(4.5);
            if (hit?.position.equals(v)) {
              reached = true;
              break;
            }
            if (
              hit &&
              (wild
                ? wildNatural(hit.position)
                : permitted(zones, hit.position, "forest") &&
                  inside(s.z.mine, hit.position)) &&
              ((hit.name === leafName && hit.getProperties().persistent === false) || hit.name === "vine") &&
              b.canDigBlock(hit)
            ) {
              try {
                await runControlAction(b, () => b.dig(hit, true, "raycast"), { cleanup: "dig" });
              } catch {}
              await delay(120);
              continue;
            }
            const dir = b.entity.position.offset(0, 1.62, 0).minus(center);
            const aim =
              Math.abs(dir.x) > Math.abs(dir.z)
                ? center.offset(Math.sign(dir.x) * 0.49, 0, 0)
                : center.offset(0, 0, Math.sign(dir.z) * 0.49);
            await b.lookAt(aim, true);
            await delay(100);
            const hit2 = b.blockAtCursor(4.5);
            if (hit2?.position.equals(v)) {
              reached = true;
              break;
            }
            await delay(80);
          }
          if (!reached) {
            missed++;
            console.log("TREE_LOG_BLOCKED", xyz(v));
            continue;
          }
          const tool = b.pathfinder.bestHarvestTool(b.blockAt(v)!);
          if (tool) await runControlAction(b, () => b.equip(tool, "hand"), { cleanup: "use" });
          s.check();
          if (home.read(v) !== logName) continue;
          await runControlAction(b, () => b.dig(b.blockAt(v)!, true, "raycast"), { cleanup: "dig" });
          await delay(250);
          if (!air(home.read(v))) {
            missed++;
            console.log("TREE_DIG_FAILED", xyz(v));
            continue;
          }
          memory.setBlock(v.x, v.y, v.z, home.read(v));
          harvested++;
          await delay(350);
        }
        // Pick up log drops before any temporary block cleanup. High logs drop
        // at their own height and need a moment to fall down the cleared trunk;
        // walking into the canopy cell itself would fail on unsupported air.
        await delay(500);
        const pickupEnd = Math.max(deadline, Date.now() + 6000);
        const dropTries = new Map<number, number>();
        const missedDrops = new Set<number>();
        const findLogDrop = () =>
          Object.values(b.entities)
            .filter(
              (e: any) =>
                e?.isValid !== false &&
                !missedDrops.has(e.id) &&
                e.getDroppedItem?.()?.name === logName &&
                e.position.distanceTo(anchor) < 12,
            )
            .sort(
              (a: any, c: any) =>
                a.position.distanceTo(b.entity.position) -
                c.position.distanceTo(b.entity.position),
            )[0];
        for (let pick = 0; pick < 24 && Date.now() < pickupEnd; pick++) {
          const drop = findLogDrop();
          if (!drop) {
            if (s.count(logName) - beforeLogs >= harvested) break;
            await delay(250);
            continue;
          }
          const tries = (dropTries.get(drop.id) ?? 0) + 1;
          dropTries.set(drop.id, tries);
          if (tries === 1)
            console.log("TREE_DROP", drop.getDroppedItem?.()?.name ?? "item", xyz(drop.position).join(","));
          const at = drop.position.floored();
          const floor = home.read(at.offset(0, -1, 0)) ?? "";
          const standable =
            inside(s.z.travel, at) &&
            air(home.read(at)) &&
            air(home.read(at.offset(0, 1, 0))) &&
            floor &&
            !["water", "lava"].includes(floor);
          try {
            if (standable)
              await s.go(new pf.goals.GoalBlock(...xyz(at)), 3000, 800);
            else
              await s.go(
                new pf.goals.GoalNear(drop.position.x, anchor.y, drop.position.z, 0.8),
                3000,
                800,
              );
          } catch (error) {
            s.check();
            console.log("TREE_DROP_SKIP", String(error).slice(0, 120));
          }
          // A drop still falling through the cleared trunk disappears once it
          // reaches pickup range; keep waiting there before calling it lost.
          for (let wait = 0; wait < 5 && drop.isValid && Date.now() < pickupEnd; wait++)
            await delay(300);
          if (drop.isValid && tries >= 3) {
            missedDrops.add(drop.id);
            console.log("TREE_DROP_LOST", xyz(drop.position).join(","));
          }
        }
        if (tempBlock) {
          try {
            await s.go(new pf.goals.GoalNear(...xyz(anchor), 2));
            const tb = b.blockAt(tempBlock);
            if (tb && tb.name === boostName) {
              const tool = b.pathfinder.bestHarvestTool(tb);
              if (tool) await runControlAction(b, () => b.equip(tool, "hand"), { cleanup: "use" });
              await b.lookAt(tempBlock.offset(0.5, 0.5, 0.5), true);
              await delay(100);
              if (
                b.canDigBlock(tb) &&
                b.blockAtCursor(4.5)?.position.equals(tempBlock)
              )
                await runControlAction(b, () => b.dig(tb, true, "raycast"), { cleanup: "dig" });
            }
            await delay(300);
            console.log("TREE_BOOST_CLEAN", xyz(tempBlock), home.read(tempBlock));
          } catch (error) {
            console.log("TREE_BOOST_CLEAN_SKIP", String(error));
          }
        }
        const collected = s.count(logName) - beforeLogs;
        console.log("TREE_DONE", xyz(anchor), species, harvested, missed);
        if (harvested === 0) throw Error("no logs harvested");
        if (collected < harvested)
          throw Error(`log drops not collected (${collected}/${harvested})`);
        return;
      } catch (error) {
        s.check();
        lastError = error;
        for (const v of comp) skipped.set(v.toString(), Date.now() + 300000);
        console.log("TREE_FAILED", xyz(anchor), species, String(error));
        if (tempBlock) {
          try {
            const tb = b.blockAt(tempBlock);
            if (tb && tb.name === boostName) {
              const tool = b.pathfinder.bestHarvestTool(tb);
              if (tool) await runControlAction(b, () => b.equip(tool, "hand"), { cleanup: "use" });
              await b.lookAt(tempBlock.offset(0.5, 0.5, 0.5), true);
              if (b.canDigBlock(tb)) await runControlAction(b, () => b.dig(tb, true, "raycast"), { cleanup: "dig" });
            }
          } catch {}
        }
        if (insideRoom()) await leaveRoom();
      }
    }
    if (!wild && !scouted && !dusk(b.time.timeOfDay) && !s.threat() &&
        b.food >= 12 && Date.now() + 4000 < deadline) {
      const here = b.entity.position.floored();
      for (const d of directions) {
        const target = here.plus(d.scaled(32));
        const key = "timber-scout:" + Math.floor(target.x / 16) + ":" + Math.floor(target.z / 16);
        if (!permitted(zones, target, "forest") || !inside(s.z.travel, target) ||
            (journey.delays.get(key) ?? 0) > Date.now()) continue;
        journey.delays.set(key, Date.now() + 180000);
        const goal = new pf.goals.GoalNearXZ(target.x, target.z, 4);
        try {
          await s.go(goal, Math.min(8000, deadline - Date.now()), 2000);
        } catch (error) {
          s.check();
          lastError = error;
          break;
        }
        return harvestTree(preferred, wild, true);
      }
    }
    if (Date.now() >= deadline) return;
    throw lastError instanceof Error
      ? lastError
      : Error("no isolated reachable tree in reviewed forest");
  }

  async function storeGoodsInner(reserve = false, pantryOnly = false) {
    return withLease("window", "storage", (lease) =>
      storeGoodsInnerOnLease(reserve, pantryOnly, lease),
    );
  }
  async function storeGoodsInnerOnLease(
    reserve = false,
    pantryOnly = false,
    lease?: ControlLease,
  ) {
    home.life.inventoryKnown = false;
    await enter();
    refreshChests();
    const keep: Record<string, number> = {
      cobblestone: Math.max(12, home.life.status().stoneTarget),
      coal: 8, charcoal: 8,
      diamond: reserve ? 0 : 35,
      raw_iron: reserve ? 0 : 35,
      iron_ingot: reserve ? 0 : 35,
      wheat_seeds: 64, wheat: 12, bread: pantryOnly ? fieldMeals : 16, rotten_flesh: 4,
      stone_pickaxe: 3, torch: 24, ladder: 8,
    };
    for (const species of woodSpecies) {
      keep[species + "_log"] = species + "_log" === beamLog ? 0 : 4;
      keep[species + "_planks"] = 16;
    }
    const goods = new Set([
      "cocoa_beans", "wheat_seeds", "dirt", "gravel", "granite", "andesite",
      "diorite", "polished_diorite", "white_concrete", "stripped_spruce_log",
      "stripped_dark_oak_log", "gold_nugget", "cobbled_deepslate", "raw_gold", "gold_ingot",
      "lapis_lazuli", "emerald", "redstone", "diamond", "raw_copper", "copper_ingot",
      "cobblestone", "coal", "charcoal", "raw_iron", "iron_ingot", "stone_pickaxe",
      "clay_ball", "clay", "sand", "ladder", "torch", "bone", "arrow", "wheat", "bread",
      ...woodSpecies.flatMap((w) => [w + "_door", w + "_log", w + "_planks", w + "_sapling"]),
      "white_wool", "white_bed", "granite_stairs", "granite_wall", "string", "feather", "leather", "flint", "tuff", "calcite", "blackstone", "glass", "glass_pane",
      "bamboo", "glow_ink_sac", "ink_sac", "white_dye", "gray_dye", "rotten_flesh",
      "armadillo_scute", "dandelion", "bone_meal", "red_bed", "stone_hoe",
      "cobblestone_stairs", "cobblestone_slab", "cobblestone_wall",
      "stone_bricks", "stone_brick_stairs", "crafting_table", "oak_stairs", "oak_slab",
      "oak_trapdoor", "oak_fence", "oak_fence_gate", "oak_pressure_plate", "oak_sign", "oak_shelf",
      "jungle_stairs", "jungle_slab", "jungle_trapdoor", "jungle_fence", "spruce_stairs", "spruce_slab",
      "spruce_trapdoor", "spruce_fence", "spruce_fence_gate", "spruce_pressure_plate", "spruce_sign",
      "spruce_shelf", "birch_planks", "birch_slab", "birch_fence", "mangrove_planks", "mangrove_slab",
      "mangrove_trapdoor", "pale_oak_slab", "cobbled_deepslate", "cobbled_deepslate_stairs",
      "cobbled_deepslate_slab", "deepslate_bricks", "deepslate_brick_stairs", "deepslate_brick_slab",
      "polished_blackstone_bricks", "polished_blackstone_brick_stairs", "polished_blackstone_brick_slab",
      "oak_wood", "spruce_wood", "dark_oak_wood", "stripped_oak_wood", "stripped_oak_log", "chiseled_bookshelf", "barrel", "composter", "loom",
      "stonecutter", "bricks", "brick_stairs", "mud_bricks", "mud_brick_stairs", "mud_brick_wall",
      "flower_pot", "decorated_pot", "anvil", "lantern", "iron_chain", "lever", "stone_button",
    ]);
    const excess = (name: string) => order?.item === name ? 0 :
      Math.max(0, s.count(name) - (keep[name] ?? 0));
    const pending = () => (pantryOnly ? ["bread"] : [...goods]).filter((name) => excess(name) > 0);
    const receipts: Record<string, number> = {};
    const scanned = new Set<string>();
    const scan = async (p: Vec3) => {
      if (home.read(p) !== "chest" || !permitted(zones, p, "home"))
        throw Error("missing own chest");
      await chestAccess(p);
      await emptyHand();
      s.check();
      lease?.check();
      const chest = await openContainerLeased(b.blockAt(p)!);
      try {
        // Retiring chests are read for stock, but never refilled.
        const retiring=rebuilding && state.farmExclusion && inside(state.farmExclusion,p);
        const carriedItems = (): any[] =>
          typeof (chest as any).items === "function"
            ? ((chest as any).items() as any[])
            : (b.inventory.items() as any[]);
        for (const name of retiring?[]:pending()) {
          const it = carriedItems().find((i) => i.name === name);
          if (!it) continue;
          const contents = chest.containerItems();
          const capacity = storageCapacity(it, contents, chest.inventoryStart);
          const amount = Math.min(excess(name), capacity);
          if (amount <= 0) continue;
          try {
            await runControlAction(b, () => chest.deposit(it.type, it.metadata, amount), { cleanup: "window" });
            await delay(150);
          } catch (error) {
            s.check();
            console.log("STORE_FULL", xyz(p), name, String(error).slice(0, 80));
          }
        }
        const contents = chest.containerItems();
        for (const item of contents) receipts[item.name] = (receipts[item.name] ?? 0) + item.count;
        memory.noteContainer(...xyz(p), contents.map((i) => ({ name: i.name, count: i.count })), contents.length);
        scanned.add(p.toString());
      } finally {
        chest.close();
      }
      await delay(200);
    };
    for (const p of chests.slice()) {
      if ((journey.delays.get("chest-access:" + p) ?? 0) > Date.now()) continue;
      try { await scan(p); }
      catch (error) {
        s.check();
        journey.delays.set("chest-access:" + p, Date.now() + 120000);
        console.log("STORAGE_ACCESS_SKIP", xyz(p), String(error).slice(0, 100));
      }
    }
    if (scanned.size && scanned.size === chests.length) {
      for (const key of Object.keys(bank)) delete bank[key];
      Object.assign(bank, receipts);
    }
    // Full chests must not deadlock storage when one of the old chests is
    // temporarily sealed off by the replacement shell. Expand from any
    // scanned reachable chest while there are still excess goods to deposit.
    if (pending().length && (scanned.size > 0 || chests.length === 0) &&
        (journey.delays.get("chest") ?? 0) <= Date.now()) {
      refreshStations();
      journey.delays.set("chest", Date.now() + 30000);
      for (let attempt = 0; attempt < 3 && pending().length; attempt++) {
        const p = await expandStorage();
        if (!p) break;
        Object.assign(receipts, bank);
        await scan(p);
        for (const key of Object.keys(bank)) delete bank[key];
        Object.assign(bank, receipts);
      }
    }
    // Chests can be completely full and a replacement chest cannot always be
    // crafted (for example when no wood is available). The life planner sends
    // a bot with fewer than five free slots back to store/audit until space is
    // freed; without a release valve that becomes an endless store/audit loop.
    // Shed expendable surplus stacks until there is room to work again.
    if (!pantryOnly && b.inventory.emptySlotCount() < 5) {
      const drops = overflowDrops(
        b.inventory.items(),
        b.inventory.emptySlotCount(),
        5,
        order?.item,
        home.life.status().stoneTarget,
      );
      const dropped: string[] = [];
      for (const item of drops) {
        if (s.threat() || home.halted || b.currentWindow) break;
        s.check();
        try {
          await runControlAction(b, () => b.tossStack(item), { cleanup: "use" });
        } catch {
          break;
        }
        dropped.push(item.name);
        await delay(120);
      }
      if (dropped.length)
        console.log("STORAGE_OVERFLOW_DROP", dropped.length, dropped.join(","));
    }
    home.life.inventoryKnown = scanned.size>0 && scanned.size === chests.length;
    if (!home.life.inventoryKnown) home.life.failed("audit", "some storage inaccessible");
    const hasFood = b.inventory.items().some((i) => food.has(i.name) || i.name === "wheat") ||
      Object.entries(bank).some(([name, n]) => n > 0 && (food.has(name) || name === "wheat"));
    if (hasFood) home.life.pantryChanged();
    else if (home.life.inventoryKnown) home.life.notePantryEmpty(300000);
    if (pending().length) console.log("STORAGE_REMAINDER", pending().map((name) => [name, excess(name)]));
    return pending().length === 0 && home.life.inventoryKnown;
  }
  async function storeGoods(reserve = false, pantryOnly = false) {
    return safeTask(() => storeGoodsInner(reserve, pantryOnly));
  }

  let cuts = 0;
  let preferBranches = false;
  let collectingStone = false;
  const visited = new Set<string>();
  const skippedBranches = home.life.mineMemory.branches;
  const {
    survey: surveySkipped,
    faces: faceSkipped,
    caves: caveVisited,
  } = home.life.mineMemory;
  for (const map of [surveySkipped, faceSkipped, skippedBranches])
    for (const [key, until] of map) if (until <= Date.now()) map.delete(key);
  let caveProbe = false;
  const exposedScans = new Map<string, { origin: Vec3; at: number; targets: Vec3[] }>();
  let darkSteps = 0;
  let lastTorch: Vec3 | undefined;
  const mainDone = new Set<string>();
  const risk = home.life.risk;
  const dangerous = (p: Vec3) => risk.dangerous(p);
  const shallowNatural = (p: Vec3) => {
    if (!inside(s.z.mine, p) || !permitted(zones, p, "tunnel") || p.y > base.y + 3) return false;
    if (!inside(s.z.build, p)) return wildNatural(p);
    if (p.x >= base.x - 2 && p.x <= base.x + 6 && p.z >= base.z - 3 && p.z <= base.z + 8) return false;
    return ![pos(state.site.marker), ...(state.bed ? [pos(state.bed)] : []),
      ...(state.storage ?? []).map(pos), ...(state.farm ?? []).map(pos)]
      .some((v) => horizontal(v, p) < 1.5);
  };
  const shallowRoute = (p: Vec3) => !!state.freshMine?.path.some((v) => {
    const cell = pos(v);
    return cell.x === p.x && cell.z === p.z && p.y >= cell.y - 1 && p.y <= cell.y + 2;
  }) && shallowNatural(p);
  const mineBounds = (p: Vec3) =>
    !dangerous(p) && inside(s.z.mine, p) &&
    (p.y <= base.y - 9 || shallowRoute(p)) && permitted(zones, p, "tunnel");
  const protectedFloor = new Set(
    ["iron", "diamond"].flatMap((t) =>
      mineRoute(base, t as "iron" | "diamond")
        .filter((p) => [p, p.offset(0, 1, 0)].every((v) =>
          air(home.read(v)) || ["torch", "wall_torch"].includes(home.read(v) ?? "")))
        .map((p) => p.offset(0, -1, 0).toString()),
    ),
  );
  for (const v of state.mineFloors ?? []) protectedFloor.add(pos(v).toString());
  const rememberMineFloors = (path: readonly Vec3[]) => {
    const byKey = new Map<string, Point>(
      (state.mineFloors ?? []).map((v) => [pos(v).toString(), v] as const),
    );
    for (const q of path) {
      const floor = q.offset(0, -1, 0);
      const key = floor.toString();
      byKey.set(key, xyz(floor));
      protectedFloor.add(key);
    }
    state.mineFloors = [...byKey.values()].slice(-2048);
  };
  const protectedSupport = (p: Vec3) => protectedFloor.has(p.toString()) ||
    !!state.freshMine?.path.some((v) => {
      const q = pos(v);
      return q.offset(0, -1, 0).equals(p) && air(home.read(q)) && air(home.read(q.offset(0, 1, 0)));
    });
  const routeCells = new Set<string>();
  const routePoints: Vec3[] = [];
  for (const t of ["iron", "diamond"] as const)
    for (const p of mineRoute(base, t))
      for (const cell of mineCells(p)) {
        if (routeCells.has(cell.toString())) continue;
        routeCells.add(cell.toString());
        routePoints.push(cell);
      }
  // A small workstation next to the working face lets the miner smelt raw
  // iron and craft gear without walking all the way home and back.
  type FieldSmelt = {
    startedAt: number;
    dueAt: number;
    input: string;
    output: string;
    count: number;
  };
  type FieldData = {
    site?: [number, number, number];
    bench?: [number, number, number];
    furnace?: [number, number, number];
    smelt?: FieldSmelt;
  };
  const fieldFile = runtimePath("field.json");
  const fieldPointOk = (p: Vec3) =>
    inside(s.z.mine, p) &&
    inside(s.z.travel, p) &&
    p.y <= base.y - 9 &&
    permitted(zones, p, "tunnel");
  const validFieldCoord = (v: unknown): v is [number, number, number] =>
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((n) => Number.isSafeInteger(n));
  let fieldData: FieldData = {};
  try {
    if (existsSync(fieldFile)) {
      const stored = JSON.parse(readFileSync(fieldFile, "utf8")) as FieldData;
      if (
        stored &&
        JSON.stringify(stored.site) === JSON.stringify(xyz(base))
      )
        fieldData = stored;
    }
  } catch {
    fieldData = {};
  }
  for (const key of ["bench", "furnace"] as const) {
    const p = fieldData[key];
    if (p && (!validFieldCoord(p) || !fieldPointOk(pos(p))))
      delete fieldData[key];
  }
  if (fieldData.smelt) {
    const sm = fieldData.smelt;
    if (
      !sm ||
      typeof sm !== "object" ||
      !fieldData.furnace ||
      typeof sm.dueAt !== "number"
    )
      delete fieldData.smelt;
  }
  const saveFieldData = (next: FieldData = fieldData) => {
    fieldData = next;
    const tmp = fieldFile + ".tmp";
    writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    renameSync(tmp, fieldFile);
  };
  const isOwnStation = (p: Vec3) => {
    for (const key of ["bench", "furnace"] as const) {
      const stored = fieldData[key];
      if (stored && pos(stored).equals(p)) return true;
    }
    return false;
  };
  const bridges = state.mineBridges ?? [];
  const floorRead = mineFloorReader(home.read, bridges);
  const areaRead = (p: Vec3) => {
    const n = floorRead(p);
    if ((n === "crafting_table" || n === "furnace") && isOwnStation(p)) return "stone";
    // Only torches placed by this shaft are treated as clear passages.
    return (n === "torch" || n === "wall_torch") &&
      state.freshMine?.lights?.some((v) => pos(v).equals(p))
      ? "air"
      : n;
  };
  const isDiamond = (p: Vec3) =>
    /^(deepslate_)?diamond_ore$/.test(home.read(p) ?? "");
  const diamondPick = () =>
    b.inventory.items().some((i) => expeditionPick(i, true));
  const ironPickTarget = gear[0];
  function rememberDiamond(ore: Vec3, stand: Vec3) {
    if (state.diamondOre || !(home.progression === "diamond" || args[0] === "deep" || order?.item === "diamond")) return;
    state.diamondOre = { ore: xyz(ore), stand: xyz(stand) };
    home.save(state);
    console.log("DIAMOND_PICK_REQUIRED", xyz(ore), xyz(stand));
  }
  function clearDiamond() {
    delete state.diamondOre;
    home.save(state);
  }
  const roofMine = () => mode==="auto" && inConstruction(houseProject) && !order ? journey.roof?.stone : undefined;
  const oreDetourAllowed = (name: string) => !shortRawOrder ||
    shortIronOreDetour(name, s.count("coal") + s.count("charcoal"));
  const desirable = (p: Vec3) => {
    const name = home.read(p) ?? "";
    return oreDetourAllowed(name) && mineBounds(p) &&
      !protectedSupport(p) &&
      (name === roofMine() ||
        /^(deepslate_)?(iron|diamond|coal|gold|lapis|redstone|emerald)_ore$/.test(name)) &&
      clearArea(areaRead, p, zones) &&
      (isDiamond(p)
        ? diamondPick() || !state.diamondOre
        : b.inventory.items().some(
            (i) =>
              i.name.endsWith("_pickaxe") &&
              durable(i) &&
              b.blockAt(p)?.canHarvest(i.type),
          ));
  };
  let exitProof: { at: Vec3; until: number } | undefined;
  const atMineDepth = () => b.entity.position.y < base.y - 7;
  const blockedMineArea = (p: Vec3) => (state.blockedMineAreas ?? []).some(
    ({ at, retryAt }) => retryAt > Date.now() && pos(at).distanceTo(p) <= 12,
  );
  const mineExitGoal = new pf.goals.GoalNear(...state.site.marker, 5);
  const validMineExit = (path: readonly pf.Move[]) =>
    path.length > 0 && path.length < 600 &&
    (path.at(-1)?.y ?? -Infinity) >= base.y - 7 && dryPath(path);
  async function proveMineExit(moves: pf.Movements) {
    const origin = b.entity.position.clone();
    for (const { result } of b.pathfinder.getPathFromTo(moves, origin, mineExitGoal, {
      timeout: 2500,
      tickTimeout: 30,
      optimizePath: false,
    })) {
      if ((result.status as string) !== "partial")
        return result.status === "success" && validMineExit(result.path);
      await delay(1);
      s.check();
      if (b.entity.position.distanceTo(origin) > 0.4) throw Error("Mine exit check interrupted by movement");
    }
    return false;
  }
  const avoidMineArea = (origin: Vec3) => {
    const now = Date.now();
    const previous = (state.blockedMineAreas ?? []).filter(({ at, retryAt }) =>
      retryAt > now && pos(at).distanceTo(origin) > 12);
    state.blockedMineAreas = [...previous.slice(-7), { at: xyz(origin), retryAt: now + 600000 }];
    if (state.mineTrip) state.mineTrip.routeStartedAt = now;
    if (state.freshMine) {
      const [start, next] = state.freshMine.path;
      if (start && next) {
        const key = "new:" + pos(start) + ":" + pos(next);
        state.mineTried = [...(state.mineTried ?? []).filter((entry) => entry !== key), key].slice(-64);
      }
      delete state.freshMine;
    }
    exitProof = undefined;
    home.save(state);
  };
  async function leaveBlockedMine() {
    const origin = b.entity.position.floored();
    if (!atMineDepth() || blockedMineArea(origin)) return false;
    avoidMineArea(origin);
    try {
      await walkWithSupervisor(mineExitGoal, () => s.check(), {
        timeoutMs: 12000,
        searchMs: 2500,
        acceptPath: validMineExit,
      }, "mine-exit");
      if (!atMineDepth()) return true;
    } catch (error) {
      s.check();
      record("blocked", "mine-exit", failureDetail(error));
    }
    if (!b.entity.position.floored().equals(origin)) avoidMineArea(b.entity.position.floored());
    if (home.server.homeCommand) {
      try {
        await home.returnHome(state, "blocked mine exit");
        return !atMineDepth();
      } catch (error) {
        record("blocked", "mine-exit", failureDetail(error));
      }
    }
    return false;
  }

  async function mine(
    tier: "iron" | "diamond" = "iron",
    explore = false,
    priorityOnly = false,
  ) {
    return withLease("dig", "mine", (lease) =>
      mineOnLease(tier, explore, priorityOnly, lease),
    );
  }
  async function mineOnLease(
    tier: "iron" | "diamond" = "iron",
    explore = false,
    priorityOnly = false,
    lease?: ControlLease,
  ) {
    if (!s.threat()) await home.greet?.();
    s.check();
    if (atMineDepth() && blockedMineArea(b.entity.position)) return true;
    // Restrict only production paths. Defense and escaping a blocked mine
    // must remain free to move through remembered danger zones.
    const moves = b.pathfinder.movements;
    const neighbors = moves.getNeighbors;
    const restoreMoves = () => { moves.getNeighbors = neighbors; };
    restoreMoves();
    try {
      if (!priorityOnly && atMineDepth() && (state.mineTrip || (order?.amount ?? 0) >= 8) &&
          (!exitProof || exitProof.until <= Date.now() ||
            exitProof.at.distanceTo(b.entity.position) > 12)) {
        if (!(await proveMineExit(moves))) {
          record("blocked", "mine-exit", "No confirmed path from the mine to the surface");
          return !(await leaveBlockedMine());
        }
        exitProof = { at: b.entity.position.clone(), until: Date.now() + 45000 };
      }
      moves.getNeighbors = (from) =>
        neighbors.call(moves, from).filter((to) => risk.canStep(from, to));
      let exhausted: boolean;
      try {
        exhausted = await mineStep(
          state.diamondOre && !diamondPick() ? "iron" : tier,
          explore,
          priorityOnly,
        );
      } finally {
        restoreMoves();
      }
      if (exhausted && !explore && !priorityOnly && atMineDepth() && Date.now() + 4000 < deadline)
        return !(await leaveBlockedMine());
      return exhausted;
    } catch (error) {
      if (!(error instanceof RouteOre)) throw error;
      await delay(180);
      s.check();
      await error.collect();
      // Re-evaluate the order, inventory and threats before continuing.
      return false;
    } finally {
      restoreMoves();
    }
  }
  async function mineStep(
    tier: "iron" | "diamond",
    explore: boolean,
    priorityOnly: boolean,
  ) {
    if (insideRoom()) await leaveRoom();
    const natural = rock;
    const naturalFace = (p: Vec3) => natural.test(home.read(p) ?? "") ||
      (p.y > base.y - 9 && shallowRoute(p) && home.read(p) === "grass_block");
    const pass = (p: Vec3) =>
      air(home.read(p)) ||
      ["short_grass", "fern", "torch", "wall_torch"].includes(
        home.read(p) ?? "",
      );
    const openFace = (p: Vec3) =>
      [new Vec3(0, 1, 0), new Vec3(0, -1, 0), ...directions].some((d) =>
        air(home.read(p.plus(d))),
      );
    const floorSolid = (p: Vec3) => b.blockAt(p)?.boundingBox === "block";
    const hasVisibleFace = (block: { position: Vec3 }) => {
      const eye = b.entity.position.offset(0, 1.62, 0);
      const center = block.position.offset(0.5, 0.5, 0.5);
      const dx = eye.x - center.x;
      const dy = eye.y - center.y;
      const dz = eye.z - center.z;
      const targets: Vec3[] = [];
      if (Math.abs(dx) > 0.5)
        targets.push(
          new Vec3(center.x + Math.sign(dx) * 0.5, center.y, center.z),
        );
      if (Math.abs(dy) > 0.5)
        targets.push(
          new Vec3(center.x, center.y + Math.sign(dy) * 0.5, center.z),
        );
      if (Math.abs(dz) > 0.5)
        targets.push(
          new Vec3(center.x, center.y, center.z + Math.sign(dz) * 0.5),
        );
      for (const target of targets) {
        const delta = target.minus(eye);
        const distance = delta.norm();
        if (distance > 5.1) continue;
        const hit = b.world.raycast(
          eye,
          delta.normalize(),
          distance + 0.05,
        ) as unknown as {
          position?: Vec3;
          x?: number;
          y?: number;
          z?: number;
        } | null;
        if (hit) {
          const hx = hit.position?.x ?? hit.x;
          const hy = hit.position?.y ?? hit.y;
          const hz = hit.position?.z ?? hit.z;
          if (
            hx === block.position.x &&
            hy === block.position.y &&
            hz === block.position.z
          )
            return true;
        }
      }
      return false;
    };
    const digFace = (p: Vec3) => {
      const eye = b.entity.position.offset(0, 1.62, 0);
      const center = p.offset(0.5, 0.5, 0.5);
      for (const axis of ["y", "x", "z"] as const) {
        const d = eye[axis] - center[axis];
        if (Math.abs(d) <= 0.5) continue;
        const face = new Vec3(0, 0, 0);
        face[axis] = Math.sign(d);
        const delta = center.plus(face.scaled(0.5)).minus(eye);
        const range = delta.norm() + 0.05;
        const hit = b.world.raycast(eye, delta.normalize(), range) as unknown as { position?: Vec3 } | null;
        if (hit?.position?.equals(p)) return face;
      }
      throw Error("Block not in view");
    };
    const torchIds = [
      b.registry.blocksByName.torch?.id,
      b.registry.blocksByName.wall_torch?.id,
    ].filter((id): id is number => id != null);
    async function torchCheck(behind: Vec3, avoid: Vec3[] = []) {
      if (
        !air(home.read(behind)) ||
        !air(home.read(behind.offset(0, 1, 0)))
      )
        return;
      const block = b.blockAt(behind);
      if (
        (block?.light ?? 0) >= torchLightThreshold ||
        (!isNight(b.time.timeOfDay) &&
          (block?.skyLight ?? 0) >= torchLightThreshold)
      )
        return;
      if (
        lastTorch &&
        behind.distanceTo(lastTorch) <= torchClearance &&
        ["torch", "wall_torch"].includes(home.read(lastTorch) ?? "")
      )
        return;
      const near = torchIds.length
        ? b.findBlocks({
            point: behind,
            matching: torchIds,
            maxDistance: torchClearance,
            count: 1,
          })
        : [];
      if (near.length) lastTorch = near[0];
      const freshPath = state.freshMine?.path.map(pos) ?? [];
      const reserved = (q: Vec3) =>
        routeCells.has(q.toString()) ||
        freshPath.some((v) => v.equals(q)) ||
        avoid.some((v) => v.equals(q));
      const placements = torchPlacements(behind, {
        isOpen: (q) => air(home.read(q)),
        isFloorSolid: (q) => floorSolid(q),
        isSupport: (q) => {
          const support = b.blockAt(q);
          return !!support &&
            support.boundingBox === "block" &&
            !["water", "lava"].includes(support.name) &&
            !desirable(q);
        },
        reserved,
      });
      const needed = torchNeeded({
        blockLight: block?.light ?? 0,
        skyLight: block?.skyLight ?? 0,
        night: isNight(b.time.timeOfDay),
        nearestTorch: near.length ? behind.distanceTo(near[0]) : null,
        floorSolid: placements.length > 0,
        alreadyTorch: ["torch", "wall_torch"].includes(home.read(behind) ?? ""),
      });
      if (!needed) return;
      if (!s.count("torch")) {
        darkSteps++;
        return;
      }
      let placed: (typeof placements)[number] | undefined;
      for (const spot of placements) {
        try {
          const support = b.blockAt(spot.support);
          if (!support || !air(home.read(spot.cell)))
            throw Error("torch site changed");
          await runControlAction(b, () => b.equip(b.registry.itemsByName.torch.id, "hand"), { cleanup: "use" });
          s.check();
          await runControlAction(b, () => b.placeBlock(support, spot.face), { cleanup: "use" });
          await delay(250);
          const placedName = home.read(spot.cell);
          if (!["torch", "wall_torch"].includes(placedName ?? ""))
            throw Error("torch unconfirmed");
          if (spot.wall && placedName !== "wall_torch")
            throw Error("wall torch unconfirmed");
          if (!spot.wall && placedName !== "torch")
            throw Error("floor torch unconfirmed");
          placed = spot;
          break;
        } catch (error) {
          if (!watch.ok() || home.halted) throw error;
          console.log(
            "TORCH_SKIP",
            xyz(spot.cell),
            xyz(spot.support),
            String(error),
          );
        }
      }
      if (!placed) return;
      if (state.freshMine) {
        const lights = (state.freshMine.lights ??= []);
        if (!lights.some((v) => pos(v).equals(placed.cell))) {
          lights.push(xyz(placed.cell));
          home.save(state);
        }
      }
      lastTorch = placed.cell;
      darkSteps = 0;
      console.log(
        "TORCH",
        xyz(placed.cell),
        placed.wall ? "wall" : "floor",
        xyz(placed.support),
      );
    }
    async function lightAround() {
      if (!s.count("torch")) return false;
      const origin = b.entity.position.floored();
      if (!mineBounds(origin)) return false;
      for (const d of directions) {
        const p = origin.plus(d);
        if (
          !mineBounds(p) ||
          !air(home.read(p)) ||
          !air(home.read(p.offset(0, 1, 0))) ||
          !floorSolid(p.offset(0, -1, 0))
        )
          continue;
        const before = s.count("torch");
        await torchCheck(p);
        if (s.count("torch") < before) return true;
      }
      return false;
    }
    async function digTarget(
      v: Vec3,
      p: Vec3,
      stand: Vec3,
      behind: Vec3 | undefined,
      allowSkip: boolean,
    ): Promise<"dug" | "skip"> {
      const skip = (reason: string) => {
        if (!allowSkip) return;
        console.log("MINE_SKIP", xyz(v), reason);
        return "skip" as const;
      };
      if (!mineBounds(v) || protectedSupport(v)) {
        const skipped = skip("protected");
        if (skipped) return skipped;
        throw Error("protected or shallow face " + v);
      }
      if (
        !inside(s.z.mine, v) ||
        !inside(s.z.mine, stand)
      )
        throw Error("outside claim");
      if (!clearArea(areaRead, v, zones, v.y > base.y - 9)) {
        const skipped = skip("surroundings");
        if (skipped) return skipped;
        const bad: string[] = [];
        for (let dx = -2; dx <= 2; dx++)
          for (let dz = -2; dz <= 2; dz++)
            for (let dy = -2; dy <= 2; dy++) {
              const q = v.offset(dx, dy, dz),
                n = home.read(q);
              if (
                !n ||
                (!air(n) &&
                  !rock.test(n) &&
                  n !== "torch" &&
                  home.read(v) !== n)
              )
                bad.push(q + ":" + n);
            }
        throw Error(
          "unverified surroundings " +
            v +
            " bounds=" +
            mineBounds(v) +
            " " +
            bad.slice(0, 12).join(","),
        );
      }
      const block = b.blockAt(v);
      if (!block || !naturalFace(v)) {
        const skipped = skip("obstacle " + home.read(v));
        if (skipped) return skipped;
        throw Error("obstacle " + home.read(v) + " " + v);
      }
      const hazard = mineFaceHazard(home.read, v);
      if (hazard) {
        const skipped = skip("unsafe face " + hazard);
        if (skipped) return skipped;
        throw Error("unsafe face " + v + " " + hazard);
      }
      if (!b.entity.position.floored().equals(stand)) {
        try {
          await walk(stand);
        } catch (error) {
          if (error instanceof RouteOre || !watch.ok() || home.halted)
            throw error;
          const skipped = skip("walk " + String(error));
          if (skipped) return skipped;
          console.log("WALK_FAIL", xyz(v), xyz(stand), String(error));
          throw error;
        }
      }
      if (isDiamond(v) && !diamondPick()) {
        if (!state.diamondOre && hasVisibleFace(block))
          throw new RouteOre(async () => rememberDiamond(v, stand));
        return "skip";
      }
      if (mineBounds(stand) && stand.y <= base.y - 9) await lightAround();
      if (b.food < 16) await s.eat();
      if (b.food < 8 && mode !== "auto") throw Error("low food");
      await delay(60);
      s.check();
      if (!floorSolid(stand.offset(0, -1, 0))) {
        const skipped = skip("unsafe footing");
        if (skipped) return skipped;
        throw Error("unsafe footing");
      }
      if (v.equals(p) && !floorSolid(p.offset(0, -1, 0))) {
        const skipped = skip("no floor");
        if (skipped) return skipped;
        throw Error("no floor");
      }
      const torchSpot =
        behind && air(home.read(behind)) && floorSolid(behind.offset(0, -1, 0))
          ? behind
          : stand;
      await torchCheck(torchSpot, [v]);
      if (!shortRawOrder && darkSteps > 4 && !s.count("torch"))
        throw Error("replenish torches");
      const soft = ["dirt", "gravel", "grass_block"].includes(block.name);
      const tool = soft
        ? b.pathfinder.bestHarvestTool(block)
        : choosePick(b.inventory.items(), block.name, (i) =>
            block.canHarvest(i.type) && (!isDiamond(v) || expeditionPick(i, true)),
          );
      if (!soft && !tool) {
        const skipped = skip("no durable pick for " + block.name);
        if (skipped) return skipped;
        throw Error("no durable pick for " + block.name);
      }
      if (tool) await runControlAction(b, () => b.equip(tool, "hand"), { cleanup: "use" });
      if (!block.canHarvest(b.heldItem?.type ?? null) || !b.canDigBlock(block))
        throw Error("cannot harvest " + block.name);
      await b.lookAt(v.offset(0.5, 0.5, 0.5), true);
      await delay(50);
      s.check();
      if (home.read(v) !== block.name || !mineBounds(v) || protectedSupport(v) ||
          mineFaceHazard(home.read, v) || !clearArea(areaRead, v, zones, v.y > base.y - 9)) {
        const skipped = skip("face changed");
        if (skipped) return skipped;
        throw Error("face changed");
      }
      if (!hasVisibleFace(block)) {
        const skipped = skip("face not visible");
        if (skipped) return skipped;
        throw Error("face not visible");
      }
      const loot = (roofMine()===block.name?roofDrop(block.name):undefined) ??
        oreDrop[block.name.replace(/^deepslate_/, "").replace(/_ore$/, "")];
      const before = loot ? s.count(loot) : 0;
      await runControlAction(b, () => b.dig(oreForPick(block, b.heldItem ?? undefined), true, digFace(v)), { cleanup: "dig" });
      await delay(200);
      if (!pass(v)) throw Error("dig rejected " + v);
      if (state.diamondOre && v.equals(pos(state.diamondOre.ore))) clearDiamond();
      memory.setBlock(v.x, v.y, v.z, home.read(v));
      exposedScans.clear();
      cuts++;
      home.life.cuts++;
      console.log(
        "CUT",
        xyz(v),
        block.name,
        s.count("cobblestone"),
        s.count("raw_iron"),
      );
      if (loot) {
        const delta = await collectOreLeased(s, v, loot, before, safe);
        console.log(delta > 0 ? "ORE_PICKUP" : "ORE_PENDING", loot, delta);
      }
      if (
        [new Vec3(0, 1, 0), new Vec3(0, -1, 0), ...directions].some(
          (d) => home.read(v.plus(d)) === "cave_air",
        )
      )
        caveProbe = true;
      return "dug";
    }
    const { caveFrontiers, dryFooting, safeApproach } =
      await import("./cave-survey.ts");
    const safe = (p: Vec3) =>
      mineBounds(p) &&
      dryFooting(p, floorRead) &&
      clearArea(areaRead, p, zones, p.y > base.y - 9);
    const goal = collectingStone ? "stone" : tier;
    const needCoal = s.count("coal") + s.count("charcoal") < 4;
    let lastScan: Vec3 | undefined;
    let diamondApproach = false;
    function inspectRoute() {
      s.check();
      const here = b.entity.position.floored();
      if (!b.entity.onGround || lastScan?.equals(here) || !mineBounds(here))
        return;
      lastScan = here;
      const key = (v: Vec3) => "local:" + v + "@" + here;
      const accessible = (v: Vec3) =>
        (faceSkipped.get(key(v)) ?? 0) <= Date.now() &&
        (!diamondApproach || isDiamond(v)) &&
        desirable(v) &&
        !mineFaceHazard(home.read, v) &&
        hasVisibleFace({ position: v }) &&
        safe(here);
      const slots = b.inventory.emptySlotCount();
      const ore = routeOre(here, goal, {
        coal: slots >= 4 || slots >= 2 && s.count("coal") + s.count("charcoal") < 4,
        gold: slots >= 4,
      }, home.read, accessible);
      if (!ore) return;
      const expected = home.read(ore);
      throw new RouteOre(async () => {
        const stand = b.entity.position.floored();
        if (
          !b.entity.onGround ||
          !safe(stand) ||
          ore.equals(stand.offset(0, -1, 0)) ||
          home.read(ore) !== expected ||
          !desirable(ore) ||
          !hasVisibleFace({ position: ore })
        ) {
          faceSkipped.set(key(ore), Date.now() + 3000);
          return;
        }
        if (isDiamond(ore) && !diamondPick()) {
          rememberDiamond(ore, stand);
          return;
        }
        console.log("ROUTE_ORE", xyz(ore), expected, xyz(stand));
        faceSkipped.set(key(ore), Date.now() + 15000);
        const result = await digTarget(ore, stand, stand, undefined, true);
        if (result === "dug") {
          faceSkipped.delete(key(ore));
          lastScan = undefined;
        }
      });
    }
    // Keep collection and combat walks independent of the mining route.
    const walk = async (p: Vec3) => {
      await walkWithSupervisor(new pf.goals.GoalBlock(...xyz(p)), inspectRoute, {
        timeoutMs: 30000,
        log: (...args) => console.log("WALK", ...args),
      }, "mine");
      inspectRoute();
    };
    const walkToOre = async (stand: Vec3, ore: Vec3) => {
      const previous = diamondApproach;
      if (isDiamond(ore)) diamondApproach = true;
      try {
        await walk(stand);
      } finally {
        diamondApproach = previous;
        lastScan = undefined;
      }
    };
    const entrance = mineRoute(base, tier);
    const approach = (to: Vec3, timeout: number) => {
      const origin = b.entity.position.floored();
      if (!safe(to)) return false;
      if (origin.equals(to)) return true;
      const check = b.pathfinder.getPathTo(
        b.pathfinder.movements,
        new pf.goals.GoalBlock(...xyz(to)),
        timeout,
      );
      return (
        check.status === "success" &&
        safeApproach(
          origin,
          to,
          check.path.map((p) => new Vec3(p.x, p.y, p.z).floored()),
          (p) =>
            safe(p) ||
            (!mineBounds(origin) &&
              !mineBounds(p) &&
              entrance.some((v) => v.equals(p)) &&
              permitted(zones, p, "tunnel")),
        )
      );
    };
    // Before cutting new strip tunnels, walk the already-open mine and cave
    // network within our bounds. Exposed ores are immediately mined on sight;
    // when a new cut opens into cave_air, probe the cave first.
    async function surveyMines(): Promise<boolean> {
      const seeds: Vec3[] = [];
      const origin = b.entity.position.floored();
      if (mineBounds(origin) && pass(origin) && pass(origin.offset(0, 1, 0)))
        seeds.push(origin);
      else
        for (const p of mineRoute(base, tier))
          if (pass(p) && pass(p.offset(0, 1, 0))) seeds.push(p);
      if (!seeds.length) return false;
      seeds.sort(
        (a, c) =>
          a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
      );
      const seen = new Set<string>();
      const cells: Vec3[] = [];
      const queue: Vec3[] = [];
      for (const seed of seeds) {
        const key = seed.toString();
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push(seed);
        cells.push(seed);
      }
      const targets: { ore: Vec3; stand: Vec3 }[] = [];

      const max = 1600;
      for (let i = 0; i < queue.length && cells.length < max; i++) {
        const cur = queue[i];
        if (floorSolid(cur.offset(0, -1, 0))) {
          const candidates = [
            cur.offset(0, 2, 0),
            ...directions.flatMap((d) => [
              cur.plus(d),
              cur.offset(0, 1, 0).plus(d),
            ]),
          ];
          for (const cand of candidates) {
            const name = home.read(cand) ?? "";
            if (
              !/^(deepslate_)?(iron|diamond|coal|gold|lapis|redstone|emerald)_ore$/.test(
                name,
              )
            )
              continue;
            if (!desirable(cand)) continue;

            targets.push({ ore: cand, stand: cur });
          }
        }
        for (const d of [
          ...directions,
          new Vec3(0, 1, 0),
          new Vec3(0, -1, 0),
        ]) {
          const next = cur.plus(d);
          if (seen.has(next.toString()) || !mineBounds(next)) continue;
          if (!pass(next) || !pass(next.offset(0, 1, 0))) continue;
          seen.add(next.toString());
          queue.push(next);
          cells.push(next);
          if (cells.length >= max) break;
        }
      }
      const priority = (p: Vec3) => {
        const name = home.read(p) ?? "";
        if (isDiamond(p)) return -1;
        if (name.endsWith(tier + "_ore")) return 0;
        return /iron|diamond/.test(name)
          ? 8
          : /coal/.test(name) && needCoal
            ? 12
            : 30;
      };
      targets.sort(
        (a, c) =>
          Number(isDiamond(c.ore)) - Number(isDiamond(a.ore)) ||
          a.stand.distanceTo(b.entity.position) + priority(a.ore) -
          c.stand.distanceTo(b.entity.position) - priority(c.ore),
      );
      let attempts = 0;
      for (const target of targets) {
        if (attempts >= 3) break;
        if (target.stand.distanceTo(b.entity.position) > 28) continue;
        const key = target.ore.toString() + "@" + target.stand.toString();
        if (
          (surveySkipped.get(key) ?? 0) > Date.now() ||
          (faceSkipped.get("x:" + target.ore.toString()) ?? 0) > Date.now()
        )
          continue;
        if (!b.entity.position.floored().equals(origin)) return true;
        attempts++;
        try {
          if (!approach(target.stand, 500)) {
            surveySkipped.set(key, Date.now() + 60000);
            continue;
          }
          if (!b.entity.position.floored().equals(target.stand))
            await walkToOre(target.stand, target.ore);
          const block = b.blockAt(target.ore);
          if (!block || !desirable(target.ore) || !hasVisibleFace(block)) {
            surveySkipped.set(key, Date.now() + 60000);
            continue;
          }
          console.log("SURVEY_ORE", xyz(target.ore), xyz(target.stand));
          const result = await digTarget(
            target.ore,
            target.stand,
            target.stand,
            undefined,
            true,
          );
          if (result === "dug") return true;
          surveySkipped.set(key, Date.now() + 60000);
        } catch (error) {
          if (error instanceof RouteOre || !watch.ok() || home.halted)
            throw error;
          surveySkipped.set(key, Date.now() + 60000);
          console.log("SURVEY_SKIP", xyz(target.ore), String(error));
        }
      }
      // Check previously open chambers on every survey. A fresh breach
      // extends the search, but is not required to enter a cave.
      if (!b.entity.position.floored().equals(origin)) return true;

      const caves = caveFrontiers(
        cells,
        origin,
        home.read,
        caveVisited,
        mineBounds,
        caveProbe ? 20 : 16,
      );
      // A newly opened chamber is worth one short look across its open
      // space, not repeated visits to the cells at our feet.
      if (caveProbe) {
        const score = (p: Vec3) => Math.abs(p.distanceTo(origin) - 4);
        caves.sort((a, b) => score(a) - score(b));
      }
      caveProbe = false;
      let probes = 0;
      for (const cave of caves) {
        const key = "cave:" + cave.toString();
        if ((surveySkipped.get(key) ?? 0) > Date.now()) continue;
        if (++probes > 4) break;
        s.check();
        if (!approach(cave, 150)) {
          surveySkipped.set(key, Date.now() + 60_000);
          continue;
        }
        try {
          await walk(cave);
          if (!b.entity.position.floored().equals(cave))
            throw Error("missed cave");
          for (const p of cells)
            if (p.distanceTo(cave) <= 3) caveVisited.add(p.toString());
          console.log("CAVE_PROBE", xyz(cave));
          return true;
        } catch (error) {
          if (error instanceof RouteOre || !watch.ok() || home.halted)
            throw error;
          surveySkipped.set(key, Date.now() + 60_000);
          console.log("CAVE_SKIP", xyz(cave), String(error));
          return true;
        }
      }
      return false;
    }
    const exposedAt = (from: Vec3, sight: boolean) =>
      [-1, 1]
        .flatMap((d) =>
          [0, 1, 2].flatMap((y) => [
            from.offset(0, y, d),
            from.offset(d, y, 0),
          ]),
        )
        .sort((a, c) => Number(isDiamond(c)) - Number(isDiamond(a)))
        .find(
          (c) =>
            desirable(c) &&
            Math.abs(c.x - from.x) + Math.abs(c.z - from.z) === 1 &&
            c.distanceTo(from) <= 3.2 &&
            (!sight || hasVisibleFace(b.blockAt(c)!)),
        );
    async function processStep(
      p: Vec3,
      stand: Vec3,
      behind: Vec3 | undefined,
      allowSkip: boolean,
    ): Promise<"done" | "dug" | "skip"> {
      const cells = mineCells(p);
      if (cells.every(pass)) return "done";
      if (!floorSolid(p.offset(0, -1, 0))) {
        const floorPos = p.offset(0, -1, 0);
        const dir = p.minus(stand);
        const support = stand.offset(0, -1, 0);
        const bridgeable =
          allowSkip &&
          Math.abs(dir.x) + Math.abs(dir.z) === 1 &&
          dir.y === 0 &&
          floorSolid(support) &&
          mineBounds(floorPos) &&
          permitted(zones, floorPos, "tunnel") &&
          ["air", "cave_air"].includes(home.read(floorPos) ?? "") &&
          clearArea(areaRead, floorPos, zones) &&
          s.count("cobblestone") > 0;
        if (bridgeable) {
          try {
            if (!b.entity.position.floored().equals(stand)) await walk(stand);
            const item = b.inventory
              .items()
              .find((i) => i.name === "cobblestone");
            if (!item) throw Error("no cobblestone");
            await runControlAction(b, () => b.equip(item, "hand"), { cleanup: "use" });
            s.check();
            const face = new Vec3(Math.sign(dir.x), 0, Math.sign(dir.z));
            const ref = b.blockAt(support);
            if (!ref) throw Error("bridge support missing");
            await b.lookAt(
              support.offset(0.5, 0.5, 0.5).plus(face.scaled(0.5)),
              true,
            );
            await delay(140);
            s.check();
            const before = s.count("cobblestone");
            if (!air(home.read(floorPos)) || !mineBounds(floorPos) ||
                !floorSolid(support) || !clearArea(areaRead, floorPos, zones) ||
                b.heldItem?.name !== "cobblestone" || !ref.position.plus(face).equals(floorPos))
              throw Error("bridge site changed");
            await runControlAction(b, () => b.placeBlock(ref, face), { cleanup: "use" });
            await delay(320);
            if (home.read(floorPos) !== "cobblestone" || s.count("cobblestone") !== before - 1)
              throw Error("bridge unconfirmed");
            if (floorRead(floorPos) !== "stone") {
              bridges.push(xyz(floorPos));
              state.mineBridges = bridges;
              home.save(state);
            }
            console.log("BRIDGE", xyz(floorPos));
            await delay(150);
          } catch (error) {
            if (error instanceof RouteOre) throw error;
            if (!watch.ok() || home.halted) throw error;
            console.log("BRIDGE_SKIP", xyz(floorPos), String(error));
          }
        }
        if (!floorSolid(p.offset(0, -1, 0))) {
          if (allowSkip) {
            console.log("MINE_SKIP", xyz(p), "route floor missing");
            return "skip";
          }
          throw Error("route floor missing " + p);
        }
      }
      // Anti-xray hides blocks that do not touch an open cell. Dig the
      // exposed part of a diagonal step first so the server sends the real
      // block before the hidden part is targeted.
      const pending = cells.filter((c) => !pass(c));
      let v = pending.find(openFace);
      if (!v) {
        if (allowSkip) {
          console.log("MINE_SKIP", xyz(p), "unexposed cell");
          return "skip";
        }
        throw Error("route cell not exposed " + p);
      }
      const exposed = exposedAt(stand, true);
      if (exposed) {
        console.log("ORE", xyz(exposed), xyz(stand));
        v = exposed;
      }
      const result = await digTarget(v, p, stand, behind, allowSkip);
      if (result === "skip") return "skip";
      return "dug";
    }
    async function processPath(path: Vec3[], allowSkip: boolean) {
      for (let i = 1; i < path.length; i++) {
        const p = path[i],
          stand = path[i - 1],
          behind = path[i - 2];
        // A one-block drop needs three air blocks over the landing column
        // for pathfinder to recognise the step: landing feet, old head and
        // one extra clearance block above them.
        if (p.y < stand.y) {
          const clearance = p.offset(0, 2, 0);
          if (!pass(clearance))
            return await digTarget(clearance, p, stand, behind, allowSkip);
        }
        const cells = mineCells(p);
        // An already-open tunnel cell needs no floor validation here: the
        // route may be partially dug from an older session, and pathfinder
        // will choose a walkable route when a branch is actually entered.
        if (cells.every(pass)) continue;
        const result = await processStep(p, stand, behind, allowSkip);
        if (result !== "done") return result;
      }
      return "done";
    }
    async function frontierDig(): Promise<boolean> {
      const origin = b.entity.position.floored();
      if (!mineBounds(origin)) return false;
      const candidates: { stand: Vec3; v: Vec3; score: number }[] = [];
      const radius = journey.mineFailures >= 2 ? 10 : 5;
      for (let dx = -radius; dx <= radius; dx++)
        for (let dz = -radius; dz <= radius; dz++) {
          const stand = origin.offset(dx, 0, dz);
          if (!mineBounds(stand) || !dryFooting(stand, floorRead)) continue;
          for (const d of directions) {
            const v = stand.plus(d);
            if (!mineBounds(v) || protectedSupport(v)) continue;
            const name = home.read(v) ?? "";
            const head = v.offset(0, 1, 0);
            if (!natural.test(name) || !mineBounds(head) || protectedSupport(head) ||
                (!natural.test(home.read(head) ?? "") && !pass(head)) ||
                !floorSolid(v.offset(0, -1, 0)) ||
                mineFaceHazard(home.read, v) || (!pass(head) && mineFaceHazard(home.read, head)))
              continue;
            const key = "f:" + v + "@" + stand;
            if ((faceSkipped.get(key) ?? 0) > Date.now()) continue;
            const oreScore = isDiamond(v) ? -1000
              : collectingStone && name === "stone" ? -100
              : name.endsWith(tier + "_ore") ? -50
              : /^(deepslate_)?(coal|gold)_ore$/.test(name) && oreDetourAllowed(name) ? -10
              : name.endsWith("_ore") ? 40 : 0;
            candidates.push({ stand, v, score: oreScore + v.distanceTo(origin) + stand.distanceTo(origin) });
          }
        }
      candidates.sort((a, c) => a.score - c.score);
      let tries = 0;
      const end = Math.min(deadline, Date.now() + 8000);
      for (const { stand, v } of candidates) {
        if (++tries > 16 || Date.now() >= end) break;
        const key = "f:" + v + "@" + stand;
        if (!clearArea(areaRead, v, zones) || !approach(stand, 600)) {
          faceSkipped.set(key, Date.now() + 60000);
          continue;
        }
        try {
          if (!b.entity.position.floored().equals(stand)) await walkToOre(stand, v);
          s.check();
          const footBlock = home.read(v) ?? "";
          if (!air(footBlock)) {
            const r = await digTarget(v, v, stand, undefined, true);
            if (r === "skip") {
              faceSkipped.set(key, Date.now() + 60000);
              continue;
            }
            // The first cut can finish an order or reveal a vein.
            if (footBlock.endsWith("_ore")) return true;
            lastScan = undefined;
            inspectRoute();
          }
          const head = v.offset(0, 1, 0);
          if (!air(home.read(head) ?? "")) {
            const r = await digTarget(head, v, stand, undefined, true);
            if (r === "skip") {
              faceSkipped.set(key, Date.now() + 60000);
              continue;
            }
          }
          return true;
        } catch (error) {
          if (error instanceof RouteOre || !watch.ok() || home.halted)
            throw error;
          faceSkipped.set(key, Date.now() + 60000);
          console.log("FRONTIER_SKIP", xyz(v), String(error));
        }
      }
      return false;
    }
    // A recorded vein survives resupply, campaign slices and reconnects.
    if (state.diamondOre && diamondPick()) {
      const ore = pos(state.diamondOre.ore);
      const stand = pos(state.diamondOre.stand);
      if (
        !fieldPointOk(ore) ||
        !fieldPointOk(stand) ||
        protectedFloor.has(ore.toString())
      ) {
        clearDiamond();
      } else if ((faceSkipped.get("diamond:" + ore) ?? 0) <= Date.now()) {
        diamondApproach = true;
        try {
          if (!b.entity.position.floored().equals(stand)) {
            await walkWithSupervisor(new pf.goals.GoalBlock(...xyz(stand)), inspectRoute, {
              timeoutMs: 30000,
              searchMs: 5000,
              acceptPath: safeRelocation,
            }, "diamond");
          }
          if (
            safe(stand) &&
            isDiamond(ore) &&
            hasVisibleFace({ position: ore }) &&
            (await digTarget(ore, stand, stand, undefined, true)) === "dug"
          ) return false;
          if (home.read(ore) && !isDiamond(ore)) clearDiamond();
        } catch (error) {
          if (error instanceof RouteOre || !watch.ok() || home.halted) throw error;
          console.log("DIAMOND_RETURN_SKIP", xyz(ore), String(error));
        } finally {
          diamondApproach = false;
          lastScan = undefined;
        }
        faceSkipped.set("diamond:" + ore, Date.now() + 60000);
      }
    }
    if (
      mineBounds(b.entity.position.floored()) &&
      (diamondPick() || !state.diamondOre)
    ) {
      diamondApproach = true;
      try {
        inspectRoute();
        if (await mineExposedOre("diamond")) return false;
      } finally {
        diamondApproach = false;
        lastScan = undefined;
      }
    }
    if (priorityOnly) return true;
    const stone=roofMine();
    if(stone && mineBounds(b.entity.position.floored()) && await mineExposedOre(stone))return false;
    inspectRoute();
    // The old fixed grid can be flooded or occupied. Start from the upper
    // dry descent, or from the current dry face, and persist the new route.
    async function freshWork(): Promise<boolean> {
      const level = miningLevel(tier, base.y, floor);
      const keyOf = (path: Vec3[]) => "new:" + path[0] + ":" + path[1];
      let path = state.freshMine?.tier === tier ? state.freshMine.path.map(pos) : undefined;
      const savedSurface = !!path && path.length >= 2 && path[0].y > base.y - 9;
      const savedStartValid = !!path && savedFreshStartValid(path, home.read, {
        surface: savedSurface,
        protectedFloor,
        natural,
        pass,
        clear: (p, surface) => clearArea(areaRead, p, zones, surface),
        directions,
      });
      if (path && (path.length < 2 || path.some((p) => !mineBounds(p) || blockedMineArea(p)) || !savedStartValid)) {
        // A saved staircase whose first step is now blocked (or that never
        // passed the start check) made freshWork retry the same cell forever.
        console.log("FRESH_MINE_DROPPED", JSON.stringify({start: path[0]?.toString(),
          surface: savedSurface, valid: savedStartValid}));
        delete state.freshMine;
        home.save(state);
        path = undefined;
      }
      let attempts = 0;
      const rejectStats: Record<string, number> = {};
      if (!path) {
        const here = b.entity.position.floored();
        const seeds = [here, ...mineRoute(base, "legacy").filter((p) => p.y >= base.y - 27)]
          .filter((p) => safe(p) && !risk.dangerous(p, 5) && !blockedMineArea(p));
        const legacySeedCount = seeds.length;
        // If even the upper descent is inaccessible, open a separate staircase
        // in verified natural terrain. No shallow digging inside buildings or
        // on protected coordinates is allowed.
        if (b.entity.position.y >= base.y - 7) {
          const extra: Vec3[] = [];
          const dbg = { cols: 0, natural: 0, air: 0, floor: 0, clear: 0, risk: 0 };
          for (let dx = -34; dx <= 34; dx += 2)
            for (let dz = -34; dz <= 34; dz += 2) {
              const dist = Math.hypot(dx, dz);
              if (dist < 10 || dist > 35) continue;
              dbg.cols++;
              for (let dy = 1; dy >= -3; dy--) {
                const p = base.offset(dx, dy, dz);
                if (!shallowNatural(p)) continue;
                dbg.natural++;
                if (!(air(home.read(p)) && air(home.read(p.offset(0, 1, 0))))) continue;
                dbg.air++;
                if (!["grass_block", "dirt", "stone"].includes(home.read(p.offset(0, -1, 0)) ?? "")) continue;
                dbg.floor++;
                if (!clearArea(areaRead, p, zones, true)) continue;
                dbg.clear++;
                if (risk.dangerous(p, 5)) continue;
                dbg.risk++;
                // A seed is useful only if at least one immediate staircase
                // step enters solid natural ground away from water/lava and
                // outside protected/player-modified cells. Otherwise every
                // route from it is rejected later as startNatural/cells.
                const viable = directions.some((d) => {
                  const step = p.offset(d.x, -1, d.z);
                  const cells = [step, step.offset(0, 1, 0)];
                  const solidStart = cells.some((c) =>
                    natural.test(home.read(c) ?? "") || home.read(c) === "grass_block");
                  if (!solidStart) return false;
                  if (directions.some((dd) => ["water", "lava"].includes(home.read(step.plus(dd)) ?? "")))
                    return false;
                  return cells.every((c) => {
                    const n = home.read(c) ?? "";
                    if (pass(c)) return true;
                    return (natural.test(n) || n === "grass_block") && clearArea(areaRead, c, zones, true);
                  });
                });
                if (!viable) continue;
                extra.push(p);
                break;
              }
            }
          extra.sort((a, c) => a.distanceTo(base) - c.distanceTo(base));
          console.log("FRESH_GRID", JSON.stringify({ ...dbg, extra: extra.length, riskSites: risk.status() }));
          seeds.push(...extra.slice(0, 40));
        }
        console.log("FRESH_SCAN", JSON.stringify({ here: xyz(here), legacy: legacySeedCount, seeds: seeds.length,
          tried: state.mineTried?.length ?? 0, skipped: skippedBranches.size }));
        for (const stand of seeds.slice(0, 90)) {
          if (attempts >= 6 || Date.now() >= deadline) break;
          const anchorKey = "new-anchor:" + stand;
          if ((surveySkipped.get(anchorKey) ?? 0) > Date.now()) continue;
          const surface = stand.y > base.y - 9;
          const candidates = directions.map((d) => freshMinePath(stand, d, level,
            (p) => inside(s.z.mine, p) && p.y > floor &&
              (p.y <= base.y - 9 || shallowNatural(p)) &&
              permitted(zones, p, "tunnel") && !dangerous(p), 28, surface ? 0 : 2));
          const options: Vec3[][] = [];
          for (const route of candidates) {
            // Anti-xray only lets the server reveal a block that touches an
            // air cell (or a passable cell). processStep checks the pending
            // (solid) cells of route[1], so mirror that exact rule here.
            const startPending = route[1] ? mineCells(route[1]).filter((p) => !pass(p)) : [];
            const startExposed = startPending.length === 0 || startPending.some(openFace);
            const routeUndermines = route.slice(1).some((p, i) => {
              const prev = route[i];
              const cells = [...mineCells(p)];
              if (prev && p.y < prev.y) cells.push(p.offset(0, 2, 0));
              return cells.some((c) => protectedFloor.has(c.toString()) || protectedSupport(c));
            });
            const why = route.length < 5 ? "short" :
              route.some(blockedMineArea) ? "blocked-exit" :
              routeUndermines ? "protected" :
              (skippedBranches.get(keyOf(route)) ?? 0) > Date.now() ? "skipped" :
              state.mineTried?.includes(keyOf(route)) ? "tried" :
              !route[1] || routeCells.has(route[1].toString()) ? "routeCells" :
              !mineCells(route[1]).some((p) => natural.test(home.read(p) ?? "") || (surface && home.read(p) === "grass_block")) ? "startNatural" :
              !mineCells(route[1]).every((p) => !protectedFloor.has(p.toString()) &&
                (pass(p) || ((natural.test(home.read(p) ?? "") || (surface && home.read(p) === "grass_block")) && clearArea(areaRead, p, zones, surface))) &&
                directions.every((d) => !["water", "lava"].includes(home.read(p.plus(d)) ?? ""))) ? "cells" :
              !startExposed ? "unexposed" : undefined;
            if (why) { rejectStats[why] = (rejectStats[why] ?? 0) + 1; continue; }
            options.push(route);
          }
          if (!options.length) continue;
          const nearbyIron = shortRawOrder && !collectingStone && !surface
            ? exposedScans.get("iron")?.targets.filter((ore) =>
                ore.distanceTo(stand) <= 20 && desirable(ore) &&
                openFace(ore) && !mineFaceHazard(home.read, ore),
              ) ?? []
            : [];
          const oreDistance = (route: Vec3[]) => Math.min(...nearbyIron.flatMap((ore) =>
            route.slice(1).map((cell) => cell.distanceTo(ore)),
          ));
          options.sort((a, c) =>
            (nearbyIron.length ? oreDistance(a) - oreDistance(c) : 0) || c.length - a.length,
          );
          attempts++;
          try {
            if (!stand.equals(here)) await walkWithSupervisor(new pf.goals.GoalBlock(...xyz(stand)), inspectRoute,
              { timeoutMs: 12000, searchMs: 2500, acceptPath: safeRelocation }, "new-mine");
          } catch (error) {
            if (error instanceof RouteOre || !watch.ok() || home.halted) throw error;
            surveySkipped.set(anchorKey, Date.now() + 180000);
            continue;
          }
          path = options[0];
          rememberMineFloors(path);
          state.freshMine = { tier, path: path.map(xyz) };
          home.save(state);
          record("new-mine", tier, "selected dry staircase");
          console.log("NEW_MINE", xyz(path[0]), xyz(path.at(-1)!));
          break;
        }
      }
      if (!path) {
        console.log("FRESH_NONE", JSON.stringify({ tried: state.mineTried?.length ?? 0,
          skipped: skippedBranches.size, attempts, rejects: rejectStats }));
        return false;
      }
      const result = await processPath(path, true);
      if (result === "dug") return true;
      const key = keyOf(path);
      state.mineTried = [...(state.mineTried ?? []).filter((v) => v !== key), key].slice(-64);
      skippedBranches.set(key, Date.now() + 1800000);
      delete state.freshMine;
      home.save(state);
      if (result === "done") {
        const tip = path.at(-1)!;
        if (safe(tip)) {
          try { await walk(tip); }
          catch (error) { if (error instanceof RouteOre || !watch.ok() || home.halted) throw error; }
        }
      }
      record("new-mine", tier, result === "done" ? "extend from tip" : "change direction");
      return result === "done";
    }
    if ((state.freshMine || replacesCabin || journey.mineFailures >= 2 ||
        state.blockedMineAreas?.some(({ retryAt }) => retryAt > Date.now())) &&
        await freshWork()) return false;

    // Walk down to the reviewed mine hub when on the surface.
    // The central Y=15 chamber is waterlogged and hollow; this dry gallery
    // has solid rock walls and is reachable through the existing descent.
    const gallery = dryHub();
    const hub = gallery?.p;
    const atPos = b.entity.position.floored();
    if (
      gallery && hub &&
      (!shortRawOrder || !atMineDepth()) &&
      (!mineBounds(atPos) ||
        !inMiningDistrict(atPos) ||
        atPos.y > hub.y + 1) &&
      !dangerous(hub) &&
      !explore &&
      tier === "iron" &&
      !home.halted
    ) {
      if (
        pass(hub) &&
        pass(hub.offset(0, 1, 0)) &&
        floorSolid(hub.offset(0, -1, 0))
      ) {
        try {
          await walkWithSupervisor(
            new pf.goals.GoalNear(...xyz(hub), 2),
            inspectRoute,
            {
              timeoutMs: 90000,
              searchMs: 5000,
              acceptPath: safeRelocation,
              log: (...a) => console.log("WALK", ...a),
            },
            "hub",
          );
        } catch (error) {
          if (error instanceof RouteOre || !watch.ok() || home.halted)
            throw error;
          surveySkipped.set(gallery.key, Date.now() + 180000);
          console.log("HUB_SKIP", String(error));
        }
      }
    }
    inspectRoute();
    async function mineExposedOre(wantedTier: "iron" | "diamond" | "deepslate" | "blackstone"): Promise<boolean> {
      const now = Date.now();
      const origin = b.entity.position.floored();
      // Share a single travel budget across all veins and approaches. Never
      // stand on the target itself, which would remove our own footing.
      const deadline = now + 8000;
      const beside = (ore: Vec3) => {
        const sides = directions.map((d) => ore.plus(d));
        // Reach a floor vein from the lip, and a wall vein at head height.
        const stands = [
          ore.offset(0, -2, 0),
          ore.offset(0, -3, 0),
          ...sides.flatMap((p) => [p, p.offset(0, -1, 0)]),
        ];
        if (air(home.read(ore.offset(0, 1, 0))))
          stands.push(...sides.map((p) => p.offset(0, 1, 0)));
        return stands;
      };
      const wanted = roofDrop(wantedTier) ? [wantedTier] : [wantedTier + "_ore", "deepslate_" + wantedTier + "_ore"];
      let scan = exposedScans.get(wantedTier);
      if (!scan || scan.origin.distanceTo(origin) >= 8 || now - scan.at > 8000) {
        const ids = wanted
          .map((n) => b.registry.blocksByName[n]?.id)
          .filter((x): x is number => x != null);
        const targets = ids.length
          ? b.findBlocks({ point: origin, matching: ids, maxDistance: 20, count: 512 })
              .filter((p) =>
                mineBounds(p) && !protectedFloor.has(p.toString()) &&
                beside(p).some((st) => dryFooting(st, floorRead)),
              )
          : [];
        scan = { origin, at: now, targets };
        exposedScans.set(wantedTier, scan);
      }
      const candidates = scan.targets
        .filter(
          (p) =>
            (faceSkipped.get("x:" + p.toString()) ?? 0) <= now &&
            !dangerous(p) &&
            wanted.includes(home.read(p) ?? "") && desirable(p),
        )
        .sort((a, c) => a.distanceTo(origin) - c.distanceTo(origin));
      for (const ore of candidates.slice(0, 6)) {
        if (Date.now() >= deadline) break;
        const stands = beside(ore)
          .filter(safe)
          .sort((a, c) => a.distanceTo(origin) - c.distanceTo(origin));
        let reason = "no safe stand";
        for (const stand of stands.slice(0, 3)) {
          s.check();
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          try {
            await walkWithSupervisor(
              new pf.goals.GoalBlock(...xyz(stand)),
              inspectRoute,
              {
                timeoutMs: remaining,
                ...orePath(b, [stand], safe),
              },
              "ore",
            );
          } catch (error) {
            if (error instanceof RouteOre) throw error;
            if (!watch.ok() || home.halted) {
              faceSkipped.set("x:" + ore.toString(), Date.now() + 180000);
              throw error;
            }
            s.check();
            reason = String(error);
            continue;
          }
          if (!safe(stand) || !b.entity.position.floored().equals(stand)) {
            reason = "missed stand";
            continue;
          }
          const block = b.blockAt(ore);
          if (
            !block ||
            !wanted.includes(block.name) ||
            !hasVisibleFace(block)
          ) {
            reason = "face not visible";
            continue;
          }
          console.log("EXPOSED_ORE", xyz(ore), xyz(stand));
          const result = await digTarget(ore, stand, stand, undefined, true);
          if (result === "dug") return true;
          reason = "dig skipped";
        }
        // Start backoff after the walk, even when it consumed the full budget.
        faceSkipped.set("x:" + ore.toString(), Date.now() + 180000);
        console.log("EXPOSED_NOPATH", xyz(ore), reason);
      }
      return false;
    }
    // Pick up real ores exposed on tunnel walls/ceilings around the current
    // position. Anti-xray fake block data is ignored by reaching each cell
    // normally before digging.
    const here = b.entity.position.floored();
    if (
      collectingStone &&
      !preferBranches &&
      mineBounds(here) &&
      (await frontierDig())
    )
      return false;
    if (!collectingStone && tier === "iron" && mineBounds(here)) {
      if (await mineExposedOre("iron")) return false;
      // Extend the current dry descent before revisiting unrelated galleries
      // or starting level cuts above the depth of the iron search.
      if (shortRawOrder && atMineDepth() && here.y > miningLevel(tier, base.y, floor) &&
          await freshWork()) return false;
    }
    if (mineBounds(here) && (await lightAround())) return false;
    const inspectOpening = caveProbe && !preferBranches && !collectingStone;
    if (inspectOpening && (await surveyMines())) return false;
    // In a known gallery prefer the next dry face to a distant cave tour.
    if (
      !collectingStone &&
      !explore &&
      tier === "iron" &&
      (await frontierDig())
    )
      return false;
    if (!stone && !inspectOpening && !preferBranches && (await surveyMines()))
      return false;

    if (mineBounds(here)) {
      const nearby = exposedAt(here, true);
      if (nearby) {
        console.log("ORE_NEARBY", xyz(nearby), xyz(here));
        try {
          const result = await digTarget(nearby, here, here, undefined, true);
          if (result === "dug") return false;
        } catch (error) {
          if (error instanceof RouteOre || !watch.ok() || home.halted)
            throw error;
          console.log("ORE_SKIP", xyz(nearby), String(error));
        }
      }
    }
    if (explore) {
      const start = b.entity.position.floored();
      if (!mineBounds(start)) throw Error("start cave exploration underground");
      visited.add(start.toString());
      const allowed = (v: Vec3) =>
        mineBounds(v) && clearArea(areaRead, v, zones);
      const route = cavePath(start, home.read, allowed, visited);
      if (!route.length) return true;
      for (const v of route.slice(1)) {
        s.check();
        if (
          !allowed(v) ||
          !dryFooting(v, floorRead) ||
          !air(home.read(v)) ||
          !rock.test(home.read(v.offset(0, -1, 0)) ?? "")
        )
          throw Error("cave changed");
        await walk(v);
        visited.add(v.toString());
      }
      const here = route.at(-1)!;
      const target = directions
        .flatMap((d) => [0, 1].map((y) => here.plus(d).offset(0, y, 0)))
        .sort((a, c) => Number(isDiamond(c)) - Number(isDiamond(a)))
        .find(desirable);
      if (!target) return false;
      await digTarget(target, target, here, undefined, false);
      return false;
    }
    const plan: MinePlan = minePlan(base, tier);
    const main = [...plan.legacy, ...plan.gallery];
    if (main.some((p) => p.y <= floor)) {
      console.log("MINE_LIMIT", "route below world limit");
      return true;
    }
    if (!mainDone.has(tier) && !main.some(blockedMineArea)) {
      // Main tunnels are already opened by earlier sessions; if a cell was
      // filled in later (for example by another player), do not break
      // through it blindly. Skip the blocked cell and continue with
      // accessible work.
      const mainResult = await processPath(main, true);
      if (mainResult === "dug") return false;
      mainDone.add(tier);
    }
    for (const branch of plan.branches) {
      const first = branch.cells[0];
      const key = `${branch.entrance.x},${branch.entrance.y},${branch.entrance.z}>${first.x},${first.y},${first.z}`;
      if ((skippedBranches.get(key) ?? 0) > Date.now()) continue;
      if ([branch.entrance, ...branch.cells].some(blockedMineArea)) continue;
      const result = await processPath(
        [branch.entrance, ...branch.cells],
        true,
      );
      if (result === "dug") return false;
      if (result === "skip") {
        skippedBranches.set(key, Date.now() + 30 * 60000);
        console.log("MINE_SKIP_BRANCH", key);
        continue;
      }
    }
    // Last pass: visible ore faces in loaded chunks. Anti-xray replaces
    // hidden blocks, so only blocks exposed to a real air cell are trusted.
    const faceIds = [
      "iron_ore",
      "deepslate_iron_ore",
      "coal_ore",
      "deepslate_coal_ore",
      "lapis_ore",
      "deepslate_lapis_ore",
      "gold_ore",
      "deepslate_gold_ore",
      "redstone_ore",
      "deepslate_redstone_ore",
      "diamond_ore",
      "deepslate_diamond_ore",
      "emerald_ore",
      "deepslate_emerald_ore",
    ]
      .map((name) => b.registry.blocksByName[name]?.id)
      .filter((id): id is number => id != null);
    const faces = faceIds.length
      ? b.findBlocks({
          point: b.entity.position,
          matching: faceIds,
          maxDistance: 32,
          count: 20000,
          useExtraInfo: (block) => {
            const fp = block.position;
            return (
              mineBounds(fp) &&
              desirable(fp) &&
              directions.some(
                (d) =>
                  air(home.read(fp.plus(d))) &&
                  floorSolid(fp.plus(d).offset(0, -1, 0)),
              )
            );
          },
        })
      : [];
    if (faces.length) console.log("FACES", faces.map(xyz));
    const faceRank = (p: Vec3) =>
      isDiamond(p) ? -1 : home.read(p)?.endsWith(tier + "_ore") ? 0 : 1;
    faces.sort(
      (a, c) =>
        faceRank(a) - faceRank(c) ||
        a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
    );
    for (const face of faces.slice(0, 12)) {
      const faceKey = face.toString();
      if ((faceSkipped.get(faceKey) ?? 0) > Date.now()) continue;
      const stand = directions
        .map((d) => face.plus(d))
        .find(
          (st) =>
            mineBounds(st) &&
            air(home.read(st)) &&
            air(home.read(st.offset(0, 1, 0))) &&
            floorSolid(st.offset(0, -1, 0)) &&
            approach(st, 100),
        );
      if (!stand) {
        faceSkipped.set(faceKey, Date.now() + 60000);
        console.log("FACE_NOSTAND", xyz(face));
        continue;
      }
      try {
        if (!b.entity.position.floored().equals(stand)) await walkToOre(stand, face);
        if (!hasVisibleFace(b.blockAt(face)!)) {
          faceSkipped.set(faceKey, Date.now() + 60000);
          continue;
        }
        const result = await digTarget(face, stand, stand, undefined, true);
        if (result === "dug") return false;
        faceSkipped.set(faceKey, Date.now() + 60000);
      } catch (error) {
        if (error instanceof RouteOre) throw error;
        if (!watch.ok() || home.halted) throw error;
        faceSkipped.set(faceKey, Date.now() + 60000);
        console.log("FACE_SKIP", xyz(face), String(error));
      }
    }
    if (await freshWork()) return false;
    journey.mineFailures++;
    return true;
  }
  const worn = (slot: "head" | "torso" | "legs" | "feet") =>
    b.inventory.slots[b.getEquipmentDestSlot(slot)]?.name;
  const targets = () =>
    remaining(
      (name) =>
        name.endsWith("_pickaxe")
          ? b.inventory.items().filter((i) => i.name === name && durable(i))
              .length
          : s.count(name),
      worn,
    );
  const diamondEnabled = home.progression === "diamond" || args[0] === "deep" || order?.item === "diamond";
  const readyDiamondGear = (stored = 0) =>
    diamondEnabled ? affordableDiamond(targets(), s.count("diamond") + stored) : undefined;
  const nextGear = (ironOnly = false, stored = 0) => {
    const diamond = readyDiamondGear(stored);
    if (state.diamondOre && !diamondPick())
      return diamond?.[0] === "diamond_pickaxe" ? diamond : ironPickTarget;
    return diamond ?? targets().find(([name]) => (diamondEnabled && !ironOnly) || name.startsWith("iron_"));
  };
  const cursorName = () => b.inventory.selectedItem?.name;
  async function dress() {
    return withLease("use", "dress", (lease) =>
      dressOnLease(lease),
    );
  }
  async function dressOnLease(lease?: ControlLease) {
    for (const [name, , slot] of [...upgrades].reverse()) {
      if (
        !slot ||
        worn(slot) === name ||
        !s.count(name) ||
        worn(slot)?.startsWith("netherite_") ||
        worn(slot)?.startsWith("diamond_")
      )
        continue;
      for (let attempt = 0; attempt < 2 && worn(slot) !== name; attempt++) {
        s.check();
        if (b.currentWindow || b.inventory.selectedItem)
          throw Error("inventory busy before armor");
        const item = b.inventory.items().find((i) => i.name === name);
        if (!item) {
          await delay(400);
          continue;
        }
        const source = item.slot;
        await runControlAction(b, () => b.clickWindow(source, 0, 0), { cleanup: "window" });
        await delay(150);
        if (cursorName() === name) {
          await runControlAction(b, () => b.clickWindow(b.getEquipmentDestSlot(slot), 0, 0), { cleanup: "window" });
          await delay(180);
        }
        if (b.inventory.selectedItem && !b.inventory.slots[source])
          await runControlAction(b, () => b.clickWindow(source, 0, 0), { cleanup: "window" });
        await delay(450);
        if (b.inventory.selectedItem) throw Error("armor cursor occupied");
      }
      if (worn(slot) !== name) throw Error("equip failed " + name);
      console.log("WORN", slot, name);
    }
  }
  async function forge(target = nextGear(state.job.goal === "Starter cabin" && !state.rebuilt)) {
    await dress();
    if (!target) return true;
    const [name, cost, slot] = target;
    if (name.startsWith("diamond_") && s.count("diamond") < cost)
      throw Error("mine diamonds for " + name);
    if (name.startsWith("iron_") && s.count("iron_ingot") < cost) {
      if (!s.count("raw_iron")) throw Error("mine more iron for " + name);
      const fuel = [
        "coal",
        "charcoal",
        ...["jungle", "oak", "spruce", "birch", "acacia", "dark_oak"].flatMap(
          (w) => [w + "_planks", w + "_log", w + "_door"],
        ),
        "stick",
      ].find((name) => s.count(name) > 0);
      if (!fuel) {
        const log = logSpecies();
        if (!log) throw Error("bring fuel");
        s.wood = log;
        await s.craft(log + "_planks");
        return false;
      }
      if(rebuilding && existsSync(kilnFile)){
        await serviceKiln();
        return false;
      }
      await enter();
      if(!rebuilding)await walkInside();
      await emptyHand();
      s.furnaceSite = homeFurnace();
      await s.smelt("iron_ingot", "raw_iron");
      return false;
    }
    // House procurement uses the same iron target only to reach a carried
    // reserve; once the reserve is present there is nothing to craft/equip.
    if (name === "iron_ingot") return true;
    const sticksNeeded = name.endsWith("_sword") ? 1 : 2;
    if (!slot && s.count("stick") < sticksNeeded) {
      if (!(await ensureSticks(sticksNeeded)))
        throw Error("bring wood for sticks");
      return false;
    }
    await craft(name);
    if (slot) await dress();
    else if (s.count(name))
      await runControlAction(b, () => b.equip(b.registry.itemsByName[name].id, "hand"), { cleanup: "use" });
    return false;
  }
  // ---- Field workstation: smelt and craft next to the mine face ----
  const solidFloor = (p: Vec3) => {
    const block = b.blockAt(p);
    const name = home.read(p) ?? "";
    return (
      !!block &&
      block.boundingBox === "block" &&
      !["water", "lava", "magma_block", "powder_snow"].includes(name)
    );
  };
  const fieldStandable = (p: Vec3) =>
    fieldPointOk(p) &&
    air(home.read(p)) &&
    air(home.read(p.offset(0, 1, 0))) &&
    solidFloor(p.offset(0, -1, 0));
  // The mining zone is independent of the old surveyed galleries. Every
  // new face still passes the natural-block, liquid and protection checks.
  const inMiningDistrict = (p: Vec3) => inside(s.z.mine, p);
  // Leave room for GoalNear's tolerance and the mob near an escape site.
  const dryHub = () =>
    selectGallery(base, surveySkipped, (p) =>
      !risk.dangerous(p, 6) && !blockedMineArea(p) && mineBounds(p) && fieldStandable(p),
    );
  const safeRelocation = (path: readonly pf.Move[]) =>
    path.length > 0 && path.length < 600 &&
    path.every((step, i) =>
      risk.canStep(i ? path[i - 1] : b.entity.position.floored(), step),
    );
  function pickFieldCells(
    count: number,
    blocked: Set<string>,
    near?: Vec3,
  ): Vec3[] {
    const hub = dryHub()?.p;
    const origin = b.entity.position.floored();
    const centers: Vec3[] = [];
    for (const c of hub ? [origin, hub] : [origin]) {
      if (
        inside(s.z.mine, c) &&
        inside(s.z.travel, c) &&
        permitted(zones, c, "tunnel") &&
        !centers.some((x) => x.equals(c))
      )
        centers.push(c);
    }
    if (!centers.length) return [];
    const cells = new Map<string, Vec3>();
    for (const c of centers) {
      for (let dx = -14; dx <= 14; dx++)
        for (let dz = -14; dz <= 14; dz++) {
          if (Math.abs(dx) + Math.abs(dz) > 18) continue;
          const p = new Vec3(c.x + dx, c.y, c.z + dz);
          const key = p.toString();
          if (cells.has(key)) continue;
          if (!fieldStandable(p)) continue;
          if (blocked.has(key)) continue;
          if (isOwnStation(p)) continue;
          cells.set(key, p);
        }
    }
    if (!cells.size) return [];
    const allowed = (p: Vec3) =>
      cells.has(p.toString()) &&
      !blocked.has(p.toString()) &&
      !isOwnStation(p) &&
      fieldStandable(p);
    const bfs = (start: Vec3, can: (p: Vec3) => boolean) => {
      const seen = new Set<string>([start.toString()]);
      const queue: Vec3[] = [start];
      for (let i = 0; i < queue.length; i++) {
        const cur = queue[i];
        for (const d of directions) {
          const next = cur.plus(d);
          const key = next.toString();
          if (seen.has(key) || !can(next)) continue;
          seen.add(key);
          queue.push(next);
        }
      }
      return queue;
    };
    const any = [...cells.values()];
    const startCell =
      (allowed(origin) && origin) ||
      any
        .filter((p) => allowed(p))
        .sort((a, c) => a.distanceTo(origin) - c.distanceTo(origin))[0];
    if (!startCell) return [];
    const component = bfs(startCell, allowed);
    const compSet = new Set(component.map((p) => p.toString()));
    const candidates: Vec3[] = [];
    for (const p of component) {
      if (p.equals(origin)) continue;
      if (!air(home.read(p)) || !air(home.read(p.offset(0, 1, 0)))) continue;
      if (!solidFloor(p.offset(0, -1, 0))) continue;
      // A station must not cut a 1-wide gallery in two: removing this cell
      // must leave every other walkable cell in the local component connected.
      const neighbours = directions
        .map((d) => p.plus(d))
        .filter((n) => compSet.has(n.toString()));
      if (!neighbours.length) continue;
      const rest = bfs(neighbours[0], (n) => compSet.has(n.toString()) && !n.equals(p));
      if (rest.length !== component.length - 1) continue;
      candidates.push(p);
    }
    const score = (p: Vec3) =>
      p.distanceTo(hub ?? origin) * 0.5 +
      p.distanceTo(origin) * 0.3 +
      (p.equals(origin) ? 2 : 0) +
      (near ? p.distanceTo(near) * 1.2 : 0) +
      (routeCells.has(p.toString()) ? 6 : 0) +
      (protectedFloor.has(p.offset(0, -1, 0).toString()) ? 10 : 0);
    candidates.sort((a, c) => score(a) - score(c));
    return candidates.slice(0, count);
  }
  async function placeFieldBlock(cell: Vec3, name: string, itemName = name) {
    if (!fieldPointOk(cell)) throw Error("field site outside mine");
    if (!air(home.read(cell)) || !air(home.read(cell.offset(0, 1, 0))))
      throw Error("field site obstructed");
    const support = b.blockAt(cell.offset(0, -1, 0));
    if (!support || support.boundingBox !== "block")
      throw Error("field site has no floor");
    const spots = directions
      .map((d) => cell.plus(d))
      .filter((p) => fieldStandable(p))
      .sort(
        (a, c) =>
          a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
      );
    let last: unknown;
    for (const spot of spots) {
      try {
        s.check();
        await robustWalk(
          new pf.goals.GoalNear(spot.x + 0.5, spot.y, spot.z + 0.5, 0.25),
        );
        const item = b.inventory
          .items()
          .find((i) => i.name === itemName);
        if (!item) throw Error("missing " + itemName);
        await runControlAction(b, () => b.equip(item, "hand"), { cleanup: "use" });
        await b.lookAt(support.position.offset(0.5, 1, 0.5), true);
        await delay(160);
        s.check();
        if (
          !air(home.read(cell)) ||
          !air(home.read(cell.offset(0, 1, 0))) ||
          home.read(cell.offset(0, -1, 0)) !== support.name
        )
          throw Error("field site changed");
        await runControlAction(b, () => b.placeBlock(support, new Vec3(0, 1, 0)), { cleanup: "use" });
        await delay(350);
        if (home.read(cell) !== name)
          throw Error("field place unconfirmed " + (home.read(cell) ?? "?"));
        console.log("FIELD_PLACED", name, xyz(cell), "from", xyz(spot));
        return;
      } catch (error) {
        last = error;
        if (home.halted || !watch.ok()) throw error;
        console.log("FIELD_PLACE_SKIP", name, xyz(cell), String(error));
      }
    }
    throw last instanceof Error ? last : Error("field place failed");
  }
  async function ensureFieldBench(): Promise<Vec3> {
    let bench = fieldData.bench ? pos(fieldData.bench) : undefined;
    if (bench && !fieldPointOk(bench)) {
      delete fieldData.bench;
      saveFieldData(fieldData);
      bench = undefined;
    }
    if (bench) {
      const name = home.read(bench);
      if (
        name !== "crafting_table" &&
        (!air(name) || !air(home.read(bench.offset(0, 1, 0))))
      ) {
        delete fieldData.bench;
        saveFieldData(fieldData);
        bench = undefined;
      }
    }
    if (!bench) {
      if (!s.count("crafting_table") && !(await ensurePlanks(4)))
        throw Error("need planks for field bench");
      const blocked = new Set<string>();
      if (fieldData.furnace) blocked.add(pos(fieldData.furnace).toString());
      const cells = pickFieldCells(1, blocked);
      if (!cells.length) throw Error("no safe field bench site");
      bench = cells[0];
      fieldData.bench = xyz(bench);
      fieldData.site = xyz(base);
      saveFieldData(fieldData);
    }
    if (home.read(bench) !== "crafting_table") {
      if (!s.count("crafting_table")) {
        if (!(await ensurePlanks(4)))
          throw Error("need planks for field bench");
        await s.craft("crafting_table");
      }
      if (home.read(bench) !== "crafting_table")
        await placeFieldBlock(bench, "crafting_table");
    }
    return bench;
  }
  async function ensureFieldFurnace(): Promise<Vec3> {
    let furnace = fieldData.furnace ? pos(fieldData.furnace) : undefined;
    if (furnace && !fieldPointOk(furnace)) {
      delete fieldData.furnace;
      delete fieldData.smelt;
      saveFieldData(fieldData);
      furnace = undefined;
    }
    if (furnace) {
      const name = home.read(furnace);
      if (
        name !== "furnace" &&
        (!air(name) || !air(home.read(furnace.offset(0, 1, 0))))
      ) {
        delete fieldData.furnace;
        delete fieldData.smelt;
        saveFieldData(fieldData);
        furnace = undefined;
      }
    }
    if (!furnace) {
      const bench = await ensureFieldBench();
      const blocked = new Set<string>([bench.toString()]);
      const cells = pickFieldCells(1, blocked, bench);
      if (!cells.length) throw Error("no safe field furnace site");
      furnace = cells[0];
      fieldData.furnace = xyz(furnace);
      fieldData.site = xyz(base);
      saveFieldData(fieldData);
    }
    if (home.read(furnace) !== "furnace") {
      if (!s.count("furnace")) {
        if (s.count("cobblestone") < 8)
          throw Error("need cobblestone for field furnace");
        const bench = await ensureFieldBench();
        const previous = s.workbench;
        s.workbench = bench;
        try {
          await s.craft("furnace");
        } finally {
          s.workbench = previous;
        }
      }
      if (home.read(furnace) !== "furnace")
        await placeFieldBlock(furnace, "furnace");
    }
    return furnace;
  }
  async function withFieldFurnace<T>(
    site: Vec3,
    fn: (furnace: Awaited<ReturnType<typeof b.openFurnace>>) => Promise<T>,
  ): Promise<T> {
    if (home.read(site) !== "furnace") throw Error("field furnace missing");
    const spots = directions
      .map((d) => site.plus(d))
      .filter((p) => fieldStandable(p))
      .sort(
        (a, c) =>
          a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
      );
    let last: unknown;
    for (const spot of spots) {
      try {
        s.check();
        if (b.entity.position.distanceTo(spot.offset(0.5, 0, 0.5)) > 1.35)
          await robustWalk(
            new pf.goals.GoalNear(spot.x + 0.5, spot.y, spot.z + 0.5, 0.25),
          );
        await emptyHand();
        s.check();
        const block = b.blockAt(site);
        if (!block || block.name !== "furnace")
          throw Error("field furnace missing");
        await b.lookAt(site.offset(0.5, 0.5, 0.5), true);
        await delay(100);
        const furnace = await openFurnaceLeased(block);
        try {
          return await fn(furnace);
        } finally {
          try {
            await furnace.close();
          } catch {}
        }
      } catch (error) {
        last = error;
        if (home.halted || !watch.ok()) throw error;
        console.log("FIELD_FURNACE_SKIP", xyz(site), String(error));
      }
    }
    throw last instanceof Error ? last : Error("field furnace unavailable");
  }
  function fieldFuelPlan(count: number) {
    for (const name of ["coal", "charcoal"]) {
      const have = s.count(name);
      const need = Math.ceil(count / 8);
      if (have >= need) return { name, count: need };
    }
    for (const sp of woodSpecies) {
      const name = sp + "_planks";
      if (s.count(name) >= count) return { name, count };
    }
    for (const sp of woodSpecies) {
      const name = sp + "_log";
      if (s.count(name) >= count) return { name, count };
    }
    return undefined;
  }
  async function startFieldSmelt(
    input: string,
    output: string,
    count: number,
  ): Promise<number> {
    const available = Math.min(count, s.count(input));
    if (available <= 0) throw Error("no field input " + input);
    const fuel = fieldFuelPlan(available);
    if (!fuel) throw Error("no field fuel");
    const site = await ensureFieldFurnace();
    let loaded = 0;
    await withFieldFurnace(site, async (furnace) => {
      const out = furnace.outputItem();
      if (out && out.name !== output)
        throw Error("field furnace occupied by " + out.name);
      if (out) await furnace.takeOutput();
      const active = furnace.inputItem();
      if (active && active.name !== input)
        throw Error("field furnace busy with " + active.name);
      const already = active?.count ?? 0;
      const put = Math.max(0, Math.min(available - already, available));
      if (put > 0)
        await furnace.putInput(b.registry.itemsByName[input].id, null, put);
      const hasFuel =
        furnace.fuelItem()?.name === fuel.name || !!furnace.fuel;
      if (!hasFuel)
        await furnace.putFuel(
          b.registry.itemsByName[fuel.name].id,
          null,
          fuel.count,
        );
      loaded = already + put;
      console.log(
        "FIELD_SMELT_START",
        xyz(site),
        input,
        output,
        loaded,
        fuel.name,
        fuel.count,
      );
    });
    if (loaded <= 0) throw Error("field smelt not loaded");
    fieldData.smelt = {
      startedAt: Date.now(),
      dueAt: Date.now() + loaded * 10500 + 2500,
      input,
      output,
      count: loaded,
    };
    saveFieldData(fieldData);
    return loaded;
  }
  async function collectFieldSmelt(): Promise<
    { output: string; gained: number; left: number } | undefined
  > {
    const smelt = fieldData.smelt;
    if (!smelt || !fieldData.furnace) return undefined;
    const site = pos(fieldData.furnace);
    if (!fieldPointOk(site) || home.read(site) !== "furnace") {
      console.log("FIELD_FURNACE_LOST", xyz(site));
      delete fieldData.smelt;
      delete fieldData.furnace;
      saveFieldData(fieldData);
      return undefined;
    }
    const before = s.count(smelt.output);
    let left = 0;
    await withFieldFurnace(site, async (furnace) => {
      const out = furnace.outputItem();
      if (out) {
        if (out.name !== smelt.output)
          throw Error("field furnace holds " + out.name);
        await furnace.takeOutput();
        await delay(300);
      }
      left = furnace.inputItem()?.count ?? 0;
    });
    await delay(250);
    const gained = Math.max(0, s.count(smelt.output) - before);
    if (left > 0) {
      fieldData.smelt = {
        ...smelt,
        dueAt: Date.now() + left * 10500 + 2500,
        count: left,
      };
    } else delete fieldData.smelt;
    saveFieldData(fieldData);
    console.log("FIELD_SMELT_DONE", smelt.output, gained, "left", left);
    return { output: smelt.output, gained, left };
  }
  async function fieldSticks(need: number): Promise<boolean> {
    let guard = 0;
    while (s.count("stick") < need && guard++ < 8) {
      if (anyPlanks() < 2) {
        const sp = logSpecies();
        if (!sp) break;
        s.wood = sp;
        await s.craft(sp + "_planks");
      }
      const sp = plankSpecies() ?? logSpecies() ?? wood;
      s.wood = sp;
      await s.craft("stick");
    }
    return s.count("stick") >= need;
  }
  async function fieldForge(target: Target | undefined): Promise<boolean> {
    if (!target) return false;
    const [name, cost, slot] = target;
    const iron = name.startsWith("iron_");
    const stone = name === "stone_pickaxe";
    if (!iron && !stone && !name.startsWith("diamond_")) return false;
    const metal = iron ? "iron_ingot" : stone ? "cobblestone" : "diamond";
    if (s.count(metal) < cost) {
      if (!iron) return false;
      if (!s.count("raw_iron")) return false;
      const need = cost - s.count("iron_ingot");
      const batch = Math.min(s.count("raw_iron"), Math.max(1, need));
      const loaded = await startFieldSmelt("raw_iron", "iron_ingot", batch);
      console.log("FIELD_SMELT_LOADED", loaded);
      return true;
    }
    if (slot && worn(slot) === name) return true;
    if (name === "iron_ingot") return false;
    const bench = await ensureFieldBench();
    const sticks = slot ? 0 : name.endsWith("_sword") ? 1 : 2;
    if (sticks && s.count("stick") < sticks) {
      if (!(await fieldSticks(sticks)))
        throw Error("field needs wood for sticks");
    }
    const previous = s.workbench;
    s.workbench = bench;
    try {
      const before = s.count(name);
      await s.craft(name);
      await delay(300);
      if (s.count(name) <= before)
        throw Error("field craft unconfirmed " + name);
    } finally {
      s.workbench = previous;
    }
    if (slot) await dress();
    else {
      const item = b.inventory.items().find((i) => i.name === name);
      if (item) await runControlAction(b, () => b.equip(item, "hand"), { cleanup: "use" });
    }
    console.log("FIELD_CRAFT", name, inventory(b));
    return true;
  }

  async function cleanupJunk(): Promise<boolean> {
    const dropped: string[] = [];
    while (dropped.length < 4 && b.inventory.emptySlotCount() < 7) {
      if (s.threat() || home.halted || b.currentWindow || b.inventory.selectedItem) break;
      const item = expendableStack(
        b.inventory.items().filter((i) => i.name !== "rotten_flesh" &&
          !(replacesCabin && ["cobbled_deepslate", "diorite", "andesite", "granite"].includes(i.name))),
        order?.item, home.life.status().stoneTarget,
      );
      if (!item) break;
      s.check();
      try {
        await runControlAction(b, () => b.tossStack(item), { cleanup: "use" });
      } catch {
        break;
      }
      dropped.push(item.name);
      await delay(140);
    }
    if (dropped.length) console.log("JUNK_DROP", dropped.length, dropped.join(","));
    return dropped.length > 0;
  }

  async function step() {
    const missing = chests.find((p) => home.read(p) !== "chest");
    if (missing) {
      const need = chests.filter((p) => home.read(p) !== "chest").length;
      if (s.count("chest") < need) await craft("chest");
      else await place(missing, "chest");
      return;
    }
    const next = furnaces.find((p) => home.read(p) !== "furnace");
    if (next) {
      const need = furnaces.filter((p) => home.read(p) !== "furnace").length;
      if (s.count("furnace") >= need) await place(next, "furnace");
      else if (s.count("cobblestone") >= 8 * (need - s.count("furnace"))) {
        if (!insideRoom() && b.entity.position.y < base.y)
          await home.returnHome(state);
        await craft("furnace");
      } else {
        if (insideRoom()) await leaveRoom();
        if (await mine()) throw Error("no more stone on route");
      }
      return;
    }
    if (b.entity.position.y < base.y) await home.returnHome(state);
    await dress();
    const target = nextGear();
    if (
      target &&
      (target[0].startsWith("iron_")
        ? s.count("iron_ingot") >= target[1] || s.count("raw_iron")
        : s.count("diamond") >= target[1])
    )
      return forge();
    await storeGoods();
    return true;
  }
  async function rebuildMod(
    modeName: "plan" | "work",
    limitSeconds: number,
    buildWood = state.rebuildWood ?? wood,
  ) {
    if (replacesCabin) {
      if (modeName === "plan") {
        console.log("HOUSE_PROJECT", JSON.stringify(houseProject));
        return;
      }
      throw Error("selected house project needs its imported blueprint executor: " + houseProject.plan);
    }
    const oldBase = state.site.base;
    const { plan, remove } = rebuildPlan(oldBase, state.job.plan!, buildWood);
    for (const cell of plan) {
      const p = pos(cell.at);
      if (!inside(s.z.build, p) || !permitted(zones, p, "home"))
        throw Error("new house exceeds reviewed plot " + p);
    }
    // Keep the marker, bed, station and furniture untouched.
    const protectedCells = [
      pos(state.site.marker),
      ...(state.bed ? [pos(state.bed)] : []),
      benchSite,
      ...chests,
      ...furnaces,
    ].map((p) => p.toString());
    for (const cell of plan) {
      const p = pos(cell.at);
      if (protectedCells.includes(p.toString()) && home.read(p) !== cell.name)
        throw Error("new house conflicts with fixed object " + p);
    }
    const order = buildOrder(plan);
    const missing = order.filter((c) => home.read(pos(c.at)) !== c.name);
    const report = () => {
      const missing = order.filter((c) => home.read(pos(c.at)) !== c.name);
      return {
        oldBase,
        gather: renovationNeeds(missing, buildWood, s.count),
        total: plan.length,
        placed: plan.length - missing.length,
        remaining: missing.length,
        toRemove: remove.filter((c) => home.read(pos(c.at)) === c.name).length,
        next: order.find((c) => home.read(pos(c.at)) !== c.name)?.at,
        materials: rebuildBill(missing),
        removal: rebuildBill(
          remove.filter((c) => home.read(pos(c.at)) === c.name),
        ),
      };
    };
    if (modeName === "plan") {
      console.log("REBUILD", report());
      return;
    }
    const end = Date.now() + limitSeconds * 1000;
    // Pull prepared building stone from the right chest before rebuilding.
    let needStone =
      missing.filter((c) => c.name === "cobblestone").length -
      s.count("cobblestone");
    if (needStone > 0) {
      for (let i = 0; i < 6 && needStone > 0; i++) {
        const before = s.count("cobblestone");
        try {
          await withdraw("cobblestone", needStone, undefined, true);
        } catch {}
        const gained = s.count("cobblestone") - before;
        if (gained <= 0) break;
        needStone -= gained;
      }
    }
    const gather = renovationNeeds(missing, buildWood, s.count);
    if (Object.keys(gather).length)
      throw Error("gather before demolition " + JSON.stringify(gather));
    const previousBlocks = new Map(remove.map((c) => [c.at.join(","), c.name]));
    for (const c of missing) {
      const name = home.read(pos(c.at));
      if (
        !name ||
        !(
          air(name) ||
          ["short_grass", "fern"].includes(name) ||
          previousBlocks.get(c.at.join(",")) === name
        )
      )
        throw Error("unverified block at renovation site " + c.at);
    }
    // Start inside with the door open so pathing works in both directions.
    if (!insideRoom()) await enter();
    if (!b.blockAt(door)?.getProperties().open) await toggle(true);
    const dropNames = new Set<string>();
    const digAt = async (p: Vec3, expected?: string) => {
      const block = b.blockAt(p);
      if (!block || air(block.name) || block.name === "cave_air") return false;
      if (expected && block.name !== expected)
        throw Error("unexpected block " + block.name + " at " + p);
      if (!inside(s.z.build, p) || !permitted(zones, p, "home"))
        throw Error("outside rebuild plot " + p);
      if (protectedCells.includes(p.toString()))
        throw Error("cannot demolish fixed object " + p);
      await s.approach(p, 4.2);
      const current = b.blockAt(p);
      if (!current || air(current.name)) return false;
      if (current.name !== block.name) throw Error("block changed at " + p);
      const tool = b.pathfinder.bestHarvestTool(current);
      if (tool) await runControlAction(b, () => b.equip(tool, "hand"), { cleanup: "use" });
      s.check();
      await b.lookAt(p.offset(0.5, 0.5, 0.5), true);
      await delay(120);
      if (!b.canDigBlock(current)) throw Error("cannot dig " + p);
      await runControlAction(b, () => b.dig(current, true, "raycast"), { cleanup: "dig" });
      await delay(180);
      if (!air(home.read(p))) throw Error("dig rejected " + p);
      memory.setBlock(p.x, p.y, p.z, home.read(p));
      return true;
    };
    const pickup = async () => {
      for (let n = 0; n < 40; n++) {
        const drop = b.nearestEntity(
          (e) =>
            e.name === "item" &&
            e.position.distanceTo(base) < 10 &&
            inside(s.z.build, e.position) &&
            e.position.y >= base.y - 1 &&
            e.position.y <= base.y + 8,
        );
        if (!drop) break;
        const q = drop.position.floored();
        try {
          await walk(q, 0);
        } catch {
          await delay(300);
        }
        await delay(250);
      }
      for (const e of Object.values(b.entities))
        if (e.name === "item" && e.position.distanceTo(base) < 10)
          dropNames.add(e.getDroppedItem()?.name ?? "item");
    };
    // Demolish only the old blueprint cells that do not match the new plan.
    const oldOrder = [...remove].sort((a, b) => b.at[1] - a.at[1]);
    let removed = 0;
    for (const cell of oldOrder) {
      if (Date.now() >= end || home.halted) break;
      const p = pos(cell.at);
      if (home.read(p) !== cell.name) continue;
      s.check();
      if (b.food < 16) await s.eat();
      if (b.food < 10) throw Error("food depleted");
      if (!s.threat()) await home.greet?.();
      s.check();
      if (await digAt(p, cell.name)) removed++;
      if (removed % 8 === 0) console.log("DEMOLISH", removed, xyz(p));
    }
    await pickup();
    if (Date.now() < end && !home.halted) console.log("DEMOLISHED", removed);
    // Build missing cells in a supported order. Logs of each wood species
    // recovered during demolition are converted to planks on demand.
    for (const cell of order) {
      if (Date.now() >= end || home.halted) break;
      const p = pos(cell.at);
      const current = home.read(p);
      if (current === cell.name) continue;
      s.check();
      if (b.food < 16) await s.eat();
      if (b.food < 10) throw Error("food depleted");
      if (!s.threat()) await home.greet?.();
      s.check();
      if (
        current &&
        !air(current) &&
        current !== "short_grass" &&
        current !== "fern"
      )
        throw Error("unexpected block during renovation " + p);
      else if (current === "short_grass" || current === "fern") {
        await digAt(p, current);
      }
      if (!s.count(cell.name)) {
        if (cell.name === "cobblestone") {
          try {
            await withdraw("cobblestone", 4, undefined, true);
          } catch {}
        } else if (cell.name.endsWith("_planks")) {
          const sp = cell.name.slice(0, -7);
          if (s.count(sp + "_log") > 0) {
            s.wood = sp;
            await s.craft(cell.name);
          }
        } else if (cell.name.endsWith("_log")) {
          try {
            await withdraw(cell.name, 1, undefined, true);
          } catch {}
        }
      }
      if (!s.count(cell.name)) throw Error("rebuild needs " + cell.name);
      if (protectedCells.includes(p.toString()))
        throw Error("placement blocked by fixed object " + p);
      await s.place(p, cell.name);
      memory.setBlock(p.x, p.y, p.z, cell.name);
      console.log("BUILT", cell.phase, cell.name, xyz(p));
    }
    await pickup();
    const final = report();
    console.log("REBUILD", final);
    if (!final.remaining && !final.toRemove) {
      console.log("HOUSE_REBUILT", plan.length);
      state.rebuilt = true;
      state.job.progress = `rebuilt ${plan.length} blocks`;
      state.job.status = "done";
      home.save(state);
      if (b.blockAt(door)?.getProperties().open) await toggle(false);
    }
  }
  async function salvageRoofPlanks(limit: number) {
    const oldBase = state.site.base;
    const { remove } = rebuildPlan(oldBase, state.job.plan!, wood);
    const roofY = oldBase[1] + 4;
    const candidates = remove
      .filter((cell) => cell.name === wood + "_planks" && cell.at[1] === roofY)
      .sort(
        (a, c) =>
          pos(a.at).distanceTo(b.entity.position) -
          pos(c.at).distanceTo(b.entity.position),
      );
    if (!candidates.length) throw Error("no removable roof planks");
    if (!insideRoom()) await enter();
    let dug = 0;
    for (const cell of candidates) {
      if (dug >= limit || home.halted) break;
      const p = pos(cell.at);
      if (home.read(p) !== cell.name) continue;
      try {
        await s.approach(p, 4.2);
        s.check();
        const block = b.blockAt(p);
        if (!block || !block.diggable) continue;
        const tool = b.pathfinder.bestHarvestTool(block);
        if (tool) await runControlAction(b, () => b.equip(tool, "hand"), { cleanup: "use" });
        await b.lookAt(p.offset(0.5, 0.5, 0.5), true);
        await delay(120);
        if (!b.canDigBlock(block)) continue;
        await runControlAction(b, () => b.dig(block, true, "raycast"), { cleanup: "dig" });
        await delay(250);
        if (!air(home.read(p))) throw Error("salvage dig rejected " + p);
        dug++;
        console.log("SALVAGE", dug, xyz(p));
      } catch (error) {
        console.log("SALVAGE_SKIP", xyz(p), String(error));
      }
    }
    for (let attempt = 0; attempt < 30; attempt++) {
      const drop = b.nearestEntity(
        (e) =>
          e.name === "item" &&
          e.position.distanceTo(base) < 12 &&
          inside(s.z.build, e.position),
      );
      if (!drop) break;
      try {
        await walk(drop.position.floored(), 0);
      } catch {}
      await delay(250);
    }
    console.log("SALVAGED", dug, s.count(wood + "_planks"));
  }
  const [mode = "status", limit = "90"] = args;
  const limitSeconds =
    mode === "house-chop" ? Number(args[2] ?? 240) :
    mode === "house-craft" ? 120 : Number(limit);
  const deadline = Date.now() + (Number.isFinite(limitSeconds) && limitSeconds > 0 ? limitSeconds : 90) * 1000;
  // Dispatch after the death/land listeners, combat guard and storage
  // bookkeeping have been initialized. The same finally covers every mode.
  const smithyFile = runtimePath("smithy.json");
  const seconds = Number(limit);
  async function dispatch() {
  if (mode === "far-survey") {
    const radius = Math.min(160, Math.max(16, Number(args[1] ?? 96)));
    const origin = pos(state.site.marker);
    const idsOf = (names: string[]) =>
      names
        .map((n) => b.registry.blocksByName[n]?.id)
        .filter((id): id is number => id != null);
    const scan = (names: string[], count = 2000) => {
      const ids = idsOf(names);
      return ids.length
        ? b.findBlocks({ point: origin, matching: ids, maxDistance: radius, count })
        : [];
    };
    const protectedAt = (p: Vec3) =>
      zones.protected.some((box) => inside(box, p));
    const exposed = (p: Vec3) =>
      directions.some((d) => air(home.read(p.plus(d)))) &&
      !directions.some((d) =>
        ["water", "lava"].includes(home.read(p.plus(d)) ?? ""),
      ) &&
      !["water", "lava"].includes(home.read(p.offset(0, 1, 0)) ?? "");
    const naturalRoot = (p: Vec3) =>
      /^(grass_block|dirt|podzol|rooted_dirt|coarse_dirt|mycelium|mud|moss_block)$/.test(
        home.read(p.offset(0, -1, 0)) ?? "",
      );
    const summarize = (points: Vec3[], filter?: (p: Vec3) => boolean) => {
      const list = filter ? points.filter(filter) : points;
      const byName: Record<string, number> = {};
      for (const p of list) {
        const n = home.read(p) ?? "unknown";
        byName[n] = (byName[n] ?? 0) + 1;
      }
      return { count: list.length, byName };
    };
    const darkLogs = scan(["spruce_log", "dark_oak_log"], 400);
    const darkSaplings = scan(["spruce_sapling", "dark_oak_sapling"], 400);
    const roofNames = [
      "cobbled_deepslate",
      "deepslate",
      "deepslate_bricks",
      "polished_deepslate",
      "blackstone",
      "polished_blackstone_bricks",
      "polished_blackstone",
    ];
    const roof = scan(roofNames, 4000);
    const clay = scan(["clay"], 1000);
    const otherLogs = scan(
      ["oak_log", "jungle_log", "birch_log", "acacia_log"],
      1500,
    );
    const animals = Object.values(b.entities).filter(
      (e) =>
        e.isValid &&
        /^(cow|pig|sheep|chicken|rabbit|horse|donkey|mule)$/.test(e.name ?? "") &&
        e.position.distanceTo(b.entity.position) < 64,
    ).length;
    console.log(
      "FAR_SURVEY",
      JSON.stringify({
        radius,
        darkWood: {
          logs: summarize(darkLogs),
          naturalRoots: summarize(darkLogs, naturalRoot),
          saplings: summarize(darkSaplings),
        },
        roofStone: {
          all: summarize(roof),
          exposed: summarize(roof, (p) => exposed(p) && !protectedAt(p)),
        },
        clay: {
          all: summarize(clay, (p) => !protectedAt(p)),
          exposed: summarize(clay, (p) => exposed(p) && !protectedAt(p)),
          inReviewedQuarry: summarize(clay, (p) =>
            permitted(zones, p, "quarry"),
          ),
        },
        otherWood: {
          logs: summarize(otherLogs, (p) => !protectedAt(p)),
          naturalRoots: summarize(otherLogs, (p) => !protectedAt(p) && naturalRoot(p)),
        },
        animals,
        position: xyz(b.entity.position),
      }),
    );
    return;
  }
  if (mode === "say") {
    const text = args
      .slice(1)
      .join(" ")
      .replace(/§./g, "")
      .replace(/[\p{C}]/gu, " ")
      .trim();
    if (!text || text.length > 120 || /^[\/@#]/.test(text))
      throw Error("expected plain short public message");
    b.chat(text);
    console.log("SAID", text.length);
    return;
  }
  if (mode === "house-survey") {
    await safeTask(() => runHouseSurvey());
    return;
  }
  if (mode === "house-plan" || mode === "house-report") {
    const project = loadHouseProject(houseProjectFile);
    const blueprint = loadBlueprint(
      project.blueprint,
    );
    const layout = inConstruction(project) ? survivalLayout(compileHouse(project,blueprint)) : compileHouse(project, blueprint);
    const plan=buildPlan(layout), reader=runtimeHouseReader(b,layout,zones);
    const current=houseRemainder(plan,reader);
    console.log(
      "HOUSE_PLAN",
      JSON.stringify({
        id: project.id,
        status: project.status,
        phase: project.phase,
        origin: layout.origin,
        rotation: layout.rotation,
        bounds: layout.bounds,
        palette: layout.palette,
        cells: layout.cells.length,
        items: totalItems(billItems(layout.cells)),
        mainDoorLower: layout.mainDoorLower,
        stages: project.stages,
        surveyAt: project.survey?.at,
        blockers: project.execution?.surveyBlockers,
        verification: current.unknown ? {unknown:current.unknown} : verifyHouse(layout,reader,plan),
        remaining: current.unknown ? undefined : current,
        production: !current.unknown && inConstruction(project) && home.life.inventoryKnown
          ? houseDemand() : undefined,
        stockKnown:home.life.inventoryKnown,
        deficits: !current.unknown && home.life.inventoryKnown
          ? materialDeficits(current.items,combinedHouseStock()) : undefined,
        supplies: project.execution?.supplies,
      }),
    );
    return;
  }
  if (mode === "house-site") {
    const x1 = Number(args[1] ?? base.x-10);
    const x2 = Number(args[2] ?? base.x+10);
    const z1 = Number(args[3] ?? base.z-10);
    const z2 = Number(args[4] ?? base.z+10);
    const y1 = Number(args[5] ?? base.y-8);
    const y2 = Number(args[6] ?? base.y+24);
    const blocks: Record<string, string> = {};
    const at: Vec3[] = [];
    for (let y = y1; y <= y2; y++)
      for (let z = z1; z <= z2; z++)
        for (let x = x1; x <= x2; x++) {
          const p = new Vec3(x, y, z);
          const blk = b.blockAt(p); const n = blk ? blk.name + (blk.getProperties && Object.keys(blk.getProperties()).length ? JSON.stringify(blk.getProperties()) : "") : "?";
          if (n === "air" || n === "cave_air") continue;
          blocks[p.toString()] = n;
          const bn = n.split("{")[0]; if (y >= 60 && y <= 86 && (["chest", "furnace", "crafting_table", "bed", "white_bed", "red_bed", "barrel", "stonecutter", "torch", "jungle_door", "oak_door"].includes(bn) || bn.endsWith("_bed") || bn.endsWith("_door")))
            at.push(p);
        }
    const inv: Record<string, number> = {};
    for (const i of b.inventory.items()) inv[i.name] = (inv[i.name] ?? 0) + i.count;
    console.log("HOUSE_SITE", JSON.stringify({
      pos: xyz(b.entity.position), time: b.time.timeOfDay, health: b.health, food: b.food,
      game: b.game?.gameMode, dimension: b.game?.dimension,
      blocks, interesting: at.map(xyz), inv,
      structures: Object.values(b.entities).filter(e => e.name && !["item"].includes(e.name) && e.position.distanceTo(b.entity.position) < 40).map(e => [e.name, xyz(e.position)]).slice(0,80),
    }));
    return;
  }
  if (mode === "house-blocks") {
    // Compact readable dump: non-natural / planned-volume blocks only.
    const x1 = Number(args[1] ?? base.x-8), z1 = Number(args[2] ?? base.z-8), y1 = Number(args[3] ?? base.y), x2 = Number(args[4] ?? base.x+8), z2 = Number(args[5] ?? base.z+8), y2 = Number(args[6] ?? base.y+20);
    const rows: string[] = [];
    for (let y = y1; y <= y2; y++) {
      const layer: string[] = [];
      for (let z = z1; z <= z2; z++) {
        const line: string[] = [];
        for (let x = x1; x <= x2; x++) {
          const p = new Vec3(x, y, z);
          const blk = b.blockAt(p); const n = blk ? blk.name + (Object.keys(blk.getProperties() ?? {}).length ? JSON.stringify(blk.getProperties()) : "") : "?";
          const bn = n.split("{")[0]; if (!["air", "cave_air", "short_grass", "tall_grass", "fern", "large_fern", "dandelion", "poppy"].includes(bn)) line.push(x + "," + z + "=" + n);
        }
        if (line.length) layer.push(line.join(" "));
      }
      if (layer.length) rows.push("y" + y + ": " + layer.join(" | "));
    }
    console.log("HOUSE_BLOCKS\n" + rows.join("\n"));
    return;
  }
  if (mode === "house-demolish-old") {
    await safeTask(async()=>{
      await dress();
      const until=Date.now()+seconds*1000;
      do {
        const result=await prepareSite(until);
        if(result.dug)continue;
        if(!home.life.inventoryKnown)await houseRefreshBank();
        if(!home.life.inventoryKnown || !await relocateServices())break;
      }while(Date.now()<until);
    });
    return;
  }
  if (mode === "house-pending-fix") {
    const {plan, reader} = constructionJournal();
    const journalFile = runtimePath("house-build.json");
    const journal = loadBuildJournal(plan, journalFile);
    if (!journal.pending) { console.log("PENDING_NONE"); return; }
    const p = journal.pending;
    const c = plan.cells[p.index];
    const a = reader.read(c);
    const have = s.count(p.item);
    console.log("PENDING_INFO", JSON.stringify({ index: p.index, step: p.step, item: p.item,
      before: p.before, cell: [c.name, c.at], actual: a ?? null, have }));
    // constructionJournal already requeued confirmed air. The normal
    // executor must validate any remaining intermediate or paired block.
    console.log("PENDING_UNCHANGED");
    return;
  }
  if (mode === "house-reconcile-verified") {
    const {plan, reader} = constructionJournal();
    const journalFile = runtimePath("house-build.json");
    const journal = loadBuildJournal(plan, journalFile);
    const removed: unknown[] = [];
    journal.verified = journal.verified.filter((i) => {
      const c = plan.cells[i];
      const a = reader.read(c);
      const ok = !!a && a.name === c.name && matchesBuildState(c, a.name, a.state);
      if (!ok) removed.push([i, c.local.join(","), c.at.join(","), c.name, a?.name ?? "?"]);
      return ok;
    });
    saveBuildJournal(journalFile, journal);
    console.log("RECONCILE_VERIFIED", JSON.stringify({ before: journal.verified.length + removed.length,
      after: journal.verified.length, removed }));
    return;
  }
  if (mode === "house-items-info") {
    const rows = (Object.values(b.entities) as Array<any>)
      .filter((e) => e.name === "item" && e.isValid && e.position.distanceTo(b.entity.position) < 16)
      .map((e) => {
        const it = e.getDroppedItem?.();
        return { id: e.id, at: xyz(e.position), item: it ? [it.name, it.count] : null,
          dist: Math.round(e.position.distanceTo(b.entity.position) * 10) / 10,
          valid: e.isValid };
      });
    console.log("ITEMS_INFO", JSON.stringify(rows));
    return;
  }
  if (mode === "graves-scan") {
    const rows = (Object.values(b.entities) as Array<any>)
      .filter((e) => e.name === "text_display" && e.isValid)
      .map((e) => {
        const below = e.position.floored().offset(0, -1, 0);
        return { at: xyz(e.position), texts: entityTexts(e), below: home.read(below),
          dist: Math.round(e.position.distanceTo(b.entity.position) * 10) / 10 };
      });
    console.log("GRAVES_SCAN", JSON.stringify(rows));
    return;
  }
  if (mode === "house-conflicts") {
    const {plan, reader, book} = constructionJournal();
    const out: Record<string, number> = {};
    for (const [i, c] of plan.cells.entries()) {
      const a = reader.read(c);
      if (!a || air(a.name) || matchesBuildState(c, a.name, a.state)) continue;
      const own = book.role(c.at);
      const key = (own ? "scaffold:" + own + ":" : "other:") + a.name + "->" + c.name + ":" + c.phase;
      out[key] = (out[key] ?? 0) + 1;
      if (out[key] <= 2) console.log("CONFLICT_SAMPLE", i, c.local.join(","), c.at.join(","), a.name, "->", c.name, own ?? "-");
    }
    console.log("CONFLICTS", JSON.stringify(Object.entries(out).sort((a,b)=>b[1]-a[1]).slice(0,40)));
    return;
  }
  if (mode === "house-place-test") {
    const [x, y, z] = args.slice(1, 4).map(Number);
    const item = args[4] ?? "cobblestone";
    await safeTask(async () => {
      const cell = {
        at: [x, y, z] as [number, number, number],
        local: [0, 0, 0] as [number, number, number],
        name: item,
        state: {},
        phase: "lower",
      };
      await placeHouseCell(
        b, s, cell, item, undefined,
        (text) => console.log("TEST_PLACE", text),
        (feet) => inside(s.z.build, feet) && permitted(zones, feet, "home"),
      );
      console.log("TEST_PLACED", xyz(new Vec3(x, y, z)), b.blockAt(new Vec3(x, y, z))?.name);
    });
    return;
  }
  if (mode === "house-place-std") {
    const [x, y, z] = args.slice(1, 4).map(Number);
    const item = args[4] ?? "cobblestone";
    await safeTask(async () => {
      const target = new Vec3(x, y, z);
      const anchor = target.offset(0, -1, 0);
      const it = b.inventory.items().find((i) => i.name === item);
      if (!it) throw Error("missing test item " + item);
      await runControlAction(b, () => b.equip(it, "hand"), { cleanup: "use" });
      await delay(200);
      console.log("STD_PRE", xyz(b.entity.position), b.heldItem?.name, b.blockAt(target)?.name, b.blockAt(anchor)?.name, "dist", b.entity.position.distanceTo(target.offset(0.5, 0.5, 0.5)));
      await b.lookAt(anchor.offset(0.5, 1.0, 0.5), true);
      await delay(250);
      try {
        await runControlAction(b, () => b.placeBlock(b.blockAt(anchor)!, new Vec3(0, 1, 0)), { cleanup: "use" });
      } catch (error) {
        console.log("STD_ERROR", String(error).slice(0, 300));
      }
      await delay(350);
      console.log("STD_POST", b.blockAt(target)?.name, "held", b.heldItem?.name);
    });
    return;
  }
  if (mode === "house-dig-test") {
    const [x, y, z] = args.slice(1, 4).map(Number);
    await safeTask(async () => {
      const p = new Vec3(x, y, z);
      await s.approach(p, 4.2);
      const block = b.blockAt(p);
      if (!block || air(block.name)) { console.log("TEST_DIG_EMPTY", xyz(p)); return; }
      await b.lookAt(p.offset(0.5, 0.5, 0.5), true);
      await delay(180);
      const tool = b.pathfinder.bestHarvestTool(block);
      if (tool) await runControlAction(b, () => b.equip(tool, "hand"), { cleanup: "use" });
      await b.lookAt(p.offset(0.5, 0.5, 0.5), true);
      await delay(150);
      await runControlAction(b, () => b.dig(block, true), { cleanup: "dig" });
      await delay(300);
      console.log("TEST_DUG", xyz(p), b.blockAt(p)?.name);
    });
    return;
  }
  if (mode === "house-unstick") {
    await safeTask(async () => {
      const dx = Number(args[1] ?? 1), dz = Number(args[2] ?? 0);
      const from = b.entity.position.clone();
      const target = new Vec3(from.x + dx * 2.2, from.y + 1.2, from.z + dz * 2.2);
      console.log("UNSTICK_BEFORE", xyz(b.entity.position), b.blockAt(b.entity.position.offset(0, -0.1, 0))?.name);
      await b.lookAt(target, true);
      b.setControlState("forward", true);
      if (b.entity.onGround) b.setControlState("jump", true);
      await delay(900);
      b.clearControlStates();
      await delay(250);
      console.log("UNSTICK_AFTER", xyz(b.entity.position), b.blockAt(b.entity.position.offset(0, -0.1, 0))?.name);
    });
    return;
  }
  if (mode === "house-pickup-safe") {
    const radius = Math.min(14, Math.max(2, Number(args[1] ?? 8)));
    await safeTask(async () => {
      const start = b.entity.position.clone();
      const collected: string[] = [];
      for (let n = 0; n < 40; n++) {
        s.check();
        if (s.threat()) { console.log("SAFE_PICKUP_THREAT"); break; }
        const drop = b.nearestEntity(
          (e) =>
            e.name === "item" &&
            e.isValid &&
            e.position.distanceTo(start) <= radius &&
            inside(s.z.build, e.position) &&
            permitted(zones, e.position, "home") &&
            e.position.y >= base.y - 0.01,
        );
        if (!drop) break;
        const name = drop.getDroppedItem?.()?.name ?? "item";
        console.log("SAFE_ITEM", name, xyz(drop.position).join(","));
        try {
          await walkWithSupervisor(
            new pf.goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.4),
            () => s.check(),
            { timeoutMs: 3500 },
            "pickup",
          );
          await delay(450);
          collected.push(name);
        } catch (error) {
          console.log("SAFE_PICKUP_SKIP", name, String(error).slice(0, 100));
          break;
        }
      }
      console.log("SAFE_PICKUP_DONE", collected.join(","), xyz(b.entity.position));
    });
    return;
  }
  if (mode === "house-kit") {
    await safeTask(async () => {
      await dress();
      const armor = () => ({
        head: b.inventory.slots[b.getEquipmentDestSlot?.("head") ?? 5]?.name ?? null,
        torso: b.inventory.slots[b.getEquipmentDestSlot?.("torso") ?? 6]?.name ?? null,
        legs: b.inventory.slots[b.getEquipmentDestSlot?.("legs") ?? 7]?.name ?? null,
        feet: b.inventory.slots[b.getEquipmentDestSlot?.("feet") ?? 8]?.name ?? null,
      });
      const hasHead = () => {
        const h = armor().head;
        return !!h && /helmet|cap|hat/.test(h);
      };
      if (!hasHead() && s.count("iron_ingot") >= 5) {
        await craftBatch("iron_helmet", 1);
      }
      await dress();
      console.log("HOUSE_KIT", JSON.stringify({ armor: armor(), iron_ingot: s.count("iron_ingot"), bread: s.count("bread"), health: b.health, food: b.food }));
    });
    return;
  }
  if (mode === "house-heal") {
    await safeTask(async () => {
      const end = Date.now() + Math.min(120, Math.max(10, Number(args[1] ?? 90))) * 1000;
      if (!insideRoom() && b.health < 18) {
        try { await enter(); } catch (error) { console.log("HEAL_ENTER_SKIP", String(error).slice(0, 100)); }
      }
      await dress();
      while (Date.now() < end) {
        s.check();
        if (s.threat()) { await delay(500); continue; }
        if (b.food < 20 && selectFood(b)) {
          try { await s.eat(); } catch (error) { console.log("HEAL_EAT_SKIP", String(error).slice(0, 100)); }
          continue;
        }
        if (b.health >= 19.5) break;
        await delay(1000);
        if (b.health >= 18 && b.food >= 18 && Date.now() > end - 2000) break;
      }
      console.log("HOUSE_HEAL", b.health, b.food, xyz(b.entity.position));
    });
    return;
  }
  if (mode === "house-food") {
    await safeTask(async () => {
      await dress();
      try {
        if (!insideRoom()) await home.returnHome(state);
        await delay(200);
      } catch {}
      const bake = async () => {
        const batches = Math.floor(s.count("wheat") / 3);
        if (batches <= 0) return;
        try { await craftBatch("bread", batches); }
        catch (error) { console.log("FOOD_CRAFT_SKIP", String(error).slice(0, 140)); }
      };
      await bake();
      if(b.food<18 && selectFood(b))await s.eat();
      if(b.health>=16 && !s.threat())await gatherHomeWheat(15);
      await bake();
      for (let i = 0; i < 8 && b.food < 20 && selectFood(b); i++) {
        try { await s.eat(); } catch (error) { console.log("FOOD_EAT_SKIP", String(error).slice(0, 120)); break; }
      }
      const end = Date.now() + Math.min(100, Math.max(10, Number(args[1] ?? 70))) * 1000;
      while (Date.now() < end && b.health < 19.5) {
        s.check();
        if (b.food < 20 && selectFood(b)) { try { await s.eat(); } catch {} }
        await delay(1000);
      }
      console.log("HOUSE_FOOD", JSON.stringify({
        health: b.health, food: b.food, bread: s.count("bread"),
        wheat: s.count("wheat"), seeds: s.count("wheat_seeds"), pos: xyz(b.entity.position),
      }));
    });
    return;
  }
  if (mode === "house-exit") {
    await safeTask(async () => {
      if (!insideRoom()) {
        console.log("EXIT_ALREADY", xyz(b.entity.position));
        return;
      }
      if (!b.blockAt(door)?.getProperties().open) await toggle(true);
      let aimX = door.x + 0.5;
      const doorBlock = b.blockAt(door);
      for (const shape of doorBlock?.shapes ?? []) {
        const [x1, , z1, x2, , z2] = shape;
        if (x2 - x1 < 0.99) {
          const free = x1 > 0.5 ? x1 / 2 : (1 + x1) / 2;
          aimX = door.x + free;
        }
        if (z2 - z1 < 0.99) {
          const free = z1 > 0.5 ? z1 / 2 : (1 + z1) / 2;
          aimX = door.x + free;
        }
      }
      await withMoveLease(
        b,
        home.supervisor ?? s.supervisor,
        async () => {
          for (let attempt = 0; attempt < 3 && insideRoom(); attempt++) {
            await alignTo(b, aimX, door.z + 1.6, () => s.check(), 0.075, 7000);
            if (!b.blockAt(door)?.getProperties().open) await toggle(true);
            await face(b, 0);
            try {
              const until = Date.now() + 3200;
              while (Date.now() < until) {
                s.check();
                const p = b.entity.position;
                if (!insideRoom() && p.z < door.z - 0.1) break;
                b.setControlState("forward", true);
                await delay(45);
              }
            } finally {
              b.clearControlStates();
            }
            await delay(220);
          }
        },
        { label: "house-exit" },
      );
      if (insideRoom()) throw Error("exit blocked");
      if (b.blockAt(door)?.getProperties().open) await toggle(false);
      console.log("EXIT_OK", xyz(b.entity.position));
    });
    return;
  }
  if (mode === "house-door") {
    const open = args[1] !== "close";
    await safeTask(async () => {
      await toggle(open);
      console.log("DOOR_STATE", String(b.blockAt(door)?.getProperties().open), xyz(b.entity.position));
    });
    return;
  }
  if (mode === "house-finish") {
    await safeTask(async () => {
      const { plan, reader, site, halted } = constructionJournal();
      const journal = loadBuildJournal(plan, runtimePath("house-build.json"));
      const pending = journal.pending;
      if (!pending) { console.log("FINISH_NONE"); return; }
      const cell = plan.cells[pending.index], target = pos(cell.at);
      console.log("FINISH_TRY", JSON.stringify(pending), cell.local, cell.name);
      const noTimeStop = () => false;
      await reachHouseBlock(s, target, (feet) => site.allowed(feet), noTimeStop);
      const block = b.blockAt(target);
      console.log("FINISH_BLOCK", block?.name, block?.stateId, JSON.stringify(block?.getProperties()),
        "canSee", block ? b.canSeeBlock(block) : null, "pos", xyz(b.entity.position));
      if (!block) throw Error("no block");
      const axe = ["diamond_axe", "iron_axe", "stone_axe", "wooden_axe"].find((n) => s.count(n) > 0);
      if (!axe) throw Error("no axe");
      await runControlAction(b, () => b.equip(b.inventory.items().find((i) => i.name === axe)!, "hand"), { cleanup: "use" });
      await delay(150);
      await b.lookAt(target.offset(0.5, 0.5, 0.5), true);
      await delay(150);
      const cur = b.blockAt(target);
      console.log("FINISH_CHECK", cur?.name, cur?.stateId, "canSee", cur ? b.canSeeBlock(cur) : null);
      if (!cur) throw Error("unloaded");
      const eye = b.entity.position.offset(0, 1.62, 0);
      const dx = eye.x - (target.x + 0.5), dy = eye.y - (target.y + 0.5), dz = eye.z - (target.z + 0.5);
      let face = new Vec3(0, -1, 0);
      if (Math.abs(dx) >= Math.abs(dz) && Math.abs(dx) >= Math.abs(dy)) face = new Vec3(Math.sign(dx) || 1, 0, 0);
      else if (Math.abs(dz) >= Math.abs(dy)) face = new Vec3(0, 0, Math.sign(dz) || 1);
      else face = new Vec3(0, Math.sign(dy) || -1, 0);
      await runControlAction(b, () => b.activateBlock(cur, face), { cleanup: "use" });
      await delay(700);
      const after = b.blockAt(target);
      console.log("FINISH_AFTER", after?.name, after?.stateId, JSON.stringify(after?.getProperties()), "pos", xyz(b.entity.position));
    });
    return;
  }
  if (mode === "house-bench") {
    await safeTask(async () => {
      if (!insideRoom()) await enter();
      if (home.read(benchSite) === "crafting_table") {
        console.log("HOUSE_BENCH_ALREADY", xyz(benchSite));
        return;
      }
      let species = woodSpecies.find((w) => s.count(w + "_planks") >= 4);
      if (!species) {
        for (const w of woodSpecies) {
          const have = s.count(w + "_planks");
          if (have < 4) {
            try { if (await withdrawInner(w + "_planks", 4 - have, undefined, true)) {
              if (s.count(w + "_planks") >= 4) { species = w; break; }
            } } catch {}
          }
        }
      }
      if (!species) throw Error("need four matching planks for a workbench");
      s.wood = species;
      if (!s.count("crafting_table")) {
        bank[species + "_planks"] = Math.max(0, (bank[species + "_planks"] ?? 0) - 4);
        await s.craft("crafting_table");
      }
      if (!s.count("crafting_table")) throw Error("workbench craft unconfirmed");
      if (!air(home.read(benchSite))) throw Error("bench site occupied");
      await s.place(benchSite, "crafting_table");
      if (home.read(benchSite) !== "crafting_table") throw Error("bench placement unconfirmed");
      console.log("HOUSE_BENCH", xyz(benchSite), s.count("crafting_table"));
    });
    return;
  }
  if (mode === "house-bed-set") {
    const [x, y, z] = args.slice(1, 4).map(Number);
    const facing = String(args[4] ?? "north");
    if (!Number.isFinite(x + y + z) || !["north", "south", "east", "west"].includes(facing))
      throw Error("usage: house-bed-set X Y Z north|south|east|west (foot block)");
    await safeTask(async () => {
      const delta: Record<string, [number, number, number]> = {
        north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0],
      };
      const [dx, dy, dz] = delta[facing];
      const foot = new Vec3(x, y, z), head = foot.offset(dx, dy, dz);
      if (rebuilding && ![foot, head].every(p => insideClaim(houseProject, p) && permitted(zones,p,"home")))
        throw Error("bed outside confirmed claim");
      if (!s.count("red_bed")) throw Error("red_bed item missing");
      if (home.read(foot) !== "red_bed") {
        if (!air(home.read(foot)) || !air(home.read(head)))
          throw Error("bed cells occupied");
        const below = home.read(foot.offset(0, -1, 0)) ?? "";
        if (!/^(jungle_planks|oak_planks|spruce_planks|cobblestone|stone|grass_block|dirt|andesite|stone_bricks|polished_diorite)$/.test(below))
          throw Error("unsupported bed floor " + below);
        const cell = {
          at: [x, y, z] as [number, number, number], local: [0, 0, 0] as [number, number, number],
          name: "red_bed", state: { facing, part: "foot", occupied: "false" }, phase: "temporary",
        };
        await placeHouseCell(b, s, cell, "red_bed", undefined,
          (text) => console.log("BED_PLACE", text),
          (feet) => inside(s.z.build, feet) && permitted(zones, feet, "home"));
      }
      const footBlock = b.blockAt(foot), headBlock = b.blockAt(head);
      if (footBlock?.name !== "red_bed" || headBlock?.name !== "red_bed")
        throw Error("bed pair not confirmed");
      let message = "";
      const listen = (text: string, origin: string) => {
        if (origin !== "chat" && /теперь это твой дом|точка возрождения|точка появления|respawn point set|(?:дом|кровать).{0,35}(?:установлен|сохранен|привязан)/i.test(text))
          message = text;
      };
      b.on("messagestr", listen);
      try {
        await runControlAction(b, () => b.activateBlock(footBlock), { cleanup: "use" });
        await delay(700);
        const menu = b.currentWindow;
        if (menu?.inventoryStart === 9 && menu.slots[1]?.name === "white_bed" &&
            menu.slots[3]?.name === "oak_door") {
          s.check();
          await runControlAction(b, () => b.clickWindow(3, 0, 0), { cleanup: "window" });
        } else if (menu) console.log("BED_MENU", menu.slots.map((slot: { name?: string } | null) => slot?.name ?? "-"));
        await delay(1400);
      } finally {
        b.off("messagestr", listen);
      }
      if (message) {
        state.bed = [x,y,z];
        state.respawn = true;
        home.save(state);
      }
      console.log("BED_SET", JSON.stringify({ foot: [x, y, z], head: head.toArray(), facing, respawn: !!message, message }));
    });
    return;
  }
  if (mode === "house-sleep") {
    await safeTask(async () => {
      await dress();
      if (!state.bed || !safeBed(b, pos(state.bed))) {
        if (!insideRoom() && !s.threat()) await enter();
        console.log("HOUSE_SLEEP_UNSAFE");
        return;
      }
      for (let i = 0; i < 42; i++) {
        s.check();
        if (b.time.timeOfDay < 11000) break;
        if (!safeBed(b, pos(state.bed))) {
          if (!insideRoom() && !s.threat()) await enter();
          console.log("HOUSE_SLEEP_UNSAFE");
          return;
        }
        if (await sleepThroughNight()) {
          console.log("HOUSE_SLEEP_WOKE", b.time.timeOfDay, b.health, b.food);
          return;
        }
        await delay(2000);
      }
      console.log("HOUSE_SLEEP_PENDING", b.time.timeOfDay, b.health, b.food, xyz(b.entity.position));
    });
    return;
  }
  if (mode === "house-goto") {
    const [x, y, z] = args.slice(1, 4).map(Number);
    await safeTask(async () => {
      const target = new Vec3(x, y, z);
      const goal = new pf.goals.GoalNear(x + 0.5, y, z + 0.5, 0.35);
      const dry = await s.reachable(goal, true, 2500);
      console.log("GOTO_DRY", dry, xyz(b.entity.position), "target", xyz(target));
      if (!dry || args[4] === "dry") return;
      try {
        await walkWithSupervisor(goal, () => s.check(), { timeoutMs: 25000 }, "goto");
        console.log("GOTO_OK", xyz(b.entity.position));
      } catch (error) {
        console.log("GOTO_FAIL", xyz(b.entity.position), String(error).slice(0, 160));
      }
    });
    return;
  }
  if (mode === "house-unbury") {
    const res = await safeTask(() => unburyOneStep());
    console.log("HOUSE_UNBURY", res ?? "none");
    return;
  }
  if (mode === "house-deck") {
    const until=Date.now()+1000*Math.max(1,Math.min(300,Number(args[1]??30)));
    await safeTask(async()=>{
      let steps=0;
      while(Date.now()<until && await houseAccessStep())steps++;
      console.log("DECK_DONE",JSON.stringify({steps,temporary:constructionJournal().book.entries().length}));
    });
    return;
  }
  if (mode === "house-prep") {
    if(inConstruction(houseProject)) {
      const task=await safeTask(produceHouseMaterial);
      console.log("HOUSE_PREP",task??"waiting for materials or access");
      return;
    }
    await safeTask(async () => {
      await storeGoodsInner(false);
      const stock = (n: string) => s.count(n) + (bank[n] ?? 0);
      const before = Object.fromEntries(
        ["oak_log", "jungle_log", "diorite", "oak_planks", "oak_slab", "oak_stairs", "jungle_planks", "polished_diorite"]
          .map((n) => [n, stock(n)]),
      );
      const pull = async (name: string, target: number) => {
        for (let attempt = 0; attempt < 16 && s.count(name) < target; attempt++) {
          const beforeCount = s.count(name);
          const ok = await withdrawInner(name, target - s.count(name), undefined, true);
          if (!ok || s.count(name) <= beforeCount) break;
        }
        if (s.count(name) < target)
          throw Error("could not withdraw " + name + " wanted=" + target + " got=" + s.count(name));
      };
      const TARGET_SLABS = 138;
      const TARGET_STAIRS = 84;
      const TARGET_PLANKS_CELLS = 51;
      const RESERVE_OAK = 6;
      const oakUse = Math.min(62, Math.max(0, stock("oak_log") - RESERVE_OAK));
      const projectedPlanks = stock("oak_planks") + oakUse * 4;
      const slabBatches = Math.min(
        Math.max(0, Math.ceil((TARGET_SLABS - stock("oak_slab")) / 6)),
        Math.floor(Math.max(0, projectedPlanks - TARGET_PLANKS_CELLS) / 3),
      );
      const remainingAfterSlabs = projectedPlanks - slabBatches * 3;
      const stairBatches = Math.min(
        Math.max(0, Math.ceil((TARGET_STAIRS - stock("oak_stairs")) / 4)),
        Math.floor(Math.max(0, remainingAfterSlabs - TARGET_PLANKS_CELLS) / 6),
      );
      const jungleUse = Math.min(15, stock("jungle_log"));
      const jungleStairs = stock("jungle_planks") + jungleUse * 4 >= 35 + 6 ? 1 : 0;
      const dioriteBatches = Math.min(53, Math.floor(stock("diorite") / 4));
      const plan: Record<string, number> = {
        oakUse, slabBatches, stairBatches, jungleUse, jungleStairs, dioriteBatches,
        projectedPlanks, remainingAfterSlabs,
      };
      console.log("HOUSE_PREP_PLAN", JSON.stringify({ before, plan, emptySlots: b.inventory.emptySlotCount() }));
      // Stage 1: convert oak logs, then deposit results to keep slots free.
      if (oakUse > 0) {
        await pull("oak_log", oakUse);
        await craftBatch("oak_planks", oakUse);
        await storeGoodsInner(false);
      }
      // Stage 2: slabs (withdraw only the needed planks into inventory).
      if (slabBatches > 0) {
        await pull("oak_planks", slabBatches * 3);
        await craftBatch("oak_slab", slabBatches);
        plan.slabCrafted = slabBatches;
        await storeGoodsInner(false);
      }
      // Stage 3: stairs (deposit slabs first so inventory has room).
      if (stairBatches > 0) {
        await pull("oak_planks", stairBatches * 6);
        await craftBatch("oak_stairs", stairBatches);
        plan.stairCrafted = stairBatches;
        await storeGoodsInner(false);
      }
      // Stage 4: jungle planks and stairs.
      if (jungleUse > 0) {
        await pull("jungle_log", jungleUse);
        await craftBatch("jungle_planks", jungleUse);
        if (jungleStairs && s.count("jungle_planks") >= 35 + 6) {
          await craftBatch("jungle_stairs", 1);
          plan.jungleStairsCrafted = 1;
        }
        await storeGoodsInner(false);
      }
      // Stage 5: polished diorite.
      if (dioriteBatches > 0) {
        await pull("diorite", dioriteBatches * 4);
        await craftBatch("polished_diorite", dioriteBatches);
        await storeGoodsInner(false);
      }
      const summary: Record<string, { carried: number; bank: number }> = {};
      for (const n of [
        "oak_log", "oak_planks", "oak_slab", "oak_stairs", "jungle_log",
        "jungle_planks", "jungle_stairs", "polished_diorite", "diorite",
        "stone_bricks", "stone_brick_stairs", "andesite",
      ]) summary[n] = { carried: s.count(n), bank: bank[n] ?? 0 };
      console.log("HOUSE_PREP", JSON.stringify({ at: new Date().toISOString(), before, plan, summary }));
    });
    return;
  }
  if (mode === "house-store") {
    await safeTask(async () => {
      await storeGoodsInner(false);
      console.log("HOUSE_STORE", JSON.stringify({
        pos: xyz(b.entity.position), health: b.health, food: b.food,
        free: b.inventory.emptySlotCount(),
        kept: {
          oak_planks: s.count("oak_planks"), oak_slab: s.count("oak_slab"),
          oak_stairs: s.count("oak_stairs"), polished_diorite: s.count("polished_diorite"),
          diorite: s.count("diorite"), cobblestone: s.count("cobblestone"),
          stone_axes: s.count("stone_axe"), stick: s.count("stick"),
        },
      }));
    });
    return;
  }
  if (mode === "house-pull") {
    const itemName = String(args[1] ?? "");
    const want = Math.max(1, Math.min(64, Math.floor(Number(args[2] ?? 1))));
    await safeTask(async () => {
      if (!insideRoom()) {
        await home.returnHome(state);
        await delay(250);
      }
      if (!Object.keys(bank).length) await houseRefreshBank();
      for (let attempt = 0; attempt < 12 && s.count(itemName) < want; attempt++) {
        const before = s.count(itemName);
        const ok = await withdrawInner(itemName, want - s.count(itemName), undefined, true);
        if (!ok || s.count(itemName) <= before) break;
      }
      console.log("HOUSE_PULL", JSON.stringify({ item: itemName, want, got: s.count(itemName) }));
      if (insideRoom()) { try { await home.returnHome(state); } catch {} }
    });
    return;
  }
  if (mode === "house-plant") {
    const [x, y, z] = args.slice(1, 4).map(Number);
    await safeTask(async () => {
      const target = new Vec3(x, y, z);
      try { await home.returnHome(state); await dress(); } catch {}
      const alreadySapling = b.blockAt(target)?.name === "oak_sapling";
      if (!alreadySapling && !s.count("oak_sapling")) {
        for (let attempt = 0; attempt < 8 && s.count("oak_sapling") < 1; attempt++) {
          const before = s.count("oak_sapling");
          const ok = await withdrawInner("oak_sapling", 1, undefined, true);
          if (!ok || s.count("oak_sapling") <= before) break;
        }
      }
      if (!alreadySapling && !s.count("oak_sapling")) throw Error("no oak_sapling carried or banked");
      const goal = new pf.goals.GoalNear(x + 0.5, y, z + 0.5, 2.5);
      if (!(await s.reachable(goal, true, 4500))) throw Error("plant spot unreachable dry");
      await s.go(goal);
      const below = b.blockAt(target.offset(0, -1, 0));
      const here = b.blockAt(target);
      if (!below || !/^(grass_block|dirt|podzol|coarse_dirt|rooted_dirt|moss_block)$/.test(below.name))
        throw Error("plant ground invalid " + (below?.name ?? "unknown"));
      if (here?.name === "oak_sapling") {
        console.log("PLANT_EXISTING", xyz(target));
      } else {
        if (here && !["air", "short_grass", "fern", "tall_grass"].includes(here.name))
          throw Error("plant spot occupied " + here.name);
        if (here && here.name !== "air") {
          try { await runControlAction(b, () => b.dig(here, true), { cleanup: "dig" }); await delay(200); } catch {}
        }
        const sap = b.inventory.items().find((i) => i.name === "oak_sapling");
        if (!sap) throw Error("no sapling item");
        await runControlAction(b, () => b.equip(sap, "hand"), { cleanup: "use" });
        await b.lookAt(below.position.offset(0.5, 1, 0.5), true);
        await delay(150);
        await runControlAction(b, () => b.placeBlock(below, new Vec3(0, 1, 0)), { cleanup: "use" });
        await delay(600);
        if (b.blockAt(target)?.name !== "oak_sapling")
          throw Error("sapling place failed got " + (b.blockAt(target)?.name ?? "unknown"));
        console.log("PLANT_OK", xyz(target));
      }
      let used = 0;
      for (let i = 0; i < 10; i++) {
        const cur = b.blockAt(target);
        if (!cur || cur.name !== "oak_sapling") break;
        let bmItem = b.inventory.items().find((it) => it.name === "bone_meal");
        if (!bmItem) {
          for (let attempt = 0; attempt < 4; attempt++) {
            const before = s.count("bone_meal");
            const ok = await withdrawInner("bone_meal", 4, undefined, true);
            if (!ok || s.count("bone_meal") <= before) break;
          }
          bmItem = b.inventory.items().find((it) => it.name === "bone_meal");
        }
        if (!bmItem) break;
        await runControlAction(b, () => b.equip(bmItem, "hand"), { cleanup: "use" });
        await b.lookAt(target.offset(0.5, 0.5, 0.5), true);
        await delay(120);
        const beforeCount = s.count("bone_meal");
        try { await runControlAction(b, () => b.activateBlock(cur, new Vec3(0, 1, 0)), { cleanup: "use" }); } catch (error) { console.log("PLANT_BONE_ERR", String(error).slice(0, 120)); }
        await delay(600);
        if (s.count("bone_meal") < beforeCount) used++;
        else console.log("PLANT_BONE_NO_USE", i);
      }
      const endBlock = b.blockAt(target)?.name ?? "unknown";
      console.log("HOUSE_PLANT_DONE", JSON.stringify({
        at: [x, y, z], block: endBlock, boneUsed: used,
        saplings: s.count("oak_sapling"), boneMeal: s.count("bone_meal"),
        pos: xyz(b.entity.position), health: b.health, food: b.food, time: b.time.timeOfDay,
      }));
      try { await home.returnHome(state); } catch {}
    });
    return;
  }
  if (mode === "house-craft") {
    const itemName = String(args[1] ?? "");
    const batches = Math.max(1, Math.min(24, Math.floor(Number(args[2] ?? 1))));
    await safeTask(async () => {
      if (!b.registry.itemsByName[itemName]) throw Error("unknown item " + itemName);
      if (!insideRoom()) {
        await home.returnHome(state);
        await delay(250);
      }
      if (!Object.keys(bank).length) await houseRefreshBank();
      if (!s.workbench) refreshStations();
      const bench = !rebuilding && hasBench() ? b.blockAt(benchSite) : s.workbench && b.blockAt(s.workbench);
      if (!bench) throw Error("no workbench for " + itemName);
      const info = b.registry.itemsByName[itemName];
      let recipe = bench ? b.recipesFor(info.id, null, 1, bench)[0] : undefined;
      let needBench = true;
      if (!recipe && bench) recipe = b.recipesAll(info.id, null, bench)[0];
      if (!recipe) {
        recipe = b.recipesAll(info.id, null, null)[0];
        needBench = false;
      }
      if (!recipe) throw Error("missing recipe " + itemName);
      const ids: number[] = [];
      if (recipe.inShape) {
        for (const row of recipe.inShape)
          for (const ing of row) if (ing && Number(ing.id) >= 0) ids.push(Number(ing.id));
      } else {
        for (const ing of recipe.ingredients ?? [])
          if (ing && Number(ing.id) >= 0) ids.push(Number(ing.id));
      }
      const per = new Map<number, number>();
      for (const id of ids) per.set(id, (per.get(id) ?? 0) + 1);
      if (!per.size) throw Error("empty recipe " + itemName);
      for (const [id, perCraft] of per) {
        const ingName = Object.values(b.registry.itemsByName as Record<string, any>).find((x) => x.id === id)?.name;
        if (!ingName) throw Error("unknown ingredient id " + id + " for " + itemName);
        const need = perCraft * batches;
        for (let attempt = 0; attempt < 24 && s.count(ingName) < need; attempt++) {
          const before = s.count(ingName);
          const ok = await withdrawInner(ingName, need - s.count(ingName), undefined, true);
          if (!ok || s.count(ingName) <= before) break;
        }
        if (s.count(ingName) < need)
          throw Error("house-craft missing " + ingName + " have=" + s.count(ingName) + " need=" + need);
      }
      const beforeCount = s.count(itemName);
      if (needBench) await craftBatch(itemName, batches);
      else {
        await b.craft(recipe, batches);
        await delay(600);
        try { await s.settleCursor(); } catch {}
        const gainedNow = s.count(itemName) - beforeCount;
        console.log("HOUSE_CRAFT", itemName, "hand bats", batches, "gain", gainedNow, "total", s.count(itemName));
        if (gainedNow <= 0) throw Error("hand craft short " + itemName);
      }
      console.log("HOUSE_CRAFT_DONE", JSON.stringify({
        item: itemName, batches, gain: s.count(itemName) - beforeCount,
        total: s.count(itemName), pos: xyz(b.entity.position),
        health: b.health, food: b.food, time: b.time.timeOfDay,
      }));
    });
    return;
  }
  if (mode === "house-chop") {
    const trees = Math.max(1, Math.min(40, Math.floor(Number(args[1] ?? 4))));
    const maxSeconds = Math.max(20, Math.min(600, Number(args[2] ?? 240)));
    const wild = args[3] !== "forest";
    const species = ["oak", "birch", "jungle", "spruce"].includes(String(args[4])) ? String(args[4]) : "oak";
    const logItem = species + "_log";
    await safeTask(async () => {
      const started = Date.now();
      const before = s.count(logItem);
      let done = 0;
      const tried = new Set<string>();
      const hostileRe = /^(creeper|zombie|drowned|skeleton|spider|witch|pillager|vindicator|ravager|enderman|slime|phantom)$/;
      const hostilesNear = (x: number, y: number, z: number, r: number) =>
        Object.values(b.entities).filter((e: any) =>
          e.isValid && hostileRe.test(e.name ?? "") &&
          Math.hypot(e.position.x - x, e.position.y - y, e.position.z - z) < r);
      const escapeHome = async (label: string) => {
        for (const log of memory.findBlocks(logItem, {
          x: Math.round(b.entity.position.x), y: Math.round(b.entity.position.y), z: Math.round(b.entity.position.z),
        }, 22)) {
          const p = new Vec3(log.x, log.y, log.z);
          if (p.distanceTo(b.entity.position) < 22) tried.add(p.floored().toString());
        }
        console.log("CHOP_ESCAPE", label, xyz(b.entity.position), "hp", Math.round(b.health * 10) / 10);
        try { await home.returnHome(state); } catch {}
        await delay(500);
      };
      try { await home.returnHome(state); await dress(); } catch {}
      for (let attempt = 0; attempt < trees * 5 + 10 && done < trees; attempt++) {
        if (Date.now() - started > maxSeconds * 1000) break;
        if (home.halted || !home.ready()) break;
        if (s.threat()) { console.log("CHOP_STOP threat"); break; }
        if (b.health < 16 || b.food < 8) { console.log("CHOP_STOP health/food"); break; }
        if (b.time.timeOfDay >= 11500) { console.log("CHOP_STOP dusk"); break; }
        const near = hostilesNear(b.entity.position.x, b.entity.position.y, b.entity.position.z, 15);
        if (near.length) {
          console.log("CHOP_HOSTILE_NEAR", near.map((e: any) => e.name).join(","));
          await escapeHome("near");
          continue;
        }
        try {
          await harvestTree(species, wild);
          done++;
          await delay(3500);
          for (let pick = 0; pick < 10; pick++) {
            const drop = b.nearestEntity((e: any) =>
              e.name === "item" && e.isValid && e.position.distanceTo(b.entity.position) < 9);
            if (!drop) break;
            const itemName = drop.getDroppedItem?.()?.name ?? "item";
            const goal = new pf.goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0.5);
            let ok = false;
            try { ok = await s.reachable(goal, true, 1800); } catch {}
            if (!ok) { console.log("CHOP_DROP_SKIP", itemName, xyz(drop.position).join(",")); break; }
            try {
              await s.go(goal);
              await delay(350);
              console.log("CHOP_DROP", itemName);
            } catch { console.log("CHOP_DROP_FAIL", itemName); break; }
          }
          console.log("CHOP_PROGRESS", JSON.stringify({
            trees: done, oak_log: s.count(logItem),
            apple: s.count("apple"), sapling: s.count(species + "_sapling"),
            health: Math.round(b.health * 10) / 10, food: b.food,
            time: b.time.timeOfDay,
          }));
          continue;
        } catch (error) {
          console.log("CHOP_TRY_FAIL", String(error).slice(0, 160));
          if (/threat during tree|threat/i.test(String(error))) {
            await escapeHome("during");
            continue;
          }
          if (/dusk|food depleted|halt/i.test(String(error))) break;
        }
        if (!wild) continue;
        for (const log of memory.findBlocks(logItem, {
          x: Math.round(b.entity.position.x), y: Math.round(b.entity.position.y), z: Math.round(b.entity.position.z),
        }, 16)) {
          const p = new Vec3(log.x, log.y, log.z);
          if (p.distanceTo(b.entity.position) < 16) tried.add(p.floored().toString());
        }
        if (b.entity.position.distanceTo(pos(state.site.marker)) > 18) {
          try { await home.returnHome(state); } catch {}
        }
        const logs = memory.findBlocks(logItem, {
          x: Math.round(b.entity.position.x), y: Math.round(b.entity.position.y), z: Math.round(b.entity.position.z),
        }, 150)
          .map((l) => new Vec3(l.x, l.y, l.z))
          .filter((p) => p.y >= base.y && p.y <= base.y + 34 && wildNatural(p) && !tried.has(p.floored().toString()))
          .filter((p) => species !== "oak" || Math.hypot(p.x + 470, p.z - 127) > 8)
          .filter((p) => hostilesNear(p.x, p.y, p.z, 18).length === 0)
          .sort((a, c) => (a.x - b.entity.position.x) ** 2 + (a.z - b.entity.position.z) ** 2 - ((c.x - b.entity.position.x) ** 2 + (c.z - b.entity.position.z) ** 2));
        const target = logs[0];
        if (!target) { console.log("CHOP_NO_TARGET"); break; }
        for (const l of logs) {
          if (Math.hypot(l.x - target.x, l.z - target.z) < 10) tried.add(l.floored().toString());
        }
        const goal = new pf.goals.GoalNearXZ(target.x, target.z, 3);
        let dry = false;
        try { dry = await s.reachable(goal, true, 4500); } catch {}
        console.log("CHOP_TREK", JSON.stringify({ target: xyz(target), dry, from: xyz(b.entity.position) }));
        if (!dry) continue;
        try {
          await s.go(goal);
          const arrived = hostilesNear(b.entity.position.x, b.entity.position.y, b.entity.position.z, 15);
          console.log("CHOP_TREK_OK", xyz(b.entity.position), "time", b.time.timeOfDay, "hostiles", arrived.length);
          if (arrived.length || s.threat()) {
            await escapeHome("arrived");
            continue;
          }
        } catch (error) {
          console.log("CHOP_TREK_FAIL", String(error).slice(0, 160));
          try { await home.returnHome(state); } catch {}
        }
      }
      try { await home.returnHome(state); } catch {}
      console.log("CHOP_DONE", JSON.stringify({
        trees: done, gained: s.count(logItem) - before, oak_log: s.count(logItem),
        pos: xyz(b.entity.position), health: Math.round(b.health * 10) / 10,
        food: b.food, time: b.time.timeOfDay,
        barehandSlots: b.inventory.emptySlotCount(),
      }));
    });
    return;
  }
  if (mode === "house-hunt") {
    const maxSeconds = Math.max(10, Math.min(120, Number(args[1] ?? 50)));
    const sx = Number(args[2] ?? base.x), sy = Number(args[3] ?? base.y), sz = Number(args[4] ?? base.z+8);
    await safeTask(async () => {
      manualGuardOff = true;
      try {
        await dress();
        await home.returnHome(state);
        await delay(250);
        const goal = new pf.goals.GoalNear(sx, sy, sz, 1.0);
        if (!(await s.reachable(goal, true, 4000))) throw Error("hunt stand unreachable dry");
        await s.go(goal);
        console.log("HUNT_START", xyz(b.entity.position), "hp", b.health, "food", b.food, "time", b.time.timeOfDay);
        const started = Date.now();
        const startHp = b.health;
        let attacks = 0, kills = 0, lastLog = 0;
        while (Date.now() - started < maxSeconds * 1000) {
          if (home.halted) break;
          if (b.time.timeOfDay >= 12000) { console.log("HUNT_DUSK"); break; }
          if (b.health < Math.min(15, startHp - 2.5)) { console.log("HUNT_RETREAT_HP", b.health); break; }
          const nearHostile = Object.values(b.entities).filter((e: any) =>
            e.isValid && e.name !== "drowned" &&
            /^(creeper|zombie|skeleton|spider|witch|enderman)$/.test(e.name ?? "") &&
            e.position.distanceTo(b.entity.position) < (e.name === "creeper" ? 10 : 5));
          if (nearHostile.length) { console.log("HUNT_RETREAT_HOSTILE", nearHostile.map((e: any) => e.name).join(",")); break; }
          const targets = Object.values(b.entities)
            .filter((e: any) => e.isValid && e.name === "drowned" && e.position.distanceTo(b.entity.position) < 12 && e.position.y > 50)
            .sort((a: any, c: any) => a.position.distanceTo(b.entity.position) - c.position.distanceTo(b.entity.position));
          const target: any = targets[0];
          if (!target) {
            if (Date.now() - lastLog > 4000) { console.log("HUNT_NONE", xyz(b.entity.position)); lastLog = Date.now(); }
            await delay(400);
            continue;
          }
          const dist = target.position.distanceTo(b.entity.position);
          if (Date.now() - lastLog > 2500) {
            console.log("HUNT_TRACK", "d", dist.toFixed(1), "pos", xyz(target.position), "hp", Math.round(b.health*10)/10, "att", attacks);
            lastLog = Date.now();
          }
          if (dist <= 4.3) {
            const sword = b.inventory.items().find((i) => i.name === "diamond_sword") ?? b.inventory.items().find((i) => i.name.endsWith("_sword"));
            if (sword) await runControlAction(b, () => b.equip(sword, "hand"), { cleanup: "use" });
            await b.lookAt(target.position.offset(0, (target.height ?? 1.8) * 0.65, 0), true);
            await delay(100);
            if (target.isValid) { b.attack(target); attacks++; }
            await delay(650);
            if (attacks > 100) break;
            continue;
          }
          await b.lookAt(target.position, true);
          await delay(350);
        }
        console.log("HUNT_DONE", JSON.stringify({
          attacks, health: Math.round(b.health*10)/10, food: b.food,
          pos: xyz(b.entity.position), time: b.time.timeOfDay,
          drownedLeft: Object.values(b.entities).filter((e: any) => e.isValid && e.name === "drowned" && e.position.distanceTo(b.entity.position) < 12 && e.position.y > 50).length,
        }));
      } finally {
        manualGuardOff = false;
        try { await home.returnHome(state); await delay(200); await enter(); } catch {}
      }
    });
    return;
  }
  if (mode === "house-bridge") {
    const radius = Math.max(8, Math.min(28, Number(args[1] ?? 22)));
    await safeTask(async () => {
      const basePos = new Vec3(base.x, base.y, base.z);
      const waterish = (n: string | undefined) => !n || n === "water" || n === "flowing_water";
      const solidish = (n: string | undefined) => !!n && n !== "air" && n !== "cave_air" && !waterish(n) &&
        !/^(short_grass|tall_grass|fern|seagrass|kelp|vine|torch|wall_torch)$/.test(n);
      const passable = (n: string | undefined) => !!n && (waterish(n) || /^(seagrass|kelp|short_grass|tall_grass|fern)$/.test(n));
      // Take cobblestone from own storage (bank may be empty in a fresh worker).
      if (s.count("cobblestone") < 48) {
        try { await home.returnHome(state); await delay(200); } catch {}
        for (let attempt = 0; attempt < 10 && s.count("cobblestone") < 64; attempt++) {
          const before = s.count("cobblestone");
          try { await withdrawInner("cobblestone", 64, undefined, true); } catch {}
          if (s.count("cobblestone") <= before) break;
        }
      }
      try { await home.returnHome(state); await delay(250); } catch {}
      console.log("BRIDGE_START", JSON.stringify({ cobble: s.count("cobblestone"), pos: xyz(b.entity.position), health: b.health, food: b.food }));
      if (!s.count("cobblestone")) throw Error("no cobblestone for bridge");
      const ensureCobble = async () => {
        if (s.count("cobblestone") > 0) return true;
        try { await home.returnHome(state); } catch {}
        for (let attempt = 0; attempt < 6; attempt++) {
          const before = s.count("cobblestone");
          try { await withdrawInner("cobblestone", 32, undefined, true); } catch {}
          if (s.count("cobblestone") > before) return true;
          if (s.count("cobblestone") <= before) break;
        }
        return s.count("cobblestone") > 0;
      };
      const targets = Object.values(b.entities)
        .filter((e: any) => e.isValid && e.name === "item" && e.position.distanceTo(basePos) <= radius && e.position.y < base.y && e.position.y > base.y - 6)
        .map((e: any) => ({ id: e.id, pos: e.position.clone(), name: e.getDroppedItem?.()?.name ?? "item" }))
        .sort((a: any, c: any) => a.pos.distanceTo(basePos) - c.pos.distanceTo(basePos));
      console.log("BRIDGE_TARGETS", JSON.stringify(targets.map((t: any) => [t.name, +t.pos.x.toFixed(1), +t.pos.y.toFixed(1), +t.pos.z.toFixed(1)])));
      const B = (x: number, y: number, z: number) => b.blockAt(new Vec3(x, y, z));
      let placedTotal = 0, reached = 0;
      for (const t of targets as any[]) {
        const still = b.entities[t.id] as any;
        if (!still || !still.isValid) continue;
        const tx = Math.floor(t.pos.x), tz = Math.floor(t.pos.z);
        const surfaceY = Math.floor(t.pos.y); // water surface block (e.g. 62)
        if (surfaceY < base.y - 5) continue;
        const targetBlock = B(tx, surfaceY, tz);
        if (targetBlock && !passable(targetBlock.name)) {
          console.log("BRIDGE_NONWATER_TARGET", t.name, tx, surfaceY, tz, targetBlock.name);
          continue;
        }
        // BFS from standable solid cells at the surface layer to the water block under the drop.
        const key = (x: number, z: number) => x + "," + z;
        const roots: [number, number][] = [];
        const startX = Math.round(basePos.x), startZ = Math.round(basePos.z);
        const minX = Math.max(s.z.travel[0], startX - 32), maxX = Math.min(s.z.travel[3], startX + 8);
        const minZ = Math.max(s.z.travel[2], startZ - 20), maxZ = Math.min(s.z.travel[5], startZ + 16);
        for (let x = minX; x <= maxX; x++)
          for (let z = minZ; z <= maxZ; z++) {
            const blk = B(x, surfaceY, z);
            if (!blk || !solidish(blk.name)) continue;
            const up1 = B(x, surfaceY + 1, z), up2 = B(x, surfaceY + 2, z);
            if (up1?.name === "air" && up2?.name === "air" && !protectedAt(new Vec3(x, surfaceY + 1, z)))
              roots.push([x, z]);
          }
        // Keep only shore/platform roots that are genuinely reachable dry from
        // the bot; otherwise placement would be attempted from far away.
        const rootCandidates = roots
          .filter((r) => !passable(B(r[0], surfaceY, r[1])?.name))
          .sort((a, c) => Math.hypot(a[0] + 0.5 - b.entity.position.x, a[1] + 0.5 - b.entity.position.z) - Math.hypot(c[0] + 0.5 - b.entity.position.x, c[1] + 0.5 - b.entity.position.z))
          .slice(0, 18);
        const reachableRoots: [number, number][] = [];
        for (const r of rootCandidates) {
          if (reachableRoots.length >= 8) break;
          try {
            const rg = new pf.goals.GoalNear(r[0] + 0.5, surfaceY + 1, r[1] + 0.5, 0.25);
            if (await s.reachable(rg, true, 1500)) reachableRoots.push(r);
          } catch {}
        }
        const prev = new Map<string, string | null>();
        const queue: [number, number][] = [];
        for (const r of reachableRoots) {
          const k = key(r[0], r[1]);
          if (!prev.has(k)) { prev.set(k, null); queue.push(r); }
        }
        let foundKey: string | null = null;
        const goalKey = key(tx, tz);
        while (queue.length) {
          const [x, z] = queue.shift()!;
          const curKey = key(x, z);
          if (curKey === goalKey) { foundKey = curKey; break; }
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            const nx = x + dx, nz = z + dz;
            if (nx < minX || nx > maxX || nz < minZ || nz > maxZ) continue;
            const nk = key(nx, nz);
            if (prev.has(nk)) continue;
            const nb = B(nx, surfaceY, nz);
            if (!nb || !passable(nb.name)) continue;
            if (protectedAt(new Vec3(nx, surfaceY, nz))) continue;
            prev.set(nk, curKey);
            queue.push([nx, nz]);
          }
        }
        if (!foundKey) { console.log("BRIDGE_NO_PATH", t.name, tx, surfaceY, tz); continue; }
        const path: [number, number][] = [];
        let ck: string | null = foundKey;
        while (ck) {
          const [px, pz] = ck.split(",").map(Number);
          path.push([px, pz]);
          ck = prev.get(ck) ?? null;
        }
        path.reverse();
        const rootKey = prev.get(foundKey)!;
        const root = rootKey ? rootKey.split(",").map(Number) as [number, number] : path[0];
        console.log("BRIDGE_PATH", t.name, "root", root.join(","), "len", path.length, "target", tx, surfaceY, tz);
        let stand: [number, number] = root;
        let blocked = false;
        for (const [px, pz] of path) {
          let blk = B(px, surfaceY, pz);
          if (blk && passable(blk.name)) {
            if (!(await ensureCobble())) { blocked = true; break; }
            const cob = b.inventory.items().find((i) => i.name === "cobblestone");
            if (!cob) { blocked = true; break; }
            // Walk onto the previous stand block (same surface layer).
            const standGoal = new pf.goals.GoalNear(stand[0] + 0.5, surfaceY + 1, stand[1] + 0.5, 0.25);
            try { await s.go(standGoal); }
            catch (error) {
              console.log("BRIDGE_WALK_STAND_FAIL", stand.join(","), String(error).slice(0, 100));
              blocked = true;
              break;
            }
            const anchor = B(stand[0], surfaceY, stand[1]);
            if (!anchor || !solidish(anchor.name)) { console.log("BRIDGE_ANCHOR_BAD", stand.join(","), anchor?.name); blocked = true; break; }
            await runControlAction(b, () => b.equip(cob, "hand"), { cleanup: "use" });
            await b.lookAt(new Vec3(px + 0.5, surfaceY + 0.5, pz + 0.5), true);
            await delay(120);
            try {
              await runControlAction(b, () => b.placeBlock(anchor, new Vec3(px - stand[0], 0, pz - stand[1])), { cleanup: "use" });
            } catch (error) {
              console.log("BRIDGE_PLACE_ERROR", px, pz, String(error).slice(0, 120));
            }
            await delay(320);
            blk = B(px, surfaceY, pz);
            if (!blk || passable(blk.name)) { console.log("BRIDGE_PLACE_FAILED", px, surfaceY, pz, blk?.name); blocked = true; break; }
            placedTotal++;
          }
          // Step onto this cell and let nearby drops get collected.
          stand = [px, pz];
          const cellGoal = new pf.goals.GoalNear(px + 0.5, surfaceY + 1, pz + 0.5, 0.2);
          try { await s.go(cellGoal); } catch {}
          await delay(350);
        }
        await delay(700);
        const left = (b.entities[t.id] as any)?.isValid;
        if (!left) reached++;
        console.log("BRIDGE_TARGET_DONE", t.name, tx, tz, "collected", !left, "blocked", blocked, "hp", Math.round(b.health * 10) / 10, "food", b.food);
      }
      try { await home.returnHome(state); await delay(200); } catch {}
      console.log("BRIDGE_DONE", JSON.stringify({
        placedTotal, reached, cobble: s.count("cobblestone"),
        pos: xyz(b.entity.position), health: b.health, food: b.food,
        inventory: inventory(b),
      }));
    });
    return;
  }
  if (mode === "house-place-block") {
    const [x, y, z] = args.slice(1, 4).map(Number);
    const itemName = String(args[4] ?? "");
    await safeTask(async () => {
      const target = new Vec3(x, y, z);
      if (!air(b.blockAt(target)?.name ?? "x")) throw Error("target occupied " + (b.blockAt(target)?.name ?? "?"));
      const item = b.inventory.items().find((i) => i.name === itemName);
      if (!item) throw Error("item not carried " + itemName);
      const dirs = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 1, 0), new Vec3(0, -1, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
      await runControlAction(b, () => b.equip(item, "hand"), { cleanup: "use" });
      for (const dir of dirs) {
        const anchor = target.minus(dir);
        const ab = b.blockAt(anchor);
        if (!ab || air(ab.name)) continue;
        const face = target.offset(0.5, 0.5, 0.5).minus(dir.scaled(0.5));
        await b.lookAt(face, true);
        await delay(160);
        try { await runControlAction(b, () => b.placeBlock(ab, dir), { cleanup: "use" }); } catch (error) { console.log("PLACE_BLOCK_TRY", String(error).slice(0, 100)); }
        await delay(350);
        const now = b.blockAt(target)?.name ?? "air";
        if (now === itemName) {
          console.log("PLACE_BLOCK_OK", x, y, z, now, "left", s.count(itemName), "pos", xyz(b.entity.position));
          return;
        }
      }
      throw Error("place block failed at " + x + "," + y + "," + z);
    });
    return;
  }
  if (mode === "house-wheat") {
    const radius = Math.max(6, Math.min(20, Number(args[1] ?? 16)));
    const want = Math.max(1, Math.min(24, Number(args[2] ?? 12)));
    await safeTask(async () => {
      await dress();
      await gatherHomeWheat(want,radius,90);
    });
    return;
  }
  if (mode === "house-eat") {
    const maxSec = Math.max(5, Math.min(90, Number(args[1] ?? 35)));
    await safeTask(async () => {
      await dress();
      const end = Date.now() + maxSec * 1000;
      let eaten = 0;
      while (Date.now() < end && (b.health < 19.5 || b.food < 18)) {
        s.check();
        if (s.threat()) break;
        if (b.food < 20) {
          if (!selectFood(b)) break;
          if (await s.eat()) eaten++;
        }
        await delay(850);
      }
      console.log("HOUSE_EAT", JSON.stringify({ health: b.health, food: b.food, eaten }));
    });
    return;
  }
  if (mode === "house-smelt-start") {
    await safeTask(async () => {
      await storeGoodsInner(false);
      const stock = (n: string) => s.count(n) + (bank[n] ?? 0);
      const logs = Math.min(6, stock("oak_log"));
      if (logs > 0) {
        if (s.count("oak_log") < logs)
          await withdrawInner("oak_log", logs - s.count("oak_log"));
        const make = Math.min(logs, s.count("oak_log"));
        if (make > 0) await craftBatch("oak_planks", make);
      }
      for (const [name, need] of [["cobblestone", 72], ["coal", 5]] as const) {
        const got = s.count(name);
        if (got < need) await withdrawInner(name, need - got);
      }
      if (s.count("cobblestone") < 36 || s.count("coal") < 5)
        throw Error("smelt inputs missing cobble=" + s.count("cobblestone") + " coal=" + s.count("coal"));
      const A = furnaces[0];
      const B = furnaces[1];
      await useHouseFurnace(A, async (f) => {
        const occupied = { i: f.inputItem()?.name, o: f.outputItem()?.name, fu: f.fuelItem()?.name };
        if (occupied.i || occupied.o || occupied.fu)
          throw Error("furnace A occupied " + JSON.stringify(occupied));
        await f.putInput(b.registry.itemsByName.cobblestone.id, null, 36);
        await f.putFuel(b.registry.itemsByName.coal.id, null, 3);
      });
      await useHouseFurnace(B, async (f) => {
        const occupied = { i: f.inputItem()?.name, o: f.outputItem()?.name, fu: f.fuelItem()?.name };
        if (occupied.i || occupied.o || occupied.fu)
          throw Error("furnace B occupied " + JSON.stringify(occupied));
        await f.putInput(b.registry.itemsByName.cobblestone.id, null, 36);
        await f.putFuel(b.registry.itemsByName.coal.id, null, 2);
      });
      console.log("HOUSE_SMELT_STARTED", JSON.stringify({
        at: new Date().toISOString(), cobble: s.count("cobblestone"), coal: s.count("coal"),
        planks: s.count("oak_planks"),
      }));
    });
    return;
  }
  if (mode === "house-smelt-finish") {
    await safeTask(async () => {
      const A = furnaces[0];
      const B = furnaces[1];
      if (s.count("oak_planks") < 22)
        await withdrawInner("oak_planks", 22 - s.count("oak_planks"));
      if (s.count("oak_planks") < 22)
        throw Error("fuel planks missing " + s.count("oak_planks"));
      const status: Record<string, { input: number; output: number; fuel: string | null }> = {};
      await useHouseFurnace(A, async (f) => {
        const inp = f.inputItem(), out = f.outputItem(), fuel = f.fuelItem();
        status.A = { input: inp?.count ?? 0, output: out?.count ?? 0, fuel: fuel?.name ?? null };
        if (fuel) throw Error("furnace A still has coal fuel; wait longer");
        if (!inp || inp.name !== "cobblestone") throw Error("furnace A input unexpected " + inp?.name);
        await f.putFuel(b.registry.itemsByName.oak_planks.id, null, 8);
      });
      await useHouseFurnace(B, async (f) => {
        const inp = f.inputItem(), out = f.outputItem(), fuel = f.fuelItem();
        status.B = { input: inp?.count ?? 0, output: out?.count ?? 0, fuel: fuel?.name ?? null };
        if (fuel) throw Error("furnace B still has coal fuel; wait longer");
        if (!inp || inp.name !== "cobblestone") throw Error("furnace B input unexpected " + inp?.name);
        await f.putFuel(b.registry.itemsByName.oak_planks.id, null, 14);
      });
      console.log("HOUSE_SMELT_FUELED", JSON.stringify({
        at: new Date().toISOString(), status, planks: s.count("oak_planks"),
      }));
    });
    return;
  }
  if (mode === "house-smelt-collect") {
    await safeTask(async () => {
      const A = furnaces[0];
      const B = furnaces[1];
      let taken = 0;
      for (const p of [A, B]) {
        await useHouseFurnace(p, async (f) => {
          for (let i = 0; i < 80; i++) {
            const out = f.outputItem();
            if (!out) break;
            const amount = out.count;
            await f.takeOutput();
            taken += amount;
            await delay(220);
          }
          const inp = f.inputItem();
          if (inp) console.log("HOUSE_SMELT_REMAIN", xyz(p), inp.name, inp.count);
        });
      }
      console.log("HOUSE_SMELT_TAKEN", taken, "stone", s.count("stone"));
      const batches = Math.min(18, Math.floor(s.count("stone") / 4));
      if (batches > 0) await craftBatch("stone_bricks", batches);
      if (s.count("stone_bricks") >= 6) await craftBatch("stone_brick_stairs", 1);
      await storeGoodsInner(false);
      console.log("HOUSE_SMELT_DONE", JSON.stringify({
        at: new Date().toISOString(), stone: s.count("stone"),
        bricksCarried: s.count("stone_bricks"), bricksBank: bank.stone_bricks ?? 0,
        stairsCarried: s.count("stone_brick_stairs"), stairsBank: bank.stone_brick_stairs ?? 0,
      }));
    });
    return;
  }
  if (mode === "house-build") {
    const seconds = Math.max(1, Math.min(300, Number(args[1] ?? 30)));
    if(!Number.isFinite(seconds)) throw Error("invalid build time");
    const { result, verification, temporary } = await safeTask(() => runConstruction(seconds));
    if (verification.complete && temporary === 0)
      report("complete", "House blocks and scaffold removal verified");
    else if (result.progress)
      report("progress", `Verified ${verification.matching}/${verification.cells} house blocks`);
    else if (result.item)
      report("blocked", `House needs ${result.item}`);
    else if (result.error)
      report("running", `House work stalled: ${failureDetail(result.error)}`);
    return;
  }
  if (mode === "swim-pickup") {
    const radius = Math.min(48, Math.max(4, Number(args[1] ?? 24)));
    const center = pos(state.site.marker);
    const tried = new Set<string>();
    if (insideRoom()) await leaveRoom();
    let collected = 0;
    for (let round = 0; round < 40; round++) {
      s.check();
      if (s.threat()) {
        console.log("SWIM_THREAT_STOP");
        break;
      }
      const drop = b.nearestEntity(
        (e) =>
          e.name === "item" &&
          e.isValid &&
          e.position.distanceTo(center) <= radius &&
          inside(s.z.travel, e.position) &&
          !tried.has(String(e.id)),
      );
      if (!drop) break;
      const itemName = drop.getDroppedItem?.()?.name ?? "item";
      const posKey = drop.position.floored().toString();
      tried.add(String(drop.id));
      console.log("SWIM_ITEM", itemName, xyz(drop.position).join(","));
      const before = Object.values(inventory(b)).reduce((a, c) => a + c, 0);
      try {
        // Reach the closest shore point first; pathfinding intentionally
        // avoids water, then manual swimming covers the remaining blocks.
        try {
          await walkWithSupervisor(
            new pf.goals.GoalNear(...xyz(drop.position), 2),
            () => s.check(),
            { timeoutMs: 8000, log: (...a) => console.log("WALK", ...a) },
            "swim",
          );
        } catch (error) {
          if (/stopped|outside zone/.test(String(error))) throw error;
        }
        const started = Date.now();
        const budget = Math.max(
          14000,
          Math.min(28000, Math.round(drop.position.distanceTo(b.entity.position) * 1600)),
        );
        const waterNames = /^(water|bubble_column|seagrass|tall_seagrass|kelp|kelp_plant)$/;
        // Plan a 6-neighbour route through water/air around shore and cave
        // ceilings. A straight dive gets stuck under overhangs and misses
        // sunken equipment.
        const swimPath = () => {
          const goal = drop.position.floored();
          const here = b.entity.position.floored();
          const open = (p: Vec3) => waterNames.test(home.read(p) ?? "");
          const starts: Vec3[] = [];
          for (let dx = -4; dx <= 4; dx++)
            for (let dy = -3; dy <= 2; dy++)
              for (let dz = -4; dz <= 4; dz++) {
                const p = here.offset(dx, dy, dz);
                if (Math.hypot(dx, dz) > 4.4 || !open(p)) continue;
                starts.push(p);
              }
          if (!starts.length || !open(goal)) return undefined;
          starts.sort((a, c) => a.distanceTo(here) - c.distanceTo(here));
          const prev = new Map<string, string | null>();
          const queue: Vec3[] = [];
          for (const p of starts.slice(0, 12)) {
            const k = p.toString();
            if (prev.has(k)) continue;
            prev.set(k, null);
            queue.push(p);
          }
          const stepDirs = [
            new Vec3(1, 0, 0), new Vec3(-1, 0, 0),
            new Vec3(0, 0, 1), new Vec3(0, 0, -1),
            new Vec3(0, 1, 0), new Vec3(0, -1, 0),
          ];
          let found = false;
          for (let i = 0; i < queue.length && i < 900 && !found; i++) {
            const p = queue[i];
            for (const d of stepDirs) {
              const q = p.plus(d);
              if (q.distanceTo(goal) > 18) continue;
              const k = q.toString();
              if (prev.has(k) || !open(q)) continue;
              prev.set(k, p.toString());
              queue.push(q);
              if (q.equals(goal)) { found = true; break; }
            }
          }
          if (!found) return undefined;
          const route: Vec3[] = [];
          let k: string | null = goal.toString();
          while (k) {
            const [x, y, z] = k.split(",").map(Number);
            route.unshift(new Vec3(x + 0.5, y + 0.5, z + 0.5));
            k = prev.get(k) ?? null;
          }
          return route;
        };
        let route = swimPath();
        let routeIndex = 0;
        if (route) console.log("SWIM_PATH", itemName, route.length);
        await withMoveLease(
          b,
          home.supervisor ?? s.supervisor,
          async (lease) => {
            while (
              drop.isValid &&
              Date.now() - started < budget &&
              b.health >= 12
            ) {
              lease?.check();
              const waypoint = route ? route[routeIndex] : undefined;
              let target = waypoint ?? drop.position;
              if (route && b.entity.position.distanceTo(waypoint!) <= 0.9) {
                routeIndex++;
                if (routeIndex >= route.length) route = undefined;
                continue;
              }
              if (!route && b.entity.position.distanceTo(drop.position) <= 1.05) {
                await delay(350);
                break;
              }
              const feet = b.entity.position;
              const liquid =
                ["water", "bubble_column"].includes(home.read(feet) ?? "") ||
                ["water", "bubble_column"].includes(
                  home.read(feet.offset(0, 1, 0)) ?? "",
                );
              await b.lookAt(target.offset(0, 0.15, 0), true);
              b.setControlState("forward", true);
              b.setControlState("sprint", !b.entity.onGround && liquid);
              const targetAbove = target.y > feet.y + 0.15;
              b.setControlState(
                "jump",
                liquid ? targetAbove : (!b.entity.onGround && targetAbove),
              );
              b.setControlState("sneak", liquid && !targetAbove && target.y < feet.y - 0.15);
              await delay(90);
            }
          },
          { label: "swim" },
        );
      } catch (error) {
        if (/stopped|outside zone|control (?:lease|conflict|supervisor)/.test(String(error))) {
          b.clearControlStates();
          throw error;
        }
        console.log("SWIM_SKIP", itemName, String(error).slice(0, 120));
      } finally {
        b.clearControlStates();
      }
      await delay(300);
      const after = Object.values(inventory(b)).reduce((a, c) => a + c, 0);
      if (after > before) collected++;
      else console.log("SWIM_MISS", itemName, posKey);
      if (b.health < 14) break;
    }
    try {
      if (!inside(s.z.travel, b.entity.position)) await home.returnHome(state);
    } catch {}
    console.log("SWIM_DONE", collected, inventory(b));
    return;
  }
  if (mode === "pickup-items") {
    const radius = Math.min(64, Math.max(4, Number(args[1] ?? 12)));
    const avoided = new Set<string>();
    for (let n = 0; n < 100; n++) {
      const here = b.entity.position;
      const drop = b.nearestEntity(
        (e) =>
          e.name === "item" &&
          e.isValid &&
          e.position.distanceTo(here) <= radius &&
          inside(s.z.travel, e.position) &&
          !avoided.has(String(e.id)),
      );
      if (!drop) break;
      console.log(
        "ITEM_NEAR",
        drop.getDroppedItem?.()?.name ?? "item",
        xyz(drop.position).join(","),
      );
      try {
        await walkWithSupervisor(
          new pf.goals.GoalNear(...xyz(drop.position), 0.6),
          () => s.check(),
          { timeoutMs: 5000, log: (...a) => console.log("WALK", ...a) },
          "pickup",
        );
        await delay(450);
      } catch (error) {
        avoided.add(String(drop.id));
        console.log("PICKUP_SKIP", String(error).slice(0, 120));
      }
    }
    console.log("PICKUP_DONE", inventory(b));
    return;
  }
  if (mode === "survey") {
    const ids = Object.values(b.registry.blocksByName)
      .filter((block) =>
        /^(dirt_path|gravel|cobblestone|stone_bricks|smooth_stone|rail|chest|crafting_table|lapis_ore|lantern|.*_(stairs|slab|sign|planks|fence))$/.test(
          block.name,
        ),
      )
      .map((block) => block.id);
    const points = b.findBlocks({
      point: base,
      matching: ids,
      count: 500,
      maxDistance: 44,
      useExtraInfo: (block) =>
        Math.abs(block.position.y - base.y) <= 3 &&
        !inside(s.z.build, block.position),
    });
    console.log(
      "REVIEW",
      JSON.stringify(points.map((p) => [...xyz(p), home.read(p)])),
    );
    return;
  }
  if (mode === "smithy-design") {
    const style =
      args[1] === "classic"
        ? classic
        : args[1] === "auto"
          ? palette(inventory(b))
          : simple;
    console.log(
      "SMITHY",
      style,
      bill(smithy(base, style)),
      "temporary dirt",
      trestles(base).length,
    );
    return;
  }
  if (mode === "smithy-plan") {
    const coordinates = args.slice(1, 4).map(Number);
    if (
      coordinates.length !== 3 ||
      !coordinates.every(Number.isSafeInteger) ||
      args.length > 5 ||
      !["auto", "simple", "classic"].includes(args[4] ?? "simple")
    )
      throw Error("smithy-plan X Y Z [auto|simple|classic]");
    const style =
      args[4] === "auto"
        ? palette(inventory(b))
        : args[4] === "classic"
          ? classic
          : simple;
    console.log(
      "SMITHY",
      works(
        s,
        zones,
        smithyFile,
        [coordinates[0], coordinates[1], coordinates[2]],
        style,
      ).report(),
    );
    return;
  }
  if (mode === "design") {
    console.log(
      "COTTAGE",
      bill(cottage(base, wood, cottageStyle(s.count, zones.quarry.length > 0))),
    );
    return;
  }
  if (mode === "rebuild-plan") {
    await rebuildMod("plan", 1);
    return;
  }
  if (mode === "salvage") {
    const count = Math.min(48, Math.max(1, Number(args[1] ?? 24)));
    if (!Number.isInteger(count))
      throw Error("salvage count must be integer 1..48");
    await salvageRoofPlanks(count);
    return;
  }
  if (mode === "estate-plan") {
    if (args[1] === "auto") {
      const entry = chooseEntry(base, home.read, zones, s.z.travel);
      console.log("ESTATE", estate(s, zones, wood, entry).report());
      return;
    }
    if (
      args.length !== 4 ||
      !args.slice(1).every((n) => Number.isSafeInteger(Number(n)))
    )
      throw Error("expected entry X Y Z");
    console.log(
      "ESTATE",
      estate(
        s,
        zones,
        wood,
        new Vec3(Number(args[1]), Number(args[2]), Number(args[3])),
      ).report(),
    );
    return;
  }
  if (
    !Number.isFinite(seconds) ||
    seconds < 1 ||
    seconds > (mode === "auto" ? 28800 : 900)
  )
    throw Error("invalid duration");
  if (mode === "plan") {
    console.log("PLAN", supplyPlan(targets(), s.count), targets());
    return;
  }
  if (mode === "rebuild") return await rebuildMod("work", seconds);
  if (mode === "glass") {
    if (insideRoom()) await leaveRoom();
    const end = Date.now() + seconds * 1000;
    while (!home.halted && Date.now() < end && s.count("sand") > 0) {
      if (b.entity.position.distanceTo(base) > 10) await home.returnHome(state);
      await enter();
      if(!rebuilding)await walkInside();
      await emptyHand();
      s.furnaceSite = homeFurnace();
      await s.smelt("glass", "sand");
    }
    console.log("GLASS", s.count("glass"));
    return;
  }
  if (mode === "equip") {
    const pick = b.inventory.items().find((i) => i.name === "iron_pickaxe");
    if (!pick) throw Error("no iron pickaxe");
    await runControlAction(b, () => b.equip(pick, "hand"), { cleanup: "use" });
    await delay(500);
    console.log("HAND", b.heldItem?.name, b.health, b.food);
    return;
  }
  if (mode === "memory") {
    if (args[1] === "find" && args[2]) {
      const r = Math.max(4, Math.min(128, Number(args[3] ?? 48)));
      console.log(
        "MEMORY_FIND",
        args[2],
        JSON.stringify(
          memory.findBlocks(
            args[2],
            { x: base.x, y: base.y, z: base.z },
            r,
          ),
        ),
      );
    } else if (args[1] === "containers") {
      console.log("MEMORY_CONTAINERS", JSON.stringify(chests.map((p) => ({ at: xyz(p), items: memory.getContainer(...xyz(p)) }))));
    } else {
      console.log("MEMORY", JSON.stringify(memory.summary()));
    }
    return;
  }
  if (mode === "status") {
    for (const entity of Object.values(b.entities))
      if (entity.name === "item" && entity.position.distanceTo(base) < 10)
        console.log(
          "DROP",
          entity.getDroppedItem()?.name,
          xyz(entity.position),
        );
    console.log(
      "BASE",
      xyz(b.entity.position),
      b.time.timeOfDay,
      b.player?.ping,
      b.controlState.sneak,
      b.heldItem?.name,
      s.workbench && home.read(s.workbench),
      b.health,
      b.food,
      inventory(b),
      [door, ...chests, ...furnaces].map((p) => [xyz(p), home.read(p)]),
    );
    return;
  }
    return runCampaignCommand();
  }
  async function supply(mode: string) {
    if (
      !["timber", "oak", "wild-timber"].includes(mode) &&
      (b.entity.position.y < base.y || b.entity.position.distanceTo(base) > 10)
    )
      await home.returnHome(state);
    refreshStations();
    if (mode === "lights") {
      if (b.entity.position.distanceTo(base) > 10) await home.returnHome(state);
      await enter();
      if(!rebuilding)await walkInside();
      await emptyHand();
      s.furnaceSite = homeFurnace();
      if (!s.count("coal") && !s.count("charcoal")) {
        const logSp = logSpecies();
        if (!logSp) throw Error("bring wood");
        if (anyPlanks() < 1) {
          if (s.count(logSp + "_log") < 2) throw Error("bring wood");
          s.wood = logSp;
          await s.craft(logSp + "_planks");
        }
        await emptyHand();
        s.furnaceSite = homeFurnace();
        await s.smelt("charcoal", logSp + "_log");
      }
      console.log("FUEL", inventory(b));
      if (!(await ensureSticks(1))) throw Error("bring wood for sticks");
      if (s.count("coal") || s.count("charcoal")) await craft("torch");
      return;
    }
    if (mode === "torches") {
      if (b.entity.position.distanceTo(base) > 10) await home.returnHome(state);
      if (b.currentWindow) b.closeWindow(b.currentWindow);
      for (
        let i = 0;
        i < 12 && (s.count("coal") > 0 || s.count("charcoal") > 0);
        i++
      ) {
        if (!(await ensureSticks(1))) break;
        const before = s.count("torch");
        s.wood = plankSpecies() ?? logSpecies() ?? wood;
        await s.craft("torch");
        if (s.count("torch") <= before) break;
      }
      console.log("TORCHES", s.count("torch"));
      return;
    }
    if (mode === "timber" || mode === "oak" || mode === "wild-timber") {
      if (mode === "oak") {
        await harvestTree("oak");
        for (let i = 0; i < 2 && s.count("oak_log") > 0; i++) {
          s.wood = "oak";
          await s.craft("oak_planks");
        }
        return;
      }
      await harvestTree(undefined, mode === "wild-timber");
      const sp = logSpecies();
      if (sp) {
        s.wood = sp;
        if (anyPlanks() < 4 && s.count(sp + "_log") > 0)
          await s.craft(sp + "_planks");
      }
      return;
    }
    if (mode === "sand") {
      await collectSand(8);
      return;
    }
    if (mode === "picks") {
      if (insideRoom()) await leaveRoom();
      else if (b.entity.position.y < base.y) await home.returnHome(state);
      for (let i = 0; i < 4; i++) {
        const good = b.inventory
          .items()
          .filter(
            (item) => item.name.endsWith("_pickaxe") && durable(item),
          ).length;
        if (good >= 3) break;
        if (!(await ensureSticks(2))) break;
        if (s.count("cobblestone") < 3) break;
        s.wood = plankSpecies() ?? logSpecies() ?? wood;
        await craft("stone_pickaxe");
      }
      console.log("PICKS", inventory(b));
      return;
    }
    if (mode === "spare") {
      if (b.entity.position.y < base.y) await home.returnHome(state);
      let sticks = false;
      try {
        sticks = await ensureSticks(2);
      } catch (error) {
        console.log("SPARE_STICKS_SKIP", String(error).slice(0, 120));
      }
      if (!sticks) {
        try {
          await supply("timber");
        } catch (error) {
          throw Error("need sticks for pickaxe: " + String(error).slice(0, 80));
        }
        sticks = await ensureSticks(2);
      }
      if (!sticks) throw Error("need sticks for pickaxe");
      if (s.count("cobblestone") >= 3) {
        s.wood = plankSpecies() ?? logSpecies() ?? wood;
        await craft("stone_pickaxe");
        return;
      }
      if (!(await ensurePlanks(3))) {
        try {
          await supply("timber");
        } catch (error) {
          throw Error("need wood for wooden pickaxe: " + String(error).slice(0, 80));
        }
      }
      if (!(await ensurePlanks(3))) throw Error("need wood for wooden pickaxe");
      s.wood = plankSpecies() ?? logSpecies() ?? wood;
      await craft("wooden_pickaxe");
      return;
    }
    throw Error("unknown supply " + mode);
  }
  const record = (event: string, action: string, reason?: unknown) => {
    const text =
      reason == null || reason === ""
        ? undefined
        : String(reason).replace(/[\p{C}]/gu, " ").slice(0, 240);
    const row = {
      at: new Date().toISOString(),
      event,
      action,
      position: xyz(b.entity.position),
      hp: b.health,
      food: b.food,
      plan: supplyPlan(targets(), s.count),
      objective: order?.item ?? home.life.status().objective,
      cuts: home.life.cuts,
      rawIron: s.count("raw_iron"),
      ingots: s.count("iron_ingot"),
      ...(text ? { reason: text } : {}),
    };
    console.log("CAMPAIGN", JSON.stringify(row));
    appendFileSync(runtimePath("campaign.jsonl"), JSON.stringify(row) + "\n", {
      mode: 0o600,
    });
    memory.event(event, {
      action,
      reason: text,
      position: row.position,
      hp: row.hp,
      food: row.food,
    });
  };
  async function withdrawInner(
    name: string,
    quantity: number,
    index?: number,
    optional = false,
  ) {
    return withLease("window", "withdraw", (lease) =>
      withdrawInnerOnLease(name, quantity, index, optional, lease),
    );
  }
  async function withdrawInnerOnLease(
    name: string,
    quantity: number,
    index?: number,
    optional = false,
    lease?: ControlLease,
  ) {
    refreshChests();
    const order = index === undefined ? [...chests.keys()].reverse() : [index];
    for (const idx of order) {
      const block = b.blockAt(chests[idx]);
      if (block?.name !== "chest" || !permitted(zones, chests[idx], "home"))
        continue;
      await chestAccess(chests[idx]);
      await emptyHand();
      s.check();
      const chest = await openContainerLeased(block);
      try {
        const matching = chest.containerItems().filter((i) => i.name === name);
        const item =
          matching.find((i) => (name.endsWith("_pickaxe") ? durable(i) : true)) ??
          (name.endsWith("_pickaxe") ? undefined : matching[0]);
        if (!item || name === "gold_nugget") continue;
        s.check();
        const taken = Math.min(item.count, quantity);
        const carriedItems = () =>
          typeof (chest as any).items === "function"
            ? ((chest as any).items() as any[])
            : (b.inventory.items() as any[]);
        const before = countChestItems(chest.containerItems() as any[], { name });
        const carriedBefore = countChestItems(carriedItems(), { name });
        await runControlAction(b, () => chest.withdraw(item.type, item.metadata, taken), { cleanup: "window" });
        let left = countChestItems(chest.containerItems() as any[], { name });
        let carriedNow = countChestItems(carriedItems(), { name });
        for (let wait = 0; wait < 10; wait++) {
          const delta = chestTransferDeltas(
            "retrieve",
            { chestBefore: before, carriedBefore },
            { chestNow: left, carriedNow },
          );
          if (delta.equal && delta.chestDelta === taken) break;
          await delay(50);
          left = countChestItems(chest.containerItems() as any[], { name });
          carriedNow = countChestItems(carriedItems(), { name });
        }
        const receipt = chestTransferDeltas(
          "retrieve",
          { chestBefore: before, carriedBefore },
          { chestNow: left, carriedNow },
        );
        if (!receipt.equal || receipt.chestDelta !== taken || chest.selectedItem) {
          home.life.inventoryKnown = false;
          throw Error("unconfirmed withdrawal " + name);
        }
        bank[name] = Math.max(0, (bank[name] ?? 0) - taken);
        memory.noteContainer(
          ...xyz(chests[idx]),
          chest.containerItems().map((i) => ({ name: i.name, count: i.count })),
          chest.containerItems().length,
        );
        if (food.has(name) || name === "wheat") home.life.pantryChanged();
        unavailable.delete(name);
        return true;
      } finally {
        chest.close();
      }
    }
    if (optional) {
      if (index === undefined) delete bank[name];
      unavailable.add(name);
      return false;
    }
    throw Error("no stored " + name);
  }
  async function withdraw(
    name: string,
    quantity: number,
    index?: number,
    optional = false,
  ) {
    if (reserved?.[name]) {
      quantity = Math.min(quantity, spendable()[name] ?? 0);
      if (quantity <= 0) return false;
    }
    return safeTask(() => withdrawInner(name, quantity, index, optional));
  }
  /** Design the permanent house from the survey, then record plot and preview. */
  async function planHouse() {
    let seen;
    try { seen = JSON.parse(readFileSync(runtimePath("survey.json"), "utf8")); } catch {}
    const stock = { ...bank };
    for (const [name, n] of Object.entries(inventory(b))) stock[name] = (stock[name] ?? 0) + n;
    const supply = supplyFrom(seen, stock, zones.quarry.length > 0);
    if (!supply.woods.length) supply.woods.push(wood);
    const options = await designOptionsSlowly(supply, home.houseWish ?? {}, b.registry as never);
    if (!options.length) throw Error("no house design fits the known materials");
    const picked = options.length > 1
      ? await home.ai?.design({ goal: home.goal, priorities: home.priorities, options: describeOptions(options) })
      : undefined;
    s.check();
    const { design, raw } = options[picked?.number ?? 0];
    const avoid: Box[] = [homeArea(base), ...badPlots()];
    for (const at of [...(state.farm ?? []), ...(state.storage ?? [])]) avoid.push([...at, ...at] as Box);
    const plot = await choosePlotSlowly(design, base, home.read, zones, s.z.travel, avoid, stock.dirt ?? 0, (p) => grown(b, p));
    const views = (["iso", "iso-back", "north", "east", "south", "west"] as const).map((v) => renderHouse(design.blueprint, v, 16));
    const plans = Array.from({ length: design.blueprint.bounds.size[1] }, (_, y) => renderHouse(design.blueprint, "plan", 8, y + 1));
    writeFileSync(runtimePath("house-design.png"), png(sheet(views, 2)), { mode: 0o600 });
    writeFileSync(runtimePath("house-design-layers.png"), png(sheet(plans, 4)), { mode: 0o600 });
    const order = home.houseWish?.order ?? "sections";
    const schedule = dryRun(design, designLayout(design, plot.origin, plot.rotation), { order });
    writeFileSync(runtimePath("house-schedule.json"), JSON.stringify({ order, ground: plot.ground, ...schedule }) + "\n", { mode: 0o600 });
    const earth = groundWork(plot.ground);
    savePlannedHouse({
      version: 1, id: "house-" + Date.now(), brief: design.brief, origin: plot.origin,
      rotation: plot.rotation, status: "building", temporary: [], order, ...(earth ? { ground: plot.ground } : {}),
    });
    console.log("HOUSE_SCHEDULE", JSON.stringify({ order, earth, stages: schedule.stages.map(({ stands, items, ...stage }) => ({ ...stage, stands: stands.length })) }));
    console.log("HOUSE_DESIGN", JSON.stringify({ brief: design.brief, roles: design.roles, raw, options: options.length, reason: picked?.reason ?? "best review", rejected: plot.rejected }));
  }

  /** One bounded piece of work on the planned house: place, fetch or craft. */
  async function workOnHouse(): Promise<string | undefined> {
    const house = plannedHouse();
    if (!house || house.status !== "building") return;
    const halted = () => home.halted || !home.ready() || dusk(b.time.timeOfDay);
    if (b.entity.position.distanceTo(pos(house.origin)) > 48 || b.entity.position.y < Math.min(base.y, house.origin[1]) - 2)
      await home.returnHome(state);
    const { now: items } = plannedNeeds(house, b, zones);
    const carried = Object.entries(items).reduce((n, [item, k]) => n + Math.min(k, s.count(item)), 0);
    const left = Object.values(items).reduce((n, k) => n + k, 0);
    // A new order goes on with what is already carried.
    houseLoading ??= carried < Math.min(24, left);
    // Reconcile the interrupted scaffold placement before a withdrawal
    // changes the inventory count recorded with the placement intent.
    if (house.temporaryPending) houseLoading = false;
    if (!houseLoading || !left) {
      if (insideRoom()) await leaveRoom();
      const result = await safeTask(() => buildPlannedHouse(house, { bot: b, skills: s, land: zones, halted }, 60));
      console.log("HOUSE_BUILD", JSON.stringify(result).slice(0, 400));
      if (result.status === "complete") return "complete";
      if ("full" in result && result.full) {
        const free = b.inventory.emptySlotCount();
        await storeGoods(false);
        if (b.inventory.emptySlotCount() <= free) throw Error("no room for house materials");
        return "stored goods";
      }
      // Stock up again only when the builder ran out of something.
      houseLoading = !!result.item;
      if (result.progress) return "placed " + result.progress;
      if (!result.item) throw Error("house: " + (result.failure ?? result.error ?? "no reachable block"));
    }
    // A full load saves a walk home for every kind of block.
    if (b.inventory.emptySlotCount() < 5) {
      if (carried >= 24) {
        houseLoading = false;
        return "loaded " + carried;
      }
      await storeGoods(false);
      if (b.inventory.emptySlotCount() < 5) throw Error("no room for house materials");
    }
    for (const [item, k] of Object.entries(items)) {
      if (s.count(item) >= Math.min(k, 64) || !(bank[item] ?? 0)) continue;
      const before = s.count(item);
      if (await withdraw(item, Math.min(k, 64) - before, undefined, true) && s.count(item) > before) {
        return "fetched " + item;
      }
    }
    const recipes = houseRecipes(house.brief.wood, house.brief.accent);
    const carry = inventory(b);
    const total = { ...bank };
    for (const [item, n] of Object.entries(carry)) total[item] = (total[item] ?? 0) + n;
    const batch = nextBatch(items, total, recipes);
    if (batch) {
      const runs = Math.min(batch.batches, 8);
      for (const [item, k] of Object.entries(batch.ingredients))
        if (s.count(item) < k * runs) await withdraw(item, k * runs - s.count(item), undefined, true);
      const possible = Math.min(runs, ...Object.entries(batch.ingredients).map(([item, k]) => Math.floor(s.count(item) / k)));
      if (possible < 1) throw Error("house ingredients missing for " + batch.item);
      if (batch.kind === "smelt") {
        await enter();
        s.furnaceSite = homeFurnace();
        await s.smelt(batch.item, Object.keys(batch.ingredients)[0]);
      } else await safeTask(() => craftBatch(batch.item, possible, batch));
      return "made " + batch.item;
    }
    if (carried >= left) {
      houseLoading = false;
      return "loaded " + carried;
    }
    const { raw } = productionBill(items, total, recipes);
    const log = Object.keys(raw).find((name) => name.endsWith("_log"));
    if (log) {
      if (insideRoom()) await leaveRoom();
      try {
        await harvestTree(log.slice(0, -4));
        return "cut " + log;
      } catch (error) {
        // Exhausted nearby trees must not hide other missing house raw stock
        // such as cobblestone; continue with those and retry timber later.
        const otherRaw = Object.keys(raw).filter((name) => name !== log && name !== "coal");
        if (!otherRaw.length) throw error;
        console.log("HOUSE_TIMBER_FALLBACK", log, failureDetail(error));
      }
    }
    if (raw.sand && zones.quarry.length) {
      await collectSand(8);
      return "dug sand";
    }
    if (raw.cobblestone) {
      if (insideRoom()) await leaveRoom();
      s.radius = Math.max(s.radius, 64);
      const want = Math.min(raw.cobblestone, 16);
      try {
        const gained = await s.collectMany("cobblestone", want);
        return `collected ${gained} cobblestone`;
      } catch (error) {
        if (s.count("cobblestone") > 0 && /collected \d+\/\d+ cobblestone/.test(String(error)))
          return "collected cobblestone";
        throw Error("house needs cobblestone: " + failureDetail(error));
      }
    }
    if (raw.coal) {
      if (insideRoom()) await leaveRoom();
      s.radius = Math.max(s.radius, 64);
      const want = Math.min(raw.coal, 4);
      try {
        const gained = await s.collectMany("coal", want);
        return `collected ${gained} coal`;
      } catch (error) {
        // Smelting a log into charcoal is an authorized local fuel substitute
        // when no exposed coal remains in the authorized quarry.
        if (s.count("coal") === 0 && s.count("charcoal") < raw.coal) {
          const species = logSpecies() ?? wood;
          if (s.count(species + "_log") > 0 && homeFurnace()) {
            await enter();
            await emptyHand();
            s.furnaceSite = homeFurnace();
            await s.smelt("charcoal", species + "_log");
            return "made charcoal";
          }
        }
        throw Error("house needs coal: " + failureDetail(error));
      }
    }
    throw Error("house needs " + Object.entries(raw).map(([name, n]) => n + " " + name).join(", "));
  }
  let houseLoading: boolean | undefined;

  /** Direct order: design the house if needed, then work on it until time is up. */
  async function houseOrder(seconds: number) {
    const end = Date.now() + seconds * 1000;
    if (!home.life.inventoryKnown) await storeGoods(false);
    if (!plannedHouse()) {
      if (insideRoom()) await leaveRoom();
      await planHouse();
    }
    let lastResult = "";
    let repeats = 0;
    while (Date.now() < end && !home.halted && plannedHouse()?.status === "building") {
      s.check();
      if (dusk(b.time.timeOfDay)) {
        report("waiting", "House work waits for daylight");
        return;
      }
      if (b.food < 16) await s.eat();
      let result: string | undefined;
      try {
        result = await workOnHouse();
      } catch (error) {
        if (error instanceof ControlStaleError) {
          await delay(200);
          report("waiting", "House control lease yielded");
          return;
        }
        const transientPlacement =
          /house target or held item changed|house placement interrupted/.test(
            String(error),
          );
        if ((!watch.ok() || transientPlacement) && !home.halted && home.ready()) {
          await watch.resolve().catch(() => {});
          if (watch.reflex()) await delay(250);
          else if (transientPlacement) await delay(100);
          report("waiting", "House work paused by safety guard");
          return;
        }
        throw error;
      }
      console.log("HOUSE_WORK", result);
      if (result === "complete") {
        report("complete", "House verified");
        return;
      }
      if (result?.startsWith("placed ")) {
        report("progress", result);
        repeats = 0;
      } else if (result === lastResult) {
        if (++repeats >= 3) throw Error("house stalled: " + result);
      } else {
        lastResult = result ?? "";
        repeats = 0;
      }
      await delay(250);
    }
  }

  async function campaign(priority: "normal" | "pick" | "diamondGear" = "normal") {
    const until = deadline;
    const life = home.life;
    const advisor = home.ai;
    if (state.mineTrip && state.mineTrip.goal !== home.goal) {
      delete state.mineTrip;
      home.save(state);
    }
    const mineCargo = () => tripStock(state.mineTrip!, inventory(b),
      fieldData.smelt?.input === "raw_iron" ? fieldData.smelt.count : 0);
    const stopMineTrip = (reason: string) => {
      if (!state.mineTrip) return;
      record("expedition-end", state.mineTrip.item, reason);
      delete state.mineTrip;
      home.save(state);
    };
    const lamp = base.offset(3, 1, 1);
    const sheltered = () =>
      insideRoom() &&
      String(b.blockAt(door)?.getProperties?.().open) !== "true";
    const beds = [base.offset(-1, 0, -1), base.offset(5, 0, -1)];
    const garden = () =>
      beds.find(
        (p) =>
          inside(s.z.build, p) &&
          permitted(zones, p, "estate") &&
          air(home.read(p)) &&
          ["grass_block", "dirt"].includes(home.read(p.offset(0, -1, 0)) ?? ""),
      );
    let retreats = 0,
      building = 0;
    let failures = 0,
      stale = 0,
      threatFails = 0,
      last = "",
      previous = "",
      farmAfter = journey.delays.get("farm-check") ?? 0,
      bakeAfter = 0,
      huntAfter = journey.delays.get("hunt-check") ?? 0,
      sleepAfter = journey.delays.get("sleep-check") ?? 0,
      picksAfter = 0,
      threatHoldSince = 0;
    const packedMeals = () => b.inventory.items().reduce(
      (n, item) => n + (food.has(item.name) ? item.count : 0), 0);
    const mealCount = () =>
      b.inventory.items().reduce((n, item) => {
        if (food.has(item.name)) return n + item.count;
        // Rotten flesh is an emergency field ration. A single piece already
        // counts as a full portion for expedition readiness: without this the
        // bot refuses to mine and loops through fruitless food scouting and
        // hunting even with a full hunger bar and plenty of rotten flesh.
        if (item.name === "rotten_flesh")
          return n + Math.min(2, item.count * 2);
        return n;
      }, 0);
    const deferFarm = (ms: number) => {
      farmAfter = Date.now() + ms;
      journey.delays.set("farm-check", farmAfter);
    };
    const deferHunt = (ms: number) => {
      huntAfter = Date.now() + ms;
      journey.delays.set("hunt-check", huntAfter);
    };
    const stockChecked = () => life.inventoryKnown || !!life.status().cooldowns.audit;
    const noFoodAvailable = () => !selectFood(b) && s.count("wheat") < 3 &&
      !Object.keys(cookedFrom).some((n) => s.count(n) > 0) &&
      !Object.entries(bank).some(([n, c]) => c > 0 && (food.has(n) || n === "rotten_flesh" || n in cookedFrom)) &&
      (bank.wheat ?? 0) + s.count("wheat") < 3;
    const hostileNearBase = (radius: number) => {
      if (rebuilding) return undefined;
      const center = base.offset(0.5, 1, 0.5);
      return Object.values(b.entities).find(
        (e) =>
          e.isValid &&
          e !== b.entity &&
          e.type !== "player" &&
          hostile.test(e.name ?? "") &&
          e.position.distanceTo(center) <= radius,
      );
    };
    const kitBlocked = journey.delays;
    const kitReady = (key: string) => (kitBlocked.get(key) ?? 0) <= Date.now();
    const kitDelay = (key: string, ms = 60000) =>
      kitBlocked.set(key, Date.now() + ms);

    // Pull essential tools, weapons, armor, fuel and food from the known
    // storage at home before going on an expedition. This is what lets the
    // bot recover after a death with an empty inventory instead of staring
    // at a chest while its plan asks for 35 raw iron.
    async function ensureKit(urgentPick: boolean, readyGear = false, forMaterials = false): Promise<string | undefined> {
      if (
        !life.inventoryKnown ||
        b.entity.position.distanceTo(base) > 12 ||
        b.entity.position.y < base.y ||
        s.threat()
      )
        return;
      if (urgentPick) {
        const name = ["netherite_pickaxe", "diamond_pickaxe", "iron_pickaxe"].find(
          (n) => (bank[n] ?? 0) > 0 && kitReady("pick:" + n),
        );
        if (name) {
          if (await withdraw(name, 1, undefined, true)) return "pick:" + name;
          kitDelay("pick:" + name);
        }
      }
      for (const [name, , slot] of [...upgrades].reverse()) {
        if (s.count(name) || (slot && worn(slot) === name)) continue;
        if ((bank[name] ?? 0) > 0 && kitReady("g:" + name)) {
          try {
            if (await withdraw(name, 1, undefined, true)) return "gear:" + name;
          } catch {}
          kitDelay("g:" + name);
        }
      }
      if (
        order?.item !== "cobblestone" &&
        s.count("cobblestone") < 12 &&
        (bank.cobblestone ?? 0) > 0 &&
        b.inventory.emptySlotCount() >= 2 &&
        kitReady("cobble")
      ) {
        const want = Math.min(
          16,
          bank.cobblestone ?? 16,
          16 - s.count("cobblestone"),
        );
        if (want > 0) {
          try {
            if (await withdraw("cobblestone", want, undefined, true))
              return "cobblestone";
          } catch {}
          kitDelay("cobble");
        }
      }
      const picks = b.inventory
        .items()
        .filter((i) => i.name.endsWith("_pickaxe") && durable(i));
      if (!picks.length && !readyGear) {
        const order = [
          "diamond_pickaxe",
          "iron_pickaxe",
          "stone_pickaxe",
          "wooden_pickaxe",
        ];
        const fromBank = order.find(
          (n) => (bank[n] ?? 0) > 0 && kitReady("pick:" + n),
        );
        if (fromBank) {
          try {
            if (await withdraw(fromBank, 1, undefined, true))
              return "pick:" + fromBank;
          } catch {}
          kitDelay("pick:" + fromBank);
        }
        if (
          s.count("cobblestone") >= 3 &&
          (s.count("stick") >= 2 || anyPlanks() >= 2 || anyLogs() >= 1) &&
          kitReady("craft:stone_pickaxe")
        ) {
          try {
            if (s.count("stick") < 2) await ensureSticks(2);
            if (s.count("cobblestone") >= 3) {
              s.wood = plankSpecies() ?? logSpecies() ?? wood;
              await craft("stone_pickaxe");
              return "craft:stone_pickaxe";
            }
          } catch (error) {
            console.log("KIT_SKIP", "stone_pickaxe", String(error));
          }
          kitDelay("craft:stone_pickaxe");
        }
      }
      const weapons = b.inventory
        .items()
        .filter((i) => /_(sword|axe)$/.test(i.name) && durable(i));
      if (!weapons.length && !readyGear) {
        const order = [
          "diamond_sword",
          "iron_sword",
          "stone_sword",
          "stone_axe",
          "wooden_sword",
          "wooden_axe",
        ];
        const fromBank = order.find(
          (n) => (bank[n] ?? 0) > 0 && kitReady("w:" + n),
        );
        if (fromBank) {
          try {
            if (await withdraw(fromBank, 1, undefined, true))
              return "weapon:" + fromBank;
          } catch {}
          kitDelay("w:" + fromBank);
        }
        if (
          s.count("cobblestone") >= 2 &&
          (s.count("stick") >= 1 || anyPlanks() >= 1 || anyLogs() >= 1) &&
          kitReady("craft:stone_sword")
        ) {
          try {
            if (s.count("stick") < 1) await ensureSticks(1);
            if (s.count("cobblestone") >= 2) {
              await craft("stone_sword");
              return "craft:stone_sword";
            }
          } catch (error) {
            console.log("KIT_SKIP", "stone_sword", String(error));
          }
          kitDelay("craft:stone_sword");
        }
      }
      const longTrip = !!state.mineTrip || (order && (order.job.target ?? order.amount) - s.count(order.item) >= 8);
      if (longTrip && s.count("torch") < 16 && (bank.torch ?? 0) > 0 && kitReady("trip-torches")) {
        kitDelay("trip-torches", 30000);
        if (await withdraw("torch", 16 - s.count("torch"), undefined, true)) return "torch";
      }
      const carriedMeals = forMaterials || longTrip ? packedMeals() : mealCount();
      if (
        carriedMeals < (longTrip ? fieldMeals : 2) &&
        b.inventory.emptySlotCount() >= 2 &&
        kitReady("food")
      ) {
        const foods = Object.keys(bank)
          .filter((n) => (bank[n] ?? 0) > 0 &&
            (food.has(n) || (!longTrip && !forMaterials && n === "rotten_flesh")))
          .sort((a, c) => (bank[c] ?? 0) - (bank[a] ?? 0));
        for (const name of foods) {
          try {
            if (
              await withdraw(
                name,
                Math.min(Math.max(1, fieldMeals - carriedMeals), bank[name] ?? 1),
                undefined,
                true,
              )
            )
              return "food:" + name;
          } catch {}
        }
        const missing = 3 - s.count("wheat");
        if (
          missing > 0 &&
          (bank.wheat ?? 0) >= missing &&
          (await withdraw("wheat", missing, undefined, true))
        ) {
          if (s.count("wheat") >= 3) await craft("bread");
          return "wheat";
        }
        if (missing > 0) {
          const raw = Object.keys(cookedFrom).find((n) => (bank[n] ?? 0) > 0);
          if (raw && (await withdraw(raw, 4, undefined, true)))
            return "cook:" + raw;
        }
        kitDelay("food", 30000);
      }
      return;
    }

    async function irrigate(plots: Vec3[]): Promise<boolean> {
      return withLease("use", "irrigate", (lease) =>
        irrigateOnLease(plots, lease),
      );
    }
    async function irrigateOnLease(
      plots: Vec3[],
      lease?: ControlLease,
    ): Promise<boolean> {
      if (!kitReady("irrigation") || !plots.length) return false;
      if (!s.count("water_bucket") && !s.count("bucket") &&
          !(bank.bucket ?? 0) && s.count("iron_ingot") < 3) return false;
      const wet = (p: Vec3) => {
        for (let dx = -4; dx <= 4; dx++)
          for (let dz = -4; dz <= 4; dz++)
            for (const dy of [-1, 0])
              if (home.read(p.offset(dx, dy, dz)) === "water") return true;
        return false;
      };
      const dry = plots.filter((p) => !wet(p));
      const basin = state.pendingWater ? pos(state.pendingWater) : undefined;
      if (!basin && dry.length < 10) return false;
      const valid = (p: Vec3) => (!state.farmExclusion||!nearHouse(p,state.farmExclusion)) && inside(farmSkills.z.build, p) && permitted(zones, p, "home") &&
        air(home.read(p.offset(0, 1, 0))) &&
        [p.offset(0, -1, 0), ...directions.map((d) => p.plus(d))].every((v) =>
          inside(farmSkills.z.build, v) && permitted(zones, v, "home") &&
          ["dirt", "grass_block", "stone", "farmland"].includes(home.read(v) ?? ""));
      const candidates = dry.filter((p) => air(home.read(p)))
        .map((p) => p.offset(0, -1, 0))
        .filter((p) => ["grass_block", "dirt"].includes(home.read(p) ?? "") && valid(p))
        .map((p) => ({ p, benefit: dry.filter((q) => Math.abs(q.x - p.x) <= 4 && Math.abs(q.z - p.z) <= 4 && q.y === p.y + 1).length }))
        .filter((v) => v.benefit >= 8).sort((a, c) => c.benefit - a.benefit);
      const target = basin ?? candidates[0]?.p;
      if (!target || !valid(target)) {
        if (state.pendingWater) {
          delete state.pendingWater;
          home.save(state);
        }
        return false;
      }
      if (home.read(target) === "water") {
        delete state.pendingWater;
        home.save(state);
        return true;
      }
      if (!s.count("water_bucket")) {
        if (!s.count("bucket")) {
          if ((bank.bucket ?? 0) > 0) return await withdraw("bucket", 1, undefined, true);
          if (s.count("iron_ingot") < 3) return false;
          await craft("bucket");
          return true;
        }
        if (insideRoom()) await leaveRoom();
        const filled = await runWithControlLease(
          b,
          lease,
          () => fetchWater(s, pos(state.site.marker)),
          { cleanup: "use" },
        );
        if (filled) record("farm", "water-bucket");
        else kitDelay("irrigation", 120000);
        return filled;
      }
      if (insideRoom()) await leaveRoom();
      const digging = !air(home.read(target));
      await s.approach(digging ? target : target.offset(0, -1, 0), 3.8);
      s.check();
      if (!valid(target) || s.threat() ||
          b.entity.position.floored().offset(0, -1, 0).equals(target)) return false;
      state.pendingWater = xyz(target);
      home.save(state);
      if (["grass_block", "dirt"].includes(home.read(target) ?? "")) {
        await runControlAction(b, () => b.dig(b.blockAt(target)!, true), { cleanup: "dig" });
        await delay(250);
      }
      if (!air(home.read(target))) throw Error("irrigation basin unavailable");
      if (!basinInReach(b, target)) await s.approach(target.offset(0, -1, 0), 3.8);
      const water = b.inventory.items().find((i) => i.name === "water_bucket");
      if (!water) return false;
      await runControlAction(b, () => b.equip(water, "hand"), { cleanup: "use" });
      await b.lookAt(target.offset(0.5, 0, 0.5), true);
      s.check();
      if (s.threat() || !valid(target) || !air(home.read(target)) ||
          b.heldItem?.name !== "water_bucket" || !basinInReach(b, target))
        throw Error("irrigation basin changed or obscured");
      lease?.check();
      b.activateItem();
      await runWithControlLease(b, lease, () => delay(500), {
        cleanup: "use",
      });
      b.deactivateItem();
      if (home.read(target) !== "water") throw Error("irrigation unconfirmed");
      delete state.pendingWater;
      home.save(state);
      record("farm", "irrigation");
      return true;
    }

    // The farm is available even when hungry or injured. Check it before
    // surface expeditions, after any immediately affordable gear upgrade.
    async function harvestPass(force = false): Promise<boolean> {
      const field = inConstruction(houseProject) ? currentHouse().layout.bounds : undefined;
      const allowed = (p: Vec3) =>
        inside(farmSkills.z.build, p) && permitted(zones, p, "home") &&
        (!field || !nearHouse(p, field)) &&
        (!state.farmExclusion || !nearHouse(p, state.farmExclusion));
      const cropAt = (p: Vec3) => cropFor(home.read(p) ?? "");
      const mature = (p: Vec3) => {
        const crop = cropAt(p);
        return !!crop && Number(b.blockAt(p)?.getProperties().age) >= crop.age;
      };
      const anySeed = (p?: Vec3) => {
        if (p) {
          const crop = cropAt(p);
          if (crop && s.count(crop.replant) > 0) return true;
        }
        return CROP_LIST.some((crop) => s.count(crop.seed) > 0);
      };
      const registered = (state.farm ?? []).map(pos);
      const readyPlots = () => registered.filter((p) =>
        allowed(p) && allowed(p.offset(0, -1, 0)) &&
        home.read(p.offset(0, -1, 0)) === "farmland" &&
        (mature(p) || (anySeed() && air(home.read(p)))) &&
        kitReady("plot:" + p));
      let pass = state.farmPass;
      const pantryDue = () => s.count("bread") > fieldMeals &&
        Date.now() >= (state.pantryRetryAt ?? 0);
      if (!pass) {
        const plots = readyPlots();
        if (!force && !plots.some(mature) && s.count("wheat") < 3 &&
            !pantryDue()) return false;
        if (!plots.length && s.count("wheat") < 3 && !pantryDue()) return false;
        pass = state.farmPass = {
          phase: "field", pending: plots.map(xyz), harvested: 0,
          wheatBefore: s.count("wheat"), replanted: 0, baked: 0, skipped: 0,
        };
        home.save(state);
      }
      if (pass.phase === "field") {
        if (dusk(b.time.timeOfDay) || s.threat() || b.health < 14 || b.food < 10)
          return false;
        const canSowRemaining = () => !!pass.unsown?.length && anySeed();
        if (insideRoom() && (pass.pending.length || canSowRemaining())) await leaveRoom();
        while ((pass.pending.length || canSowRemaining()) && Date.now() < until) {
          if (!pass.pending.length && pass.unsown) {
            pass.pending = pass.unsown;
            delete pass.unsown;
            home.save(state);
          }
          if (dusk(b.time.timeOfDay) || s.threat() || b.health < 14 || b.food < 10)
            return false;
          if (!s.threat()) await home.greet?.();
          s.check();
          const pendingCrop = pass.crop;
          pass.pending.sort((a, c) => {
            if (pendingCrop) {
              const same = (at: Point) => pos(at).equals(pos(pendingCrop.at));
              const first = Number(same(c)) - Number(same(a));
              if (first) return first;
            }
            return Number(mature(pos(c))) - Number(mature(pos(a))) ||
              pos(a).distanceTo(b.entity.position) - pos(c).distanceTo(b.entity.position);
          });
          const p = pos(pass.pending[0]);
          const ground = p.offset(0, -1, 0);
          const ripe = mature(p);
          if (pendingCrop && p.equals(pos(pendingCrop.at)) && !ripe &&
              allowed(p) && allowed(ground) && home.read(ground) === "farmland") {
            if (air(home.read(p)) && s.count("wheat") <= pendingCrop.wheatBefore)
              await pickup(farmSkills, "wheat", p);
            if (s.count("wheat") > pendingCrop.wheatBefore) pass.harvested++;
            delete pass.crop;
            home.save(state);
          }
          if (allowed(p) && allowed(ground) && home.read(ground) === "farmland" &&
              (ripe || air(home.read(p)))) {
            if (!anySeed()) {
              const storedSeed = CROP_LIST.find((crop) => (bank[crop.seed] ?? 0) > 0);
              if (storedSeed &&
                  await withdraw(storedSeed.seed, Math.min(64, pass.pending.length), undefined, true))
                continue;
            }
            if (!b.inventory.emptySlotCount()) {
              await storeGoods();
              if (b.inventory.emptySlotCount() > 0) continue;
              deferFarm(20000);
              report("blocked", "Farm needs storage space for harvest");
              return false;
            }
            try {
              if (ripe) {
                pass.crop = { at: xyz(p), wheatBefore: s.count("wheat") };
                home.save(state);
              }
              await tendCrop(farmSkills, [p], {
                crop: "mixed",
                edible: s.count("bread"),
                reserve: 0,
                clearPlant: (at) => home.removePlant(at, farmSkills),
                log: (kind) => {
                  if (kind === "harvest") {
                    pass.harvested++;
                    delete pass.crop;
                    home.save(state);
                  }
                  if (kind === "sow") pass.replanted++;
                },
                bake: false,
              });
              if (!anySeed() && air(home.read(p)))
                (pass.unsown ??= []).push(xyz(p));
            } catch (error) {
              s.check();
              kitDelay("plot:" + p, 180000);
              pass.skipped++;
              record("blocked", "farm-plot", failureCategory("farm", error));
            }
          }
          delete pass.crop;
          pass.pending.shift();
          home.save(state);
        }
        if (pass.pending.length || canSowRemaining()) {
          report("running", `Farm has ${pass.pending.length + (pass.unsown?.length ?? 0)} plots left`);
          return true;
        }
        pass.skipped += pass.unsown?.length ?? 0;
        delete pass.unsown;
        pass.phase = "collect";
        home.save(state);
      }
      if (pass.phase === "collect") {
        if (dusk(b.time.timeOfDay) || s.threat() || b.health < 14 || b.food < 10)
          return false;
        const seen = new Set<number>();
        const missing = () => pass.wheatBefore !== undefined &&
          s.count("wheat") - pass.wheatBefore < pass.harvested;
        while (missing() && Date.now() < until && seen.size < 12) {
          const drop = b.nearestEntity((entity) =>
            entity.isValid && !seen.has(entity.id) && entity.name === "item" &&
            entity.getDroppedItem()?.name === "wheat" &&
            allowed(entity.position.floored()) &&
            registered.some((p) => p.distanceTo(entity.position) < 2));
          if (!drop) break;
          seen.add(drop.id);
          const feet = drop.position.offset(0, 0.15, 0).floored();
          try {
            await farmSkills.go(new pf.goals.GoalBlock(...xyz(feet)), 3500);
            if (drop.isValid && allowed(feet) && dryStand(b, feet, allowed)) {
              await withMoveLease(
                b,
                home.supervisor ?? s.supervisor,
                async (lease) => {
                  const check = () => {
                    farmSkills.check();
                    lease?.check();
                  };
                  check();
                  await alignTo(b, drop.position.x, drop.position.z,
                    check, 0.22, 1000);
                },
                { label: "farm-drop-align" },
              );
            }
            await delay(260);
          } catch (error) {
            farmSkills.check();
            record("blocked", "farm-drop", failureCategory("farm", error));
          }
        }
        pass.phase = "bake";
        home.save(state);
      }
      if (!kitReady("farm-phase:" + pass.phase)) {
        report("waiting", "Farm phase is cooling down after an access failure");
        return false;
      }
      if (pass.phase === "bake") {
        if (Date.now() >= until) {
          report("progress", "Field handled; bread batch ready");
          return true;
        }
        const batches = Math.floor(s.count("wheat") / 3);
        if (batches) {
          const before = s.count("bread");
          try {
            await craftBatch("bread", batches);
          } catch (error) {
            s.check();
            kitDelay("farm-phase:bake", 30000);
            throw error;
          }
          const gained = s.count("bread") - before;
          if (gained <= 0) throw Error("bread batch unconfirmed");
          pass.baked += gained;
          life.pantryChanged();
        }
        pass.phase = "store";
        home.save(state);
      }
      const beforeStorage = s.count("bread");
      if (pantryDue()) {
        try {
          await storeGoods(false, true);
        } catch (error) {
          s.check();
          record("blocked", "pantry", failureCategory("store", error));
        }
        if (s.count("bread") > fieldMeals) state.pantryRetryAt = Date.now() + 120000;
      }
      const surplus = Math.max(0, s.count("bread") - fieldMeals);
      if (!surplus) delete state.pantryRetryAt;
      const stored = Math.max(0, beforeStorage - s.count("bread"));
      const result = `Harvested ${pass.harvested}, replanted ${pass.replanted}, baked ${pass.baked}, skipped ${pass.skipped}, stored ${stored}` +
        (surplus ? `, kept ${surplus} surplus bread for later storage` : "");
      delete state.farmPass;
      home.save(state);
      record("farm", "batch", result);
      const progressed = pass.harvested || pass.replanted || pass.baked || stored;
      report(pass.skipped && mode === "farm" ? "blocked" :
        progressed ? mode === "farm" ? "complete" : "progress" : "running", result);
      return true;
    }

    const compostItem = (name: string) =>
      name === "leaf_litter" || name === "apple" || name.endsWith("_sapling") ||
      ["short_grass", "tall_grass", "fern", "dandelion", "poppy", "cornflower",
        "azure_bluet", "oxeye_daisy", "allium", "blue_orchid", "lily_of_the_valley",
        "red_tulip", "orange_tulip", "white_tulip", "pink_tulip", "sunflower",
        "lilac", "rose_bush", "peony", "melon_slice", "pumpkin"].includes(name);

    async function ensureComposter(): Promise<Vec3 | undefined> {
      const compId = b.registry.blocksByName.composter?.id;
      if (state.composter) {
        const saved = pos(state.composter);
        if (home.read(saved) === "composter" && inside(farmSkills.z.build, saved))
          return saved;
      }
      if (compId != null) {
        const found = b.findBlocks({
          matching: compId,
          point: pos(state.site.marker),
          maxDistance: 16,
          count: 8,
          useExtraInfo: (block) =>
            home.read(block.position) === "composter" &&
            inside(farmSkills.z.build, block.position) &&
            permitted(zones, block.position, "home"),
        });
        if (found.length) {
          state.composter = xyz(found[0]);
          home.save(state);
          return found[0];
        }
      }
      if (!s.count("composter")) {
        for (let attempt = 0; attempt < 8 && !carriedComposterShape(); attempt++) {
          let sp = woodSpecies.find((w) => s.count(w + "_planks") >= 3);
          if (!sp) {
            let logs = woodSpecies.find((w) => s.count(w + "_log") > 0);
            if (!logs) {
              if (dusk(b.time.timeOfDay) || s.threat()) return undefined;
              await supply("timber");
              logs = woodSpecies.find((w) => s.count(w + "_log") > 0);
            }
            if (!logs) return undefined;
            s.wood = logs;
            await s.craft(logs + "_planks");
            sp = logs;
          }
          s.wood = sp;
          await craft(sp + "_slab");
        }
        if (!carriedComposterShape()) return undefined;
        await craft("composter");
      }
      if (!s.count("composter")) throw Error("composter craft unconfirmed");
      if (insideRoom()) await leaveRoom();
      const marker = pos(state.site.marker), farm = new Set((state.farm ?? []).map((v) => v[0] + "," + v[2]));
      const spots: Vec3[] = [];
      for (let dx = -7; dx <= 7; dx++)
        for (let dz = -7; dz <= 7; dz++) {
          const p = marker.offset(dx, 0, dz);
          if (!inside(farmSkills.z.build, p) || !permitted(zones, p, "home")) continue;
          if (home.read(p) !== "air" || home.read(p.offset(0, 1, 0)) !== "air") continue;
          const below = b.blockAt(p.offset(0, -1, 0));
          if (!below || !/^(grass_block|dirt|stone|cobblestone|coarse_dirt|podzol|moss_block)$/.test(below.name)) continue;
          if (insideRoomAt(p)) continue;
          if (state.bed && p.x === state.bed[0] && p.z === state.bed[2]) continue;
          if (p.distanceTo(b.entity.position.floored()) < 2) continue;
          if (farm.has(p.x + "," + p.z)) continue;
          spots.push(p);
        }
      spots.sort((a, c) => a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position));
      for (const spot of spots.slice(0, 16)) {
        try {
          s.check();
          await farmSkills.place(spot, "composter");
          if (home.read(spot) === "composter") {
            state.composter = xyz(spot);
            home.save(state);
            console.log("COMPOSTER_PLACED", xyz(spot));
            return spot;
          }
        } catch (error) {
          if (error instanceof ControlStaleError) throw error;
        }
      }
      return undefined;
    }

    async function gatherLeafLitter(target = 64): Promise<number> {
      if (b.registry.blocksByName.leaf_litter?.id == null) return 0;
      const gatherSkills = Object.create(farmSkills) as typeof farmSkills;
      const zone = zones.bounds?.build ?? zones.bounds?.mine ?? farmSkills.z.build;
      gatherSkills.z = { ...farmSkills.z, build: zone };
      const before = s.count("leaf_litter");
      const failed = new Set<string>();
      const marker = pos(state.site.marker);
      for (let tries = 0; tries < target * 3 && s.count("leaf_litter") - before < target; tries++) {
        s.check();
        if (insideRoom()) await leaveRoom();
        const found = b.findBlocks({
          matching: b.registry.blocksByName.leaf_litter.id,
          point: marker,
          maxDistance: 24,
          count: 96,
          useExtraInfo: (block) =>
            home.read(block.position) === "leaf_litter" &&
            inside(gatherSkills.z.build, block.position) &&
            permitted(zones, block.position, "home") &&
            !failed.has(block.position.toString()),
        }).filter((p) => !failed.has(p.toString()));
        if (!found.length) break;
        found.sort((a, c) => a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position));
        const p = found[0];
        try {
          await home.removePlant(p, gatherSkills);
          await pickup(gatherSkills, "leaf_litter", p);
          if (home.read(p) === "leaf_litter") failed.add(p.toString());
        } catch (error) {
          if (error instanceof ControlStaleError) throw error;
          failed.add(p.toString());
        }
      }
      return s.count("leaf_litter") - before;
    }

    async function makeCompostMeals(wanted: number): Promise<number> {
      const start = s.count("bone_meal");
      let comp = await ensureComposter();
      if (!comp) return 0;
      const rejected = new Set<string>();
      const compCenter = () => comp!.offset(0.5, 0.5, 0.5);
      const nearComp = (reach = 4) =>
        b.entity.position.distanceTo(compCenter()) <= reach;
      const onCompCell = () => {
        const f = b.entity.position.floored();
        return f.x === comp!.x && f.y === comp!.y && f.z === comp!.z;
      };
      const compStands = () => {
        const out: Vec3[] = [];
        for (let dx = -2; dx <= 2; dx++)
          for (let dz = -2; dz <= 2; dz++) {
            if (!dx && !dz) continue;
            const p = comp!.offset(dx, 0, dz);
            if (Math.abs(dx) + Math.abs(dz) > 2) continue;
            if (home.read(p) !== "air" || home.read(p.offset(0, 1, 0)) !== "air") continue;
            const floor = b.blockAt(p.offset(0, -1, 0));
            if (!floor || floor.boundingBox !== "block") continue;
            if (inside(farmSkills.z.travel, p) && permitted(zones, p, "home"))
              out.push(p);
          }
        out.sort((a, c) =>
          a.distanceTo(b.entity.position.floored()) -
          c.distanceTo(b.entity.position.floored()));
        return out;
      };
      const moveNearComp = async () => {
        if (insideRoom()) await leaveRoom();
        const here = b.entity.position.floored();
        const stands = compStands();
        if (!onCompCell() && nearComp(3.2) &&
            (stands.some((stand) => stand.equals(here)) || here.distanceTo(comp!) <= 2.1))
          return true;
        for (const stand of stands.slice(0, 8)) {
          if (b.entity.position.floored().equals(stand)) return true;
          try {
            await farmSkills.go(new pf.goals.GoalBlock(...xyz(stand)), 7000, 2200);
          } catch (error) {
            s.check();
          }
          await delay(120);
          if (b.entity.position.floored().equals(stand) && nearComp(3.2))
            return true;
        }
        return !onCompCell() && nearComp(3.2);
      };
      const collect = async () => {
        if (!(await moveNearComp())) throw Error("no composter stand");
        s.check();
        await emptyHand();
        const before = s.count("bone_meal");
        await runControlAction(b, () => b.activateBlock(b.blockAt(comp!)!, new Vec3(0, 1, 0)), { cleanup: "use" });
        for (let i = 0; i < 25 && s.count("bone_meal") <= before; i++)
          await delay(100);
        if (s.count("bone_meal") <= before) {
          // Step to another open side of the composter if the popped item
          // landed behind a wall or outside pickup range.
          for (const stand of compStands().slice(0, 4)) {
            if (b.entity.position.floored().equals(stand)) continue;
            try {
              await farmSkills.go(new pf.goals.GoalBlock(...xyz(stand)), 5000, 1800);
            } catch (error) { s.check(); }
            await delay(700);
            if (s.count("bone_meal") > before) break;
          }
        }
        return s.count("bone_meal") > before;
      };
      for (let round = 0; round < 8 && s.count("bone_meal") - start < wanted; round++) {
        let cb = b.blockAt(comp);
        if (!cb || cb.name !== "composter") {
          comp = await ensureComposter();
          if (!comp) break;
          cb = b.blockAt(comp);
          if (!cb || cb.name !== "composter") break;
        }
        if (Number(cb.getProperties()?.level ?? 0) >= 8) {
          if (!(await collect())) break;
          continue;
        }
        const available = () =>
          b.inventory.items().find((item) => compostItem(item.name) && !rejected.has(item.name));
        if (!available()) {
          if (!(await gatherLeafLitter(64))) break;
          continue;
        }
        if (!(await moveNearComp())) throw Error("no composter stand");
        s.check();
        let stalls = 0;
        for (let click = 0; click < 480 && s.count("bone_meal") - start < wanted; click++) {
          const item = available();
          if (!item) break;
          const block = b.blockAt(comp);
          if (!block || block.name !== "composter") break;
          if (Number(block.getProperties()?.level ?? 0) >= 8) break;
          if (b.heldItem?.name !== item.name) {
            await runControlAction(b, () => b.equip(item, "hand"), { cleanup: "use" });
            s.check();
          }
          const countBefore = s.count(item.name);
          const levelBefore = Number(b.blockAt(comp)?.getProperties()?.level ?? 0);
          await runControlAction(b, () => b.activateBlock(b.blockAt(comp!)!, new Vec3(0, 1, 0)), { cleanup: "use" });
          await delay(160);
          let consumed = s.count(item.name) < countBefore;
          let leveled = Number(b.blockAt(comp)?.getProperties()?.level ?? 0) !== levelBefore;
          if (!consumed && !leveled) {
            await delay(180);
            consumed = s.count(item.name) < countBefore;
            leveled = Number(b.blockAt(comp)?.getProperties()?.level ?? 0) !== levelBefore;
          }
          if (consumed || leveled) {
            stalls = 0;
            continue;
          }
          if (Number(b.blockAt(comp)?.getProperties()?.level ?? 0) >= 8) break;
          stalls++;
          if (stalls % 4 === 0) await moveNearComp();
          if (stalls >= 16) {
            // Do not reject a known compostable just because nearby dropped
            // items can mask its inventory count. Only stop if repeated
            // interactions make no block-level or inventory progress.
            rejected.add(item.name);
            console.log("COMPOST_REJECT", item.name);
            stalls = 0;
          }
        }
      }
      return s.count("bone_meal") - start;
    }

    async function farmWork(): Promise<boolean> {
      // Farming and baking need the ground-level plots/workbench. A slice
      // that starts on a roof scaffold should leave farm work to the next
      // slice after returning home instead of walking into a path timeout.
      if (b.entity.position.distanceTo(base) > 18 || b.entity.position.y > base.y + 4)
        return false;
      if (await harvestPass()) return true;
      if (state.farmPass) return false;
      if(inConstruction(houseProject) && state.farm?.some(at=>!state.farmExclusion ||
          !nearHouse(pos(at),state.farmExclusion)) && !dusk(b.time.timeOfDay) &&
          b.health>=16 && b.food>=8 && !s.threat()){
        const result=await safeTask(()=>gatherHomeWheat(9));
        if(result && (result.harvested||result.replanted||result.cleared)){
          record("farm","house-wheat",result.gained);
          if(s.count("wheat")>=3)await safeTask(()=>craftBatch("bread",Math.min(6,Math.floor(s.count("wheat")/3))));
          return true;
        }
        // A growing field may still have room for more rows.
      }
      const bounds = inConstruction(houseProject)?currentHouse().layout.bounds:undefined;
      const plots = home.field(state, farmSkills, mealCount() < 8 ? 64 : 48)
        .filter((p) => kitReady("plot:" + p) && houseReady("wheat:" + p) &&
          (!bounds||!nearHouse(p,bounds)));
      if (!plots.length) return false;
      const cropAt = (p: Vec3) => cropFor(home.read(p) ?? "");
      const mature = (p: Vec3) => {
        const crop = cropAt(p);
        return !!crop && Number(b.blockAt(p)?.getProperties().age) >= crop.age;
      };
      const hasSeed = () => CROP_LIST.some((crop) => s.count(crop.seed) > 0);
      const ripe = plots.filter(mature);
      const growing = plots.filter((p) => !!cropAt(p));
      const vacant = plots.filter((p) => !CROP_BLOCKS.has(home.read(p) ?? ""));
      if (!ripe.length && (state.pendingWater || growing.length >= 8) && kitReady("irrigation")) {
        try {
          if (await irrigate(plots)) return true;
        } catch (error) {
          s.check();
          kitDelay("irrigation", 120000);
          console.log("IRRIGATION_SKIP", String(error).slice(0, 120));
        }
      }
      let task: Vec3 | undefined = ripe[0];
      if (!task && vacant.length) {
        if (!hasSeed()) {
          const storedSeed = CROP_LIST.find((crop) => (bank[crop.seed] ?? 0) > 0);
          if (storedSeed)
            return await withdraw(storedSeed.seed, Math.min(64, vacant.length), undefined, true);
        }
        if (hasSeed()) {
          if (!b.inventory.items().some((i) => i.name.endsWith("_hoe") && durable(i))) {
            if (!(await ensureSticks(2))) return false;
            if (s.count("cobblestone") >= 2) await craft("stone_hoe");
            else {
              if (!(await ensurePlanks(2))) {
                if (dusk(b.time.timeOfDay) || s.threat()) return false;
                await supply("timber");
              }
              if (!(await ensurePlanks(2))) return false;
              await craft("wooden_hoe");
            }
            return true;
          }
          // Prefer existing tilled soil and the hydrated plots listed first.
          task = vacant.find((p) => home.read(p.offset(0, -1, 0)) === "farmland") ?? vacant[0];
        }
      }
      if (task) {
        if (insideRoom()) await leaveRoom();
        try {
          const tended = await tendCrop(farmSkills, [task], {
            crop: "mixed",
            edible: s.count("bread"),
            reserve: 0,
            clearPlant: (p) => home.removePlant(p, farmSkills),
            log: (k, v) => record("farm", k, v),
            bake: false,
          });
          const changed = tended.changed || tended.harvested > 0 ||
            tended.replanted > 0 || tended.baked > 0;
          if (changed) {
            const planned = home.field(state, farmSkills, 64).map(xyz);
            state.farm = [...(state.farm??[]).filter(at=>state.farmExclusion &&
              nearHouse(pos(at),state.farmExclusion)),...planned];
            home.save(state);
            if (s.count("wheat") >= 3 || mealCount() ||
                s.count("carrot") + s.count("potato") + s.count("beetroot") > 0)
              life.pantryChanged();
          }
          return changed;
        } catch (error) {
          s.check();
          kitDelay("plot:" + task, 180000);
          console.log("FARM_PLOT_SKIP", String(error).slice(0, 120));
          return false;
        }
      }
      // Grow the first few crops quickly to multiply the initial seed stock.
      if (growing.length && growing.length < 48 && !hasSeed()) {
        if (!s.count("bone_meal") && !s.count("bone") && (bank.bone ?? 0) > 0)
          return await withdraw("bone", 4, undefined, true);
        if (!s.count("bone_meal") && s.count("bone")) {
          await s.craft("bone_meal");
          return true;
        }
        const meal = b.inventory.items().find((i) => i.name === "bone_meal");
        if (meal) {
          if (insideRoom()) await leaveRoom();
          const immature = growing.filter((p) => !mature(p));
          if (!immature.length) return false;
          const p = immature.sort((a, c) => Number(b.blockAt(c)?.getProperties().age) - Number(b.blockAt(a)?.getProperties().age))[0];
          // Wheat has no collision shape. Approach the solid soil below it.
          await s.approach(p.offset(0, -1, 0), 3.8);
          const block = b.blockAt(p);
          if (block?.name !== "wheat" || !b.canSeeBlock(block)) return false;
          const beforeMeal = s.count("bone_meal");
          await runControlAction(b, () => b.equip(meal, "hand"), { cleanup: "use" });
          s.check();
          await runControlAction(b, () => b.activateBlock(block, new Vec3(0, 1, 0)), { cleanup: "use" });
          await delay(350);
          if (s.count("bone_meal") < beforeMeal) {
            record("farm", "fertilize");
            return true;
          }
          return false;
        }
      }
      // Only forage seeds to start or minimally expand the field. Searching
      // endlessly for a full eight seeds while several crops already grow
      // (and a bread reserve exists) starved mining and other work.
      if (
        vacant.length &&
        growing.length < 4 &&
        s.count("wheat_seeds") < 4 &&
        mealCount() < 6 &&
        !dusk(b.time.timeOfDay)
      ) {
        const seedZone = zones.bounds?.build ?? zones.estate?.[0] ?? farmSkills.z.build;
        const seedSkills = Object.create(farmSkills) as typeof farmSkills;
        seedSkills.z = { ...farmSkills.z, build: seedZone };
        const grass = b.findBlocks({
          matching: ["short_grass", "tall_grass"].map((n) => b.registry.blocksByName[n]?.id).filter((id) => id != null),
          point: pos(state.site.marker), maxDistance: 24, count: 64,
          useExtraInfo: (block) => inside(seedZone, block.position) &&
            Math.abs(block.position.y - base.y) <= 4 &&
            permitted(zones, block.position, "home") &&
            home.read(block.position.offset(0, -1, 0)) === "grass_block",
        }).find((p) => kitReady("seed:" + p));
        if (grass) {
          kitDelay("seed:" + grass, 120000);
          if (insideRoom()) await leaveRoom();
          await home.removePlant(grass, seedSkills);
          await pickup(seedSkills, "wheat_seeds", grass);
          record("farm", "gather-seeds", s.count("wheat_seeds"));
          return true;
        }
      }
      const immature = growing.filter((p) => !mature(p));
      if (immature.length && !hasSeed() && !dusk(b.time.timeOfDay) &&
          !s.threat() && kitReady("compost")) {
        try {
          const made = await makeCompostMeals(Math.min(8, immature.length * 2 + 2));
          if (made > 0) {
            record("farm", "compost-meal", made);
            return true;
          }
          kitDelay("compost", 60000);
          console.log("COMPOST_EMPTY");
          return false;
        } catch (error) {
          if (error instanceof ControlStaleError) throw error;
          s.check();
          kitDelay("compost", 120000);
          console.log("COMPOST_SKIP", String(error).slice(0, 140));
          return false;
        }
      }
      return false;
    }

    function buildWoodChoice(): string {
      if (state.rebuildWood && woodSpecies.includes(state.rebuildWood))
        return state.rebuildWood;
      const scored = woodSpecies
        .map((sp) => ({
          sp,
          logs: b.findBlocks({
            matching: b.registry.blocksByName[sp + "_log"].id,
            point: pos(state.site.marker),
            maxDistance: 48,
            count: 128,
            useExtraInfo: (block) => permitted(zones, block.position, "forest"),
          }).length,
          stock:
            s.count(sp + "_log") +
            s.count(sp + "_planks") +
            (bank[sp + "_log"] ?? 0) +
            (bank[sp + "_planks"] ?? 0),
        }))
        .filter((row) => row.logs > 0 || row.stock > 0)
        .sort((a, c) => c.logs - a.logs || c.stock - a.stock);
      const best = scored[0]?.sp ?? wood;
      state.rebuildWood = best;
      home.save(state);
      console.log("REBUILD_WOOD", best);
      return best;
    }

    const readHouse = (): HouseProject | undefined => {
      try {
        return loadHouseProject(houseProjectFile);
      } catch {
        return undefined;
      }
    };
    let houseSurveyRetry = 0;
    const houseBlocked = journey.delays;
    const houseReady = (key: string) => (houseBlocked.get(key) ?? 0) <= Date.now();
    const houseDelay = (key: string, ms = 120000) =>
      houseBlocked.set(key, Date.now() + ms);
    const markDepleted = (key: string, ms: number) => {
      houseDelay(key, ms);
      noteDepleted(key, ms);
    };
    const houseStock = combinedHouseStock;
    async function prepareSections() {
      const project = readHouse();
      if (!project?.survey || !project.blueprint || !project.replaceOldCabin) return;
      const layout = compileHouse(project, loadBlueprint(project.blueprint));
      return supplyStep(layout, project.execution?.supplies as Supplies | undefined, {
        stock: () => ({
          stored: bank, carried: inventory(b),
          complete: life.inventoryKnown && !b.currentWindow && !b.inventory.selectedItem,
        }),
        save: (snapshot) => {
          reserved = snapshot.reserved;
          project.execution = { ...project.execution, supplies: snapshot };
          saveHouseProject(project, houseProjectFile);
        },
        perform: async (action) => {
          s.check();
          if (action.kind === "withdraw") {
            if (!(await withdraw(action.item, action.count, undefined, true)))
              throw Error("house supply missing " + action.item);
          } else if (action.kind === "craft") {
            await enter();
            s.check();
            if (action.item !== "polished_diorite" || s.count("diorite") < 4)
              throw Error("house recipe changed");
            await safeTask(() => s.craft(action.item));
          } else {
            await storeGoods();
          }
        },
      });
    }
    const patchKey = (p: Vec3) =>
      [Math.floor(p.x / 32), Math.floor(p.z / 32)].join(",");
    const rawCount = () =>
      Object.keys(cookedFrom).reduce((n, k) => n + s.count(k), 0);
    const cargo = (goal: Resource) =>
      goal === "food"
        ? rawCount() + mealCount()
        : cargoItems(goal).reduce((n, item) => n + s.count(item), 0);
    const cargoSnapshot = () => ({
      carried: inventory(b), stored: { ...bank },
      complete: life.inventoryKnown && !b.currentWindow && !b.inventory.selectedItem,
    });
    const constructionKit = () => safeMaterialTrip({
      // mealCount() also counts a couple of emergency rotten-flesh portions,
      // matching the expedition readiness rule; packedMeals() alone left the
      // bot idle at home whenever bread dipped to 2-3 between bakes.
      health:b.health,food:b.food,meals:mealCount(),
      missingArmor:constructionOnly?0:missingArmorIron(),
      torches:s.count("torch"),slots:b.inventory.emptySlotCount(),weapon:!!bestWeapon(),
    });
    function materialGoal(stock:Record<string,number>) {
      if(!inConstruction(houseProject))
        return houseProject
          ? purpose(stock,houseProject.procurementTargets??{},journey.round,selectedHouseWood)
          : undefined;
      if(!life.inventoryKnown || horizontal(base,b.entity.position)>20)return;
      const raw={...houseDemand().raw};
      for(const name of Object.keys(raw))
        if(!houseReady("dry-trip:"+(name==="clay_ball"?"clay":name)))delete raw[name];
      if(!houseReady("dry-trip:white_wool") ||
        (!constructionOnly && !stock.shears && (stock.iron_ingot??0)<missingArmorIron()+2))delete raw.string;
      return houseTripGoal(raw,selectedHouseWood,journey.round);
    }
    async function roofTripStep(){
      const trip=journey.roof!;
      const item=roofDrop(trip.stone)!;
      const back=async(reason:string)=>{
        const gained=s.count(item)-trip.start;
        if(!insideRoom())await home.returnHome(state);
        journey.roof=undefined;
        houseDelay("roof-mine",reason==="try-other-source"?30*60000:90000);
        record("house-supply",item,reason+" picked="+gained);
        if(gained>0) {
          houseBlocked.delete("house-production");
          houseBlocked.delete("house-build");
          await storeGoods(false);
        }
      };
      // Partial armor (helmet + chestplate) is enough for this shallow
      // deepslate sweep; waiting for full iron armor stalled roof-mine forever.
      if(b.health<16 || b.food<12 || !packedMeals() || s.count("torch")<4 ||
         b.inventory.emptySlotCount()<3 || !diamondPick() || order || !inConstruction(houseProject)){
        await back("restock");
        return;
      }
      if(b.food<17)await s.eat();
      const before=cuts, from=b.entity.position.clone();
      if (insideRoom()) await leaveRoom();
      const old=preferBranches;
      preferBranches=true;
      try{
        const exhausted=await mine("diamond");
        const result=observeRoofTrip(trip,{count:s.count(item),cuts:cuts-before,lower:b.entity.position.y<=floor+9,
          exhausted,moved:from.distanceTo(b.entity.position)>0.8});
        if(result!=="continue")await back(result);
      }catch(error){
        s.check();
        trip.stalled++;
        record("blocked","roof-mine",String(error));
        if(trip.stalled>=3)await back("try-other-source");
      }finally{preferBranches=old;}
    }

    async function startTrip(goal: Resource) {
      if (goal !== "food") {
        if (!life.inventoryKnown || b.health < 14 || b.food < 14) {
          journey.next = Date.now() + 60000;
          return false;
        }
        if (b.entity.position.distanceTo(base) > 12 || b.entity.position.y < base.y) {
          await home.returnHome(state);
          return true;
        }
        if (await ensureKit(false, false, true)) return true;
        const deficit = Math.min(12 - s.count("torch"), bank.torch ?? 0);
        if (deficit > 0 && await withdraw("torch", deficit, undefined, true)) return true;
        if(inConstruction(houseProject) && !constructionKit()){
          journey.next=Date.now()+60000;
          record("defer","scout-"+goal,"armour, weapon or provisions");
          return false;
        }
        if(goal==="white_wool" && !s.count("shears")){
          if(bank.shears && await withdraw("shears",1,undefined,true))return true;
          if(!await pullHouseItem("iron_ingot",2)){journey.next=Date.now()+60000;return false;}
          await craft("shears");
          return true;
        }
        const items = b.inventory.items();
        const reason = materialReadiness(goal, {
          known: life.inventoryKnown, food: b.food, health: b.health,
          meals: mealCount(),
          slots: b.inventory.emptySlotCount(), torches: s.count("torch"),
          pick: items.some((i) => expeditionPick(i, false)),
          axe: items.some((i) => i.name.endsWith("_axe") && durable(i)),
        });
        if (reason === "axe") {
          const axe = ["diamond_axe", "iron_axe", "stone_axe"].find((n) => bank[n]);
          if (axe && await withdraw(axe, 1, undefined, true)) return true;
          if (s.count("cobblestone") >= 3 && await ensureSticks(2)) {
            await craft("stone_axe");
            return true;
          }
        }
        if (reason) {
          journey.next = Date.now() + 60000;
          record("defer", "scout-" + goal, reason);
          return false;
        }
      }
      if (s.threat() || dusk(b.time.timeOfDay) || b.time.timeOfDay >= 9800) return false;
      const name = goal === "food" ? "melon" : goal;
      const known = (goal === "timber" ? [] : memory.findBlocks(name, base, radius))
        .map((v) => new Vec3(v.x, v.y, v.z))
        .filter((p) => wildNatural(p) && houseReady("patch:" + patchKey(p)) &&
          (!b.blockAt(p) || home.read(p) === name));
      // Nearby natural trees/ore seen in the current area beat a blind long
      // walk: survey the loaded 64-block ring around home for this material.
      if (goal.endsWith("_log")) {
        const id = b.registry.blocksByName[goal]?.id;
        if (id != null) {
          for (const p of b.findBlocks({
            point: base,
            matching: id,
            maxDistance: 64,
            count: 96,
          })) {
            const v = new Vec3(p.x, p.y, p.z);
            if (
              wildNatural(v) &&
              home.read(v.offset(0, -1, 0)) &&
              !known.some((k) => horizontal(k, v) < 4)
            ) {
              known.push(v);
              memory.noteBlock(...xyz(v), goal);
            }
          }
        }
      }
      if (goal === "clay") {
        const id = b.registry.blocksByName.clay?.id;
        if (id != null) {
          for (const p of b.findBlocks({
            point: base,
            matching: id,
            maxDistance: 64,
            count: 96,
          })) {
            const v = new Vec3(p.x, p.y, p.z);
            if (
              wildNatural(v) &&
              naturalShore(v) &&
              !known.some((k) => horizontal(k, v) < 4)
            ) {
              known.push(v);
              memory.noteBlock(...xyz(v), "clay");
            }
          }
        }
      }
      const round = journey.round++;
      const dest = destination(
        base,
        round,
        goal === "food" ? 360 + (journey.round % 4) * 180 : 980,
        known,
        goal === "clay" || goal.endsWith("_log") ? 16 : 32,
      );
      memory.setKV("scout-round", String(journey.round));
      journey.trip = { goal, dest, start: cargo(goal), failures: 0,
        returning: false, best: Infinity, stalled: 0, prepared: false };
      return true;
    }
    async function scoutStep() {
      const t = journey.trip!;
      const here = b.entity.position.clone();
      const distance = horizontal(here, base);
      const gained = cargo(t.goal) - t.start;
      const hunting = t.goal === "food";
      const full = gained >= (hunting ? 6 : t.goal === "white_wool" ? 6 : t.goal === "clay" ? 100 : 32);
      if (
        t.returning ||
        (t.goal==="white_wool" && (!s.count("shears") || distance>=320)) ||
        full ||
        dusk(b.time.timeOfDay) ||
        (!hunting && inConstruction(houseProject) &&
          (b.health<16 || b.food<13 || !packedMeals() || (!constructionOnly && missingArmorIron()>0))) ||
        (!hunting && (b.health < 8 || b.food < 10)) ||
        (!hunting && b.food < 14 && !mealCount()) ||
        b.inventory.emptySlotCount() < 3 ||
        t.failures >= 3 ||
        t.stalled >= 6 ||
        distance >= 985 ||
        (hunting && gained > 0 && b.food < 14) ||
        order ||
        !stockChecked()
      ) {
        t.returning = true;
        if (!insideRoom()) await home.returnHome(state);
        s.check();
        journey.trip = undefined;
        if (hunting) journey.nextFood = Date.now() + (gained > 0 ? 30000 : 180000);
        else {
          journey.next = Date.now() + 120000;
          if(gained<=0)markDepleted("dry-trip:"+t.goal,20*60000);
        }
        record("scout-return", t.goal, gained);
        if (t.goal !== "food" && gained > 0) {
          const before = cargoSnapshot();
          await storeGoods(true);
          const delivered = deliveredCargo(t.goal, gained, before, cargoSnapshot());
          if (delivered) {
            record("house-delivery", t.goal, delivered);
            journey.delays.delete("section-supplies");
            journey.delays.delete("house-production");
            journey.delays.delete("house-build");
            if (replacesCabin) markHouseTask(t.goal);
          } else record("defer", "house-delivery", t.goal);
        } else if (b.inventory.emptySlotCount() < 7 || !life.inventoryKnown) {
          await storeGoods(true);
        }
        return;
      }
      if (!t.prepared) {
        if (distance > 12) await home.returnHome(state);
        if (b.inventory.emptySlotCount() < 7) await storeGoods(true);
        t.start = cargo(t.goal);
        t.prepared = true;
        record("scout-start", t.goal, Math.round(horizontal(base, t.dest)));
        return;
      }
      if (b.food < 17 && mealCount()) await s.eat();
      const found = observe(b, (p, name) => memory.noteBlock(...xyz(p), name));
      const trees =
        t.goal === "timber"
          ? ["oak_log", "birch_log", "acacia_log", "jungle_log"]
          : ["spruce_log", "dark_oak_log"].includes(t.goal)
            ? ["spruce_log", "dark_oak_log"]
            : t.goal.endsWith("_log")
              ? [t.goal]
              : [];
      const log = trees.find((k) => found.has(k));
      const tryHarvest = async () => {
        if (hunting) {
          const berries = found.get("sweet_berry_bush");
          if (berries && distance > 32 && naturalShore(berries) &&
              Number(b.blockAt(berries)?.getProperties().age) >= 2 && houseReady("berries:" + berries)) {
            houseDelay("berries:" + berries, 120000);
            try {
              await s.approach(berries, 3.5);
              const bush = b.blockAt(berries);
              if (bush?.name === "sweet_berry_bush" && Number(bush.getProperties().age) >= 2) {
                await emptyHand();
                s.check();
                await runControlAction(b, () => b.activateBlock(bush), { cleanup: "use" });
                await pickup(s, "sweet_berries", berries);
                return;
              }
            } catch { s.check(); }
          }
          if (
            found.has("melon") &&
            distance > 32 &&
            houseReady("melon:" + patchKey(here))
          ) {
            houseDelay("melon:" + patchKey(here), 180000);
            try {
              await collectBlockDrop(
                "melon",
                "melon_slice",
                12,
                (p) =>
                  horizontal(p, base) > 32 &&
                  home.read(p.offset(0, -1, 0)) === "grass_block" &&
                  naturalShore(p),
                26,
                here,
              );
              return;
            } catch {
              s.check();
            }
          }
          if (s.count("wheat_seeds") + (bank.wheat_seeds ?? 0) < 4 &&
              !(state.farm ?? []).some((p) => home.read(pos(p)) === "wheat") &&
              distance > 32 && houseReady("seed-patch:" + patchKey(here))) {
            houseDelay("seed-patch:" + patchKey(here), 180000);
            try {
              const before = s.count("wheat_seeds");
              await collectBlockDrop("short_grass", "wheat_seeds", before + 2,
                (p) => wildNatural(p) && naturalShore(p) && home.read(p.offset(0, -1, 0)) === "grass_block", 24, here);
              if (s.count("wheat_seeds") > before) {
                record("farm", "scout-seeds", s.count("wheat_seeds"));
                t.returning = true;
                return;
              }
            } catch { s.check(); }
          }
          if (
            !Object.values(b.entities).some(
              (e) =>
                e.isValid &&
                /^(cow|sheep|pig|chicken|rabbit|mooshroom)$/.test(
                  e.name ?? "",
                ) &&
                e.position.distanceTo(here) < 32 &&
                !protectedAt(e.position),
            )
          )
            return;
          await huntAnimals(2, true, 1);
        } else if(t.goal==="white_wool"){
          const wild=(e:typeof b.entity)=>e.isValid && e.name==="sheep" &&
            e.metadata[2]==null && horizontal(base,e.position)>32 && naturalShore(e.position.floored());
          const animal=Object.values(b.entities).filter(e=>e.position.distanceTo(here)<24 &&
            houseReady("shear:"+e.id) && wild(e)).sort((a,c)=>a.position.distanceTo(here)-c.position.distanceTo(here))[0];
          const shears=b.inventory.items().find(i=>i.name==="shears");
          if(!animal || !shears)return;
          houseDelay("shear:"+animal.id,180000);
          const check=()=>checkBuilder(s,()=>dusk(b.time.timeOfDay)||(!constructionOnly && !!missingArmorIron()),13);
          await walkWithSupervisor(new pf.goals.GoalNear(...xyz(animal.position.floored()),2),check,
            {acceptPath:dryPath,searchMs:500,timeoutMs:10000}, "shear");
          await runControlAction(b, () => b.equip(shears,"hand"), { cleanup: "use" });
          await b.lookAt(animal.position.offset(0,0.8,0),true);
          check();
          const eye=b.entity.position.offset(0,1.62,0);
          const ray=animal.position.offset(0,0.8,0).minus(eye);
          if(!wild(animal)||ray.norm()>3 || b.heldItem?.name!=="shears" ||
              b.world.raycast(eye,ray.normalize(),ray.norm()))return;
          await runControlAction(b, () => b.activateEntity(animal), { cleanup: "use" });
          check();
          await pickup(s,"white_wool",animal.position);
        } else if (t.goal === "clay" && found.has("clay")) {
          await collectBlockDrop(
            "clay",
            "clay_ball",
            t.start + 100,
            (p) =>
              wildNatural(p) && horizontal(p, base) > 32 && naturalShore(p),
            26,
            here,
          );
        } else if (t.goal !== "clay" && log)
          await harvestTree(log.slice(0, -4), true);
      };
      if (distance > 32 || hunting) {
        try {
          await tryHarvest();
        } catch (error) {
          s.check();
          console.log("SCOUT_SKIP", t.goal, String(error).slice(0, 100));
        }
        if (cargo(t.goal) > t.start + gained) {
          record("scout-gain", t.goal, cargo(t.goal) - t.start);
          t.stalled = t.failures = 0;
          return;
        }
      }
      if (dusk(b.time.timeOfDay)) return;
      const from = b.entity.position.clone();
      if (horizontal(from, t.dest) < 8) {
        // An old sighting can be depleted. Suppress the whole patch.
        markDepleted("patch:" + patchKey(t.dest), 1800000);
        t.dest = destination(base, journey.round - 1, 980, []);
        t.best = Infinity;
        if (horizontal(from, t.dest) < 8) {
          t.returning = true;
          return;
        }
      }
      for (const p of waypoints(from, t.dest, base)) {
        try {
          await walkWithSupervisor(
            new pf.goals.GoalNearXZ(p.x, p.z, 2),
            () => {
              s.check();
              if (dusk(b.time.timeOfDay) || (!hunting && b.health < 8))
                throw Error("turn back");
            },
            {
              timeoutMs: 15000,
              searchMs: 1500,
              sprint: true,
              acceptPath: dryPath,
            },
            "scout",
          );
        } catch {
          s.check();
          if (dusk(b.time.timeOfDay) || (!hunting && b.health < 8)) {
            t.returning = true;
            return;
          }
          if (horizontal(from, b.entity.position) < 4) continue;
        }
        const remaining = horizontal(b.entity.position, t.dest);
        t.failures = 0;
        if (remaining < t.best - 2) {
          t.best = remaining;
          t.stalled = 0;
        } else t.stalled++;
        record(
          "scout-step",
          t.goal,
          Math.round(horizontal(base, b.entity.position)),
        );
        return;
      }
      t.failures++;
      t.dest = destination(base, journey.round + t.failures, 980, []);
      t.best = Infinity;
    }
    async function ensureHouseSticks(need: number) {
      const missing = () => Math.max(0, need - s.count("stick"));
      if (!missing()) return true;
      if (
        b.entity.position.distanceTo(base) > 10 ||
        b.entity.position.y < base.y - 5
      ) {
        try {
          await home.returnHome(state);
        } catch (error) {
          console.log("HOUSE_RETURN_SKIP", String(error).slice(0, 120));
        }
      }
      const planksFor = (sticks: number) => 2 * Math.ceil(sticks / 4);
      const needPlanks = planksFor(missing());
      if (anyPlanks() < needPlanks) {
        let left = needPlanks - anyPlanks();
        for (const w of woodSpecies) {
          if (left <= 0) break;
          const have = bank[w + "_planks"] ?? 0;
          if (have <= 0) continue;
          const take = Math.min(have, left);
          try {
            if (await withdraw(w + "_planks", take, undefined, true)) {
              s.wood = w;
              left -= take;
            }
          } catch (error) {
            console.log("HOUSE_PLANKS_SKIP", w, String(error).slice(0, 120));
          }
        }
        for (const w of woodSpecies) {
          if (left <= 0) break;
          const have = spendable()[w + "_log"] ?? 0;
          if (have <= 0) continue;
          const take = Math.min(have, Math.max(1, Math.ceil(left / 4)));
          try {
            if (await withdraw(w + "_log", take, undefined, true)) {
              s.wood = w;
              await s.craft(w + "_planks");
              left -= take * 4;
            }
          } catch (error) {
            console.log("HOUSE_LOGS_SKIP", w, String(error).slice(0, 120));
          }
        }
      }
      const ok = await ensureSticks(need);
      if (!ok)
        console.log(
          "HOUSE_STICKS_MISSING",
          need,
          s.count("stick"),
          anyPlanks(),
          { bankOak: bank.oak_planks ?? 0, bankJungle: bank.jungle_planks ?? 0 },
        );
      return ok;
    }
    async function houseWork(): Promise<string | undefined> {
      const project = readHouse();
      const survey = project?.survey as Record<string, unknown> | undefined;
      if (!project || !survey) return undefined;
      const targets = (project.procurementTargets ?? {}) as Record<
        string,
        number
      >;
      const total = houseStock();
      const has = (name: string) => total[name] ?? 0;
      const logTotal = woodSpecies.reduce(
        (sum, w) => sum + has(w + "_log"),
        0,
      );

      // 1. Sand for stained glass and concrete alternatives.
      const deficits=rebuilding?houseDemand().raw:undefined;
      const sandTarget = deficits?has("sand")+(deficits.sand??0):targets.sand ?? 24;
      if (has("sand") < sandTarget && zones.quarry.length && houseReady("sand")) {
        try {
          const missing = sandTarget - has("sand");
          if ((bank.sand ?? 0) > 0) {
            const take = Math.min(bank.sand!, missing);
            if (take > 0 && (await withdraw("sand", take, undefined, true)))
              return "sand-withdraw";
          }
          const beforeSand = s.count("sand");
          await collectBlockDrop(
            "sand",
            "sand",
            beforeSand + Math.min(8, missing),
            (p) => permitted(zones, p, "quarry") && !inside(s.z.build, p),
          );
          if (s.count("sand") > beforeSand) return "sand";
          houseDelay("sand", 180000);
        } catch (error) {
          houseDelay("sand", 180000);
          console.log("HOUSE_TASK_SKIP", "sand", String(error).slice(0, 140));
        }
      }

      // 2. Clay for mud bricks and decorated pots. Clay blocks drop four
      // clay balls, so count both carried blocks and balls in the stocktake.
      const clayTarget = deficits?Math.ceil((deficits.clay_ball??0)/4):targets.clay_blocks ?? 25;
      const clayBlocks = has("clay") + Math.floor(has("clay_ball") / 4);
      if (clayBlocks < clayTarget && houseReady("clay")) {
        try {
          const needBlocks = Math.min(8, clayTarget - clayBlocks);
          const carriedTarget = s.count("clay_ball") + needBlocks * 4;
          await collectBlockDrop(
            "clay",
            "clay_ball",
            carriedTarget,
            (p) =>
              permitted(zones, p, "quarry") ||
              (wildNatural(p) && naturalShore(p) &&
                p.y >= base.y - 8 &&
                p.y <= base.y + 12),
            64,
            b.entity.position,
          );
          if ((houseStock().clay_ball??0) > has("clay_ball"))
            return "clay";
          houseDelay("clay", 180000);
        } catch (error) {
          houseDelay("clay", 180000);
          console.log("HOUSE_TASK_SKIP", "clay", String(error).slice(0, 140));
        }
      }

      // 3. Torches from coal/charcoal and sticks. Keep the requested reserve;
      // if fuel is absent, try the chest receipts before mining again later.
      const torchTarget = targets.torches ?? 64;
      if (has("torch") < torchTarget && houseReady("torches")) {
        try {
          let fuel =
            s.count("coal") + s.count("charcoal") ||
            (bank.coal ?? 0) + (bank.charcoal ?? 0);
          if (!fuel) {
            for (const name of ["coal", "charcoal"]) {
              if ((bank[name] ?? 0) > 0) {
                try {
                  if (
                    await withdraw(
                      name,
                      Math.min(bank[name] ?? 1, 8),
                      undefined,
                      true,
                    )
                  ) {
                    fuel = s.count("coal") + s.count("charcoal");
                    break;
                  }
                } catch {}
              }
            }
          }
          if (fuel) {
            const wanted = Math.min(torchTarget - has("torch"), fuel * 4);
            const sticks = Math.ceil(wanted / 4) + 1;
            if (await ensureHouseSticks(sticks)) {
              const before = s.count("torch");
              await supply("torches");
              if (s.count("torch") > before) return "torches";
            }
          }
          houseDelay("torches", 120000);
        } catch (error) {
          houseDelay("torches", 120000);
          console.log("HOUSE_TASK_SKIP", "torches", String(error).slice(0, 140));
        }
      }

      // 4. Ladders from surplus sticks.
      const ladderTarget = targets.ladders ?? 32;
      if (has("ladder") < ladderTarget && houseReady("ladder")) {
        try {
          if (await ensureHouseSticks(7)) {
            const before = s.count("ladder");
            await craft("ladder");
            if (s.count("ladder") > before) return "ladder";
          }
          houseDelay("ladder", 120000);
        } catch (error) {
          houseDelay("ladder", 180000);
          console.log("HOUSE_TASK_SKIP", "ladder", String(error).slice(0, 140));
        }
      }

      // 5. Wheat for packed mud and bread; work existing reviewed beds.
      const wheatTarget = deficits?0:targets.wheat_for_mud ?? 20;
      if (has("wheat") < wheatTarget && mealCount() >= 8 && houseReady("wheat")) {
        try {
          const plots = home
            .field(state, farmSkills)
            .filter((p) =>
              [p, p.offset(0, -1, 0)].every((v) =>
                permitted(zones, v, "home"),
              ),
            );
          if (plots.length) {
            if (insideRoom()) await leaveRoom();
            const changed = await tendWheat(
              farmSkills,
              plots,
              s.count("bread"),
              (p) => home.removePlant(p, farmSkills),
              (k, v) => console.log("FIELD", k, v),
            );
            if (changed) return "wheat";
          }
          houseDelay("wheat", 60000);
        } catch (error) {
          houseDelay("wheat", 90000);
          console.log("HOUSE_TASK_SKIP", "wheat", String(error).slice(0, 140));
        }
      }

      // 6. Other wood logs from reviewed forest zones, then dirt from the
      // quarry for temporary scaffolding and mud. A failed tree or an empty
      // quarry backs off instead of stalling the whole house plan.
      const missingWood = deficits && woodSpecies.find((species) =>
        (deficits[species + "_log"] ?? 0) > 0);
      if ((deficits ? !!missingWood : logTotal < (targets.other_wood_logs ?? 100)) &&
          houseReady("timber")) {
        try {
          const woodTotal = () =>
            woodSpecies.reduce((sum, w) => sum + s.count(w + "_log"), 0) +
            anyPlanks();
          const beforeWood = woodTotal();
          if (missingWood) await harvestTree(missingWood);
          else await supply("wild-timber");
          if (woodTotal() > beforeWood) return "timber";
          houseDelay("timber", 120000);
        } catch (error) {
          houseDelay("timber", 120000);
          console.log("HOUSE_TASK_SKIP", "timber", String(error).slice(0, 140));
        }
      }
      const dirtTarget = deficits?(state.siteFill || state.farm?.length || !state.cabinCleared ? 16 : 0):targets.temporary_dirt ?? 192;
      if (has("dirt") < dirtTarget && houseReady("dirt") && zones.quarry.length) {
        try {
          const beforeDirt = s.count("dirt");
          await collectBlockDrop(
            "dirt",
            "dirt",
            Math.min(dirtTarget - (has("dirt") - s.count("dirt")), s.count("dirt") + 12),
            (p) =>
              permitted(zones, p, "quarry") &&
              !inside(s.z.build, p) &&
              directions.every(
                (d) =>
                  !["water", "lava"].includes(home.read(p.plus(d)) ?? ""),
              ) &&
              air(home.read(p.offset(0, 1, 0))),
          );
          if (s.count("dirt") > beforeDirt) return "dirt";
          houseDelay("dirt", 600000);
        } catch (error) {
          houseDelay("dirt", 600000);
          console.log("HOUSE_TASK_SKIP", "dirt", String(error).slice(0, 140));
        }
      }
      return undefined;
    }
    const markHouseTask = (task: string) => {
      const fresh = readHouse();
      if (fresh) {
        fresh.status = "in_progress";
        if (fresh.phase === "survey-and-stocktake")
          fresh.phase = "acquisition-and-preparation";
        if (fresh.stages) {
          const stage = fresh.stages.find(
            (s) => s.id === "acquisition-and-preparation",
          );
          if (stage && stage.status === "pending") stage.status = "in_progress";
        }
        fresh.execution = {
          ...(fresh.execution ?? {}),
          next: fresh.phase,
          lastHouseTask: task,
          lastHouseTaskAt: new Date().toISOString(),
        };
        saveHouseProject(fresh, houseProjectFile);
      }
      record("house", task);
    };

    if (
      Date.now() - memory.lastScan() > 6 * 3600 * 1000 &&
      b.entity.position.distanceTo(base) < 24
    ) {
      const started = Date.now();
      const result = memory.scanArea(
        (x, y, z) => home.read(new Vec3(x, y, z)),
        { x: base.x, y: base.y, z: base.z },
        34,
        34,
        38,
        92,
      );
      console.log("MEMORY_SCAN", JSON.stringify(result), Date.now() - started);
    }
    async function applyRecovery(advice: Recovery): Promise<boolean> {
      switch (advice.action) {
        case "produce": {
          if (!rebuilding) return false;
          if (!life.inventoryKnown) {
            try {
              await storeGoods(false);
            } catch {}
          }
          // Crafting the next missing house part is the most direct way to
          // turn a blocked placement into progress; only fall back to the
          // old material chores when there is no outstanding house batch.
          let task: string | undefined;
          try {
            task = await produceHouseMaterial();
          } catch (error) {
            console.log("RECOVERY_PRODUCE_SKIP", String(error).slice(0, 160));
            return false;
          }
          if (!task) task = await houseWork();
          if (!task) {
            const goal = materialGoal(houseStock());
            if (goal && await startTrip(goal)) {
              houseBlocked.delete("house-build");
              return true;
            }
            return false;
          }
          markHouseTask(task);
          // Keep the house-build cooldown: production should chain several
          // missing parts before paying for another failed roof placement try.
          houseBlocked.delete("house-access");
          houseBlocked.delete("house-production");
          return true;
        }
        case "store":
        case "audit": {
          await storeGoods(false);
          record("supply", advice.action);
          return true;
        }
        case "clear": {
          if (!rebuilding) return false;
          const prep = await prepareSite(Date.now() + 15000);
          record("house", "site-clear", JSON.stringify(prep));
          houseBlocked.delete("house-build");
          return prep.dug > 0;
        }
        case "relocate": {
          if (!rebuilding) return false;
          const task = await relocateServices();
          if (!task) return false;
          record("house", task);
          houseBlocked.delete("site-clear");
          return true;
        }
        case "farm": {
          const worked = await farmWork();
          if (worked) deferFarm(0);
          return worked;
        }
        case "bake": {
          if (s.count("wheat") < 3) return false;
          await craft("bread");
          return true;
        }
        case "build": {
          if (!inConstruction(houseProject)) return false;
          houseBlocked.delete("house-build");
          const { result, verification } = await runConstruction(15);
          if (!result.progress) return false;
          record("house", "build", verification.matching + "/" + verification.cells);
          return true;
        }
        case "access": {
          if (!inConstruction(houseProject)) return false;
          houseBlocked.delete("house-access");
          const task = await houseAccessStep();
          if (!task) return false;
          markHouseTask(task);
          houseBlocked.delete("house-build");
          return true;
        }
        case "explore": {
          const goal =
            (b.food < 15 && mealCount() < 2 ? "food" : materialGoal(houseStock())) ??
            undefined;
          if (!goal) return false;
          return !!(await startTrip(goal));
        }
        case "new-mine": {
          journey.mineFailures = Math.max(2, journey.mineFailures);
          if (state.freshMine) {
            const path = state.freshMine.path.map(pos);
            state.mineTried = [
              ...(state.mineTried ?? []),
              "new:" + path[0] + ":" + path[1],
            ].slice(-64);
            delete state.freshMine;
            home.save(state);
          }
          record("initiative", "new-mine");
          return true;
        }
        case "blocked":
          console.log(
            "RECOVERY_BLOCKED",
            advice.reason.slice(0, 140),
            advice.proposal.slice(0, 140),
          );
          return false;
        default:
          return false;
      }
    }

    async function tryRecover(failedAction: string, error: unknown): Promise<boolean> {
      if (
        mode !== "auto" ||
        !advisor ||
        order ||
        home.halted ||
        !home.ready() ||
        home.away ||
        s.threat()
      )
        return false;
      const now = Date.now();
      const category = failureCategory(failedAction, error);
      const key = failedAction + ":" + category;
      const suggestion = home.recoverySuggestion;
      const goal = home.goal;
      const underground = b.entity.position.y < base.y - 7;
      const available = ["blocked"];
      if (!underground) available.push("store", "audit", "farm");
      else if (b.inventory.emptySlotCount() < 4) available.push("store");
      if (rebuilding && !underground)
        available.push("produce", "clear", "relocate", "build", "access");
      if (!underground && s.count("wheat") >= 3) available.push("bake");
      if (b.food >= 12 && b.health >= 12 &&
          b.inventory.items().some((i) => expeditionPick(i, false)))
        available.push("new-mine");
      if (!underground && b.time.timeOfDay < 11000 && b.food >= 16 && b.health >= 16)
        available.push("explore");
      if (!suggestion || suggestion.goal !== goal || suggestion.key !== key || suggestion.expires <= now) {
        if (home.recoveryPending || now < home.recoveryNextAt) return false;
        home.recoveryPending = true;
        home.recoveryNextAt = now + 45000;
        let journal: { verified?: unknown[]; pending?: { index?: number } } = {};
        try {
          journal = JSON.parse(readFileSync(runtimePath("house-build.json"), "utf8"));
        } catch {}
        let demand: ReturnType<typeof houseDemand> | undefined;
        if (rebuilding) {
          try {
            demand = houseDemand();
          } catch {}
        }
        const armor = [5, 6, 7, 8].map(
          (slot) => b.inventory.slots?.[slot]?.name ?? null,
        );
        void advisor.recover({
          failedAction,
          failure: category,
          detail: failureDetail(error),
          available,
          position: {
            distanceFromBase: Math.round(b.entity.position.distanceTo(base)),
            heightFromBase: Math.round(b.entity.position.y - base.y),
            insideBuild: inside(s.z.build, b.entity.position),
            ...(rebuilding && houseProject
              ? { insideClaim: insideClaim(houseProject, b.entity.position) }
              : {}),
          },
          health: Math.round(b.health * 10) / 10,
          food: b.food,
          timeOfDay: Math.round(b.time.timeOfDay),
          slots: b.inventory.emptySlotCount(),
          meals: mealCount(),
          armor,
          carry: inventory(b),
          bank: Object.fromEntries(
            Object.entries(bank).filter(([, count]) => count > 0),
          ),
          house: rebuilding && houseProject
            ? {
                phase: houseProject.phase,
                verified: Array.isArray(journal.verified)
                  ? journal.verified.length
                  : undefined,
                pending: journal.pending?.index ?? null,
                plots: state.farm?.length ?? 0,
                cabinCleared: !!state.cabinCleared,
                ...(demand
                  ? {
                      demand: Object.fromEntries(
                        Object.entries(demand.goals ?? {}).slice(0, 40),
                      ),
                      rawDeficits: demand.raw ?? {},
                    }
                  : {}),
              }
            : undefined,
          recent: life.status().recent.slice(-5),
          recoveryHistory: home.recoveryHistory.slice(-8),
        }).then((advice) => {
          if (advice && goal === home.goal && home.ready() && !home.halted)
            home.recoverySuggestion = { goal, key, advice, expires: Date.now() + 45000 };
        }).catch((failure) => {
          console.log("RECOVERY_ERROR", failedAction, failureCategory(failedAction, failure));
        }).finally(() => { home.recoveryPending = false; });
        return false;
      }
      home.recoverySuggestion = undefined;
      const { advice } = suggestion;
      if (!available.includes(advice.action)) return false;
      try {
        console.log(
          "RECOVERY_ADVICE",
          JSON.stringify({
            failedAction,
            failure: category,
            action: advice.action,
            waitSeconds: advice.waitSeconds,
            reason: advice.reason.slice(0, 160),
            proposal: advice.proposal.slice(0, 160),
          }),
        );
        record("recovery", failedAction, advice.action);
        let outcome = "applied";
        let applied = false;
        try {
          applied = await applyRecovery(advice);
          if (!applied) outcome = "not-applied";
        } catch (applyError) {
          outcome = "error:" + failureCategory(advice.action, applyError);
          throw applyError;
        } finally {
          home.recoveryHistory = [
            ...home.recoveryHistory.slice(-19),
            {
              at: Date.now(),
              failedAction,
              failure: category,
              action: advice.action,
              outcome,
            },
          ];
        }
        if (!applied)
          console.log("RECOVERY_NOT_APPLIED", failedAction, advice.action);
        return applied;
      } catch (recoveryError) {
        console.log(
          "RECOVERY_ERROR",
          failedAction,
          failureCategory(failedAction, recoveryError),
          failureDetail(recoveryError),
        );
        return false;
      }
    }

    record("start", "auto");
    let matLogged = false;
    let houseIronCache: { at: number; target: number } | undefined;
    while (!home.halted && home.ready() && Date.now() < until) {
      let action = "assess";
      let extra: string | undefined;
      // Set at a lit base during the night when no bed is available: only
      // safe work at home may proceed, never an expedition.
      let nightHold = false;
      try {
        watch.tick();
        s.check();
        refreshStations();
        // /home lands on the bed, but a previous exit or interruption may
        // have left the door open. Close it while it is safe to do so.
        if (
          mode === "auto" &&
          !rebuilding &&
          insideRoom() &&
          !s.threat() &&
          String(b.blockAt(door)?.getProperties?.().open) === "true"
        ) {
          try {
            await closeDoorInside();
          } catch {}
        }
        // Night at home: sleep before choosing another action. Without this a
        // failing mine/new-mine loop can keep the bot on the surface until a
        // zombie kills it beside its own bed.
        if (
          mode === "auto" &&
          b.time.timeOfDay >= 11000 &&
          b.time.timeOfDay < 23000 &&
          b.health >= 16 &&
          b.entity.position.distanceTo(base) <= 24 &&
          (!s.threat() || sheltered())
        ) {
          if (await sleepThroughNight()) { record("rest", "sleep"); continue; }
        }
        if (
          mode === "auto" &&
          b.entity.position.y >= base.y - 7 &&
          b.health < 14 &&
          b.food >= 12 &&
          b.entity.position.distanceTo(base) <= 16 &&
          !s.threat()
        ) {
          // Recover at the protected base instead of starting another mine
          // trip while wounded. Eat, sleep through night and let food heal.
          // If no food item exists yet, tend the farm and bake bread first;
          // waiting with food < 18 would never trigger natural regeneration.
          try {
            await dress();
          } catch {}
          if (b.food < 20 && selectFood(b)) {
            try {
              await s.eat();
            } catch {}
          } else if (b.food < 18) {
            try {
              if (await farmWork()) continue;
            } catch (error) {
              console.log("HEAL_FARM_SKIP", String(error).slice(0, 120));
            }
            if (s.count("wheat") >= 3) {
              try {
                await craft("bread");
                continue;
              } catch (error) {
                console.log("HEAL_BAKE_SKIP", String(error).slice(0, 120));
              }
            }
            // No food item, no ripe field and no wheat: natural regeneration
            // needs food >= 18, so waiting cannot heal. Hunt, bounded by the
            // same cooldown as the other hunting paths.
            if (
              !isNight(b.time.timeOfDay) &&
              bestWeapon() &&
              b.health >= emergencyHuntHealth() &&
              Date.now() >= huntAfter &&
              !s.threat()
            ) {
              home.activity = "hunt";
              try {
                await huntAnimals(2, false, emergencyHuntHealth());
                deferHunt(0);
                record("supply", "hunt");
                continue;
              } catch (error) {
                if (/stopped|outside zone/.test(String(error))) throw error;
                deferHunt(120000);
                console.log("HEAL_HUNT_SKIP", String(error).slice(0, 120));
              }
            }
          }
          if (isNight(b.time.timeOfDay) && b.time.timeOfDay >= 12500) {
            if (await sleepThroughNight()) continue;
          }
          await delay(1000);
          continue;
        }
        if (
          mode === "auto" &&
          replacesCabin &&
          !s.threat() &&
          b.health >= 14 &&
          b.food >= 14 &&
          b.entity.position.distanceTo(base) <= 16 &&
          packedMeals() < 2
        ) {
          if(!life.inventoryKnown && !life.status().cooldowns.audit &&
              b.entity.position.distanceTo(base)<=12){
            action = home.activity = "audit";
            await storeGoods(false);
            record("supply","audit");
            continue;
          }
          if(!packedMeals() && (bank.bread??0)>0 && await withdraw("bread",8,undefined,true))continue;
          if(s.count("wheat")<3 && s.count("wheat")+(bank.wheat??0)>=3 &&
             await withdraw("wheat",Math.min(18,bank.wheat),undefined,true))continue;
          if(Date.now()>=farmAfter && !dusk(b.time.timeOfDay)){
            deferFarm(30000);
            try {
              if (await farmWork()) continue;
            } catch(error) {
              s.check();
              record("blocked","farm",String(error));
            }
          }
        }
        if (
          mode === "auto" &&
          (!s.threat() || insideRoom()) &&
          b.entity.position.y >= base.y - 7 &&
          b.entity.position.distanceTo(base) <= 20 &&
          b.time.timeOfDay >= 11000
        ) {
          // Stay at the lit base through dusk/night instead of starting a
          // dangerous evening expedition; bake/farm, then sleep at 12500.
          if (
            !rebuilding &&
            insideRoom() &&
            String(b.blockAt(door)?.getProperties?.().open) === "true"
          ) {
            try {
              await closeDoorInside();
            } catch (error) {
              console.log("NIGHT_DOOR_SKIP", String(error).slice(0, 120));
            }
          }
          try {
            await dress();
          } catch {}
          try {
            if (s.count("wheat") >= 3 && packedMeals() < fieldMeals && !state.farmPass) {
              await craftBatch("bread", Math.floor(s.count("wheat") / 3));
              continue;
            }
            if(inConstruction(houseProject) && life.inventoryKnown && b.health>=16 && b.food>=14 &&
                houseReady("night-production") && insideRoom()){
              houseDelay("night-production",20000);
              const task=await safeTask(produceHouseMaterial);
              if(task){markHouseTask(task);continue;}
            }
          } catch (error) {
            s.check();
            console.log("NIGHT_PREP_SKIP", String(error).slice(0, 120));
          }
          if (b.food < 20 && selectFood(b)) {
            try {
              await s.eat();
              continue;
            } catch {}
          }
          if (b.time.timeOfDay >= 12500 && b.time.timeOfDay < 23000) {
            if (await sleepThroughNight()) continue;
          }
          if(!rebuilding&&!insideRoom()&&!s.threat()&&houseReady("night-entry")){
            houseDelay("night-entry",20000);
            try {
              await enter();
            } catch (error) {
              console.log("NIGHT_ENTER_SKIP", String(error).slice(0, 120));
            }
          }
          // Without a bed the night cannot be skipped. Keep working on safe
          // home tasks (forge, storage, farm) instead of idling until dawn.
          nightHold = true;
        }
        // A creeper or other hostile waiting at the door cannot be left
        // through the same door: stay behind the closed walls for a while
        // instead of opening-closing it in a loop until the mob explodes.
        if (mode === "auto" && sheltered() && !rebuilding) {
          const threat = hostileNearBase(12);
          if (threat) {
            threatHoldSince ||= Date.now();
            if (Date.now() - threatHoldSince < 15000) {
              try {
                await dress();
              } catch {}
              if (b.food < 20 && selectFood(b)) {
                try {
                  await s.eat();
                  continue;
                } catch {}
              }
              if (s.count("wheat") >= 3 && packedMeals() < 8) {
                try {
                  await craft("bread");
                  continue;
                } catch {}
              }
              await delay(500);
              continue;
            }
          } else threatHoldSince = 0;
        } else threatHoldSince = 0;
        if (priority === "pick" && diamondPick()) return;
        if (priority === "diamondGear" && !readyDiamondGear()) return;
        if (order && (!state.diamondOre || order.job.target == null)) {
          const complete = observeOrder(order, s.count(order.item), saveOrder);
          if (complete && !state.diamondOre) {
            record("complete", order.item, order.job.progress);
            return;
          }
        }
        if (mode==="auto" && replacesCabin && !journey.trip && !state.mineTrip && (horizontal(base,b.entity.position)>150 || (!life.inventoryKnown && b.entity.position.distanceTo(base)>12 && b.entity.position.y>=base.y-7))) {
          await home.returnHome(state);
          continue;
        }
        if(mode==="auto" && journey.roof && !nightHold){
          action=home.activity="roof-mine";
          await roofTripStep();
          continue;
        }
        if (mode==="auto" && journey.trip && !nightHold) {
          action=home.activity="scout-"+journey.trip.goal;
          await scoutStep();
          continue;
        }
        if (!s.threat()) await home.greet?.();
        s.check();
        if (
          b.entity.position.distanceTo(base) <= 10 &&
          Object.keys(cookedFrom).some((n) => s.count(n) > 0) &&
          (b.health < 18 ||
            b.food < 18 ||
            mealCount() < 2) &&
          kitReady("cook") &&
          !s.threat()
        ) {
          try {
            const cooked = await cookRaw();
            if (cooked > 0) {
              record("supply", "cook:" + cooked);
              continue;
            }
            kitDelay("cook", 60000);
          } catch (error) {
            if (/stopped|outside zone/.test(String(error))) throw error;
            kitDelay("cook", 120000);
            console.log("COOK_SKIP", String(error));
          }
        }
        if (
          (b.food < 14 ||
            (b.health < 19 && b.food < 20) ||
            (b.health >= 19 && b.food < 20)) &&
          !!selectFood(b)
        )
          await s.eat();
        await dress();
        const night = isNight(b.time.timeOfDay);
        const deep = b.entity.position.y < base.y - 7;
        if (mode === "farm" || mode === "maintain") {
          if (isNight(b.time.timeOfDay) && b.time.timeOfDay >= 12500 &&
              b.time.timeOfDay < 23000 && b.health >= 16 &&
              b.entity.position.distanceTo(base) <= 24 &&
              (!s.threat() || sheltered())) {
            if (await sleepThroughNight()) { record("rest", "sleep"); continue; }
          }
          const atBase = !deep && b.entity.position.distanceTo(base) <= 18 && !s.threat();
          const urgentFood = mode === "maintain" && !selectFood(b) &&
            (b.food < 16 || b.health < 14 && b.food < 18);
          if (urgentFood && !atBase && b.food < 10 && !s.threat()) {
            await home.returnHome(state, "emergency food resupply");
            continue;
          }
          if (atBase && urgentFood && kitReady("maintenance-food")) {
            kitDelay("maintenance-food", 15000);
            if (!life.inventoryKnown) await storeGoods(false, true);
            if (await ensureKit(false, true)) continue;
            if (insideRoom() && s.count("wheat") >= 3 && hasBench()) {
              await craftBatch("bread", Math.floor(s.count("wheat") / 3));
              continue;
            }
          }
          if (atBase &&
              Date.now() >= farmAfter &&
              (mode === "farm" || state.farmPass ||
                (state.pantryRetryAt && Date.now() >= state.pantryRetryAt && s.count("bread") > fieldMeals) ||
                (packedMeals() < fieldMeals && (bank.bread ?? 0) < pantryMeals))) {
            action = home.activity = "farm";
            if (await harvestPass(mode === "farm")) return;
            if (!state.farmPass && await farmWork()) {
              report("progress", "Prepared farm");
              return;
            }
          }
          if (atBase && urgentFood && !dusk(b.time.timeOfDay) && bestWeapon() &&
              b.health >= emergencyHuntHealth() && Date.now() >= huntAfter) {
            deferHunt(120000);
            action = home.activity = "hunt";
            await huntAnimals(2, true, emergencyHuntHealth());
            continue;
          }
          if (mode === "farm" && !s.threat() &&
              (deep || b.entity.position.distanceTo(base) > 18 ||
                b.entity.position.y > base.y + 4)) {
            action = home.activity = "farm-return";
            await home.returnHome(state, "return to requested farm work");
            continue;
          }
          if (mode === "maintain" && !s.threat() && b.health >= 14 &&
              (deep || b.entity.position.distanceTo(base) > 18) &&
              Date.now() >= (journey.delays.get("maintain-return") ?? 0)) {
            try {
              await home.returnHome(state, "return for maintenance");
              journey.delays.delete("maintain-return");
              continue;
            } catch (error) {
              journey.delays.set("maintain-return", Date.now() + 30000);
              record("blocked", "maintain-return", failureDetail(error));
            }
          }
          if (mode === "farm" && atBase && !state.farmPass &&
              b.health >= 14 && b.food >= 10 && !dusk(b.time.timeOfDay) &&
              !state.farm?.some((p) => home.read(pos(p)) === "wheat"))
            report("blocked", "No wheat or workable farm plots found");
          else
            report("waiting", mode === "farm" ? "Waiting for safe farm work" : "Waiting for a mission plan");
          return;
        }
        const originalPlan = !!houseProject && state.job.goal === "Starter cabin" && !state.rebuilt;
        if (replacesCabin && !dusk(b.time.timeOfDay)) {
          const hp = readHouse();
          const surveyAt =
            hp?.survey && typeof (hp.survey as { at?: unknown }).at === "string"
              ? Date.parse((hp.survey as { at: string }).at)
              : 0;
          if (
            hp &&
            (!surveyAt || Date.now() - surveyAt > 6 * 3600 * 1000) &&
            !deep &&
            !s.threat() &&
            b.health >= 16 &&
            b.food >= 12 &&
            b.entity.position.distanceTo(base) <= 16 &&
            Date.now() >= houseSurveyRetry
          ) {
            houseSurveyRetry = Date.now() + 300000;
            try {
              await safeTask(() => runHouseSurvey());
              record("house", "survey", "fresh");
              await delay(200);
              continue;
            } catch (error) {
              console.log("HOUSE_SURVEY_SKIP", String(error).slice(0, 140));
            }
          }
        }
        const urgentPick =
          !constructionOnly &&
          !diamondPick() &&
          (priority === "pick" || !!state.diamondOre || order?.item === "diamond");
        const diamondUpgrade =
          constructionOnly || order
            ? undefined
            : readyDiamondGear(
                urgentPick || priority === "diamondGear" ? 0 : bank.diamond ?? 0,
              );
        const houseTarget = (): Target | undefined => {
          if (!replacesCabin) return undefined;
          if (!constructionOnly && rebuilding && missingArmorIron()) return undefined;
          const hp = readHouse();
          if (!hp) return undefined;
          if (constructionOnly) {
            if (!rebuilding) return undefined;
            const total = houseStock();
            const available = (total.iron_ingot ?? 0) + (total.raw_iron ?? 0);
            if (!houseIronCache || Date.now() - houseIronCache.at > 10000) {
              try {
                houseIronCache = {
                  at: Date.now(),
                  target: available + (houseDemand().raw.raw_iron ?? 0),
                };
              } catch {
                return undefined;
              }
            }
            if (available < houseIronCache.target)
              return ["iron_ingot", houseIronCache.target, null];
            return undefined;
          }
          const wanted =
            hp.procurementTargets?.iron_ingots_for_lighting_and_stonecutter ?? 17;
          const total = houseStock();
          if ((total.iron_ingot ?? 0) < wanted)
            return ["iron_ingot", wanted, null] as const;
          return undefined;
        };
        const next = constructionOnly ? undefined : nextGear(replacesCabin ? false : originalPlan);
        const equipFirst = !constructionOnly && !order && !deep && life.inventoryKnown &&
          b.entity.position.distanceTo(base) <= 12 && !s.threat() &&
          !life.status().cooldowns.forge &&
          gearReadyAtHome(next, houseStock(), b.health, b.food);
        const target = urgentPick
          ? diamondUpgrade?.[0] === "diamond_pickaxe"
            ? diamondUpgrade
            : ironPickTarget
          : order
            ? undefined
            : diamondUpgrade ?? (equipFirst ? next : houseTarget() ?? next);
        const urgentGear = constructionOnly ? false : urgentPick || !!diamondUpgrade;
        // Check exposed diamonds before selecting any production task.
        if (
          deep &&
          (!order || order.item === "diamond") &&
          b.food >= 12 &&
          b.health >= 14 &&
          b.inventory.emptySlotCount() >= 3 &&
          !s.threat() &&
          (diamondPick() || !state.diamondOre)
        ) {
          action = home.activity = "deep";
          if (!(await mine("diamond", false, true))) continue;
        }
        const stock = inventory(b);
        memory.noteInventory(stock);
        if (state.mineTrip && mode === "auto" && !order) {
          const trip = state.mineTrip;
          const previousBest = trip.best;
          const cargo = mineCargo();
          if (observeTrip(trip, cargo) && !(trip.item === "raw_iron" && fieldData.smelt)) {
            report("progress", `Mining target reached: ${trip.item} ${cargo}/${trip.target}`);
            stopMineTrip("target reached");
          } else if (trip.best > previousBest) {
            home.save(state);
            report("progress", `Mining ${trip.item} ${cargo}/${trip.target}`);
          }
        }
        if (
          deep &&
          fieldData.smelt &&
          Date.now() >= fieldData.smelt.dueAt &&
          !s.threat()
        ) {
          try {
            const got = await collectFieldSmelt();
            if (got && got.gained > 0) {
              record("supply", "field-" + got.output, got.gained);
              continue;
            }
          } catch (error) {
            if (/stopped|outside zone/.test(String(error))) throw error;
            console.log("FIELD_COLLECT_SKIP", String(error));
            if (fieldData.smelt) {
              fieldData.smelt.dueAt = Date.now() + 5000;
              saveFieldData(fieldData);
            }
          }
        }
        if (deep && !order && state.mineTrip?.item === "raw_iron" &&
            b.health >= 16 && b.food >= 14 && !s.threat()) {
          const cargo = mineCargo();
          if (fieldData.smelt && cargo >= state.mineTrip.target &&
              fieldData.smelt.dueAt > Date.now() && fieldData.furnace &&
              b.entity.position.distanceTo(pos(fieldData.furnace)) <= 12) {
            home.activity = "collecting field smelt";
            report("waiting", `Mining quota reached; collecting field smelt in ${Math.ceil((fieldData.smelt.dueAt - Date.now()) / 1000)}s`);
            await delay(500);
            continue;
          }
          if (!fieldData.smelt && cargo < state.mineTrip.target &&
              s.count("raw_iron") >= 8 && fieldFuelPlan(8) && kitReady("field-batch")) {
            kitDelay("field-batch", 60000);
            try {
              const loaded = await startFieldSmelt("raw_iron", "iron_ingot", 8);
              record("supply", "field-smelt", loaded);
              continue;
            } catch (error) {
              s.check();
              record("blocked", "field-smelt", failureCategory("forge", error));
            }
          }
        }
        if (
          !life.inventoryKnown &&
          !life.status().cooldowns.audit &&
          !deep &&
          !s.threat() &&
          b.entity.position.distanceTo(base) <= 12
        ) {
          action = home.activity = "audit";
          await storeGoods(false);
          record("supply", "audit");
          continue;
        }
        if (
          !deep &&
          !mealCount() &&
          s.count("wheat") >= 3 &&
          !s.threat() &&
          houseReady("bake")
        ) {
          houseDelay("bake", 30000);
          if (b.entity.position.distanceTo(base) > 12)
            await home.returnHome(state);
          await craft("bread");
          continue;
        }
        if(mode==="auto" && rebuilding && !deep && !order && !journey.trip && !s.threat() &&
          !dusk(b.time.timeOfDay) && b.health>=16 && b.food>=14 && b.entity.position.distanceTo(base)<=18){
          if(houseReady("site-clear")){
            try {
              const prep=await safeTask(()=>prepareSite(Math.min(until,Date.now()+20000)));
              if(prep.dug){
                record("house","site-clear",JSON.stringify(prep));
                houseBlocked.delete("house-build");
                continue;
              }
              // A buried old floor or farmland next to water cannot be dug
              // safely once the new house sits on top. With no dig/fail this
              // is a stable non-actionable remainder, not a blocker to retry.
              const stable=prep.dug===0 && prep.failed===0 && !prep.remaining && prep.plots>0;
              if(!stable && (prep.remaining || prep.plots || prep.failed))
                record("blocked","site-clear",JSON.stringify(prep));
              houseDelay("site-clear",stable?1800000:prep.remaining||prep.plots||prep.failed?60000:300000);
              if (!stable && (prep.failed > 0 || prep.remaining || prep.plots)) {
                if (await tryRecover("site-clear", Error("site clearance blocked")))
                  continue;
              }
            }catch(error){
              s.check();
              houseDelay("site-clear",60000);
              record("blocked","site-clear",String(error));
              if (await tryRecover("site-clear", error)) continue;
            }
          }
          if(state.cabinCleared && houseReady("bind-bedroom")){
            houseDelay("bind-bedroom",60000);
            try{
              const task=await safeTask(moveRespawn);
              if(task){
                houseBlocked.delete("bind-bedroom");
                record("house",task);
                continue;
              }
            }catch(error){
              s.check();
              record("blocked","bind-bedroom",String(error));
            }
          }
          if(life.inventoryKnown && houseReady("site-services")){
            try{
              const task=await safeTask(relocateServices);
              if(task){
                houseBlocked.delete("site-clear");
                record("house",task);
                continue;
              }
              houseDelay("site-services",120000);
            }catch(error){
              s.check();
              houseDelay("site-services",60000);
              record("blocked","site-services",String(error));
              if (await tryRecover("site-services", error)) continue;
            }
          }
          if(life.inventoryKnown && !constructionOnly && !urgentGear && missingArmorIron() && houseReady("armor-repair")){
            try{
              const armor=targets().find(([name,,slot])=>slot && name.startsWith("iron_"));
              if(armor){
                const [item,cost]=armor;
                const stock=combinedHouseStock();
                if(stock[item] && await pullHouseItem(item,1)){
                  await dress();
                  record("supply","wear:"+item);
                  continue;
                }
                if((stock.iron_ingot??0)>=cost && await pullHouseItem("iron_ingot",cost)){
                  await forge(armor);
                  record("supply","forge:"+item);
                  continue;
                }
                const prior=readKiln(kilnFile,xyz(furnaces[0]));
                const amount=Math.min(stock.raw_iron??0,missingArmorIron()-(stock.iron_ingot??0));
                if(prior || (amount>0 && (stock.coal||stock.charcoal))){
                  const task=await safeTask(()=>serviceKiln(prior?undefined:{
                    item:"iron_ingot",ingredients:{raw_iron:1},kind:"smelt",output:1,batches:amount,goal:item}));
                  if(task){record("supply",task);continue;}
                }
              }
              houseDelay("armor-repair",15000);
            }catch(error){
              s.check();
              houseDelay("armor-repair",60000);
              record("blocked","armor-repair",String(error));
            }
          }
        }
        if (mode === "auto" && sectionProject && !deep && !order && !urgentGear && !equipFirst &&
            life.inventoryKnown && b.health >= 14 && b.food >= 14 && !s.threat() &&
            b.entity.position.distanceTo(base) <= 12 && b.inventory.emptySlotCount() >= 3 &&
            houseReady("section-supplies")) {
          try {
            const task = await prepareSections();
            if (task) {
              markHouseTask(task);
              continue;
            }
            houseDelay("section-supplies", 60000);
          } catch (error) {
            s.check();
            life.inventoryKnown = false;
            houseDelay("section-supplies", 180000);
            record("blocked", "section-supplies", String(error));
            continue;
          }
        }
        if (mode === "auto" && !deep && !equipFirst && !urgentGear &&
            b.entity.position.distanceTo(base) <= 16 && !s.threat() &&
            (state.farmPass || (packedMeals() < (shortRawOrder ? 1 : fieldMeals) &&
              (bank.bread ?? 0) < pantryMeals) || b.food < 16) &&
            Date.now() >= farmAfter) {
          action = home.activity = "farm";
          try {
            if (await farmWork()) {
              deferFarm(0);
              continue;
            }
            deferFarm(20000);
          } catch (error) {
            s.check();
            deferFarm(30000);
            record("blocked", "farm", String(error));
            if (await tryRecover("farm", error)) continue;
          }
        }
        if(
          mode==="auto" && !deep && !order && !s.threat() &&
          b.health>=8 && b.food>=10 && b.time.timeOfDay<12000 &&
          Date.now() >= (journey.delays.get("grave-sweep")??0)
        ){
          const safe = () => home.ready() && !home.halted && watch.ok() && !s.threat();
          const own = home.ownGraves(96).filter((g) =>
            g.chest && inside(s.z.travel, g.chest) && !protectedAt(g.chest));
          if(own.length){
            journey.delays.set("grave-sweep",Date.now()+45000);
            let recovered=false;
            for(const g of own.slice(0,8)){
              try{
                const result = await home.recoverGrave(g.chest!, g.sign, safe);
                record("supply","grave-sweep",JSON.stringify(result));
                home.life.inventoryKnown=false;
                if (result.taken > 0) { recovered = true; break; }
              }catch(error){
                s.check();
                console.log("GRAVE_SWEEP_SKIP",String(error).slice(0,160));
                break;
              }
            }
            if(recovered) continue;
          }else journey.delays.set("grave-sweep",Date.now()+30000);
        }
        if (
          mode === "auto" &&
          !nightHold &&
          replacesCabin &&
          !deep &&
          !s.threat() &&
          !order &&
          !equipFirst &&
          !urgentGear &&
          life.inventoryKnown &&
          b.health >= 16 &&
          b.food >= 14 &&
          houseReady("house-build") && inConstruction(houseProject) && state.cabinCleared && !state.siteFill &&
          b.time.timeOfDay < 12000
        ) {
          try {
            const {result,verification} = await safeTask(() => runConstruction(30));
            if(result.progress) {
              record("house","build",verification.matching+"/"+verification.cells);
              continue;
            }
            houseDelay("house-build",90000);
            record("blocked","house-build",result.error??result.status);
            if (await tryRecover("house-build", Error(result.error ?? result.status)))
              continue;
          } catch (error) {
            s.check();
            // A placed raw block waiting for its finish interaction can become
            // unreachable behind freshly built roof layers. Drop the pending
            // finish (the block stays in the journal as unverified) and defer
            // that cell so one isolated beam cannot stall the whole house.
            try{
              const jf=runtimePath("house-build.json");
              if(/path |noPath|out of reach|walk stuck|walk stalled|timeout/i.test(String(error)) && existsSync(jf)){
                const raw=JSON.parse(readFileSync(jf,"utf8"));
                const p=raw.pending;
                if(p && p.step==="finish"){
                  delete raw.pending;
                  writeFileSync(jf+".tmp",JSON.stringify(raw)+"\n",{mode:0o600});
                  renameSync(jf+".tmp",jf);
                  houseDelay("stuck-finish:"+p.index,600000);
                  console.log("HOUSE_PENDING_DEFERRED",p.index,p.finish??"");
                }
              }
            }catch{}
            houseDelay("house-build",90000);
            record("blocked", "house-build", String(error));
            if (await tryRecover("house-build", error)) continue;
          }
        }
        if(mode==="auto" && inConstruction(houseProject) && !deep && !order &&
            !s.threat() && !urgentGear && !equipFirst && life.inventoryKnown &&
            b.health>=16 && b.food>=14 && b.time.timeOfDay<12000 && houseReady("house-access")){
          try {
            const task=await safeTask(houseAccessStep);
            if(task) {
              markHouseTask(task);
              continue;
            }
            houseDelay("house-access",30000);
          } catch(error) {
            s.check();
            houseDelay("house-access",120000);
            record("blocked","house-access",String(error));
            if (await tryRecover("house-access", error)) continue;
          }
        }
        if(mode==="auto" && !nightHold && inConstruction(houseProject) && !deep &&
            !s.threat() && !order && !urgentGear && !equipFirst && life.inventoryKnown &&
            b.health>=16 && b.food>=14 && houseReady("house-production")){
          try {
            const task=await safeTask(produceHouseMaterial);
            if(task) {
              markHouseTask(task);
              houseBlocked.delete("house-build");
              continue;
            }
            houseDelay("house-production",30000);
          } catch(error) {
            s.check();
            houseDelay("house-production",30000);
            record("blocked","house-production",String(error));
            if (await tryRecover("house-production", error)) continue;
          }
        }
        if(mode==="auto" && inConstruction(houseProject) && !deep &&
            !urgentGear && !equipFirst && !order && !state.diamondOre && !s.threat() &&
            !dusk(b.time.timeOfDay) && life.inventoryKnown && diamondPick() &&
            constructionKit() && houseReady("roof-mine") && !journey.trip){
          const trip=startRoofTrip(houseDemand().raw,inventory(b));
          if(trip){
            journey.roof=trip;
            record("house-supply","roof-mine",trip.stone+" "+trip.need);
            continue;
          }
        }
        if (
          !matLogged &&
          mode === "auto" &&
          replacesCabin &&
          !deep &&
          !s.threat() &&
          b.entity.position.distanceTo(base) <= 16 &&
          b.time.timeOfDay < 9800
        ) {
          matLogged = true;
          const dbgStock = houseStock();
          console.log(
            "MAT_CHECK",
            JSON.stringify({
              equipFirst,
              urgentGear,
              urgentPick,
              diamondUpgrade: diamondUpgrade?.[0] ?? null,
              order: !!order,
              stockChecked: stockChecked(),
              slots: b.inventory.emptySlotCount(),
              time: b.time.timeOfDay,
              round: journey.round,
              meals: packedMeals(),
              oak: dbgStock.oak_log ?? 0,
              clay: dbgStock.clay_ball ?? 0,
              jungle: dbgStock.jungle_log ?? 0,
              goal:materialGoal(dbgStock) ?? null,
            }),
          );
        }
        if (mode === "auto" && !deep && !dusk(b.time.timeOfDay) && !s.threat() &&
            !order && !equipFirst && !urgentGear &&
            b.time.timeOfDay < 9800 && stockChecked() && b.inventory.emptySlotCount() >= 3) {
          const stock = houseStock();
          const foodAtHome = Object.entries(stock).some(([k, n]) => n > 0 &&
            (food.has(k) || k in cookedFrom || k === "rotten_flesh")) || (stock.wheat ?? 0) >= 3;
          const hungry = mealCount() === 0 && !foodAtHome && b.food < 14;
          const lowPantry=rebuilding && b.health>=18 && b.food>=14 && !!bestWeapon() &&
            (constructionOnly || !missingArmorIron()) && !foodAtHome;
          const foodTrip = (hungry||lowPantry) && Date.now() >= journey.nextFood;
          const materialTrip = replacesCabin && !order && !urgentPick && !hungry &&
            b.health >= 8 && b.food >= 14 && Date.now() >= journey.next;
          const goal = foodTrip ? "food" : materialTrip ? materialGoal(stock) : undefined;
          if (goal?.endsWith("_log") && houseReady("local:" + goal)) {
            houseDelay("local:" + goal, 90000);
            try {
              await harvestTree(goal.slice(0, -4));
              markHouseTask("cut " + goal);
              continue;
            } catch (error) {
              s.check();
              record("blocked", "timber", failureDetail(error));
            }
          }
          if (goal && await startTrip(goal)) continue;
        }
        if (
          replacesCabin && !equipFirst && !urgentGear && !order &&
          !deep &&
          !dusk(b.time.timeOfDay) &&
          mealCount()>0 &&
          !s.threat() &&
          b.health >= 16 &&
          b.food >= 12 &&
          life.inventoryKnown &&
          inside(s.z.travel, b.entity.position)
        ) {
          if (houseReady("house-work")) {
            houseDelay("house-work", 120000);
            try {
              const task = await houseWork();
              if (task) {
                markHouseTask(task);
                await delay(200);
                continue;
              }
            } catch (error) {
              console.log("HOUSE_WORK_SKIP", String(error).slice(0, 140));
            }
          }
        }
        const kit = await ensureKit(urgentPick, equipFirst);
        if (kit) {
          record("supply", kit);
          continue;
        }
        // Prepare supplies and try to sleep once. If sleep is unavailable,
        // the normal production path can go underground during the night.
        if (dusk(b.time.timeOfDay) && !deep && !equipFirst && !urgentGear && !s.threat()) {
          if(!shortRawOrder && s.count("raw_iron") && (s.count("coal") || s.count("charcoal") || anyPlanks()) && houseReady("night-smelt")) {
            houseDelay("night-smelt",15000);
            await enter();
            s.furnaceSite=homeFurnace();
            await s.smelt("iron_ingot","raw_iron",true);
            record("supply","night-smelt");
            continue;
          }
          const sp = logSpecies();
          if (sp && anyPlanks() < 12 && s.count(sp + "_log") > 1) {
            s.wood = sp;
            await s.craft(sp + "_planks");
            record("supply", sp + "_planks");
            continue;
          }
          if (anyPlanks() >= 2 && s.count("stick") < 8) {
            if (await ensureSticks(8)) {
              record("supply", "stick");
              continue;
            }
          }
          if (
            !b.inventory.items().some((i) => i.name.endsWith("_hoe")) &&
            anyPlanks() >= 2 &&
            s.count("stick") >= 2 &&
            home.field(state, farmSkills).length > 0
          ) {
            s.wood = plankSpecies() ?? wood;
            await craft("wooden_hoe");
            record("supply", "wooden_hoe");
            continue;
          }
          if (
            !b.inventory.items().some((i) => i.name.endsWith("_axe")) &&
            s.count("cobblestone") >= 3 &&
            s.count("stick") >= 2
          ) {
            s.wood = plankSpecies() ?? wood;
            await craft("stone_axe");
            record("supply", "stone_axe");
            continue;
          }
          if (
            s.count("torch") < 8 &&
            anyLogs() >= 1 &&
            (anyPlanks() >= 1 ||
              s.count("coal") > 0 ||
              s.count("charcoal") > 0)
          ) {
            await supply("lights");
            record("supply", "lights");
            continue;
          }
          if (b.time.timeOfDay >= 12500 && Date.now() >= sleepAfter) {
            sleepAfter = Date.now() + 120000;
            journey.delays.set("sleep-check", sleepAfter);
            if (await sleepThroughNight()) {
              record("rest", "sleep");
              continue;
            }
          }
          // If sleeping is unavailable, production continues underground.
        }
        if (
          mode !== "auto" && !deep &&
          !night &&
          (b.food < 18 || mealCount() < 2) &&
          b.health >= emergencyHuntHealth() &&
          !selectFood(b) &&
          s.count("wheat") < 3 &&
          !Object.keys(cookedFrom).some((n) => s.count(n) > 0) &&
          life.inventoryKnown &&
          s.count("wheat") + (bank.wheat ?? 0) < 3 &&
          !Object.entries(bank).some(([n, c]) => c > 0 && food.has(n)) &&
          !s.threat() &&
          Date.now() >= huntAfter
        ) {
          if (!bestWeapon()) {
            deferHunt(60000);
          } else {
            home.activity = "hunt";
            try {
              await huntAnimals(2, false, emergencyHuntHealth());
              deferHunt(0);
              record("supply", "hunt");
              continue;
            } catch (error) {
              if (/stopped|outside zone/.test(String(error))) throw error;
              deferHunt(120000);
              console.log("HUNT_SKIP", String(error));
              record("blocked", "hunt", String(error));
            }
          }
        }
        // Check the chest receipts before deciding that a recipe ingredient
        // has to be gathered outside.
        if (
          canRestockFromChests({
            inventoryKnown: life.inventoryKnown,
            deep,
            hasTarget: !!target,
            action,
            health: b.health,
            food: b.food,
            slots: b.inventory.emptySlotCount(),
            distance: b.entity.position.distanceTo(base),
            threat: !!s.threat(),
          })
        ) {
          const need = recipeSupply(target, stock, spendable(), wood);
          if (need) {
            home.activity = "restock";
            if (await withdraw(need.item, need.quantity, undefined, true)) {
              unavailable.delete(need.item);
              record("supply", need.item);
            } else {
              delete bank[need.item];
              record("blocked", "restock", "no stored " + need.item);
            }
            continue;
          }
        }
        if (
          deep &&
          life.cleanupDue() &&
          b.inventory.emptySlotCount() < 5 &&
          !s.threat()
        ) {
          life.noteCleanup();
          if (await cleanupJunk()) {
            record("drop", "junk");
            continue;
          }
        }
        const plots =
          !deep && Date.now() > farmAfter
            ? home
                .field(state, farmSkills)
                .filter((p) =>
                  [p, p.offset(0, -1, 0)].every((v) =>
                    permitted(zones, v, "home"),
                  ),
                )
            : [];
        const ripe = plots.filter(
          (p) =>
            home.read(p) === "wheat" &&
            Number(b.blockAt(p)?.getProperties().age) === 7,
        );
        const vacant = plots.some(
          (p) =>
            ["grass_block", "dirt", "farmland"].includes(
              home.read(p.offset(0, -1, 0)) ?? "",
            ) &&
            (air(home.read(p)) ||
              ["short_grass", "tall_grass", "fern", "large_fern"].includes(home.read(p) ?? "")),
        );
        const fieldWork =
          ripe.length > 0 ||
          (vacant &&
            (s.count("wheat_seeds") > 0 || !unavailable.has("wheat_seeds")));
        const picks = b.inventory
          .items()
          .filter((i) => expeditionPick(i, false)).length;
        action = decide({
          night,
          deep,
          indoors: insideRoom(),
          slots: b.inventory.emptySlotCount(),
          coins: s.count("gold_nugget"),
          torch: s.count("torch"),
          food: mode === "auto" && stockChecked() && noFoodAvailable() ? Math.max(10, b.food) : b.food,
          logs: anyLogs(stock),
          planks: anyPlanks(stock),
          sticks: s.count("stick"),
          coal: s.count("coal") + s.count("charcoal"),
          raw: s.count("raw_iron"),
          ingots: s.count("iron_ingot"),
          diamonds: s.count("diamond"),
          target,
          bench: hasBench(),
          picks,
          stone: s.count("cobblestone"),
        });
        if (
          urgentPick &&
          deep &&
          action !== "hungry" &&
          action !== "store" &&
          fieldData.smelt &&
          Date.now() < fieldData.smelt.dueAt
        ) {
          await delay(500);
          continue;
        }
        const stonePick = b.inventory
        .items()
        .some((i) => expeditionPick(i, false));
      collectingStone = order
        ? !urgentPick && (
            order.item === "cobblestone" ||
            (order.item === "raw_iron" && !stonePick)
          )
        : mode === "auto" && originalPlan && !target &&
          life.needsStone(s.count("cobblestone"));
        if (action !== "hungry" && action !== "store") {
          if (state.diamondOre && diamondPick() && !deep) action = "mine";
          else if (
            needsDiamondRestock(
              deep,
              diamondUpgrade?.[0],
              target?.[0],
              s.count("diamond"),
              diamondUpgrade?.[1] ?? 0,
              bank.diamond ?? 0,
            )
          )
            action = "store";
        }
        const lightResourceAvailable =
          (s.count("coal") > 0 || s.count("charcoal") > 0) &&
          (s.count("stick") > 0 || anyPlanks() >= 2 || anyLogs() > 0);
        if (action === "finish" && order) {
          action = order.item === "diamond" ? "deep" : "mine";
          if (!picks) action = "spare";
          else if (s.count("torch") < (action === "deep" ? 8 : 4) &&
              lightResourceAvailable) action = "lights";
        }
        if (action === "finish" && originalPlan) {
          action = collectingStone ? "mine" : "rebuild";
          if (collectingStone && !picks) action = "spare";
          if (collectingStone && s.count("torch") < 4 &&
              lightResourceAvailable) action = "lights";
        }
        if (mode === "auto" && !urgentGear && !state.diamondOre) {
          if (
            !equipFirst && life.lightingDue() &&
            !deep &&
            b.health >= 16 &&
            b.food >= 12 &&
            s.count("torch") > 4 &&
            b.entity.position.distanceTo(base) < 16 &&
            !s.threat()
          ) {
            action = "perimeter";
            life.lightingChecked(false);
            if (insideRoom()) await leaveRoom();
            await lightHome(4);
            life.lightingChecked(true);
            record("security", action);
            continue;
          }
          const flower = ["poppy", "dandelion"].find((n) => s.count(n) > 0);
          const situation = {
            night,
            deep,
            home: insideRoom(),
            carry: stock,
            bank,
            wood,
            slots: b.inventory.emptySlotCount(),
            lit: !air(home.read(lamp)),
            flowers: !!flower && !!garden(),
            field: fieldWork,
            land: !replacesCabin && zones.estate.length > 0,
            estate: !replacesCabin && (existsSync(runtimePath("estate.json")) || !!plannedHouse()),
            forest: zones.forest.length > 0,
            health: b.health,
            food: b.food,
            meals: mealCount(),
            inventoryKnown: life.inventoryKnown,
            pantryEmpty: life.pantryKnownEmpty(),
            allowRisk: mode === "auto" && stockChecked() && noFoodAvailable(),
            canExplore: !deep && !dusk(b.time.timeOfDay) && !order && !equipFirst &&
              b.time.timeOfDay < 9800 && life.inventoryKnown &&
              (mealCount() < 2 ? Date.now() >= journey.nextFood : Date.now() >= journey.next) &&
              b.inventory.emptySlotCount() >= 3,
            canRelocate: !state.freshMine && (journey.mineFailures >= 2 || risk.status() > 0),
            crops: { planned: state.farm?.length ?? plots.length,
              planted: (state.farm ?? []).filter((p) => home.read(pos(p)) === "wheat").length,
              ripe: ripe.length },
          };
          if (
            !deep &&
            b.entity.position.distanceTo(base) <= 12 &&
            (hasBench() ||
              (s.workbench &&
                home.read(s.workbench) === "crafting_table")) &&
            s.count("wheat") >= 3 &&
            situation.meals < 6 &&
            situation.health >= 14 &&
            situation.slots >= 2 &&
            action !== "hungry" &&
            Date.now() >= bakeAfter
          ) {
            action = "bake";
            home.activity = action;
            bakeAfter = Date.now() + 30000;
            await craft("bread");
            continue;
          }
          let required = action;
          if (
            deep &&
            required === "forge" &&
            fieldData.smelt &&
            Date.now() < fieldData.smelt.dueAt
          ) {
            // The furnace works by itself; keep digging until the batch is ready.
            required = "mine";
            action = "mine";
          }
          const armor = [
            worn("head"),
            worn("torso"),
            worn("legs"),
            worn("feet"),
          ];
          action = life.choose(
            {
              situation,
              required,
              target:
                order?.item ??
                (collectingStone
                  ? "rebuild"
                  : (target?.[0] ?? (replacesCabin ? "rebuild" : undefined))),
              ordered:
                !!order ||
                collectingStone ||
                (replacesCabin && required === "rebuild"),
              picks,
              canMineDiamond: b.inventory
                .items()
                .some((i) => expeditionPick(i, true)),
              armor,
              rebuilt: !!state.rebuilt,
              building: situation.estate && Date.now() >= building && plannedHouse()?.status !== "done",
            },
            JSON.stringify([
              Object.entries(stock).sort(),
              armor,
              Object.entries(bank).sort(),
              life.cuts,
              b.food,
              target?.[0],
              life.mineMemory.caves.size,
              state.rebuilt,
              situation.estate,
              situation.lit,
            ]),
            advisor && !order && !deep
              ? (data) => advisor.campaign({ ...data, goal: home.goal, priorities: home.priorities })
              : undefined,
          );
          const chosen = action;
          if (order?.item === "raw_iron") {
            const anyPick = b.inventory
              .items()
              .some((i) => i.name.endsWith("_pickaxe") && durable(i));
            if (!stonePick) {
              action = s.count("cobblestone") >= 3
                ? "spare"
                : anyPick ? "mine" : "spare";
            } else if (
              collectingStone ||
              (b.health >= 12 && b.food >= 12 && !s.threat() &&
                b.inventory.emptySlotCount() >= 4 && anyPick)
            ) {
              action = "mine";
            }
          }
          const cooldowns = life.status().cooldowns as Record<string, number>;
          // Never turn a blocked order or an empty tool slot into an
          // unrelated iron expedition. Keep the requested mining tier.
          if (
            deep &&
            (action === "store" || action === "audit") &&
            (required === "mine" || required === "deep") &&
            b.inventory.emptySlotCount() >= 4 &&
            !s.count("gold_nugget") &&
            b.inventory.items().some((i) => expeditionPick(i, required === "deep")) &&
            b.health >= 16 && b.food >= 14 && situation.meals > 0
          ) {
            action = (cooldowns[required] ?? 0) > Date.now() ? "defer" : required;
          }
          const trip = state.mineTrip;
          const readyToForge = action === "forge" && target &&
            s.count(target[0].startsWith("iron_") ? "iron_ingot" : "diamond") >= target[1];
          if (trip && deep && !order && !urgentPick && !state.diamondOre &&
              b.health >= 14 && b.food >= 12 && situation.slots >= 4 &&
              s.count("torch") >= 2 && !s.threat() && action !== "hungry" && !readyToForge) {
            const mining = trip.item === "diamond" ? "deep" : "mine";
            if ((cooldowns[mining] ?? 0) <= Date.now() &&
                b.inventory.items().some((i) => expeditionPick(i, mining === "deep")))
              action = mining;
          }
          if (action !== chosen)
            console.log("FIELD_KEEP", chosen, "->", action);
          if (action === "defer") {
            if (replacesCabin && !deep && !s.threat() && home.ready() &&
                mealCount() >= 4 && !dusk(b.time.timeOfDay) && houseReady("deferred-house")) {
              houseDelay("deferred-house", 60000);
              const task = await houseWork();
              if (task) {
                markHouseTask(task);
                previous = home.activity = "rebuild";
                await delay(200);
                continue;
              }
            }
            const fresh = previous !== action;
            const retryAt = life.status().deferredUntil || cooldowns[required] || 0;
            if (fresh)
              record("defer", required, JSON.stringify({
                seconds: Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)),
                avoidedSites: risk.status(),
              }));
            previous = home.activity = action;
            // Home teleports land outside. Use longer pauses for indoor
            // preparation without spending the last fuel or order materials.
            if (
              !deep && b.entity.position.distanceTo(base) <= 12 &&
              watch.ok() && !s.threat()
            ) {
              const task = pauseTask(
                retryAt - Date.now(), insideRoom(), !!order || collectingStone,
                situation.slots, stock,
              );
              // A replacement has no old doorway: entering is a no-op there.
              // Never spin on it without waiting (that flooded the journal).
              if (task === "entry" && !cooldowns.entry && !rebuilding) {
                action = home.activity = "entry";
                await enter();
                if (insideRoom()) {
                  record("safety", "indoor-wait");
                  continue;
                }
              }
              if (task === "reserve" && !cooldowns.reserve) {
                action = home.activity = "reserve";
                const before = s.count("torch");
                await s.craft("torch");
                if (s.count("torch") <= before) throw Error("torch craft failed");
                record("supply", "torch", s.count("torch") - before);
                continue;
              }
            }
            // An ordinary deferral underground stays in the mine instead of
            // turning into a surprise walk home.
            if (fresh && deep && watch.ok() && !s.threat())
              console.log("FIELD_WAIT", required);
            await delay(fresh ? 300 : 1200);
            if (fresh) await delay(900);
            continue;
          }
          // At night without a bed only home work may start: no new mine,
          // exploration or expedition kit check (which would throw and ask
          // for a recovery plan every second).
          if (nightHold && !nightHomeActions.has(action)) {
            await delay(1000);
            continue;
          }
          if (action !== required)
            console.log("LIFE_CHOICE", required, "->", action);
          extra = action !== required ? action : undefined;
          home.activity = action;
          if (action === "new-mine") {
            journey.mineFailures = Math.max(2, journey.mineFailures);
            action = required === "deep" || target?.[0].startsWith("diamond_") ? "deep" : "mine";
            if (state.freshMine) {
              const path = state.freshMine.path.map(pos);
              state.mineTried = [...(state.mineTried ?? []), "new:" + path[0] + ":" + path[1]].slice(-64);
              delete state.freshMine;
              home.save(state);
            }
            record("initiative", "new-mine");
          }
          if (action === "explore") {
            const goal =
              b.food < 15 && mealCount() < 2
                ? "food"
                : replacesCabin
                  ? materialGoal(houseStock()) : "timber";
            if(!goal){houseDelay("house-work",10000);return;}
            await startTrip(goal);
            continue;
          }
          if (action === "plan-house") {
            if (replacesCabin) throw Error("legacy estate superseded");
            if (insideRoom()) await leaveRoom();
            await planHouse();
            record("initiative", "plan-house");
            continue;
          }
          if (action === "lighting" || action === "garden") {
            if (action === "lighting") {
              if (air(home.read(lamp))) {
                await enter();
                await s.place(lamp, "torch");
              } else if (s.count("torch")) await lightHome();
            } else if (flower && garden()) {
              if (insideRoom()) await leaveRoom();
              await s.place(garden()!, flower);
            }
            record("initiative", action);
            continue;
          }
          if (action === "audit") {
            if (deep || b.entity.position.distanceTo(base) > 10)
              await home.returnHome(state);
            await storeGoods(false);
            record("supply", "audit");
            continue;
          }
        }
        if (action === "build" && !replacesCabin && !deep && plannedHouse()?.status === "building" && Date.now() >= building) {
          try {
            record("build", (await workOnHouse()) ?? "idle");
          } catch (error) {
            s.check();
            // Other work, such as mining the stone, goes on in the meantime.
            building = Date.now() + 120000;
            record("blocked", "build", String(error));
            life.failed(action, String(error));
          }
          continue;
        }
        if (
          action === "build" &&
          !replacesCabin &&
          !deep &&
          (!target || target[0].startsWith("diamond_")) &&
          existsSync(runtimePath("estate.json")) &&
          Date.now() >= building
        ) {
          const project = estate(s, zones, wood);
          const next = project.report().next;
          if (next) {
            if (insideRoom() && s.count(next.name))
              await home.returnHome(state);
            record("build", next.phase);
            if (s.count(next.name)) await project.step();
            else if (next.name === "cobblestone")
              await withdraw(
                "cobblestone",
                Math.min(48, project.report().materials.cobblestone),
              );
            else if (
              next.name === wood + "_door" &&
              s.count(wood + "_planks") >= 6
            )
              await craft(next.name);
            else if (
              [wood + "_planks", wood + "_door"].includes(next.name) &&
              s.count(wood + "_log")
            )
              await s.craft(wood + "_planks");
            else if (
              [wood + "_log", wood + "_planks", wood + "_door"].includes(
                next.name,
              )
            )
              await supply("timber");
            else if (next.name === "torch") await supply("lights");
            else if (
              next.name === "glass" &&
              !s.count("sand") &&
              zones.quarry.length
            ) {
              await collectSand(8);
            } else if (
              next.name === "glass" &&
              s.count("sand") &&
              (s.count("coal") ||
                s.count("charcoal") ||
                anyPlanks() > 0 ||
                anyLogs() ||
                s.count("stick") >= 2)
            ) {
              if (b.entity.position.distanceTo(base) > 10)
                await home.returnHome(state);
              await enter();
              if(!rebuilding)await walkInside();
              s.furnaceSite = homeFurnace();
              await s.smelt("glass", "sand");
            } else {
              record("missing", next.name);
              building = Date.now() + 120000;
              life.failed(action, "missing " + next.name);
              continue;
            }
            await delay(250);
            continue;
          }
          building = Number.POSITIVE_INFINITY;
          continue;
        }
        if (action === "hungry") {
          if (selectFood(b)) {
            await s.eat();
            record("supply", "eat");
            continue;
          }
          if (deep || b.entity.position.distanceTo(base) > 10) {
            stopMineTrip("food depleted");
            await home.returnHome(state, "food depleted");
          }
          if (s.count("wheat") >= 3) {
            await craft("bread");
            life.pantryChanged();
            continue;
          }
          if (plots.length && b.health > 10 && !s.threat()) {
            if (insideRoom()) await leaveRoom();
            if (
              await tendWheat(
                farmSkills,
                plots,
                0,
                (p) => home.removePlant(p, farmSkills),
                (k, v) => console.log("FIELD", k, v),
              )
            ) {
              life.pantryChanged();
              continue;
            }
          }
          if (!life.inventoryKnown) {
            home.activity = "audit";
            await storeGoods(false);
            continue;
          }
          if (!life.pantryKnownEmpty()) {
            if ((bank.wheat ?? 0) >= 3) {
              if (await withdraw("wheat", 3, undefined, true)) {
                await craft("bread");
                life.pantryChanged();
                continue;
              }
            }
            const foods = Object.keys(bank).filter(
              (n) => (bank[n] ?? 0) > 0 && food.has(n),
            );
            let got = false;
            for (const name of foods) {
              if (
                await withdraw(
                  name,
                  Math.min(8, bank[name] ?? 1),
                  undefined,
                  true,
                )
              ) {
                got = true;
                break;
              }
            }
            if (got) {
              life.pantryChanged();
              continue;
            }
            life.notePantryEmpty(300000);
          }
          if (
            !night &&
            bestWeapon() &&
            b.health >= emergencyHuntHealth() &&
            Date.now() >= huntAfter &&
            !s.threat()
          ) {
            home.activity = "hunt";
            try {
              await huntAnimals(2, false, emergencyHuntHealth());
              deferHunt(0);
              record("supply", "hunt");
              continue;
            } catch (error) {
              if (/stopped|outside zone/.test(String(error))) throw error;
              deferHunt(120000);
              console.log("HUNT_SKIP", String(error));
            }
          }
          const rawKind = Object.keys(cookedFrom).find((n) => s.count(n) > 0);
          if (rawKind && b.food < 14) {
            const rawItem = b.inventory.items().find((i) => i.name === rawKind);
            if (rawItem) {
              await eatOnce(b, rawItem, () => { s.check(); return !s.threat(); });
              console.log("ATE_RAW", rawKind);
              continue;
            }
          }
          throw Error("food depleted");
        }
        if (
          fieldWork &&
          (mode !== "auto" || action === "farm") &&
          !deep &&
          action !== "store" &&
          (action === "farm" ||
            (s.count("bread") < 6 &&
              !["forge", "bench", "spare", "lights"].includes(action)))
        ) {
          if (
            vacant &&
            !ripe.length &&
            !s.count("wheat_seeds") &&
            !unavailable.has("wheat_seeds")
          ) {
            if (await withdraw("wheat_seeds", 12, undefined, true)) continue;
          }
          deferFarm(20000);
          action = "farm";
        }
        if (
          action === "mine" &&
          !collectingStone &&
          !deep &&
          Date.now() >= picksAfter &&
          b.entity.position.distanceTo(base) <= 12 &&
          b.health >= 14 &&
          b.food >= 12 &&
          !s.threat()
        ) {
          const goodPicks = b.inventory
            .items()
            .filter((i) => i.name.endsWith("pickaxe") && durable(i)).length;
          if (
            goodPicks < 3 &&
            s.count("cobblestone") >= 3 &&
            (s.count("stick") >= 2 || anyPlanks() >= 2 || anyLogs() >= 1)
          ) {
            picksAfter = Date.now() + 30000;
            try {
              await supply("picks");
              record("supply", "picks");
              continue;
            } catch (error) {
              console.log("PICKS_SKIP", String(error));
            }
          }
        }
        if (!collectingStone && !deep && (action === "mine" || action === "deep")) {
          const deficit = shortfall({
            health: b.health,
            food: b.food,
            // One good meal is enough to go down when the hunger bar is full;
            // the old requirement for two portions caused extra hunts at home.
            meals: mealCount() > 0 ? 2 : 0,
            allowRisk: mode === "auto" && (!selectFood(b) || b.food >= 18),
            torches: s.count("torch"),
            minimumTorches: shortRawOrder ? 0 : undefined,
            slots: b.inventory.emptySlotCount(),
            picks: b.inventory.items(),
            deep: action === "deep",
          });
          if (deficit === "storage") action = "store";
          if (deficit === "food") {
            if (s.count("wheat") >= 3) {
              await craft("bread");
              continue;
            }
            // A full hunger bar can still hide an empty expedition pack.
            // ensureKit already checked both chest receipts. Avoid repeatedly
            // opening both chests for a fixed list of absent foods.
            if (selectFood(b) && b.food < 14) {
              await s.eat();
              continue;
            }
            if (ripe.length && !s.threat()) {
              if (insideRoom()) await leaveRoom();
              if (
                await tendWheat(
                  farmSkills,
                  ripe,
                  0,
                  (p) => home.removePlant(p, farmSkills),
                  (k, v) => console.log("FIELD", k, v),
                )
              ) {
                record("supply", "harvest");
                continue;
              }
            }
            if (
              !night &&
              bestWeapon() &&
              !s.threat() &&
              Date.now() >= huntAfter &&
              b.inventory.emptySlotCount() >= 2 &&
              b.health >= 16
            ) {
              deferHunt(120000);
              home.activity = "hunt";
              await huntAnimals(2);
              record("supply", "hunt");
              continue;
            }
            throw Error("restock food before expedition");
          }
          if (deficit === "recover") {
            if (b.food<20 && selectFood(b)) {
              if (!insideRoom()) await enter();
              await s.eat();
              continue;
            }
            throw Error("low health and no food");
          }
          if (deficit === "light") action = "lights";
          if (deficit === "tool") throw Error("no durable pick for expedition");
        }
        if (nightHold && !nightHomeActions.has(action)) {
          await delay(1000);
          continue;
        }
        const stamp = JSON.stringify([
          action,
          stock,
          target?.[0],
          hasBench(),
          cuts,
          b.entity.position.floored().toString(),
          home.life.mineMemory.caves.size,
          faceSkipped.size,
          surveySkipped.size,
        ]);
        stale = stamp === last && action !== "shelter" ? stale + 1 : 0;
        last = stamp;
        if (stale >= 5) throw Error("no progress " + action);
        home.activity = action;
        if (previous !== action) {
          record("step", action);
          previous = action;
        }
        if (action === "shelter") {
          await delay(500);
        } else if (action === "planks") {
          const sp = logSpecies();
          if (!sp) throw Error("no logs for planks");
          s.wood = sp;
          await s.craft(sp + "_planks");
        } else if (action === "mine" || action === "deep") {
          if (mode === "auto") {
            const item = collectingStone ? "cobblestone" : action === "mine" ? "raw_iron" : "diamond";
            if (!state.mineTrip && !order && !urgentPick && !state.diamondOre && target) {
              const available = life.inventoryKnown ? spendable() : {};
              const countAvailable = (name: string) => (stock[name] ?? 0) + (available[name] ?? 0);
              const plannedGear = remaining(countAvailable, worn).filter(([name]) =>
                !name.startsWith("diamond_") || diamondEnabled);
              const budget = supplyPlan(constructionOnly ? [target] : plannedGear, countAvailable);
              const deficit = item === "cobblestone" ? 0 : budget[item];
              const count = tripStock({ item }, stock);
              const capacity = Math.max(0, b.inventory.emptySlotCount() - 3) * 64;
              if (deficit > 0 && capacity > 0) {
                const now = Date.now();
                state.mineTrip = {
                  goal: home.goal, item, best: count,
                  target: count + Math.min(deficit, capacity), startedAt: now, lastYieldAt: now,
                };
                home.save(state);
                record("expedition-start", item, state.mineTrip.target);
                if (!deep) {
                  const restocked = await ensureKit(false);
                  if (restocked) {
                    record("supply", restocked);
                    continue;
                  }
                }
              }
            }
            const count = state.mineTrip?.item === item ? mineCargo() : s.count(item);
            const strategy = life.miningStrategy(item, count, "relocate");
            if (strategy === "relocate") {
              record("no-yield", action, item);
              journey.mineFailures++;
              if (state.freshMine) {
                const path = state.freshMine.path.map(pos);
                state.mineTried = [...(state.mineTried ?? []), "new:" + path[0] + ":" + path[1]].slice(-64);
                delete state.freshMine;
                home.save(state);
              }
              preferBranches = false;
              if (order && orderFailure(order, saveOrder)) return;
              const trip = state.mineTrip;
              if (trip && Date.now() - Math.max(trip.lastYieldAt, trip.routeStartedAt ?? 0) >= 600000) {
                if (atMineDepth()) {
                  if (await leaveBlockedMine()) continue;
                  report("blocked", "Mining route exhausted without yield; quota retained");
                  return;
                }
                trip.routeStartedAt = Date.now();
                home.save(state);
              }
            } else {
              if (!preferBranches && strategy === "branches") record("reroute", action, item);
              preferBranches = strategy === "branches";
            }
          }
          if (insideRoom()) await leaveRoom();
          if (await mine(action === "deep" ? "diamond" : "iron")) {
            if (fieldData.smelt && Date.now() < fieldData.smelt.dueAt) {
              console.log(
                "FIELD_SMELT_ONLY",
                Math.max(0, fieldData.smelt.dueAt - Date.now()),
              );
              await delay(1200);
              continue;
            }
            const reason = "No reachable mining face after trying alternate routes";
            record("blocked", action, reason);
            if (order) {
              orderFailure(order, saveOrder);
            } else {
              life.failed(action, reason);
              report("blocked", reason);
            }
            return;
          }
        } else {
          if (deep && action === "spare") {
            try {
              if (await fieldForge(["stone_pickaxe", 3, null])) {
                record("supply", "field spare pick");
                continue;
              }
            } catch (error) {
              s.check();
              console.log("FIELD_SPARE_SKIP", failureDetail(error));
            }
          }
          if (action === "forge" && deep) {
            const trip = state.mineTrip;
            const before = trip ? mineCargo() : 0;
            try {
              if (await fieldForge(target)) {
                if (trip) {
                  const spent = Math.max(0, before - mineCargo());
                  if (spent) {
                    trip.target = Math.max(0, trip.target - spent);
                    trip.best = Math.max(0, trip.best - spent);
                    home.save(state);
                    report("progress", `Forged ${target?.[0]} in the mine`);
                  }
                }
                record("supply", "field-forge");
                continue;
              }
            } catch (error) {
              s.check();
              console.log("FIELD_FORGE_SKIP", String(error));
              if (trip && !urgentPick && b.health >= 14 && b.food >= 12 &&
                  b.inventory.items().some((i) => expeditionPick(i, trip.item === "diamond"))) {
                life.failed("forge", error);
                continue;
              }
            }
          }
          if (deep && action === "lights" && (s.count("coal") || s.count("charcoal")) &&
              await fieldSticks(1)) {
            const before = s.count("torch");
            await s.craft("torch");
            if (s.count("torch") > before) {
              record("supply", "field torches");
              continue;
            }
          }
          if (action !== "timber" && action !== "planks" &&
              (b.entity.position.distanceTo(base) > 10 || b.entity.position.y < base.y - 7))
            await home.returnHome(state, action);
          if (action === "store" || action === "finish") {
            await storeGoods(!target);
            if (action === "finish") {
              record("complete", action);
              report("waiting", "Current workshop objectives supplied");
              return;
            }
          } else if (action === "rebuild") {
            if (replacesCabin) {
              const task = await houseWork();
              if (task) {
                markHouseTask(task);
                await delay(200);
                continue;
              }
              record("project", houseProject.id, houseProject.phase);
              console.log("HOUSE_PROJECT", JSON.stringify(houseProject));
              return;
            }
            if (state.rebuilt) {
              await storeGoods(false);
            } else {
              const buildWood = buildWoodChoice();
              const renovation = rebuildPlan(
                state.site.base,
                state.job.plan!,
                buildWood,
              );
              const missing = renovation.plan.filter(
                (c) => home.read(pos(c.at)) !== c.name,
              );
              const gather = renovationNeeds(missing, buildWood, s.count);
              const glassNeed = gather.glass ?? 0;
              if (glassNeed > 0) {
                if ((bank.glass ?? 0) > 0 && (await withdraw("glass", glassNeed, undefined, true)))
                  continue;
                if (s.count("sand") < glassNeed) {
                  if ((bank.sand ?? 0) > 0 && (await withdraw("sand", glassNeed, undefined, true)))
                    continue;
                  if (!zones.quarry.length)
                    throw Error("rebuild needs sand and reviewed quarry");
                  await collectSand(glassNeed);
                  record("supply", "sand");
                  continue;
                }
                if (
                  !s.count("coal") &&
                  !s.count("charcoal") &&
                  !anyPlanks() &&
                  !anyLogs() &&
                  !s.count("stick")
                )
                  throw Error("rebuild glass needs fuel");
                if (b.entity.position.distanceTo(base) > 10)
                  await home.returnHome(state);
                await enter();
                if(!rebuilding)await walkInside();
                await emptyHand();
                s.furnaceSite = homeFurnace();
                await s.smelt("glass", "sand");
                record("supply", "glass");
                continue;
              }
              const neededLog = Object.entries(gather).find(([name]) =>
                name.endsWith("_log"),
              );
              if (neededLog) {
                const [logName, qty] = neededLog;
                const species = logName.slice(0, -4);
                const planks = species + "_planks";
                const plankNeed = missing.filter(c => c.name === planks).length - s.count(planks);
                if (plankNeed > 0 && (bank[planks] ?? 0) > 0 &&
                    !unavailable.has(planks) && await withdraw(planks, plankNeed, undefined, true)) {
                  record("supply", planks);
                  continue;
                }
                if (
                  (bank[logName] ?? 0) > 0 &&
                  (await withdraw(
                    logName,
                    Math.min(qty, bank[logName] ?? qty),
                    undefined,
                    true,
                  ))
                ) {
                  record("supply", logName);
                  continue;
                }
                if (insideRoom()) await leaveRoom();
                else if (b.entity.position.y < base.y) await home.returnHome(state);
                await harvestTree(species);
                record("supply", logName);
                continue;
              }
              const neededDoor = Object.entries(gather).find(([name]) =>
                name.endsWith("_door"),
              );
              if (neededDoor) {
                const [doorName, qty] = neededDoor;
                if (
                  (bank[doorName] ?? 0) > 0 &&
                  (await withdraw(
                    doorName,
                    Math.min(qty, bank[doorName] ?? qty),
                    undefined,
                    true,
                  ))
                ) {
                  record("supply", doorName);
                  continue;
                }
                throw Error("rebuild needs " + doorName);
              }
              if (gather.cobblestone) {
                if (
                  !unavailable.has("cobblestone") &&
                  (await withdraw("cobblestone", gather.cobblestone, undefined, true))
                ) {
                  record("supply", "cobblestone");
                  continue;
                }
                if (
                  mode !== "auto" && (!picks ||
                  s.count("torch") < 4 ||
                  b.food < 14 ||
                  b.inventory.emptySlotCount() < 4)
                )
                  throw Error("restock before collecting building stone");
                if (mode === "auto") {
                  life.reserveStone(s.count("cobblestone"), gather.cobblestone);
                  record("reserve", "cobblestone", gather.cobblestone);
                } else {
                  if (insideRoom()) await leaveRoom();
                  await mine("iron");
                }
                continue;
              }
              const remainingSeconds = Math.max(
                1,
                Math.min(300, Math.floor((until - Date.now()) / 1000)),
              );
              await rebuildMod("work", remainingSeconds, buildWood);
              record("step", state.rebuilt ? "rebuilt" : "rebuild-progress");
              continue;
            }
          } else if (action === "timber" && !extra && !deep &&
              b.entity.position.distanceTo(base) <= 12) {
            let took = false;
            for (const w of woodSpecies) {
              if (
                (bank[w + "_log"] ?? 0) > 0 &&
                (await withdraw(w + "_log", Math.min(4, bank[w + "_log"] ?? 1), undefined, true))
              ) {
                took = true;
                break;
              }
            }
            if (took) continue;
            if (
              !s.count("coal") &&
              !s.count("charcoal") &&
              (bank.coal ?? 0) > 0 &&
              (await withdraw("coal", 4, undefined, true))
            )
              continue;
            for (const w of woodSpecies) {
              if (
                s.count("stick") < 2 &&
                s.count(w + "_planks") < 2 &&
                (bank[w + "_planks"] ?? 0) > 0 &&
                (await withdraw(w + "_planks", 8, undefined, true))
              ) {
                took = true;
                break;
              }
            }
            if (took) continue;
            await supply(action);
          } else if (action === "forge") await forge(target);
          else if (action === "withdraw") await withdraw("cobblestone", 6);
          else if (action === "bench") {
            if (!s.count("crafting_table")) {
              if (anyPlanks() < 4) {
                if (!(await ensurePlanks(4)))
                  throw Error("need wood for crafting table");
              }
              s.wood = plankSpecies() ?? wood;
              await s.craft("crafting_table");
            } else if(rebuilding)await relocateServices();
            else await place(benchSite, "crafting_table");
          } else if (action === "farm") {
            if (await farmWork()) deferFarm(0);
            else deferFarm(20000);
          } else await supply(action);
        }
        failures = 0;
        threatFails = 0;
        await delay(200);
      } catch (error) {
        if (home.halted || !home.ready()) break;
        if (!watch.ok()) {
          const beforeRetreat = b.entity.position.clone();
          await watch.resolve();
          if (!watch.ok() && watch.reflex()) {
            // A local reflex owns movement until it clears. Yield to physics
            // and network ticks rather than spinning on a resolved promise.
            await delay(200);
            continue;
          }
          if (watch.escaped()) {
            record("retreat", action, "environmental emergency");
            await delay(1500);
            if (
              home.halted ||
              !home.ready() ||
              ++retreats > 3 ||
              inside(s.z.travel, b.entity.position)
            )
              throw Error("retreat limit or unconfirmed spawn");
            home.away = true;
            if (journey.trip) journey.trip.returning = true;
            watch.reset();
            await home.returnHome(state);
          } else if (
            !watch.ok() &&
            b.entity.position.distanceTo(beforeRetreat) < 0.75 &&
            ++threatFails >= 2 &&
            (b.health <= 8 || Object.values(b.entities).some((mob) =>
              mob.isValid && mob.name === "creeper" &&
              mob.position.distanceTo(b.entity.position) <= 3))
          ) {
            // A creeper or other threat can pin us at the end of a narrow
            // stair tunnel where local walking has no safe path. Treat that
            // as an extreme trap, leave via spawn and come back home safely.
            console.log("TRAPPED_RETREAT", action, xyz(b.entity.position));
            record("retreat", action, "trapped by threat");
            home.away = true;
            home.emergencyRetreat();
            await delay(2200);
            watch.reset();
            threatFails = 0;
            home.life.danger();
            if (home.ready() && !inside(s.z.travel, b.entity.position)) {
              try {
                await home.returnHome(state);
              } catch (retreatError) {
                console.log("TRAPPED_HOME_SKIP", String(retreatError));
              }
            }
          } else if (b.entity.position.distanceTo(beforeRetreat) >= 0.75) {
            threatFails = 0;
          }
          continue;
        }
        if (journey.trip && action.startsWith("scout-")) {
          const trip = journey.trip;
          if (!trip.prepared) {
            journey.trip = undefined;
            journey.next = Date.now() + 90000;
          } else if (!trip.returning) {
            trip.failures++;
            trip.dest = destination(base, journey.round + trip.failures, 980, []);
            trip.best = Infinity;
          }
        }
        record("blocked", action, String(error));
        console.log("BLOCKED", String(error));
        if (mode === "auto") life.failed(action, error);
        if (await tryRecover(action, error)) {
          failures = 0;
          stale = 0;
          await delay(200);
          continue;
        }
        if (["mine", "deep"].includes(action) && !/food|pick|torch|fuel/i.test(String(error))) journey.mineFailures++;
        if (order && ["mine", "deep"].includes(action) &&
            !/food|pick|torch|fuel/i.test(String(error)) &&
            orderFailure(order, saveOrder)) return;
        if (action === "hungry") {
          await delay(250);
          continue;
        }
        if (extra && extra !== "shelter" && extra !== "store" && stale < 5) {
          building = Date.now() + 90000;
          await delay(800);
          continue;
        }
        if (++failures >= 3 || stale >= 5) throw error;
        await delay(1000);
      }
    }
    record(home.halted ? "halt" : "budget", "auto", home.life.status().goal || "");
  }

  const restricted = (msg: string, kind: string) => {
    if (kind === "system" && denied(msg)) {
      console.log("LAND_DENIED");
      home.halt();
    }
  };
  b.on("messagestr", restricted);
  b.on("death", home.onDeath);
  const { guard } = await import("./defense.ts?revision=" + statSync(new URL("./defense.ts", import.meta.url)).mtimeMs);
  const watch = guard(
    b,
    () =>
      !manualGuardOff &&
      !home.halted &&
      home.ready() &&
      inside(s.z.travel, b.entity.position),
    () => {
      home.away = true;
      home.emergencyRetreat();
    },
    (p: Vec3) => inside(s.z.travel, p),
    (info: import("./defense.ts").ThreatInfo) => {
      if (journey.trip && info.action === "escape") {
        const t = journey.trip;
        t.failures++;
        t.dest = destination(base, journey.round + t.failures, 980, []);
        t.best = Infinity;
        if (t.failures >= 3 || b.health <= 4) t.returning = true;
      }
      if (info.action === "escape" && b.entity.position.y < base.y - 7) {
        const encounters = home.life.mineEscape(b.entity.position.floored());
        journey.mineFailures++;
        if (state.freshMine && encounters >= 2) {
          const path = state.freshMine.path.map(pos);
          state.mineTried = [...(state.mineTried ?? []), "new:" + path[0] + ":" + path[1]].slice(-64);
          delete state.freshMine;
          home.save(state);
        }
        record("avoid", home.activity || "assess", encounters);
      }
      if (b.entity.position.distanceTo(base) < 20) home.life.danger();
      console.log("THREAT", JSON.stringify(info));
      record("threat", home.activity || "assess", JSON.stringify(info));
    },
    () => !safeWork,
    {
      supervisor: home.supervisor,
      // A fall-clutch placement can consume a house material and leave a
      // stray block inside the structure while a placement holds its item.
      allowBlockClutch: () => safeWork === 0,
      shelter: async (target: { position?: Vec3 } | undefined) => {
        // A mob that got inside cannot be escaped by teleporting back home;
        // open the door so the normal escape path can leave the house.
        if (target?.position && insideRoomAt(target.position)) {
          if (insideRoom()) await openDoorInside();
          return false;
        }
        if (!dusk(b.time.timeOfDay)) return false;
        const hidden = await shelterAtHome();
        if (hidden) {
          console.log("SHELTER_HOME", xyz(b.entity.position), b.time.timeOfDay);
          record("safety", "shelter");
        }
        return hidden;
      },
    },
  );
  const stopObservingDrops = observeLatePickups(b, (name) =>
    console.log("ORE_LATE_PICKUP", name));
  const original = s.guard;
  s.guard = () => original() && watch.ok();
  const refreshStations = () => {
    const stations = stationSites(pos(state.site.marker), home.read);
    const known=state.workbenchAt && pos(state.workbenchAt);
    s.workbench = known && home.read(known)==="crafting_table" ? known : home.read(benchSite)==="crafting_table" ? benchSite : stations.bench;
    s.furnaceSite = state.kilnAt ? pos(state.kilnAt) : homeFurnace();
    if(rebuilding && home.read(furnaces[1])!=="furnace" && home.read(furnaces[0])==="furnace")
      furnaces[1]=furnaces[0];
  };
  async function lightHome(reserve = 0) {
    if (!s.count("torch")) {
      console.log("LIGHT_HOME", 0, "no torches");
      return;
    }
    if (b.entity.position.distanceTo(pos(state.site.marker)) > 24)
      await home.returnHome(state);
    refreshStations();
    const torchIds = [
      b.registry.blocksByName.torch?.id,
      b.registry.blocksByName.wall_torch?.id,
    ].filter((id): id is number => id != null);
    const [mx, , mz] = state.site.marker;
    const footprint = rebuilding ? state.farmExclusion : undefined;
    const fixed = [
      pos(state.site.marker),
      ...(state.bed ? [pos(state.bed)] : []),
      benchSite,
      ...chests,
      ...furnaces,
      door,
      door.offset(0, 0, -1),
    ];
    const spots: Vec3[] = [];
    for (let x = mx - 8; x <= mx + 8; x++)
      for (let z = mz - 8; z <= mz + 8; z++) {
        let spot: Vec3 | undefined;
        for (let y = base.y + 1; y >= base.y - 4; y--) {
          const floor = home.read(new Vec3(x, y, z));
          if (!floor || air(floor) || floor === "water" || floor === "lava")
            continue;
          const p = new Vec3(x, y + 1, z);
          if (
            !air(home.read(p)) ||
            !air(home.read(p.offset(0, 1, 0))) ||
            !air(home.read(p.offset(0, 2, 0)))
          )
            continue;
          if (!inside(s.z.build, p) || !permitted(zones, p, "home")) continue;
          spot = p;
          break;
        }
        if (!spot || (footprint && nearHouse(spot,footprint,0))) continue;
        if (
          fixed.some((f) => f.equals(spot) || f.equals(spot.offset(0, -1, 0)))
        )
          continue;
        spots.push(spot);
      }
    spots.sort(
      (a, c) =>
        a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
    );
    const placed: Vec3[] = [];
    let added = 0;
    for (const p of spots) {
      if (added >= 12 || s.count("torch") <= reserve) break;
      if ((b.blockAt(p)?.light ?? 0) >= 8) continue;
      const near = torchIds.length
        ? b.findBlocks({
            point: p,
            matching: torchIds,
            maxDistance: 6,
            count: 1,
          })
        : [];
      if (near.length || placed.some((q) => q.distanceTo(p) < 6)) continue;
      try {
        s.check();
        await s.place(p, "torch");
        if (!["torch", "wall_torch"].includes(home.read(p) ?? ""))
          throw Error("torch unconfirmed");
        placed.push(p);
        added++;
        console.log("TORCH_HOME", xyz(p));
      } catch (error) {
        if (!watch.ok() || home.halted) throw error;
        console.log("TORCH_HOME_SKIP", xyz(p), String(error));
      }
    }
    console.log("LIGHT_HOME", added, s.count("torch"));
  }
  async function runCampaignCommand() {
    if (!inside(s.z.travel, b.entity.position)) {
      await home.returnHome(state);
      refreshStations();
    }
    if (mode === "house") {
      if (replacesCabin) throw Error("a configured house project is already selected");
      return await houseOrder(seconds);
    }
    if (mode === "estate" || mode === "smithy") {
      if (insideRoom()) await leaveRoom();
      const project =
        mode === "smithy"
          ? works(s, zones, smithyFile)
          : estate(s, zones, wood);
      const end = Date.now() + seconds * 1000;
      try {
        while (Date.now() < end && !home.halted && !isNight(b.time.timeOfDay)) {
          s.check();
          if (b.food < 16) await s.eat();
          if (b.food < 10) throw Error("food depleted");
          if (!s.threat()) await home.greet?.();
          s.check();
          if (
            mode === "estate" &&
            project.report().next?.name === wood + "_planks" &&
            !s.count(wood + "_planks") &&
            s.count(wood + "_log")
          ) {
            await s.craft(wood + "_planks");
            continue;
          }
          if (await project.step()) break;
          await delay(250);
        }
      } finally {
        console.log("ESTATE", project.report());
      }
      return;
    }
    if (mode === "pickup") {
      const drop = b.nearestEntity(
        (e) =>
          e.name === "item" &&
          e.getDroppedItem()?.name === "raw_iron" &&
          e.position.distanceTo(b.entity.position) < 3,
      );
      if (drop) await walk(drop.position.floored(), 1);
      await delay(800);
      return;
    }
    if (mode === "faces") {
      const spots = b.findBlocks({
        matching: ["iron_ore", "coal_ore"].map(
          (n) => b.registry.blocksByName[n].id,
        ),
        maxDistance: 32,
        count: 30,
        useExtraInfo: (block) => {
          const p = block.position;
          return (
            Math.abs(p.x - state.site.marker[0]) <= 20 &&
            Math.abs(p.z - state.site.marker[2]) <= 8 &&
            p.y <= 58 &&
            [
              [1, 0],
              [-1, 0],
              [0, 1],
              [0, -1],
            ].some(
              ([x, z]) =>
                air(home.read(p.offset(x, 0, z))) &&
                air(home.read(p.offset(x, 1, z))),
            )
          );
        },
      });
      console.log(
        "VISIBLE FACES",
        spots.slice(0, 12).map((t) => [xyz(t), home.read(t)]),
        b.time.timeOfDay,
        b.inventory
          .items()
          .filter((i) => i.name.endsWith("pickaxe"))
          .map((i) => [i.name, i.durabilityUsed]),
      );
      return;
    }
    if (mode === "enter") return await enter();
    if (mode === "light-home" || mode === "lamps") return await lightHome();
    if (mode === "store") {
      if (b.entity.position.y < base.y) await home.returnHome(state, "store cargo");
      const stored = await storeGoods();
      report(stored ? "complete" : "blocked", stored
        ? "Storage and inventory verified" : "Storage inaccessible or still full");
      return;
    }
    if (["mine", "deep", "cave"].includes(mode)) {
      if (insideRoom()) await leaveRoom();
      if (b.inventory.emptySlotCount() <= 2)
        throw Error("inventory almost full; run store first");
      const end = Date.now() + seconds * 1000;
      while (
        !home.halted &&
        Date.now() < end &&
        b.inventory.emptySlotCount() > 2 &&
        (s.count("raw_iron") < 33 || !!state.diamondOre)
      ) {
        try {
          if (!diamondPick() && (state.diamondOre || mode === "deep")) {
            await campaign("pick");
            if (!diamondPick() || Date.now() >= end || home.halted) break;
          }
          if (!state.diamondOre && readyDiamondGear()) {
            await campaign("diamondGear");
            if (Date.now() >= end || home.halted) break;
          }
          if (await mine(mode === "deep" ? "diamond" : "iron", mode === "cave")) {
            if (mode !== "cave" && Date.now() < deadline)
              report("blocked", "No reachable mining face after trying alternate routes");
            break;
          }
        } catch (error) {
          if (!watch.ok() && !watch.escaped() && !home.halted && home.ready()) {
            await watch.resolve();
            if (watch.ok()) continue;
          }
          throw error;
        }
      }
      return;
    }
    if (mode === "forge") {
      if (b.entity.position.y < base.y) await home.returnHome(state);
      refreshStations();
      const end = Date.now() + seconds * 1000;
      while (!home.halted && Date.now() < end) {
        s.check();
        if (await forge()) break;
        await delay(400);
      }
      return;
    }
    if (mode === "copper") {
      if (b.entity.position.y < base.y) await home.returnHome(state);
      await enter();
      if(!rebuilding)await walkInside();
      await emptyHand();
      s.furnaceSite = homeFurnace();
      if (!s.count("raw_copper"))
        throw Error("need copper for smelting");
      await s.smelt("copper_ingot", "raw_copper");
      return;
    }
    if (
      ["lights", "torches", "timber", "oak", "spare", "picks", "sand"].includes(
        mode,
      )
    )
      return await supply(mode);
    if (["auto", "kit", "farm", "maintain"].includes(mode)) return await campaign();
    if (mode !== "run") throw Error("unknown mode");
    const until = Date.now() + seconds * 1000;
    while (!home.halted && Date.now() < until) {
      s.check();
      if (b.food < 16) await s.eat();
      if (b.food < 8) throw Error("low food");
      if (await step()) break;
      await delay(350);
    }
  }
  try {
    return await dispatch();
  } catch (error) {
    if (
      mode !== "auto" &&
      !watch.ok() &&
      !watch.escaped() &&
      !home.halted &&
      home.ready()
    )
      await watch.resolve();
    throw error;
  } finally {
    b.off("messagestr", restricted);
    b.off("death", home.onDeath);
    stopObservingDrops();
    watch.close();
    console.log(
      "WORKSHOP",
      xyz(b.entity.position),
      b.health,
      b.food,
      inventory(b),
    );
  }
}
