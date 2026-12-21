import type { Vec3 } from "vec3";
import nbt from "prismarine-nbt";

const clean = (s: unknown) =>
  String(s ?? "")
    .replace(/§./g, "")
    .replace(/[\p{C}]/gu, "");

export function labels(x: unknown): string {
  if (typeof x === "string") {
    if (x.startsWith("{") || x.startsWith("[")) {
      try {
        return labels(JSON.parse(x));
      } catch {}
    }
    return clean(x).slice(0, 400);
  }
  if (Array.isArray(x))
    return x.map(labels).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    return [o.text, o.translate, o.extra, o.with, o.value]
      .map(labels)
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return "";
}

export function componentText(x: unknown): string {
  if (x && typeof x === "object" && "type" in x && "value" in x) {
    try {
      return labels(nbt.simplify(x as nbt.NBT));
    } catch {}
  }
  return labels(x);
}

export function entityTexts(e: { metadata?: unknown[] }): string[] {
  return (e.metadata ?? []).map(componentText).filter(Boolean);
}

// Amata labels grave chests with a text_display: "Могила <ник>".
export function isOwnGrave(text: string, player: string): boolean {
  const line = clean(text).replace(/\s+/g, " ").trim();
  const match = /^могила\s+(?:игрока\s+)?([A-Za-z0-9_]{1,16})$/iu.exec(line);
  return !!match && match[1].toLowerCase() === player.toLowerCase();
}

// Only the latest death is an automatic recovery target. Older sites require
// the operator's sweep. Allow a small offset for a chest displaced by terrain.
export function recentGrave(
  graves: { sign: Vec3; chest?: Vec3 }[],
  death: Vec3,
  unsafe: (p: Vec3) => boolean,
) {
  return graves
    .filter(
      (g) => g.chest && g.chest.distanceTo(death) <= 6 && !unsafe(g.chest),
    )
    .sort((a, b) => a.chest!.distanceTo(death) - b.chest!.distanceTo(death))[0];
}
