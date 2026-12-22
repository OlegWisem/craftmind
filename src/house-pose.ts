import { Vec3 } from "vec3";
import type { CompiledCell } from "./house.ts";
import { directions } from "./land.ts";

const FACINGS: Record<string, Vec3> = {
  north: new Vec3(0, 0, -1), south: new Vec3(0, 0, 1),
  west: new Vec3(-1, 0, 0), east: new Vec3(1, 0, 0),
  up: new Vec3(0, 1, 0), down: new Vec3(0, -1, 0),
};
const { up, down } = FACINGS;
const all = [up, ...directions, down];
export type PosePlan = {
  /** Face of the block being clicked. */
  dir: Vec3;
  half?: "top" | "bottom";
  look?: Vec3;
  /** Door hinge depends on the horizontal hit point. */
  offset?: Vec3;
  /** Barrels consider pitch as well as yaw. */
  spatial?: boolean;
  rotation?: number;
  /** The server only needs the clicked face; the eye may see the support
   * block from its side (for example, a lantern hung under a low ceiling). */
  relaxedFace?: boolean;
};

export function clickDelta(pose: PosePlan) {
  const { dir, half, offset } = pose;
  return new Vec3(
    0.5 + dir.x * 0.5 + (offset?.x ?? 0),
    dir.y ? 0.5 + dir.y * 0.5 : half === "top" ? 0.75 : half === "bottom" ? 0.25 : 0.5,
    0.5 + dir.z * 0.5 + (offset?.z ?? 0),
  );
}

/** Only faces that can produce the requested state. Incorrect trials on an
 * overhang lose materials into water even if rollback itself succeeds. */
export function placementCandidates({ name, state }: CompiledCell): PosePlan[] {
  const f = FACINGS[state.facing];
  const half = state.half === "top" || state.type === "top" ? "top" : "bottom";
  const vertical = half === "top" ? down : up;
  if (f && (state.face === "wall" || /_(wall_sign|wall_banner)$|^(wall_torch|ladder)$/.test(name)))
    return [{ dir: f, look: f.scaled(-1) }];
  if (/lantern$/.test(name))
    return state.hanging === "true"
      ? [{ dir: down, relaxedFace: true }]
      : [{ dir: up }];
  if (state.axis && /_(chain|log|wood)$/.test(name)) {
    const dir = state.axis === "x" ? FACINGS.east : state.axis === "z" ? FACINGS.south : up;
    return [{ dir }, { dir: dir.scaled(-1) }];
  }
  if (/lightning_rod$/.test(name) && f) return [{ dir: f }];
  if (name.endsWith("_trapdoor") && f) {
    // Side clicks copy the clicked face and use the exact hit height.
    // Top/bottom clicks face the player and fix the half independently.
    return [{ dir: f, half }, { dir: vertical, look: f.scaled(-1) }];
  }
  if (name.endsWith("_stairs") || name.endsWith("_slab")) {
    const look = name.endsWith("_stairs") ? f : undefined;
    return [vertical, ...directions.filter((d) => !look || !d.equals(look))]
      .map((dir) => ({ dir, half, look }));
  }
  if (name.endsWith("_door") && f) {
    const shift = state.hinge === "right" ? 0.25 : -0.25;
    return [{ dir: up, look: f, offset: new Vec3(-f.z * shift, 0, f.x * shift) }];
  }
  if (name.endsWith("_bed")) return [{ dir: up, look: f }];
  if (name.endsWith("_skull")) return [{ dir: up, rotation: Number(state.rotation) }];
  if (/^potted_|^(sweet_berry_bush|daylight_detector|flower_pot)$|_(pressure_plate|carpet)$/.test(name))
    return [{ dir: up }];
  if (name === "barrel" && f)
    return all.map((dir) => ({ dir, look: f.scaled(-1), spatial: true }));
  if (f) {
    const look = name === "anvil" ? new Vec3(f.z, 0, -f.x) :
      name === "decorated_pot" || name.endsWith("_fence_gate") ? f : f.scaled(-1);
    return all.filter((d) => !d.equals(look)).map((dir) => ({ dir, look }));
  }
  return all.map((dir) => ({ dir }));
}

export function acceptsLook(pose: PosePlan, delta: Vec3) {
  const { look } = pose;
  // Must actually see the selected side of the supporting block.
  if (!pose.relaxedFace && delta.dot(pose.dir) >= -0.01) return false;
  const h = Math.hypot(delta.x, delta.z);
  if (pose.rotation != null) {
    const yaw = Math.atan2(-delta.x, delta.z);
    if ((Math.round(yaw * 8 / Math.PI) & 15) !== pose.rotation) return false;
  }
  if (!look) return true;
  if (pose.spatial) {
    const max = Math.max(Math.abs(delta.x), Math.abs(delta.y), Math.abs(delta.z));
    if (delta.dot(look) < max || max < 0.2) return false;
    if (look.y) return true;
  }
  return h >= 0.2 && (delta.x * look.x + delta.z * look.z) / h > 0.74;
}

/** Opening a closed gate while facing against it flips the block's facing.
 * This also applies when resuming an interrupted finish from the bank. */
export function canOpenFrom(cell:CompiledCell,feet:Vec3){
  if(!cell.name.endsWith("_fence_gate"))return true;
  const facing=FACINGS[cell.state.facing];
  const [x,,z]=cell.at;
  return !!facing && facing.dot(new Vec3(x+0.5-feet.x,0,z+0.5-feet.z))>=0.25;
}
