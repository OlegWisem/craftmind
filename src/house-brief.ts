import type { BuildOrder } from "./house-schedule.ts";
import { designHouse, houseWoods, sizes, styles, type Brief, type Design } from "./house-design.ts";
import { designProblems, rawMaterials, reviewDesign, totalScore } from "./house-review.ts";

export type Supply = {
  /** Trees seen near home, most plentiful first. */
  woods: string[];
  stone: boolean;
  sand: boolean;
  /** White wool, or string to make it from. */
  bedding: boolean;
};
export type Wish = Partial<Pick<Brief, "style" | "width" | "depth" | "wood" | "accent">> & { order?: BuildOrder };
export type Option = { design: Design; score: number; blocks: number; raw: Record<string, number> };

type Seen = { resources?: Record<string, { count?: number; reachable?: boolean | string }>; palette?: { wood?: string } };
/** What the surroundings and the chest can provide, from the site survey. */
export function supplyFrom(survey: Seen | undefined, stock: Record<string, number>, quarry: boolean): Supply {
  const seen = (name: string) => {
    const r = survey?.resources?.[name];
    return r?.reachable === false ? 0 : r?.count ?? 0;
  };
  const amount = (wood: string) => seen(wood + "_log") * 4 + (stock[wood + "_log"] ?? 0) + (stock[wood + "_planks"] ?? 0) / 4;
  const woods = houseWoods.filter((w) => amount(w) >= 16).sort((a, b) => amount(b) - amount(a));
  const own = survey?.palette?.wood;
  if (!woods.length && own && houseWoods.includes(own)) woods.push(own);
  return {
    woods,
    stone: quarry || seen("stone") > 0 || (stock.cobblestone ?? 0) >= 192,
    sand: seen("sand") > 0 || (stock.sand ?? 0) + (stock.glass ?? 0) >= 6,
    bedding: (stock.white_wool ?? 0) >= 3 || (stock.string ?? 0) >= 12,
  };
}

/** Valid designs for this supply, best first and with one of each style ahead
 * of near duplicates. The owner's wishes are binding when they can be met. */
export function designOptions(...input: Parameters<typeof optionSearch>): Option[] {
  const search = optionSearch(...input);
  for (;;) {
    const step = search.next();
    if (step.done) return step.value;
  }
}

/** The same, giving way after every design so that the connection stays alive. */
export async function designOptionsSlowly(...input: Parameters<typeof optionSearch>): Promise<Option[]> {
  const search = optionSearch(...input);
  for (;;) {
    const step = search.next();
    if (step.done) return step.value;
    await new Promise<void>((ok) => setImmediate(ok));
  }
}

function* optionSearch(supply: Supply, wish: Wish, registry: Parameters<typeof designProblems>[1], limit = 6): Generator<void, Option[]> {
  const woods = wish.wood ? [wish.wood] : supply.woods.slice(0, 2);
  const found: Option[] = [];
  for (const style of wish.style ? [wish.style] : styles)
    for (const width of sizes[style].width)
      for (const depth of sizes[style].depth)
        for (const wood of woods)
          for (const accent of wish.accent ? [wish.accent] : [undefined, ...supply.woods.filter((w) => w !== wood).slice(0, 2)]) {
            if ((wish.width && wish.width !== width) || (wish.depth && wish.depth !== depth)) continue;
            yield;
            const design = designHouse({ style, width, depth, wood, accent, stone: supply.stone, glass: supply.sand, bed: supply.bedding });
            const raw = rawMaterials(design).raw;
            const source = (name: string) =>
              name.endsWith("_log") ? supply.woods.includes(name.slice(0, -4))
                : name === "sand" ? supply.sand : name === "string" ? supply.bedding
                  : ["cobblestone", "coal"].includes(name);
            if (designProblems(design, registry, source).length) continue;
            const blocks = design.blueprint.blockCount;
            found.push({ design, blocks, raw, score: totalScore(reviewDesign(design)) - blocks / 400 });
          }
  found.sort((a, b) => b.score - a.score);
  const first = styles.flatMap((s) => found.find((o) => o.design.brief.style === s) ?? [])
    .sort((a, b) => b.score - a.score);
  return [...first, ...found.filter((o) => !first.includes(o))].slice(0, limit);
}

/** Facts a model needs to compare the options. It answers with a number. */
export const describeOptions = (options: Option[]) => options.map((o, number) => ({
  number, ...o.design.brief, roles: { wall: o.design.roles.wall, frame: o.design.roles.frame, roof: o.design.roles.roof.block, trim: o.design.roles.trim.block },
  blocks: o.blocks, raw: o.raw,
  review: Object.fromEntries(Object.entries(reviewDesign(o.design)).map(([k, v]) => [k, v.score + "/2 " + v.why])),
}));

export function parseDesignChoice(message: string, count: number): { number: number; reason: string } {
  const value = JSON.parse(message.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  if (!Number.isInteger(value?.number) || value.number < 0 || value.number >= count)
    throw Error("invalid house choice");
  return { number: value.number, reason: String(value.reason ?? "").replace(/[\p{C}]/gu, " ").slice(0, 200) };
}

export function checkWish(wish: Wish): Wish {
  if (!wish || typeof wish !== "object" || Array.isArray(wish)) throw Error("house must be an object");
  for (const key of Object.keys(wish))
    if (!["style", "width", "depth", "wood", "accent", "order"].includes(key)) throw Error("unknown house setting " + key);
  if (wish.order !== undefined && !["sections", "layers"].includes(wish.order)) throw Error("unknown building order");
  const offered = Object.entries(sizes).filter(([style]) => !wish.style || wish.style === style).map(([, size]) => size);
  if (!offered.length) throw Error("unknown house style");
  if (!offered.some((size) => (wish.width === undefined || size.width.includes(wish.width)) &&
      (wish.depth === undefined || size.depth.includes(wish.depth))))
    throw Error("unsupported house size");
  for (const wood of [wish.wood, wish.accent])
    if (wood !== undefined && !houseWoods.includes(wood)) throw Error("unsupported house wood");
  return wish;
}
