#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { profilePath, readProfile } from "./profile.ts";
import { setup } from "./setup.ts";
import { sendLive } from "./live-control.ts";

const [command = "run", name = "default", ...args] = process.argv.slice(2);
try {
  if (["help", "--help", "-h"].includes(command)) {
    console.log(
      "CraftMind: setup [profile] | run [profile] | status [profile] | halt [profile] | resume [profile] | stop [profile] | task [profile] <own goal> | skill <profile> <skillId> [json params]",
    );
  } else if (command === "setup") {
    await setup(name);
  } else if (command === "run") {
    if (!existsSync(profilePath(name))) {
      if (!process.stdin.isTTY)
        throw Error(
          `Profile missing: ask the user for their goal, identity, server, edit permissions and AI provider, then create ${profilePath(name)} using examples/profile.json`,
        );
      await setup(name);
    }
    const profile = readProfile(name);
    const state = resolve("state", name);
    mkdirSync(state, { recursive: true, mode: 0o700 });
    process.env.CRAFTMIND_STATE_DIR = state;
    const { runProfile } = await import("./runner.ts");
    await runProfile(profile);
  } else if (
    ["status", "halt", "resume", "stop", "task", "skill"].includes(command)
  ) {
    profilePath(name); // Validate the name before resolving a state path.
    const control =
      command === "status"
        ? "__state"
        : command === "task"
          ? `task ${args.join(" ")}`
          : command === "skill"
            ? (() => {
                const skillId = args[0];
                if (!skillId)
                  throw Error("Usage: skill <profile> <skillId> [json params]");
                const params = args.slice(1).join(" ").trim();
                return `skill ${skillId}${params ? ` ${params}` : ""}`;
              })()
            : command;
    const result = await sendLive(
      resolve("state", name, "control"),
      control,
      15000,
    );
    if (!result.ok) throw Error(result.error);
    console.log(result.state ?? result.output ?? "OK");
  } else throw Error("Unknown command; use npm start -- help");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
