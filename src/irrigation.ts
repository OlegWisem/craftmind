import pf from "mineflayer-pathfinder";
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import type { Vec3 } from "vec3";
import { directions } from "./land.ts";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";
import type { ControlSupervisor } from "./supervisor.ts";
import { air, inside, xyz } from "./world.ts";

const source = (b: Bot, p: Vec3) => {
  const block = b.blockAt(p);
  return block?.name === "water" && Number(block.getProperties().level) === 0;
};

function renewable(s: Skills, p: Vec3) {
  const b = s.b;
  const allowed = (v: Vec3) =>
    inside(s.z.build, v) && s.canChange?.(v) !== false;
  const bottom = p.offset(0, -1, 0);
  return (
    allowed(p) &&
    allowed(bottom) &&
    source(b, p) &&
    air(s.read(p.offset(0, 1, 0))) &&
    (b.blockAt(bottom)?.boundingBox === "block" || source(b, bottom)) &&
    directions.filter((d) => {
      const q = p.plus(d);
      return allowed(q) && source(b, q);
    }).length >= 2
  );
}

// WorldSync returns a Block in the installed version. Some type definitions
// expose the hit coordinates directly.
const hitAt = (
  hit: { position?: Vec3; x: number; y: number; z: number } | null,
  p: Vec3,
) =>
  !!hit &&
  (hit.position
    ? hit.position.equals(p)
    : hit.x === p.x && hit.y === p.y && hit.z === p.z);

const aim = (p: Vec3) => p.offset(0.5, 0.7, 0.5);

// Water has no collision shape. The ordinary GoalLookAtBlock ray passes
// straight through it and can never report the source as its first hit.
function visibleSurface(b: Bot, feet: Vec3, water: Vec3) {
  const eye = feet.offset(0, 1.62, 0);
  const delta = aim(water).minus(eye);
  const distance = delta.norm();
  if (distance > 3.8) return false;
  const first = b.world.raycast(
    eye,
    delta.normalize(),
    distance + 0.1,
    (block) => !air(block.name),
  );
  return hitAt(first, water);
}

function dryBank(s: Skills, p: Vec3) {
  const floor = p.offset(0, -1, 0);
  return (
    [floor, p, p.offset(0, 1, 0)].every(
      (v) => inside(s.z.build, v) && s.canChange?.(v) !== false,
    ) &&
    air(s.read(p)) &&
    air(s.read(p.offset(0, 1, 0))) &&
    /^(grass_block|dirt|stone|sand|gravel|clay|cobblestone)$/.test(
      s.read(floor) ?? "",
    )
  );
}

export function waterAccess(s: Skills, sources: Vec3[]) {
  const stands = new Map<string, { stand: Vec3; water: Vec3 }>();
  for (const water of sources) {
    if (!renewable(s, water)) continue;
    for (const d of directions) {
      for (const dy of [1, 0, 2]) {
        const stand = water.plus(d).offset(0, dy, 0);
        if (
          !stands.has(String(stand)) &&
          dryBank(s, stand) &&
          visibleSurface(s.b, stand.offset(0.5, 0, 0.5), water)
        )
          stands.set(String(stand), { stand, water });
      }
    }
  }
  return [...stands.values()];
}

export async function fetchWater(
  s: Skills,
  marker: Vec3,
  supervisor?: ControlSupervisor,
) {
  const b = s.b;
  return await withControlLease(
    b,
    supervisor ?? s.supervisor ?? supervisorForBot(b),
    async (lease) => {
      s.check();
      lease?.check();
      if (!s.count("bucket") || s.threat()) return false;
      const sources = b.findBlocks({
        matching: b.registry.blocksByName.water.id,
        point: marker,
        maxDistance: 15,
        count: 160,
        useExtraInfo: (block) =>
          inside(s.z.build, block.position) &&
          Number(block.getProperties().level) === 0 &&
          air(s.read(block.position.offset(0, 1, 0))),
      });
      const access = waterAccess(s, sources);
      if (!access.length) return false;
      await runControlAction(
        b,
        () =>
          s.go(
            new pf.goals.GoalCompositeAny(
              access.map(({ stand }) => new pf.goals.GoalBlock(...xyz(stand))),
            ),
          ),
        { cleanup: "control" },
      );
      s.check();
      lease?.check();
      const spot = access.find(({ stand }) =>
        b.entity.position.floored().equals(stand),
      );
      const bucket = b.inventory.items().find((i) => i.name === "bucket");
      if (!spot || !bucket) return false;
      const { water, stand } = spot;
      await runControlAction(b, () => b.equip(bucket, "hand"), {
        cleanup: "use",
      });
      await runControlAction(b, () => b.lookAt(aim(water), true), {
        cleanup: "control",
      });
      s.check();
      lease?.check();
      if (
        s.threat() ||
        !b.entity.onGround ||
        !b.entity.position.floored().equals(stand) ||
        !dryBank(s, stand) ||
        !renewable(s, water) ||
        !visibleSurface(b, b.entity.position, water) ||
        b.heldItem?.name !== "bucket"
      )
        return false;
      const before = s.count("water_bucket");
      await runControlAction(b, () => b.activateItem(), { cleanup: "use" });
      await runControlAction(b, () => delay(500), { cleanup: "use" });
      await runControlAction(b, () => b.deactivateItem(), { cleanup: "use" });
      s.check();
      lease?.check();
      if (s.count("water_bucket") <= before)
        throw Error("water bucket unconfirmed");
      return true;
    },
    { category: "use", label: "fetch-water" },
  );
}

// Pour onto the top of the basin floor. A click on a side wall can put
// water above the field and wash crops away.
export function basinInReach(b: Bot, p: Vec3) {
  const eye = b.entity.position.offset(0, 1.62, 0);
  const delta = p.offset(0.5, 0, 0.5).minus(eye);
  const distance = delta.norm();
  if (distance > 4) return false;
  const hit = b.world.raycast(eye, delta.normalize(), distance + 0.1);
  return hit?.face === 1 && hitAt(hit, p.offset(0, -1, 0));
}
