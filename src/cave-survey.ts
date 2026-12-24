import type { Vec3 } from "vec3";
import { directions, rock } from "./land.ts";
import { air } from "./world.ts";

type Read = (p: Vec3) => string | undefined;

export function dryFooting(p: Vec3, read: Read) {
  const pass = (v: Vec3) => {
    const name = read(v);
    return air(name) || name === "torch" || name === "wall_torch";
  };
  return (
    pass(p) &&
    pass(p.offset(0, 1, 0)) &&
    rock.test(read(p.offset(0, -1, 0)) ?? "") &&
    directions.every((d) =>
      [0, 1].every((y) => {
        const n = read(p.plus(d).offset(0, y, 0));
        return !!n && !["water", "lava", "magma_block"].includes(n);
      }),
    )
  );
}

// Ordinary air occurs in natural chambers too. A tall, wide opening
// distinguishes those from the regular two-high grid of mine galleries.
export function caveFrontiers(
  cells: Vec3[],
  origin: Vec3,
  read: Read,
  visited: Set<string>,
  allowed: (v: Vec3) => boolean,
  radius: number,
) {
  return cells
    .filter((p) => {
      const distance = p.distanceTo(origin);
      if (
        distance < 1 ||
        distance > radius ||
        visited.has(p.toString()) ||
        !allowed(p) ||
        !dryFooting(p, read)
      )
        return false;
      return (
        read(p) === "cave_air" ||
        read(p.offset(0, 1, 0)) === "cave_air" ||
        (air(read(p.offset(0, 2, 0))) &&
          directions.filter((d) => air(read(p.plus(d)))).length >= 3)
      );
    })
    .sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin));
}

// Both scouting and ore approaches must pass the same terrain checks.
// A path of zero moves is valid when the player already faces the vein.
export function safeApproach(
  origin: Vec3,
  destination: Vec3,
  steps: Vec3[],
  safe: (v: Vec3) => boolean,
) {
  if (!steps.length) return origin.equals(destination) && safe(origin);
  return (
    steps.length <= 40 &&
    steps.at(-1)!.equals(destination) &&
    steps.every((p, i) => {
      const d = p.minus(steps[i - 1] ?? origin);
      return (
        Math.abs(d.y) <= 1 &&
        Math.abs(d.x) <= 1 &&
        Math.abs(d.z) <= 1 &&
        safe(p)
      );
    })
  );
}
