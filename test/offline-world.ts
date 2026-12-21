import type { Vec3 } from "vec3";
import registry from "prismarine-registry";
import chunk from "prismarine-chunk";
import world from "prismarine-world";

// Real block states, collision shapes and raycasts in one loaded chunk.
export function offlineWorld() {
  const data = registry("26.1");
  const World = (world as unknown as typeof world.default)("26.1");
  const Chunk = (chunk as unknown as typeof chunk.default)(data);
  const w = new World(null).sync;
  w.setColumn(0, 0, new Chunk({ x: 0, z: 0 }));
  const set = (p: Vec3, n: string) =>
    w.setBlockStateId(p, data.blocksByName[n].defaultState);
  return { data, w, set };
}
