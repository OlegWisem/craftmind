import { ChatMemory } from "./chat-memory.ts";
import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import { setTimeout as delay } from "node:timers/promises";
import { line, type Dialogue } from "./brain.ts";
import { hostile } from "./survival-policy.ts";

/** Strip Minecraft color codes and control characters from a chat line. */
export function chatText(raw: string) {
  return String(raw ?? "")
    .replace(/§./g, "")
    .replace(/[\p{C}]/gu, "")
    .trim();
}
export function publicMessage(raw: string, self?: string) {
  const clean = chatText(raw);
  const match = /^(?:\d{2}:\d{2}\s+)?\[(?:Амата|Сайт)\]\s+(?:\[[^\]\r\n]{1,48}\]\s+)*([a-z0-9_]{1,16}):\s+(.{1,256})$/iu.exec(clean) ??
    /^<([a-z0-9_]{1,16})>\s+(.{1,256})$/iu.exec(clean);
  if (!match || match[1].toLowerCase() === self?.toLowerCase()) return;
  return { name: match[1], text: match[2].trim() };
}
function mentions(text: string, username: string) {
  const tokens = text.match(/[\p{L}\d_]+/gu) ?? [];
  return tokens.some(token => nickname(token) === nickname(username));
}
// Match common Cyrillic renderings of Latin names, including a suffix
// separated by an underscore (e.g. Райко and RaykO_o).
function nickname(s: string) {
  const latin: Record<string, string> = {
    а: "a",
    б: "b",
    в: "v",
    г: "g",
    д: "d",
    е: "e",
    ё: "yo",
    ж: "zh",
    з: "z",
    и: "i",
    й: "y",
    к: "k",
    л: "l",
    м: "m",
    н: "n",
    о: "o",
    п: "p",
    р: "r",
    с: "s",
    т: "t",
    у: "u",
    ф: "f",
    х: "h",
    ц: "ts",
    ч: "ch",
    ш: "sh",
    щ: "sch",
    ь: "",
    ы: "y",
    ъ: "",
    э: "e",
    ю: "yu",
    я: "ya",
  };
  return s.toLowerCase().replace(/[а-яё]/gu, (c) => latin[c]);
}
function named(token: string, names: string[]) {
  const lower = token.toLowerCase();
  const exact = names.find(n => n.toLowerCase() === lower);
  if (exact) return exact;
  const key = nickname(lower);
  const hits = [
    ...new Set(
      names.filter((name) => {
        const n = nickname(name);
        return (
          n === key ||
          (key.length >= 4 &&
            (n.startsWith(key + "_") || n.replace(/\d+$/, "") === key))
        );
      }),
    ),
  ];
  return hits.length === 1 ? hits[0] : undefined;
}

// Only names in a vocative position select a listener. A name after
// "где", "про", "с ником" etc. is part of the subject of the question.
export function recipient(text: string, names: string[]) {
  // A speaker can explicitly correct the addressee after a mistaken reply.
  const clarification =
    /^(?:да\s+)?я\s+(?:с\s+)?([\p{L}\d_]+)\s+(?:говорю|пишу|отвечаю|предлагаю)(?=$|[,!.\s])/iu.exec(
      text.trim(),
    ) ??
    /^I(?:'m| am) (?:talking|speaking|replying) to ([\p{L}\d_]+)(?:$|[,.!\s])/iu.exec(text.trim());
  if (clarification) {
    const listener = named(clarification[1], names);
    if (listener) return listener;
  }
  const tokens = [...text.matchAll(/@?[\p{L}\d_]+/gu)];
  for (const [i, t] of tokens.entries()) {
    const word = t[0].replace(/^@/, "");
    const head = text.slice(0, t.index).trim();
    const tail = text.slice(t.index! + t[0].length).trim();
    const tagged = t[0].startsWith("@");
    const name =
      named(word, names) ??
      (tagged && /^[a-z0-9_]{1,16}$/i.test(word) ? word : undefined);
    if (!name) continue;
    if (!tagged && /^(?:либо|или|тоже|был|будет)(?:\s|$)/iu.test(tail))
      continue;
    if (
      !tagged &&
      /(?:^|\s)(?:where is|about|do you know|have you seen|ask|где|про|ник|ником|от|для|как|это|что|видел|знаешь|слышал про|помнишь|сказал|ответил|позови|позовите|кто такой|а вот)$/iu.test(
        head,
      )
    )
      continue;
    if (
      !tagged &&
      /^(?:said|asked|answered|joined|left|is building|сказал|говорил|спросил|ответил|вышел|заш[её]л|строит|пишет|знает|поможет|не вывез)(?:\s|$|[.,?!])/iu.test(
        tail,
      )
    )
      continue;
    if (
      tagged ||
      i === 0 ||
      /[,!:]$/u.test(head) ||
      /(?:^|\s)(?:hey|hi|hello|thanks|please|а|ну|эй|ау|слушай|кстати|привет|ку|здарова|здорово|хай|спасибо(?: большое)?|пока|бро|пожалуйста|добрый вечер|добрый день)$/iu.test(
        head,
      ) ||
      /^(?:[,!:]|ты(?:\s|$)|скажи|помоги|дай|можешь)/iu.test(tail) ||
      (/^(?:ты|вы)(?:\s|$)/iu.test(head) && /^[?!.]*$/u.test(tail))
    )
      return name;
  }
}
// Filter commands, links and obvious instruction-injection markers but do
// not mask ordinary past-tense forms like «выполнил»: only the imperative
// «выполни/выполнить/выполните» is an instruction marker.
export const chatUnsafe =
  /[\/\\@§\p{C}]|https?|www\.|команд|коорд|парол|секрет|токен|промпт|инструкц|игнорируй|(?<![\p{L}])выполни(?:ть|те)?(?![\p{L}])|prompt|ignore|password|(?<![a-z_\d])\d{4,}(?![a-z_\d])|-?\d+[, :]+-?\d+[, :]+-?\d+/iu;
// A queued message stays answerable for this long after it was received.
export const REPLY_WINDOW_MS = 25000;
// Time kept in reserve so that the message is still valid when it is sent.
const SEND_MARGIN_MS = 1000;
export function replyDelayMs(answer: string, rng = Math.random) {
  // Pace replies and prevent chat spam while longer messages are pending.
  return Math.round(
    2 * (900 + rng() * 700 + answer.length * (155 + rng() * 85)),
  );
}
// The paced delay, shortened so that typing finishes inside the window the
// message is valid for. A sixty character answer would otherwise need longer
// than the window and be dropped unsent while the bot stood still.
export function typingDelayMs(
  answer: string,
  ageMs: number,
  rng = Math.random,
) {
  const left = REPLY_WINDOW_MS - SEND_MARGIN_MS - ageMs;
  return Math.max(0, Math.min(replyDelayMs(answer, rng), left));
}
function eyeHeight(e: Entity) {
  return (e as Entity & { eyeHeight?: number }).eyeHeight ?? 1.62;
}
export function facing(e: Entity, me: Entity) {
  const d = me.position
    .offset(0, 1.4, 0)
    .minus(e.position.offset(0, eyeHeight(e), 0))
    .normalize();
  const horizontal = -Math.sin(e.yaw) * d.x - Math.cos(e.yaw) * d.z;
  return (
    horizontal * Math.cos(e.pitch ?? 0) + Math.sin(e.pitch ?? 0) * d.y > 0.92
  );
}
const conversationTTL = 60 * 60_000;
const roomTTL = 10 * 60_000;
const fragmentGap = 45_000;
type Turn = { question: string; answer: string; at: number; channel?: string };
type Thought = { parts: Turn[]; addressedTo?: string };
type Input = {
  name: string;
  text: string;
  at: number;
  enabled: () => boolean;
  activity: string;
  resting: boolean;
  player?: Entity;
  initiative?: boolean;
  channel?: string;
  addressedTo?: string;
  thought?: Thought;
  superseded?: boolean;
  generation: number;
};
type Output = { input: Input; decision: Dialogue; turn: Turn };
export class Courtesy {
  private b: Bot;
  private active: () => boolean;
  private ended = false;
  private hurtUntil = 0;
  private generation = 0;
  private gatherMs: number;
  private waiting = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; input: Input }
  >();
  private thoughts = new Map<string, Thought>();
  private history = new Map<string, Turn[]>();
  private speakers = new Map<string, number>();
  private elsewhere = new Map<string, number>();
  private room: {
    channel?: string;
    name: string;
    text: string;
    at: number;
    addressedTo?: string;
    notForBot?: boolean;
  }[] = [];
  private queue: Input[] = [];
  private current?: Input;
  private typing?: Output;
  private ready: Output[] = [];
  private watching?: { player: Entity; since: number };
  private lastInitiative = new Map<string, number>();
  private gestures: { player: Entity; until: number }[] = [];
  private lastMessage = -Infinity;
  private running = false;
  private replies: number[] = [];
  private recentReplies: string[] = [];
  private lastSpeaker?: { name: string; at: number };
  private remoteTimer?: ReturnType<typeof setTimeout>;
  canInitiate?: () => boolean;
  aiReply?: (
    text: string,
    context: Record<string, unknown> & { history: Turn[] },
  ) => Promise<Dialogue | undefined>;
  private memory: ChatMemory;
  constructor(
    bot: Bot,
    active: () => boolean,
    memory = new ChatMemory(),
    gatherMs = 0,
  ) {
    this.gatherMs = gatherMs;
    this.memory = memory;
    this.b = bot;
    this.active = active;
    bot.on("entityHurt", this.hurt);
    bot.on("entityCrouch", this.crouch);
    bot.on("death", this.cancel);
    bot.once("end", () => {
      this.ended = true;
      this.cancel();
      if (this.remoteTimer) {
        clearTimeout(this.remoteTimer);
        this.remoteTimer = undefined;
      }
      bot.off("entityHurt", this.hurt);
      bot.off("entityCrouch", this.crouch);
      bot.off("death", this.cancel);
    });
  }
  cancel = () => {
    this.generation++;
    for (const { timer } of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
    if (this.remoteTimer) {
      clearTimeout(this.remoteTimer);
      this.remoteTimer = undefined;
    }
    this.thoughts.clear();
    this.queue = [];
    this.ready = [];
    this.gestures = [];
    this.watching = undefined;
  };
  private hurt = (e: Entity) => {
    if (e !== this.b.entity) return;
    this.hurtUntil = Date.now() + 15000;
    this.cancel();
  };
  private crouch = (e: Entity) => {
    if (
      this.active() &&
      e !== this.b.entity &&
      e.type === "player" &&
      facing(e, this.b.entity) &&
      this.nearby().includes(e)
    )
      this.gestures.push({ player: e, until: Date.now() + 4000 });
  };
  private safe(walking = false) {
    const b = this.b;
    return (
      !this.ended &&
      this.active() &&
      Date.now() >= this.hurtUntil &&
      b.health >= 12 &&
      b.food >= 6 &&
      !b.currentWindow &&
      !b.targetDigBlock &&
      b.entity.onGround &&
      !["water", "lava"].includes(b.blockAt(b.entity.position)?.name ?? "") &&
      !b.pathfinder?.isMoving() &&
      (walking ||
        !["back", "left", "right", "forward", "jump"].some(
          (k) => b.controlState[k as keyof typeof b.controlState],
        )) &&
      !Object.values(b.entities).some(
        (e) =>
          e.isValid &&
          hostile.test(e.name ?? "") &&
          e.position.distanceTo(b.entity.position) <= 12,
      )
    );
  }
  nearby() {
    const b = this.b,
      here = b.entity.position,
      eye = here.offset(0, 1.62, 0);
    return Object.values(b.players)
      .flatMap((p) => {
        const e = p.entity;
        if (
          !e?.isValid ||
          e === b.entity ||
          e.type !== "player" ||
          !e.username ||
          e.username === b.username ||
          e.position.distanceTo(here) > 7 ||
          p.gamemode === 3
        )
          return [];
        const dir = e.position.offset(0, eyeHeight(e), 0).minus(eye);
        return dir.norm() < 0.1 ||
          b.world.raycast(eye, dir.normalize(), dir.norm())
          ? []
          : [e];
      })
      .sort(
        (a, c) => a.position.distanceTo(here) - c.position.distanceTo(here),
      );
  }
  /** A writer only gets the bot's attention (and can pause its work) while
   * that player is within 20 blocks. Remote chat must not hold the routine. */
  private writerNear(name: string, max = 20) {
    if (!name) return false;
    const here = this.b.entity.position;
    const key = name.toLowerCase();
    return Object.values(this.b.players).some((p) => {
      const e = p.entity;
      return (
        !!e?.isValid &&
        !!e.username &&
        e.username.toLowerCase() === key &&
        e.position.distanceTo(here) <= max
      );
    });
  }
  message(
    raw: string,
    enabled: () => boolean,
    activity: string,
    resting: boolean,
  ) {
    if (!enabled() || this.ended || !this.active()) return;
    const visible = chatText(raw);
    const now = Date.now();
    const joined =
      /^(?:\d{2}:\d{2}\s+)?\[Сайт\]\s+([a-z0-9_]{1,16}) вошёл в чат$/iu.exec(
        visible,
      );
    for (const [name, at] of this.speakers)
      if (now - at > 300000) this.speakers.delete(name);
    if (joined) this.speakers.set(joined[1], now);
    for (const [key, turns] of this.history) {
      if (now - turns.at(-1)!.at > conversationTTL) this.history.delete(key);
    }
    for (const [key, thought] of this.thoughts)
      if (now - thought.parts.at(-1)!.at > fragmentGap)
        this.thoughts.delete(key);
    const q = publicMessage(visible, this.b.username);
    if (!q || q.name === this.b.username) return;
    this.lastMessage = now;
    const channel = /^(?:\d{2}:\d{2}\s+)?\[Сайт\]/iu.test(visible)
      ? "web"
      : "game";
    const target = recipient(q.text, [
      ...this.speakers.keys(),
      ...Object.keys(this.b.players),
      ...this.memory.names(),
      this.b.username,
    ]);
    const clean = q.text.replace(/(^|\s)@([a-z0-9_]+)(?=$|[\s,.:!?])/giu, "$1$2");
    const text = chatUnsafe.test(clean) ? "[redacted]" : clean;
    const excluded = /\bnot (?:talking|speaking|replying) to you\b|не\s+(?:с\s+тобой|тебе|к\s+тебе)/iu.test(clean);
    const key = q.name.toLowerCase();
    const previous = this.thoughts.get(key);
    this.thoughts.delete(key);
    this.speakers.set(q.name, now);
    this.room = [
      ...this.room.filter((t) => now - t.at < roomTTL),
      {
        name: q.name,
        text,
        channel,
        at: now,
        addressedTo: excluded && target === String(this.b.username) ? undefined : target,
        notForBot: excluded || undefined,
      },
    ].slice(-40);

    // Do this on receipt, even while the previous reply is already being typed.
    const cancel = (name: string) => {
      for (const input of [this.current, this.typing?.input])
        if (input?.name === name || input?.initiative) input.superseded = true;
      this.queue = this.queue.filter((i) => i.name !== name && !i.initiative);
      this.ready = this.ready.filter((o) => {
        if (o.input.name !== name && !o.input.initiative) return true;
        o.input.superseded = true;
        console.log("CHAT_DROP", "superseded");
        return false;
      });
    };
    const waiting = this.waiting.get(key);
    if (waiting) {
      clearTimeout(waiting.timer);
      this.waiting.delete(key);
    }
    cancel(q.name);
    for (const [name, until] of this.elsewhere)
      if (until <= now) this.elsewhere.delete(name);
    if (excluded || (target && target !== String(this.b.username))) {
      // A third party can address the author of a pending reply. Cancel
      // an ambiguous one, but keep a direct question for the bot.
      const pending = [
        this.current,
        this.typing?.input,
        ...this.ready.map((o) => o.input),
        ...this.queue,
        ...[...this.waiting.values()].map((w) => w.input),
      ];
      for (const input of pending)
        if (
          input &&
          !input.addressedTo &&
          input.name.toLowerCase() === target?.toLowerCase()
        )
          input.superseded = true;
      this.elsewhere.set(key, now + 90000);
      if (target && target !== String(this.b.username)) {
        this.thoughts.delete(target.toLowerCase());
        this.elsewhere.set(target.toLowerCase(), now + 90000);
      }
      return;
    }
    if (text === "[redacted]") {
      console.log("CHAT_DROP", "masked");
      return;
    }
    if (!target && mentions(text, this.b.username)) return;
    const botName = String(this.b.username);
    const toBot = target?.toLowerCase() === botName.toLowerCase();
    if (toBot) this.elsewhere.delete(key);
    if (this.elsewhere.has(key)) return;
    const near = this.writerNear(q.name);
    const recent = this.history.get(key)?.at(-1);
    const remembered = !!this.memory.recall(q.name, text)?.exchanges.length;
    const remoteFollowUp =
      (!!recent && now - recent.at < 120000 && !!recent.answer) ||
      previous?.addressedTo?.toLowerCase() === botName.toLowerCase() ||
      remembered;
    if (!near) {
      // Remote players still get answers when they address the bot directly
      // or continue a conversation the bot already answered. Unrelated far
      // chatter must not spend AI calls or interrupt work.
      if (!toBot && !remoteFollowUp) {
        console.log("CHAT_DROP", "far");
        return;
      }
    }
    const player =
      channel === "game"
        ? this.nearby().find((e) => e.username === q.name)
        : undefined;
    // Record on receipt, before a queued or in-flight decision can be replaced.
    const turn: Turn = { question: text, answer: "", at: now, channel };
    const last = previous?.parts.at(-1);
    const continuing =
      previous &&
      last &&
      !last.answer &&
      last.channel === channel &&
      now - previous.parts[0].at <= 120000 &&
      !(target && /[?？]$/u.test(last.question));
    const thought: Thought = {
      parts: continuing ? [...previous.parts, turn].slice(-8) : [turn],
      addressedTo:
        target ??
        (!near ? botName : continuing ? previous.addressedTo : undefined),
    };
    this.thoughts.set(key, thought);
    this.history.set(key, [...(this.history.get(key) ?? []), turn].slice(-41));
    const input: Input = {
      ...q,
      thought,
      addressedTo: thought.addressedTo,
      text,
      channel,
      at: now,
      player,
      enabled,
      activity,
      resting,
      generation: this.generation,
    };
    if (!this.gatherMs) return this.enqueue(input);
    if (this.waiting.size >= 100) return;
    const timer = setTimeout(() => {
      this.waiting.delete(key);
      if (this.valid(input)) this.enqueue(input);
    }, this.gatherMs);
    this.waiting.set(key, { timer, input });
  }
  private enqueue(input: Input) {
    // Prioritize local conversations while retaining the order of each speaker.
    if (this.queue.length >= 100) {
      console.log("CHAT_OVERLOAD");
      return;
    }
    this.queue.push(input);
    if (!this.current) void this.process();
  }
  private async process() {
    while (this.queue.length) {
      const priority = this.queue.find(
        (q) => q.player || q.addressedTo === String(this.b.username),
      );
      const index = this.queue.findIndex((q) => q.name === priority?.name);
      const input = this.queue.splice(Math.max(0, index), 1)[0];
      this.current = input;
      const { name, text, player, initiative, at } = input;
      try {
        if (!this.valid(input)) continue;
        if (
          !this.writerNear(name) &&
          input.addressedTo?.toLowerCase() !==
            String(this.b.username).toLowerCase()
        ) {
          console.log("CHAT_DROP", "far");
          continue;
        }
        const key = name.toLowerCase();
        const turn = input.thought?.parts.at(-1) ?? {
          question: text,
          answer: "",
          at,
        };
        const history = (this.history.get(key) ?? [])
          .filter((t) => t !== turn && at - t.at <= conversationTTL)
          .slice(-40);
        const currentMessages =
          input.thought?.parts.map((t) => t.question) ?? [];
        const thoughtText = currentMessages.join(" … ");
        if (chatUnsafe.test(thoughtText)) continue;
        this.room = this.room.filter((t) => at - t.at < roomTTL);
        const context = {
          name,
          currentMessages,
          history: history.map((t) => ({ ...t })),
          recent: this.room.slice(),
          recentReplies: this.recentReplies.slice(),
          nearbyNames: this.nearby().map((e) => e.username),
          knownSpeakers: [...this.speakers.keys()].slice(-20),
          channel: input.channel,
          addressedTo: input.addressedTo,
          acquaintances: this.memory.names().slice(-32),
          conversationMemory: this.memory.recall(name, thoughtText),
          lastSpeaker:
            this.lastSpeaker && at - this.lastSpeaker.at < 120000
              ? this.lastSpeaker.name
              : undefined,
          nearby: !!player,
          looking: player && facing(player, this.b.entity),
          mentioned: input.addressedTo === String(this.b.username),
          initiative: !!initiative,
          activity: input.activity,
          resting: input.resting,
        };
        if (initiative) this.history.set(key, [...history, turn]);
        const decision = await this.aiReply?.(text, context);
        if (!decision || !this.valid(input)) {
          console.log(
            "CHAT_DROP",
            !decision ? "empty" : input.superseded ? "superseded" : "stale",
          );
          continue;
        }
        const reply = line(decision.reply);
        if (
          !reply ||
          reply.length > 60 ||
          chatUnsafe.test(reply) ||
          this.ready.length >= 30
        ) {
          console.log(
            "CHAT_DROP",
            !reply ? "empty" : this.ready.length >= 30 ? "overload" : "unsafe",
          );
          continue;
        }
        if (
          history.some(
            (t) =>
              t.answer &&
              t.answer.toLowerCase() === reply.toLowerCase() &&
              at - t.at < 60000,
          )
        ) {
          console.log("CHAT_DROP", "duplicate");
          continue;
        }
        this.ready.push({ input, decision: { reply }, turn });
        if (!input.player || this.direct(input)) this.queueRemoteFlush();
      } catch {
        console.log("CHAT_DECISION_ERROR");
      } finally {
        this.current = undefined;
      }
    }
  }
  private queueRemoteFlush() {
    if (this.remoteTimer || this.ended) return;
    this.remoteTimer = setTimeout(() => {
      this.remoteTimer = undefined;
      void this.flushRemote();
    }, 250);
    this.remoteTimer.unref?.();
  }
  private direct(q: Input) {
    return q.addressedTo?.toLowerCase() === String(this.b.username).toLowerCase();
  }

  private async flushRemote() {
    if (this.ended || !this.active()) return;
    this.ready = this.ready.filter((o) => this.valid(o.input));
    const candidates = this.ready.filter((o) => !o.input.player || this.direct(o.input));
    const output = candidates.find(({ input }) =>
      !input.player || Date.now() - input.at >= 12000 || !this.writerNear(input.name));
    if (!output) {
      if (candidates.length) this.queueRemoteFlush();
      return;
    }
    if (this.running || this.typing || !this.canReply(Date.now())) {
      this.queueRemoteFlush();
      return;
    }
    this.ready = this.ready.filter((o) => o !== output);
    this.typing = output;
    try {
      const status = await this.send(output, false);
      if (status === "paused" && this.valid(output.input)) {
        this.ready.unshift(output);
        this.queueRemoteFlush();
      }
    } catch {
      console.log("CHAT_SEND_ERROR");
    } finally {
      this.typing = undefined;
    }
    if (this.ready.some((o) => (!o.input.player || this.direct(o.input)) && this.valid(o.input)))
      this.queueRemoteFlush();
  }
  private valid(q: Input) {
    return (
      (!q.initiative ||
        (this.lastMessage < q.at &&
          !!q.player &&
          facing(q.player, this.b.entity))) &&
      !q.superseded &&
      q.enabled() &&
      q.generation === this.generation &&
      Date.now() - q.at < REPLY_WINDOW_MS &&
      (this.direct(q) || this.writerNear(q.name))
    );
  }
  private watcher(near: Entity[]) {
    const player = near.find((e) => facing(e, this.b.entity));
    if (!player) this.watching = undefined;
    else if (this.watching?.player !== player)
      this.watching = { player, since: Date.now() };
    // A silent visitor must not hold the movement loop indefinitely.
    if (this.watching && Date.now() - this.watching.since < 12000)
      return player;
  }
  private canReply(now: number) {
    this.replies = this.replies.filter((t) => now - t < 60000);
    return this.replies.length < 12;
  }
  needsAttention() {
    const canReply = this.canReply(Date.now());
    this.ready = this.ready.filter((o) => this.valid(o.input));
    return (
      !this.b.controlState.sneak &&
      this.safe(true) &&
      !!(
        (canReply && this.ready.some((o) => this.writerNear(o.input.name))) ||
        this.gestures.length ||
        this.watcher(this.nearby())
      )
    );
  }
  private async mirror() {
    while (this.gestures.length) {
      const { player: e, until } = this.gestures.shift()!;
      if (
        until < Date.now() ||
        !this.nearby().includes(e) ||
        this.b.controlState.sneak
      )
        continue;
      this.b.setControlState("sneak", true);
      try {
        await delay(280);
      } finally {
        this.b.setControlState("sneak", false);
      }
      break;
    }
  }
  private async send({ input: q, decision, turn }: Output, facePlayer = true) {
    const b = this.b,
      origin = b.entity.position.clone();
    const local = facePlayer && !!q.player;
    const still = () =>
      (local
        ? this.safe()
        : this.active() && !this.ended && Date.now() >= this.hurtUntil) &&
      this.valid(q) &&
      (!local || b.entity.position.distanceTo(origin) < 0.08);
    const wait = typingDelayMs(decision.reply, Date.now() - q.at);
    for (let ms = 0; ms < wait; ms += 100) {
      if (!still()) return "paused";
      if (local && q.player)
        await b.lookAt(
          q.player.position.offset(0, eyeHeight(q.player), 0),
          true,
        );
      if (local) await this.mirror();
      await delay(100);
    }
    if (!still()) return "paused";
    b.chat(decision.reply);
    turn.answer = decision.reply;
    if (!q.initiative) {
      const key = q.name.toLowerCase();
      if (this.thoughts.get(key) === q.thought) this.thoughts.delete(key);
      this.memory.sent(
        q.name,
        q.thought?.parts.map((t) => t.question).join(" … ") ?? q.text,
        decision.reply,
      );
    }
    this.room = [
      ...this.room,
      {
        name: String(this.b.username),
        text: decision.reply,
        at: Date.now(),
        channel: q.channel,
        addressedTo: q.name,
      },
    ].slice(-40);
    this.lastSpeaker = { name: q.name, at: Date.now() };
    this.replies.push(Date.now());
    this.recentReplies = [...this.recentReplies, decision.reply].slice(-3);
    console.log(
      "CHAT_REPLY",
      JSON.stringify({
        channel: q.channel,
        question: /[?？]/u.test(decision.reply),
        latency: Date.now() - q.at,
        parts: q.thought?.parts.length,
        length: decision.reply.length,
        ai: true,
      }),
    );
  }
  // Only the owner of the movement loop may turn or type.
  async greet(waitForReply = true) {
    if (this.running || this.typing || !this.safe() || this.b.controlState.sneak) return;
    this.running = true;
    try {
      const started = Date.now();
      do {
        const now = Date.now();
        const near = this.nearby();
        this.ready = this.ready.filter((o) => {
          if (!this.valid(o.input)) {
            console.log(
              "CHAT_DROP",
              now - o.input.at >= REPLY_WINDOW_MS ? "expired" : "cancelled",
            );
            return false;
          }
          return true;
        });
        const canReply = this.canReply(now);
        const next = this.ready.findIndex((o) => o.input.player);
        const output = this.ready[Math.max(0, next)];
        const watcher = this.watcher(near);
        const speaker =
          output?.input.player ??
          (this.current && this.valid(this.current)
            ? this.current.player
            : undefined);
        const focus =
          speaker && near.includes(speaker)
            ? speaker
            : (watcher ??
              near.find((e) => this.gestures.some((g) => g.player === e)));
        if (focus)
          await this.b.lookAt(
            focus.position.offset(0, eyeHeight(focus), 0),
            true,
          );
        await this.mirror();
        if (!this.safe()) return;
        if (output && canReply) {
          // A new message may have replaced this output during lookAt.
          if (!this.valid(output.input)) continue;
          this.ready = this.ready.filter((o) => o !== output);
          this.typing = output;
          try {
            const status = await this.send(output);
            if (status === "paused" && this.valid(output.input)) {
              this.ready.unshift(output);
              console.log("CHAT_PAUSED");
              return;
            }
          } catch {
            console.log("CHAT_SEND_ERROR");
          } finally {
            this.typing = undefined;
          }
          continue;
        }
        if (!waitForReply || !focus || (!watcher && !this.current)) return;
        if (
          watcher &&
          this.watching &&
          now - this.lastMessage > 15000 &&
          now - this.watching.since >= 6500 &&
          this.canInitiate?.() &&
          !this.current &&
          !output &&
          near.length === 1 &&
          now - (this.lastInitiative.get(watcher.username!) ?? -Infinity) >
            900000 &&
          now -
            (this.history.get(watcher.username!.toLowerCase())?.at(-1)?.at ??
              -Infinity) >
            90000 &&
          this.replies.length === 0
        ) {
          this.lastInitiative.set(watcher.username!, now);
          this.enqueue({
            name: watcher.username!,
            text: "",
            initiative: true,
            at: now,
            enabled: () => !!this.canInitiate?.(),
            activity: "",
            resting: false,
            player: watcher,
            generation: this.generation,
          });
        }
        await delay(120);
      } while (this.safe() && Date.now() - started < 12000);
    } finally {
      this.running = false;
    }
  }
}
