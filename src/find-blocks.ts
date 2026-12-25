import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";

export type BlockSearch = {
  names?: RegExp;
  /** Block numbers, instead of names. */
  ids?: number[];
  maxDistance: number;
  count: number;
  /** Asked nearest first, and only until enough blocks passed. */
  test?: (p: Vec3) => boolean;
};
type Section = { palette?: number[]; get(p: { x: number; y: number; z: number }): number };

/** Several nearest-block searches in one pass over the loaded chunks. It reads
 * state numbers only; bot.findBlocks builds a whole block for every position
 * and held the connection for many seconds on wide searches. */
export function findNearest(bot: Bot, center: Vec3, searches: BlockSearch[]): Vec3[][] {
  const point = center.floored(), size = 1024, half = size / 2;
  const reach = Math.min(half - 1, Math.max(0, ...searches.map((s) => s.maxDistance)));
  const wanted = new Map<number, number[]>();
  for (const block of Object.values(bot.registry.blocksByName)) {
    const groups = searches.flatMap((s, i) => s.names?.test(block.name) || s.ids?.includes(block.id) ? [i] : []);
    if (groups.length)
      for (let id = block.minStateId!; id <= block.maxStateId!; id++) wanted.set(id, groups);
  }
  // Squared distance above the packed offset, so that plain numbers sort.
  const found: number[][] = searches.map(() => []);
  const limits = searches.map((s) => Math.min(reach, s.maxDistance) ** 2);
  const { minY, height } = bot.game as unknown as { minY: number; height: number };
  const at = { x: 0, y: 0, z: 0 };
  for (let cx = (point.x - reach) >> 4; cx <= (point.x + reach) >> 4; cx++)
    for (let cz = (point.z - reach) >> 4; cz <= (point.z + reach) >> 4; cz++) {
      const column = (bot.world as unknown as { getColumn(x: number, z: number): { sections: (Section | null)[] } | undefined }).getColumn(cx, cz);
      if (!column) continue;
      for (let index = 0; index < height >> 4; index++) {
        const section = column.sections[index], base = minY + index * 16;
        if (!section || base + 15 < point.y - reach || base > point.y + reach) continue;
        if (section.palette && !section.palette.some((id) => wanted.has(id))) continue;
        for (at.y = 0; at.y < 16; at.y++)
          for (at.z = 0; at.z < 16; at.z++)
            for (at.x = 0; at.x < 16; at.x++) {
              const groups = wanted.get(section.get(at));
              if (!groups) continue;
              const x = cx * 16 + at.x - point.x, y = base + at.y - point.y, z = cz * 16 + at.z - point.z;
              const far = x * x + y * y + z * z;
              for (const group of groups)
                if (far <= limits[group])
                  found[group].push(((far * size + x + half) * size + y + half) * size + z + half);
            }
      }
    }
  return searches.map(({ count, test }, group) => {
    const out: Vec3[] = [];
    for (const packed of Float64Array.from(found[group]).sort()) {
      if (out.length >= count) break;
      const p = point.offset(
        Math.floor(packed / size / size) % size - half,
        Math.floor(packed / size) % size - half,
        packed % size - half,
      );
      if (!test || test(p)) out.push(p);
    }
    return out;
  });
}

const replaced = new WeakSet<Bot>();
/** Let every bot.findBlocks call use the quick search. Results and their order
 * stay the same; a matching function still goes to the original. */
export function quickFindBlocks(bot: Bot) {
  if (replaced.has(bot) || !bot.findBlocks || !(bot.world as unknown as { getColumn?: unknown } | undefined)?.getColumn) return;
  replaced.add(bot);
  const original = bot.findBlocks.bind(bot);
  bot.findBlocks = (options) => {
    const { matching, useExtraInfo, maxDistance = 16, count = 1 } = options;
    if (typeof matching === "function" || maxDistance > 511) return original(options);
    const check = typeof useExtraInfo === "function" ? useExtraInfo : undefined;
    return findNearest(bot, options.point ?? bot.entity.position, [{
      ids: [matching].flat(), maxDistance, count,
      test: check && ((p) => {
        const block = bot.blockAt(p, true);
        return !!block && !!check(block);
      }),
    }])[0];
  };
}
