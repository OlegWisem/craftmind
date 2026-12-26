import { setTimeout as delay } from "node:timers/promises";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";
import type { ControlSupervisor } from "./supervisor.ts";
import { checkBuilder, reachHouseBlock } from "./house-approach.ts";
import { removableSupport } from "./house-scaffold.ts";
import type { HomesteadBot } from "./homestead.ts";

import type { Vec3 } from "vec3";
import { air, house, inside, pos, xyz, type Box, type Point } from "./world.ts";
import type { Decision } from "./brain.ts";
import type { HouseLayout } from "./house.ts";
import type { HouseReader, Site } from "./house-site.ts";

export function nearHouse(p: Vec3, bounds: Box, buffer = 3) {
  return (
    p.x >= bounds[0] - buffer &&
    p.x <= bounds[3] + buffer &&
    p.z >= bounds[2] - buffer &&
    p.z <= bounds[5] + buffer
  );
}

// Reconstruct the *old* building, including rooms which should now be air.
// Never grant demolition rights on the basis of a species or a bounding box.
export function cabinRemains(
  layout: HouseLayout,
  site: Site,
  reader: HouseReader,
  base: Point,
  plan: Decision,
  timber: boolean,
) {
  if (
    !layout.project.replaceOldCabin ||
    plan.action !== "build" ||
    plan.width !== 5 ||
    plan.length !== 7 ||
    plan.roof !== "stepped" ||
    !inside(layout.bounds, pos(base).offset(0, 1, 0))
  )
    throw Error("unconfirmed cabin geometry");
  const expected = new Map(layout.cells.map((c) => [c.at.join(), c.name]));
  const original = house(base, plan, timber);
  for (const height of [1, 2])
    original.push({
      at: xyz(pos(base).offset(2, height, 0)),
      name: plan.wood + "_door",
    });
  const [x0, z0, x1, z1] = layout.project.plot.knownHorizontalBounds;
  return original
    .filter(({ at, name }) => {
      const [x, , z] = at;
      const block = reader.readAt(at);
      if (
        !block ||
        !site.allowed(pos(at)) ||
        x < x0 ||
        x > x1 ||
        z < z0 ||
        z > z1
      )
        throw Error("unloaded or forbidden cabin cell " + at);
      return block.name === name && expected.get(at.join()) !== name;
    })
    .sort((a, b) => b.at[1] - a.at[1]);
}

export function farmRemains(
  plots: Point[],
  bounds: Box,
  site: Site,
  reader: HouseReader,
) {
  return plots.filter((at) => {
    const p = pos(at);
    if (!nearHouse(p, bounds)) return false;
    const ground = p.offset(0, -1, 0);
    if (!site.allowed(ground) || !site.allowed(p)) return false;
    const crop = reader.readAt(at),
      soil = reader.readAt(xyz(ground));
    if (!crop || !soil) throw Error("unloaded old plot " + at);
    return (
      soil.name === "farmland" && (crop.name === "wheat" || air(crop.name))
    );
  });
}

type Home = ReturnType<HomesteadBot["load"]>;

export async function clearSite(job: {
  home: HomesteadBot;
  state: Home;
  s: Skills;
  reader: HouseReader;
  layout: HouseLayout;
  site: Site;
  halted: () => boolean;
  cooldowns: Map<string, number>;
  deadline: number;
  dirt: () => Promise<boolean>;
  supervisor?: ControlSupervisor;
}) {
  const { home, state, s, reader, layout, site, halted, cooldowns } = job;
  const b = s.b,
    base = state.site.base;
  return await withControlLease(
    b,
    job.supervisor ?? s.supervisor ?? supervisorForBot(b),
    async (lease) => {
  const check = () => checkBuilder(s, halted);
  check();
  if (
    !state.claimed ||
    !state.respawn ||
    !state.bed ||
    !home.read(pos(state.bed))?.endsWith("_bed") ||
    !state.job.plan ||
    state.job.plan.wood !== state.site.wood ||
    state.job.base?.join() !== base.join()
  )
    throw Error("check cabin and respawn before clearance");
  const shell = () =>
    cabinRemains(layout, site, reader, base, state.job.plan!, !!state.timber);
  const old = shell();
  const floor = (at: Point) => at[1] === base[1];
  const plots = farmRemains(state.farm ?? [], layout.bounds, site, reader);
  const work = [
    ...old.filter((c) => !floor(c.at)),
    ...plots.map((at) => ({
      at: xyz(pos(at).offset(0, -1, 0)),
      name: "farmland",
    })),
    ...old.filter((c) => floor(c.at)),
  ];
  const fill = async () => {
    if (!state.siteFill) return;
    const p = pos(state.siteFill);
    if (
      !site.allowed(p) ||
      !inside(s.z.build, p) ||
      !(
        state.farm?.some(
          (at) =>
            nearHouse(pos(at), layout.bounds) &&
            pos(at).offset(0, -1, 0).equals(p),
        ) ||
        house(base, state.job.plan!, !!state.timber).some(
          (c) => floor(c.at) && pos(c.at).equals(p),
        )
      )
    )
      throw Error("unapproved site fill");
    if (air(home.read(p))) {
      if (!(await job.dirt())) throw Error("need dirt to restore ground");
      check();
      await s.place(p, "dirt");
    }
    if (!/^(dirt|grass_block)$/.test(home.read(p) ?? ""))
      throw Error("site fill unconfirmed " + p);
    delete state.siteFill;
    home.save(state);
  };
  // A disconnect can leave the intent on disk before the first dig packet.
  if (
    state.siteFill &&
    work.some(
      (c) =>
        c.at.join() === state.siteFill!.join() &&
        (c.name === "farmland" || floor(c.at)) &&
        home.read(pos(c.at)) === c.name,
    )
  ) {
    delete state.siteFill;
    home.save(state);
  }
  await fill();
  let dug = 0,
    failed = 0;
  for (const { at, name } of work) {
    if (dug >= 12 || Date.now() > job.deadline) break;
    const p = pos(at),
      crop = p.offset(0, 1, 0);
    const key = "clear:" + at.join();
    if ((cooldowns.get(key) ?? 0) > Date.now() || home.read(p) !== name)
      continue;
    const replace = name === "farmland" || floor(at);
    const safe = () =>
      removableSupport(p, reader.readAt, [
        b.entity.position,
        ...Object.values(b.entities)
          .filter((e) => e.isValid && (e.type === "player" || e.type === "mob"))
          .map((e) => e.position),
      ]);
    // Do not open a hole into water, a cave, or below an occupied station.
    if (
      replace &&
      (!inside(s.z.build, p) ||
        b.blockAt(p.offset(0, -1, 0))?.boundingBox !== "block" ||
        (!air(home.read(crop)) &&
          !(name === "farmland" && home.read(crop) === "wheat")))
    )
      continue;
    try {
      check();
      if (replace && !s.count("dirt") && !(await job.dirt())) continue;
      const allowed = (feet: Vec3) => site.stand(feet) && !feet.equals(crop);
      if (name === "farmland" && home.read(crop) === "wheat") {
        await reachHouseBlock(s, crop, allowed, halted, () => true, true, true);
        const wheat = b.blockAt(crop);
        if (
          wheat?.name !== "wheat" ||
          !b.canDigBlock(wheat) ||
          home.read(p) !== name
        )
          continue;
        check();
        lease?.check();
        await runControlAction(b, () => b.dig(wheat, true), { cleanup: "dig" });
        await runControlAction(b, () => delay(250), { cleanup: "dig" });
      }
      await reachHouseBlock(
        s,
        p,
        allowed,
        halted,
        () => true,
        true,
        true,
      );
      lease?.check();
      const axe = b.inventory.items().find((i) => i.name.endsWith("_axe"));
      if (axe && !replace)
        await runControlAction(b, () => b.equip(axe, "hand"), {
          cleanup: "use",
        });
      const block = b.blockAt(p);
      if (
        !block ||
        block.name !== name ||
        !b.canDigBlock(block) ||
        !safe() ||
        (replace && !air(home.read(crop)))
      )
        continue;
      check();
      lease?.check();
      if (replace) {
        state.siteFill = at;
        home.save(state);
      }
      await runControlAction(b, () => b.dig(block, true), { cleanup: "dig" });
      await runControlAction(b, () => delay(250), { cleanup: "dig" });
      if (!air(home.read(p))) throw Error("unconfirmed demolition");
      dug++;
      await fill();
    } catch (error) {
      if (error instanceof Error && error.name === "ControlStaleError")
        throw error;
      lease?.check();
      if (state.siteFill && home.read(p) === name) {
        delete state.siteFill;
        home.save(state);
      }
      check();
      if (state.siteFill) throw error;
      failed++;
      cooldowns.set(key, Date.now() + 60000);
      console.log("CLEAR_SKIP", at, String(error).slice(0, 120));
    }
  }
  const left = shell();
  const remaining = left.filter((c) => !floor(c.at)).length;
  state.cabinCleared = remaining === 0;
  const farm = state.farm ?? [];
  state.farm = farm.filter(
    (at) =>
      !nearHouse(pos(at), layout.bounds) ||
      !home.read(pos(at).offset(0, -1, 0)) ||
      home.read(pos(at).offset(0, -1, 0)) === "farmland",
  );
  home.save(state);
  const report = {
    dug,
    failed,
    remaining,
    foundation: left.length - remaining,
    plots: farmRemains(state.farm, layout.bounds, site, reader).length,
  };
  console.log("SITE_CLEARANCE", JSON.stringify(report));
  return report;
    },
    { category: "dig", label: "clear-site" },
  );
}
