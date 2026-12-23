import { deflateSync } from "node:zlib";
import type { Blueprint, BlueprintCell } from "./house.ts";

type Rgb = [number, number, number];
type Shape = [number, number, number, number, number, number];
// Approximate block colours; the preview shows form and contrast, not textures.
const wood: Record<string, { plank: Rgb; bark: Rgb }> = {
  oak: { plank: [178, 144, 88], bark: [104, 82, 50] },
  spruce: { plank: [116, 85, 49], bark: [59, 38, 17] },
  birch: { plank: [206, 188, 130], bark: [216, 215, 208] },
  jungle: { plank: [166, 118, 82], bark: [86, 68, 26] },
  acacia: { plank: [173, 93, 50], bark: [104, 97, 88] },
  dark_oak: { plank: [68, 44, 20], bark: [60, 47, 26] },
};
export function colour(name: string): Rgb {
  const species = Object.keys(wood).sort((a, b) => b.length - a.length).find((w) => name.startsWith(w + "_"));
  if (species) return /_log$/.test(name) ? wood[species].bark : wood[species].plank;
  if (/cobblestone|furnace/.test(name)) return [128, 128, 128];
  if (/glass/.test(name)) return [170, 212, 226];
  if (/torch|lantern/.test(name)) return [255, 214, 90];
  if (/_bed$/.test(name)) return [232, 236, 236];
  return [150, 110, 60];
}

export const brightness = (name: string) => {
  const [r, g, b] = colour(name);
  return (0.3 * r + 0.59 * g + 0.11 * b) / 255;
};
/** 0 for the same colour, 1 between black and white. */
export const contrast = (a: string, b: string) => {
  const x = colour(a), y = colour(b);
  return Math.hypot(...x.map((v, i) => v - y[i])) / 441.7;
};

function boxes(c: BlueprintCell): Shape[] {
  const s = c.state;
  if (/_slab$/.test(c.name)) return s.type === "top" ? [[0, 0.5, 0, 1, 1, 1]] : [[0, 0, 0, 1, 0.5, 1]];
  if (/_stairs$/.test(c.name)) {
    const top = s.half === "top";
    const half: Shape = top ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1];
    const [y0, y1] = top ? [0, 0.5] : [0.5, 1];
    const step: Record<string, Shape> = {
      north: [0, y0, 0, 1, y1, 0.5], south: [0, y0, 0.5, 1, y1, 1],
      west: [0, y0, 0, 0.5, y1, 1], east: [0.5, y0, 0, 1, y1, 1],
    };
    return [half, step[s.facing]];
  }
  if (/_(pane|fence)$/.test(c.name)) {
    const r = /_fence$/.test(c.name) ? 0.125 : 0.0625;
    const out: Shape[] = [[0.5 - r, 0, 0.5 - r, 0.5 + r, 1, 0.5 + r]];
    if (s.east === "true") out.push([0.5, 0, 0.5 - r, 1, 1, 0.5 + r]);
    if (s.west === "true") out.push([0, 0, 0.5 - r, 0.5, 1, 0.5 + r]);
    if (s.south === "true") out.push([0.5 - r, 0, 0.5, 0.5 + r, 1, 1]);
    if (s.north === "true") out.push([0.5 - r, 0, 0, 0.5 + r, 1, 0.5]);
    return out;
  }
  const back: Record<string, Shape> = {
    north: [0, 0, 0.85, 1, 1, 1], south: [0, 0, 0, 1, 1, 0.15],
    west: [0.85, 0, 0, 1, 1, 1], east: [0, 0, 0, 0.15, 1, 1],
  };
  if (/_door$/.test(c.name)) return [back[({ north: "south", south: "north", east: "west", west: "east" } as Record<string, string>)[s.facing]]];
  if (c.name === "ladder") return [back[s.facing]];
  if (/torch$/.test(c.name)) return [[0.4, 0.2, 0.4, 0.6, 0.8, 0.6]];
  if (/_bed$/.test(c.name)) return [[0, 0, 0, 1, 0.56, 1]];
  return [[0, 0, 0, 1, 1, 1]];
}

export type View = "north" | "south" | "east" | "west" | "iso" | "iso-back" | "plan";

/** Draw a blueprint with a depth buffer. `below` hides everything from that
 * layer up, which gives a floor plan. */
export function renderHouse(blueprint: Blueprint, view: View, scale = 20, below = Infinity) {
  const iso = view.startsWith("iso");
  const c = Math.SQRT1_2;
  // Screen right, screen up and the direction towards the camera.
  const basis: Record<View, [Rgb, Rgb, Rgb]> = {
    north: [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
    south: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    west: [[0, 0, 1], [0, 1, 0], [-1, 0, 0]],
    east: [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
    plan: [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
    iso: [[-c, 0, c], [0.4 * c, 0.9165, 0.4 * c], [-0.9165 * c, 0.4, -0.9165 * c]],
    "iso-back": [[c, 0, -c], [-0.4 * c, 0.9165, -0.4 * c], [0.9165 * c, 0.4, 0.9165 * c]],
  };
  const [right, up, eye] = basis[view];
  const dot = (a: Rgb, x: number, y: number, z: number) => a[0] * x + a[1] * y + a[2] * z;
  const [sx, sy, sz] = blueprint.bounds.size;
  const corners = [0, sx].flatMap((x) => [0, sy].flatMap((y) => [0, sz].map((z) => [dot(right, x, y, z), dot(up, x, y, z)])));
  const u0 = Math.min(...corners.map((p) => p[0])) - 1, u1 = Math.max(...corners.map((p) => p[0])) + 1;
  const v0 = Math.min(...corners.map((p) => p[1])) - 1, v1 = Math.max(...corners.map((p) => p[1])) + 1;
  const width = Math.ceil((u1 - u0) * scale), height = Math.ceil((v1 - v0) * scale);
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) pixels.set([196, 218, 236], i * 3);
  const depth = new Float64Array(width * height).fill(-Infinity);
  const quad = (o: Rgb, a: Rgb, b: Rgb, rgb: Rgb, shade: number) => {
    const P = (p: Rgb) => [(dot(right, ...p) - u0) * scale, (v1 - dot(up, ...p)) * scale, dot(eye, ...p)];
    const D = (p: Rgb) => [dot(right, ...p) * scale, -dot(up, ...p) * scale, dot(eye, ...p)];
    const p = P(o), e = D(a), f = D(b), det = e[0] * f[1] - e[1] * f[0];
    if (Math.abs(det) < 1e-9) return;
    const xs = [p[0], p[0] + e[0], p[0] + f[0], p[0] + e[0] + f[0]];
    const ys = [p[1], p[1] + e[1], p[1] + f[1], p[1] + e[1] + f[1]];
    const lengthA = Math.hypot(e[0], e[1]), lengthB = Math.hypot(f[0], f[1]);
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(height, Math.max(...ys)); y++)
      for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(width, Math.max(...xs)); x++) {
        const dx = x + 0.5 - p[0], dy = y + 0.5 - p[1];
        const s = (dx * f[1] - dy * f[0]) / det, r = (e[0] * dy - e[1] * dx) / det;
        if (s < 0 || r < 0 || s > 1 || r > 1) continue;
        const z = p[2] + s * e[2] + r * f[2], i = y * width + x;
        if (z <= depth[i] + 1e-6) continue;
        depth[i] = z;
        const edge = s * lengthA < 1 || r * lengthB < 1 ? 0.8 : 1;
        for (let k = 0; k < 3; k++) pixels[i * 3 + k] = Math.min(255, rgb[k] * shade * edge);
      }
  };
  for (const cell of blueprint.cells) {
    const [x, y, z] = cell.at;
    if (y >= below) continue;
    const rgb = colour(cell.name);
    for (const [a, b, e, f, g, h] of boxes(cell)) {
      const o: Rgb = [x + a, y + b, z + e], w = f - a, t = g - b, d = h - e;
      quad([o[0], o[1] + t, o[2]], [w, 0, 0], [0, 0, d], rgb, 1.12);
      for (const zz of [0, d]) quad([o[0], o[1], o[2] + zz], [w, 0, 0], [0, t, 0], rgb, 0.92);
      for (const xx of [0, w]) quad([o[0] + xx, o[1], o[2]], [0, 0, d], [0, t, 0], rgb, iso ? 0.72 : 0.92);
    }
  }
  return { width, height, pixels };
}

type Image = ReturnType<typeof renderHouse>;
/** Place views next to each other on one sheet, `columns` per row. */
export function sheet(images: Image[], columns: number): Image {
  const rows: Image[][] = [];
  for (let i = 0; i < images.length; i += columns) rows.push(images.slice(i, i + columns));
  const width = Math.max(...rows.map((r) => r.reduce((n, i) => n + i.width, 0)));
  const height = rows.reduce((n, r) => n + Math.max(...r.map((i) => i.height)), 0);
  const pixels = Buffer.alloc(width * height * 3, 236);
  let top = 0;
  for (const row of rows) {
    let left = 0;
    for (const image of row) {
      for (let y = 0; y < image.height; y++)
        image.pixels.copy(pixels, ((top + y) * width + left) * 3, y * image.width * 3, (y + 1) * image.width * 3);
      left += image.width;
    }
    top += Math.max(...row.map((i) => i.height));
  }
  return { width, height, pixels };
}

export function png({ width, height, pixels }: Image) {
  const crc = (data: Buffer) => {
    let c = ~0;
    for (const byte of data) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0)),
  ]);
}
