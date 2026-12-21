import { join } from "node:path";

// The entry point selects a private profile directory before loading skills.
// A relative default keeps isolated laboratory fixtures portable.
export function runtimePath(name: string) {
  return join(process.env.CRAFTMIND_STATE_DIR ?? "state/default", name);
}
