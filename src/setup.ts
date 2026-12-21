import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type { AIConfig } from "./ai-provider.ts";
import { writeProfile, type Profile } from "./profile.ts";
import type { Zone } from "./world.ts";

export async function setup(name: string) {
  const input = createInterface({ input: stdin, output: stdout });
  const ask = async (label: string, fallback = "") =>
    (
      await input.question(`${label}${fallback ? ` [${fallback}]` : ""}: `)
    ).trim() || fallback;
  try {
    const goal = await ask("What should your bot accomplish?");
    if (!goal) throw Error("A goal is required");
    const host = await ask("Minecraft Java server hostname", "localhost");
    const port = Number(await ask("Port", "25565"));
    const version = await ask("Minecraft version", "26.1");
    const adapter = (await ask(
      "Server adapter (vanilla or amata)",
      "vanilla",
    )) as Profile["server"]["adapter"];
    const auth = (await ask(
      "Minecraft authentication (offline or microsoft)",
      "offline",
    )) as Profile["server"]["auth"];
    const username = await ask(
      "Minecraft username or Microsoft account identifier",
    );
    const persona = await ask(
      "Personality and preferred chat language/style",
      "A friendly and helpful Minecraft companion",
    );
    const priorities = (
      await ask("Additional priorities, separated by | (optional)")
    )
      .split("|")
      .map((x) => x.trim())
      .filter(Boolean);
    const mode = (await ask(
      "Mode (tasks or homestead for continuous survival)",
      "tasks",
    )) as Profile["mode"];
    const chat = (await ask("Enable AI chat (yes/no)", "no")) === "yes";
    const kind = await ask(
      "AI provider (openai-compatible, opencode, command, module)",
      "openai-compatible",
    );
    const model = await ask("AI model identifier");
    let ai: AIConfig;
    switch (kind) {
      case "openai-compatible":
        ai = {
          kind,
          model,
          endpoint: await ask("Full chat completions endpoint"),
          apiKeyEnv:
            (await ask("API key environment variable (blank for no key)")) ||
            undefined,
        };
        break;
      case "opencode":
        ai = { kind, model };
        break;
      case "command":
        ai = {
          kind,
          model,
          executable: await ask("AI command executable"),
          args: JSON.parse(await ask("Command arguments as JSON array", "[]")),
        };
        break;
      case "module":
        ai = { kind, model, path: await ask("Path to AI provider module") };
        break;
      default:
        throw Error("Unknown AI provider");
    }
    const privateWorld =
      (await ask(
        "Do you own this world and authorize autonomous edits around the spawn (yes/no)",
        "no",
      )) === "yes";
    let zone: Zone | undefined;
    if (!privateWorld)
      zone = JSON.parse(
        await ask(
          "Authorized zone JSON (travel, build, mine, home, dimension; see examples/profile.json)",
        ),
      );
    const register =
      adapter === "amata" &&
      (await ask("Create a new Amata account (yes/no)", "no")) === "yes";
    const acceptResourcePack =
      adapter === "amata" &&
      (await ask("Accept server resource pack (yes/no)", "no")) === "yes";
    const file = writeProfile(name, {
      server: {
        host,
        port,
        version,
        auth,
        adapter,
        register,
        acceptResourcePack,
      },
      username,
      persona,
      goal,
      priorities,
      ai,
      chat,
      mode,
      privateWorld,
      zone,
    });
    console.log(`Created ${file}. Start with npm start -- run ${name}`);
  } finally {
    input.close();
  }
}
