import { checkWish, type Wish } from "./house-brief.ts";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AIConfig } from "./ai-provider.ts";
import type { Zone, Box } from "./world.ts";
import type { Land } from "./land.ts";

export type Profile = {
  server: {
    host: string;
    port: number;
    version: string;
    auth: "offline" | "microsoft";
    adapter: "vanilla" | "amata";
    register?: boolean;
    acceptResourcePack?: boolean;
    randomTravel?: boolean;
  };
  username: string;
  persona: string;
  goal: string;
  priorities: string[];
  ai: AIConfig;
  chat: boolean;
  viewer?: {
    port?: number;
    host?: string;
    firstPerson?: boolean;
    viewDistance?: number;
  };
  progression?: "basic" | "iron" | "diamond";
  autoRespawn?: boolean;
  // Never skip the night with a bed, even after chat requests expire.
  stayAwake?: boolean;
  adapterModule?: string;
  clientModule?: string;
  pathfinderModule?: string;
  project?: string;
  mode: "tasks" | "homestead";
  // Required for non-private worlds. All edits must be owner-authorized.
  zone?: Zone;
  land?: Land;
  privateWorld?: boolean;
  maxCallsPerHour?: number;
  // Wishes for the permanent house; anything left out is chosen from the survey.
  house?: Wish;
  // Wood the owner would like for the home, if it grows nearby.
  preferredWood?: "oak" | "jungle" | "acacia" | "birch" | "spruce" | "dark_oak";
};
// Without an explicit limit a chatty server could drive unlimited AI spend.
export const DEFAULT_MAX_CALLS_PER_HOUR = 120;
export function maxCallsPerHour(p: Pick<Profile, "maxCallsPerHour">) {
  return p.maxCallsPerHour ?? DEFAULT_MAX_CALLS_PER_HOUR;
}
/** Random travel is an onboarding action only: a saved landing zone or an
 * established home must survive reconnects without rerolling the world. */
export function shouldStartRandomTravel(
  profile: Pick<Profile, "server" | "zone">,
  savedZone: unknown,
  hasHome: boolean,
) {
  return (
    profile.server.randomTravel === true &&
    !profile.zone &&
    !savedZone &&
    !hasHome
  );
}

export function profilePath(name: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name))
    throw Error("Invalid profile name");
  return resolve("profiles", name + ".json");
}
function validBox(box: Box) {
  return (
    Array.isArray(box) &&
    box.length === 6 &&
    box.every(Number.isSafeInteger) &&
    box.slice(0, 3).every((v, i) => v <= box[i + 3])
  );
}
export function validateProfile(p: Profile) {
  if (
    !p ||
    !p.server ||
    typeof p.server.host !== "string" ||
    !p.server.host.trim() ||
    !Number.isInteger(p.server.port) ||
    p.server.port < 1 ||
    p.server.port > 65535 ||
    !p.server.version ||
    !["vanilla", "amata"].includes(p.server.adapter) ||
    !["offline", "microsoft"].includes(p.server.auth)
  )
    throw Error("Invalid Minecraft connection settings");
  if (
    !p.username?.trim() ||
    (p.server.auth === "offline" && !/^[a-zA-Z0-9_]{3,16}$/.test(p.username))
  )
    throw Error("Invalid Minecraft username");
  if (
    !p.goal?.trim() ||
    typeof p.persona !== "string" ||
    !Array.isArray(p.priorities) ||
    !p.priorities.every((v) => typeof v === "string")
  )
    throw Error("A goal, persona and priorities are required");
  if (
    !p.ai?.model ||
    typeof p.ai.model !== "string" ||
    !["openai-compatible", "command", "module", "opencode"].includes(p.ai.kind)
  )
    throw Error("Configure an AI model and provider");
  if (
    p.preferredWood !== undefined &&
    !["oak", "jungle", "acacia", "birch", "spruce", "dark_oak"].includes(
      p.preferredWood,
    )
  )
    throw Error("Unknown preferred wood");
  if (p.house !== undefined) checkWish(p.house);
  for (const [name, value] of [
    ["privateWorld", p.privateWorld],
    ["autoRespawn", p.autoRespawn],
    ["stayAwake", p.stayAwake],
    ["server.register", p.server.register],
    ["server.acceptResourcePack", p.server.acceptResourcePack],
    ["server.randomTravel", p.server.randomTravel],
  ] as const)
    if (value !== undefined && typeof value !== "boolean")
      throw Error(name + " must be true or false");
  if (
    p.ai.kind === "openai-compatible" &&
    (typeof p.ai.endpoint !== "string" || !p.ai.endpoint)
  )
    throw Error("AI endpoint required");
  if (p.ai.kind === "openai-compatible")
    try {
      new URL(p.ai.endpoint);
    } catch {
      throw Error("AI endpoint must be a valid URL");
    }
  if (
    p.ai.kind === "command" &&
    (!p.ai.executable ||
      (p.ai.args &&
        (!Array.isArray(p.ai.args) ||
          !p.ai.args.every((arg) => typeof arg === "string"))))
  )
    throw Error("Invalid AI command configuration");
  if (p.ai.kind === "module" && !p.ai.path)
    throw Error("AI module path required");
  if (!["tasks", "homestead"].includes(p.mode) || typeof p.chat !== "boolean")
    throw Error("Invalid mode or chat setting");
  if (p.viewer !== undefined) {
    const v = p.viewer;
    if (
      !v ||
      typeof v !== "object" ||
      Array.isArray(v) ||
      (v.port !== undefined &&
        (!Number.isInteger(v.port) || v.port < 1 || v.port > 65535)) ||
      (v.host !== undefined &&
        (typeof v.host !== "string" || !v.host.trim())) ||
      (v.firstPerson !== undefined && typeof v.firstPerson !== "boolean") ||
      (v.viewDistance !== undefined &&
        (!Number.isInteger(v.viewDistance) ||
          v.viewDistance < 1 ||
          v.viewDistance > 16))
    )
      throw Error("Invalid viewer settings");
  }
  if (p.progression && !["basic", "iron", "diamond"].includes(p.progression))
    throw Error("Invalid equipment progression");
  if (!p.privateWorld && !p.zone && !p.server.randomTravel)
    throw Error(
      "Specify an authorized zone for a shared world, set server.randomTravel for a fresh random area, or explicitly select a private world",
    );
  if (p.zone && p.server.randomTravel)
    throw Error("randomTravel cannot be combined with a fixed zone");
  if (p.land && p.server.randomTravel)
    throw Error("randomTravel cannot be combined with fixed land permissions");
  if (p.zone) {
    const { travel, build, mine, home, dimension } = p.zone;
    if (
      ![travel, build, mine].every(validBox) ||
      !Array.isArray(home) ||
      home.length !== 3 ||
      !home.every(Number.isSafeInteger) ||
      !dimension
    )
      throw Error("Invalid zone");
    const contains = (v: number[]) =>
      v.every((n, i) => n >= travel[i] && n <= travel[i + 3]);
    if (
      ![
        home,
        build.slice(0, 3),
        build.slice(3),
        mine.slice(0, 3),
        mine.slice(3),
      ].every(contains)
    )
      throw Error("Home, build and mine zones must be inside travel bounds");
  }
  if (
    p.land &&
    ![p.land.protected, p.land.forest, p.land.estate, p.land.quarry].every(
      (boxes) => Array.isArray(boxes) && boxes.every(validBox),
    )
  )
    throw Error("Invalid land permissions");
  if (
    p.maxCallsPerHour !== undefined &&
    (!Number.isInteger(p.maxCallsPerHour) || p.maxCallsPerHour < 1)
  )
    throw Error("AI call limit must be a positive integer");
  return p;
}
export function readProfile(name: string): Profile {
  return validateProfile(JSON.parse(readFileSync(profilePath(name), "utf8")));
}
export function writeProfile(name: string, profile: Profile) {
  validateProfile(profile);
  mkdirSync("profiles", { recursive: true, mode: 0o700 });
  const file = profilePath(name);
  if (existsSync(file))
    throw Error(
      "Profile already exists; edit its JSON file to change settings",
    );
  writeFileSync(file, JSON.stringify(profile, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
  return file;
}
