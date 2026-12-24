import type { Bot } from "mineflayer";
import { randomInt } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { runtimePath } from "../runtime-state.ts";
import { AmataDialog } from "../amata-dialog.ts";
import type { ServerAdapter } from "./adapter.ts";

// The protocol uses localized GUI titles. Match the actual server messages.
function authStage(window: Bot["currentWindow"]) {
  const name = String(window?.title ?? "");
  if (/придумай свой код/i.test(name)) return "create";
  if (/повтори тот же код/i.test(name)) return "confirm";
  if (/введи .{0,55}код/i.test(name)) return "login";
}
const icons = [
  "diamond",
  "apple",
  "torch",
  "bread",
  "iron_ingot",
  "gold_ingot",
  "emerald",
  "coal",
  "feather",
  "bone",
  "egg",
  "cookie",
  "flint",
  "brick",
  "paper",
  "stick",
];
async function authenticate(bot: Bot, register: boolean) {
  const file = runtimePath("auth.json");
  for (let i = 0; i < 240 && !authStage(bot.currentWindow); i++)
    await delay(250);
  const current = authStage(bot.currentWindow);
  if (current === "create" && !register)
    throw Error("Registration required; enable it explicitly");
  register = current === "create" && register;
  const expected = register ? "create" : "login";
  const waitStage = async (stage: string) => {
    for (let i = 0; i < 240; i++) {
      if (authStage(bot.currentWindow) === stage) return;
      await delay(250);
    }
    throw Error(`Amata authentication window ${stage} unavailable`);
  };
  await waitStage(expected);
  let sequence: string[];
  if (register && !existsSync(file)) {
    const available = [...icons];
    sequence = Array.from(
      { length: 4 },
      () => available.splice(randomInt(available.length), 1)[0],
    );
    writeFileSync(file, JSON.stringify({ username: bot.username, sequence }), {
      mode: 0o600,
      flag: "wx",
    });
  } else {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    sequence = saved.sequence;
    if (
      saved.username !== bot.username ||
      !Array.isArray(sequence) ||
      sequence.length !== 4 ||
      !sequence.every((item) => icons.includes(item))
    )
      throw Error("Invalid saved authentication profile");
  }
  for (const stage of register ? ["create", "confirm"] : ["login"]) {
    await waitStage(stage);
    for (const symbol of sequence) {
      const window = bot.currentWindow;
      if (!window || authStage(window) !== stage)
        throw Error("Authentication screen changed");
      const palette = window.slots.slice(18, 34);
      if (
        palette.length !== 16 ||
        new Set(palette.map((item) => item?.name)).size !== 16 ||
        !palette.every((item) => item && icons.includes(item.name))
      )
        throw Error("Unexpected authentication palette");
      const offset = palette.findIndex((item) => item?.name === symbol);
      if (offset < 0) throw Error("Authentication symbol unavailable");
      await bot.clickWindow(18 + offset, 0, 0);
      await delay(400);
    }
  }
  await delay(1400);
  if (authStage(bot.currentWindow))
    throw Error("Authentication was not confirmed");
}
const dialogs = new WeakMap<Bot, AmataDialog>();
function amataDialog(bot: Bot) {
  let dialog = dialogs.get(bot);
  if (!dialog) {
    dialog = new AmataDialog(bot);
    dialogs.set(bot, dialog);
  }
  return dialog;
}
export async function waitForGraveTeleport(
  bot: Bot,
  target: [number, number, number],
  start?: { x: number; y: number; z: number },
  timeoutMs = 10000,
  active = () => true,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && active()) {
    await delay(100);
    if (!bot.entity || !bot.game) continue;
    const p = bot.entity.position;
    const moved = start
      ? Math.hypot(p.x - start.x, p.y - start.y, p.z - start.z)
      : 0;
    if ((!start || moved > 2) &&
        Math.hypot(p.x - target[0], p.y - target[1], p.z - target[2]) <= 8)
      return p.clone();
  }
  throw Error("Amata grave travel was not confirmed");
}
async function graveTeleport(bot: Bot, target: [number, number, number], active = () => true) {
  if (!bot.entity || !bot.game || bot.health <= 0 || !active())
    throw Error("Player is unavailable for grave travel");
  if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
  const dialog = amataDialog(bot);
  dialog.current = undefined;
  bot.chat("/claim");
  for (let i = 0; i < 40 && active() && !dialog.current && !bot.currentWindow; i++)
    await delay(100);
  if (!dialog.current) {
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    throw Error("Amata compass dialog unavailable");
  }
  const index = dialog.find(
    /к (своим вещам|своей могиле)|туда, где погиб/i,
  );
  if (index < 0 || !active()) {
    if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
    throw Error("Amata grave travel unavailable");
  }
  const start = bot.entity.position.clone();
  dialog.click(index);
  const landed = await waitForGraveTeleport(bot, target, start, 10000, active);
  console.log(
    "GRAVE_TELEPORT_CONFIRMED",
    [Math.floor(landed.x), Math.floor(landed.y), Math.floor(landed.z)].join(
      ",",
    ),
  );
}
export async function waitForRandomTravel(
  bot: Bot,
  start: { x: number; y: number; z: number },
  dimension: string,
  timeoutMs = 20000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await delay(100);
    if (!bot.entity || !bot.game) continue;
    const position = bot.entity.position;
    if (
      bot.game.dimension !== dimension ||
      Math.hypot(position.x - start.x, position.z - start.z) > 64
    )
      return position.clone();
  }
  throw Error("Amata random travel was not confirmed");
}
async function randomTravel(bot: Bot) {
  if (!bot.entity || !bot.game || bot.health <= 0)
    throw Error("Player is unavailable for random travel");
  if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
  const start = bot.entity.position.clone();
  const dimension = bot.game.dimension;
  bot.chat("/rtp");
  const landed = await waitForRandomTravel(bot, start, dimension);
  console.log(
    "RANDOM_TRAVEL_CONFIRMED",
    [Math.floor(landed.x), Math.floor(landed.y), Math.floor(landed.z)].join(
      ",",
    ),
  );
}
export const amata: ServerAdapter = {
  id: "amata",
  claimBlock: "lapis_ore",
  claimFeedback: (message, username) => {
    const owner = message.toLowerCase().includes(username.toLowerCase());
    return (
      /участок|приват|территор|твоя земля:/i.test(message) &&
      (/создан|твоя земля: 17 блоков|твой участок|принадлежит тебе/i.test(
        message,
      ) ||
        (owner && /владелец/i.test(message))) &&
      !/нельзя|не удалось|чуж/i.test(message)
    );
  },
  homeCommand: "/home",
  retreatCommand: "/spawn",
  bedMenu: true,
  authenticate,
  randomTravel,
  graveTeleport,
  prepare(bot) {
    // These packet corrections apply only to the 26.3 native protocol client.
    if (bot.version !== "26.3") return;
    const client = bot._client;
    const write = client.write.bind(client);
    let ack:
      | { x: number; y: number; z: number; yRot: number; xRot: number }
      | undefined;
    client.write = (name, data) => {
      const previous = ack;
      ack = name === "teleport_confirm" ? data : undefined;
      if (
        previous &&
        name === "position_look" &&
        data.x === previous.x &&
        data.y === previous.y &&
        data.z === previous.z &&
        data.yaw === previous.yRot &&
        data.pitch === previous.xRot
      )
        return;
      return write(name, data);
    };
    client.on("entity_update_attributes", (packet) => {
      if (packet.entityId !== bot.entity?.id) return;
      const physics = bot.physics as unknown as {
        movementSpeedAttribute: string;
      };
      for (const prop of packet.properties)
        if (
          prop.modifiers?.some(
            (m: { uuid: string }) => m.uuid === "minecraft:effect.speed",
          )
        )
          physics.movementSpeedAttribute = prop.key;
    });
    let previous = "";
    bot.on("physicsTick", () => {
      const { forward, back, left, right, jump, sneak, sprint } =
        bot.controlState;
      const inputs = {
        forward,
        backward: back,
        left,
        right,
        jump,
        shift: sneak,
        sprint,
      };
      const key = JSON.stringify(inputs);
      if (key !== previous) client.write("player_input", { inputs });
      previous = key;
    });
  },
};
