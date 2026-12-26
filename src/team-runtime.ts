/**
 * Mineflayer runtime adapter for the durable multi-bot TeamBoard core.
 *
 * Each independently profiled bot owns its own TeamBotRuntime, ControlSupervisor,
 * Skills executor and connection. Coordination happens only through TeamBoard,
 * KnowledgeStore and TeamChatArbiter files under the team state directory.
 * Every task completion requires observed world/inventory/container evidence;
 * failed tasks are quarantined for review rather than falsely completed.
 */
import { createHash } from "node:crypto";
import {
  chestTransferDeltas,
  containerRoom,
  countChestItems,
  matchesChestItem,
  slotRoom,
} from "./chest-transfer.ts";
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import {
  TeamBoard,
  memberIdentity,
  type MemberIdentity,
  type NormalizedTeamConfig,
  type TaskTicket,
  type TeamSkill,
} from "./team.ts";
import type {
  KnowledgeFactInput,
  KnowledgeFactView,
  KnowledgeKind,
  KnowledgeQuery,
  KnowledgeStore,
  KnowledgeValidationResult,
} from "./team-knowledge.ts";
import {
  formatBotMessage,
  type ChatDecision,
  type ChatMessageInput,
  type TeamChatArbiter,
} from "./team-chat.ts";
import {
  Skills,
  inventory,
  runControlAction,
  withControlLease,
} from "./skills.ts";
import { createControlSupervisor, type ControlSupervisor } from "./supervisor.ts";
import { CROPS, cropFor } from "./survival.ts";
import { isNight } from "./survival-policy.ts";
import { air, inside, pos, xyz, type Box, type Point, type Zone } from "./world.ts";

export type TeamBlueprintCell = {
  at: Point;
  name: string;
  section: string;
  state?: Record<string, string>;
};

export type TeamBlueprint = {
  project: string;
  cells: TeamBlueprintCell[];
};

export type TeamRuntimeZone = {
  /** Member's full authorized travel area, used for movement. */
  travel?: Box;
  home?: Point;
  dimension?: string;
};

export type TeamTaskResult = {
  member: string;
  taskId: string;
  kind: TeamSkill;
  ok: boolean;
  evidence?: string;
  error?: string;
  durationMs: number;
};

export type ChestChunkEvent = {
  taskId: string;
  worker: string;
  epoch: number;
  direction: "deliver" | "retrieve";
  chestId: string;
  item: string;
  itemType?: number;
  itemMetadata?: number | null;
  quantity: number;
  chunk: number;
  moved: number;
  remaining: number;
};

export type TeamPlacementEvent = {
  member: string;
  taskId: string;
  project: string;
  section: string;
  placed: number;
  total: number;
  cell: TeamBlueprintCell;
};

export type TeamRuntimeOptions = {
  board: TeamBoard;
  identity: MemberIdentity;
  privateStateKey: string;
  bot: Bot;
  active: () => boolean;
  zone?: TeamRuntimeZone;
  knowledge?: KnowledgeStore;
  chat?: TeamChatArbiter;
  blueprint?: TeamBlueprint;
  supervisor?: ControlSupervisor;
  heartbeatMs?: number;
  taskLeaseMs?: number;
  /** Optional target-area authorization callback (travel/build intersections). */
  allowed?: (point: Vec3) => boolean;
  canChange?: (point: Vec3) => boolean;
  canHarvestAt?: (point: Vec3) => boolean;
  reply?: (
    decision: ChatDecision,
    speaker: string,
    text: string,
  ) => string | undefined;
  /** Whether task completion emits a bounded bot-to-bot done envelope. */
  announceTaskDone?: boolean;
  /** Lab/test progress hook, called after each verified permanent placement. */
  onPlacement?: (event: TeamPlacementEvent) => void | Promise<void>;
  /** Bounded stackable chest movement chunk size (ordinary default 64). */
  chestChunkSize?: number;
  /** Fixture-only hook after an observed physical chest chunk, before durable
   * completion is recorded. Inactive for ordinary agents. */
  onChestChunk?: (event: ChestChunkEvent) => void | Promise<void>;
  /** Optional log sink; defaults to stdout line logging when enabled. */
  log?: (kind: string, data?: Record<string, unknown>) => void;
  /** Clock override for tests/deterministic fixtures. */
  now?: () => number;
};

const RAW_GATHER = new Set([
  "cobblestone",
  "diorite",
  "raw_iron",
  "raw_copper",
  "raw_gold",
  "diamond",
  "redstone",
  "lapis_lazuli",
  "emerald",
  "coal",
  "oak_log",
  "spruce_log",
  "birch_log",
  "jungle_log",
  "acacia_log",
  "dark_oak_log",
  "sand",
  "dirt",
]);

const CHAT_REPLY_MAX = 240;

function bounded(text: unknown, max = 500): string {
  const clean = String(text ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length <= max ? clean : clean.slice(0, Math.max(0, max - 3)) + "...";
}

function boxContaining(boxes: readonly Box[]): Box | undefined {
  if (!boxes.length) return undefined;
  const out = [...boxes[0]!] as Box;
  for (const box of boxes.slice(1)) {
    for (let i = 0; i < 3; i++) {
      out[i] = Math.min(out[i]!, box[i]!);
      out[i + 3] = Math.max(out[i + 3]!, box[i + 3]!);
    }
  }
  return out;
}

export class TeamBotRuntime {
  readonly board: TeamBoard;
  readonly identity: MemberIdentity;
  readonly config: NormalizedTeamConfig;
  readonly bot: Bot;
  readonly knowledge?: KnowledgeStore;
  readonly chat?: TeamChatArbiter;
  readonly blueprint?: TeamBlueprint;
  readonly supervisor: ControlSupervisor;
  readonly ownsSupervisor: boolean;
  readonly options: TeamRuntimeOptions;
  readonly memberConfig: NormalizedTeamConfig["members"][number];
  busy = false;
  stopped = false;
  currentTaskId?: string;
  lastError?: string;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private chatListener?: (username: string, message: string) => void;
  private lastHeartbeatAt = 0;
  private lastChatPresenceAt = 0;

  constructor(options: TeamRuntimeOptions) {
    this.options = options;
    this.board = options.board;
    this.bot = options.bot;
    this.identity = memberIdentity(options.board.getConfig(), options.identity);
    this.config = options.board.getConfig();
    this.memberConfig = this.config.members.find(
      (member) => member.name === this.identity.name,
    )!;
    if (this.memberConfig.privateStateKey !== options.privateStateKey)
      throw Error("private state key does not match configured member binding");
    this.knowledge = options.knowledge;
    this.chat = options.chat;
    this.blueprint = options.blueprint;
    this.supervisor = options.supervisor ?? createControlSupervisor();
    this.ownsSupervisor = !options.supervisor;
    options.board.registerMember({
      ...this.identity,
      privateStateKey: options.privateStateKey,
    });
  }

  private log(kind: string, data: Record<string, unknown> = {}) {
    try {
      if (this.options.log) this.options.log(kind, data);
      else console.log(kind, JSON.stringify(data));
    } catch {
      // Logging must never break coordination.
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private position(): Point {
    return xyz(this.bot.entity.position);
  }

  private zoneForTask(task: { area: Box; dimension?: string }): Zone {
    const travel =
      this.options.zone?.travel ??
      boxContaining(this.memberConfig.areas) ??
      task.area;
    const current = this.position();
    return {
      home: this.options.zone?.home ?? current,
      build: task.area,
      mine: task.area,
      travel,
      dimension:
        task.dimension ?? this.options.zone?.dimension ?? this.bot.game.dimension,
    };
  }

  private allowedForTask(task: { area: Box }): (point: Vec3) => boolean {
    return (point: Vec3) => {
      if (!inside(task.area, point)) return false;
      if (this.options.allowed && !this.options.allowed(point)) return false;
      return true;
    };
  }

  private async updateChatPresence(force = false) {
    if (!this.chat) return;
    const now = this.now();
    if (!force && now - this.lastChatPresenceAt < 350) return;
    this.lastChatPresenceAt = now;
    try {
      this.chat.updateChatPresence(this.identity, {
        online: true,
        busy: this.busy,
        incapacitated: (this.bot.health ?? 0) <= 0,
        paused: !this.options.active(),
        health: Math.max(0, Math.min(20, this.bot.health ?? 20)),
        food: Math.max(0, Math.min(20, this.bot.food ?? 20)),
        position: this.position(),
        dimension: this.bot.game.dimension,
      });
    } catch {
      // Presence is advisory; the board heartbeat remains authoritative.
    }
  }

  /** Heartbeat, expiry tick, coordinator election/renewal and failover recovery. */
  heartbeatNow() {
    if (this.stopped) return;
    const health = Math.max(0, Math.min(20, Number(this.bot.health ?? 20)));
    const food = Math.max(0, Math.min(20, Number(this.bot.food ?? 20)));
    const position = this.position();
    try {
      this.board.heartbeat({
        ...this.identity,
        privateStateKey: this.options.privateStateKey,
        health,
        food,
        night: isNight(this.bot.time?.timeOfDay ?? null),
        position,
        dimension: this.bot.game.dimension,
        busy: this.busy,
        ...(health <= 0 ? { status: "incapacitated" as const } : {}),
      });
    } catch (error) {
      this.lastError = bounded(error, 200);
    }
    try {
      this.board.expireLeases();
      this.board.electCoordinator();
    } catch (error) {
      this.lastError = bounded(error, 200);
    }
    try {
      const coordinator = this.board.coordinatorView();
      if (coordinator?.member === this.identity.name)
        this.recoverUnavailableTasks();
    } catch (error) {
      this.lastError = bounded(error, 200);
    }
    this.lastHeartbeatAt = this.now();
    void this.updateChatPresence(true);
  }

  /**
   * Coordinator-only recovery: expire stale leases and requeue quarantined
   * idempotent build/repair tasks whose worker is no longer online. Non-build
   * tasks remain in human/manual review because physical stock is uncertain.
   */
  recoverUnavailableTasks(): string[] {
    const recovered: string[] = [];
    let status;
    try {
      status = this.board.status();
    } catch {
      return recovered;
    }
    const members = new Map(status.members.map((m) => [m.name, m]));
    for (const task of status.tasks) {
      if (task.status !== "review") continue;
      const worker = task.worker;
      if (!worker || worker === this.identity.name) continue;
      const member = members.get(worker);
      if (
        member &&
        (member.status === "online" || member.status === "registered") &&
        !member.paused
      )
        continue;
      if (task.kind !== "build" && task.kind !== "repair") continue;
      try {
        this.board.reassignTask(task.id, {
          evidence: `${worker} unavailable (${member?.status ?? "missing"}); idempotent ${task.kind} task requeued after lease quarantine`,
        });
        recovered.push(task.id);
        this.log("TEAM_TASK_REASSIGNED", {
          member: this.identity.name,
          taskId: task.id,
          previousWorker: worker,
          reason: "worker unavailable",
        });
      } catch (error) {
        this.log("TEAM_REASSIGN_FAILED", {
          member: this.identity.name,
          taskId: task.id,
          error: bounded(error, 200),
        });
      }
    }
    return recovered;
  }

  start() {
    if (this.heartbeatTimer || this.stopped) return;
    this.heartbeatNow();
    const chatListener = (username: string, message: string) => {
      if (username === this.identity.name) return;
      try {
        this.handleChat(username, message);
      } catch (error) {
        this.log("TEAM_CHAT_ERROR", {
          member: this.identity.name,
          error: bounded(error, 200),
        });
      }
    };
    this.chatListener = chatListener;
    this.bot.on("chat", chatListener);
    const interval = Math.max(250, Math.min(10000, this.options.heartbeatMs ?? 1000));
    this.heartbeatTimer = setInterval(() => {
      try {
        this.heartbeatNow();
      } catch (error) {
        this.lastError = bounded(error, 200);
      }
    }, interval);
    this.heartbeatTimer.unref?.();
  }

  stop(reason = "stopped") {
    if (this.stopped) return;
    this.stopped = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
    if (this.chatListener) {
      try {
        this.bot.off("chat", this.chatListener);
      } catch {}
      this.chatListener = undefined;
    }
    try {
      void this.updateChatPresence(true);
      if (this.chat)
        this.chat.updateChatPresence(this.identity, {
          online: false,
          busy: false,
        });
    } catch {}
    try {
      this.board.offlineMember(this.identity, bounded(reason, 200));
    } catch {}
    if (this.ownsSupervisor) {
      try {
        this.supervisor.close();
      } catch {}
    }
  }

  /** Compute a stable message id across bots receiving the same chat line. */
  private chatMessageId(username: string, text: string): string {
    const bucket = Math.floor(this.now() / 5000);
    return (
      "m-" +
      createHash("sha256")
        .update(`${username}\u0000${text}\u0000${bucket}`)
        .digest("hex")
        .slice(0, 24)
    );
  }

  /**
   * Process one external/team chat line through the persisted arbiter. At most
   * one responder is elected; only that member sends/commits a reply.
   */
  handleChat(username: string, message: string): ChatDecision | undefined {
    if (!this.chat || this.stopped || !message.trim()) return;
    this.heartbeatNow();
    void this.updateChatPresence(true);
    const id = this.chatMessageId(username, message);
    const input: ChatMessageInput = {
      id,
      speaker: username,
      text: message,
      timestamp: this.now(),
      dimension: this.bot.game.dimension,
    };
    const decision = this.chat.decideChatResponse(this.identity, input);
    if (!decision.shouldReply || decision.member !== this.identity.name)
      return decision;
    if (!decision.token || !this.options.active() || this.busy) return {
      ...decision,
      shouldReply: false,
      reason: "responder-unavailable",
    };
    const defaultText =
      this.memberConfig.chat?.language?.toLowerCase().startsWith("ru")
        ? `${this.identity.name}: принято (${decision.reason})`
        : `${this.identity.name}: acknowledged (${decision.reason})`;
    let reply =
      this.options.reply?.(decision, username, message) ?? defaultText;
    reply = bounded(reply, CHAT_REPLY_MAX);
    if (!reply) return { ...decision, shouldReply: false, reason: "empty-reply" };
    try {
      this.bot.chat(reply);
      this.chat.recordChatReply(this.identity, {
        token: decision.token,
        text: reply,
        conversationKey: decision.conversationKey,
        messageId: id,
      });
      this.log("TEAM_CHAT_REPLY", {
        member: this.identity.name,
        to: username,
        conversation: decision.conversationKey,
        reason: decision.reason,
        length: reply.length,
      });
    } catch (error) {
      this.log("TEAM_CHAT_REPLY_FAILED", {
        member: this.identity.name,
        error: bounded(error, 200),
      });
      return { ...decision, shouldReply: false, reason: "send-failed" };
    }
    return decision;
  }

  private async pulse(ticket: TaskTicket, progress?: string): Promise<boolean> {
    try {
      return this.board.pulseTask(ticket, progress ?? this.currentProgress, this.options.taskLeaseMs);
    } catch {
      return false;
    }
  }

  private currentProgress = "claimed";
  private progressText(ticket: TaskTicket, text: string) {
    this.currentProgress = bounded(text, 180);
    return this.pulse(ticket, this.currentProgress);
  }

  private announceDone(ticket: TaskTicket, evidence: string) {
    if (!this.chat || this.options.announceTaskDone === false) return;
    try {
      const nonce = createHash("sha256")
        .update(`${ticket.taskId}:${ticket.epoch}`)
        .digest("hex")
        .slice(0, 16);
      const wire = formatBotMessage(
        {
          nonce,
          taskId: ticket.taskId,
          round: 1,
          from: this.identity.name,
          type: "done",
          text: bounded(evidence, 80),
        },
        this.config,
        4,
      );
      this.bot.chat(wire);
    } catch {
      // Bot protocol announcements are best effort and bounded to one line.
    }
  }

  /** Claim and execute one eligible team task, or return undefined when idle. */
  async claimAndRunOne(taskId?: string): Promise<TeamTaskResult | undefined> {
    if (this.stopped || this.busy || !this.options.active()) return undefined;
    this.heartbeatNow();
    const started = this.now();
    let ticket: TaskTicket | undefined;
    try {
      ticket = this.board.claimTask(this.identity, {
        ttlMs: this.options.taskLeaseMs ?? 15000,
        ...(taskId ? { taskId } : {}),
      });
      if (!ticket)
        ticket = this.board.resumeChestTask(this.identity, {
          ttlMs: this.options.taskLeaseMs ?? 15000,
          ...(taskId ? { taskId } : {}),
        });
    } catch (error) {
      this.lastError = bounded(error, 200);
      return undefined;
    }
    if (!ticket) return undefined;
    this.busy = true;
    this.currentTaskId = ticket.taskId;
    this.currentProgress = "claimed";
    void this.updateChatPresence(true);
    this.log("TEAM_TASK_CLAIMED", {
      member: this.identity.name,
      taskId: ticket.taskId,
      kind: ticket.task.kind,
      epoch: ticket.epoch,
      worker: ticket.worker,
    });
    try {
      this.progressText(ticket, "starting");
      const evidence = await this.performTask(ticket);
      if (!this.board.completeTask(ticket, evidence))
        throw Error("task lease was lost before completion");
      const result: TeamTaskResult = {
        member: this.identity.name,
        taskId: ticket.taskId,
        kind: ticket.task.kind,
        ok: true,
        evidence,
        durationMs: this.now() - started,
      };
      this.log("TEAM_TASK_DONE", {
        member: this.identity.name,
        taskId: ticket.taskId,
        kind: ticket.task.kind,
        evidence: bounded(evidence, 160),
        durationMs: result.durationMs,
      });
      this.announceDone(ticket, evidence);
      return result;
    } catch (error) {
      const message = bounded(error, 400);
      this.lastError = message;
      const checkpointBlocked =
        !!ticket.task.checkpoint &&
        !/task lease was lost|lease is not current|stopped|aborted|paused|inactive|dimension outside/i.test(
          message,
        );
      try {
        this.board.blockTask(ticket, message, { checkpointBlocked });
      } catch {}
      this.log("TEAM_TASK_FAILED", {
        member: this.identity.name,
        taskId: ticket.taskId,
        kind: ticket.task.kind,
        error: message,
      });
      return {
        member: this.identity.name,
        taskId: ticket.taskId,
        kind: ticket.task.kind,
        ok: false,
        error: message,
        durationMs: this.now() - started,
      };
    } finally {
      this.busy = false;
      this.currentTaskId = undefined;
      this.currentProgress = "claimed";
      void this.updateChatPresence(true);
    }
  }

  private async performTask(ticket: TaskTicket): Promise<string> {
    const task = ticket.task;
    if (this.bot.game.dimension !== this.memberConfig.dimension)
      throw Error("dimension outside member bounds");
    if (this.bot.health <= 0) throw Error("incapacitated before task");
    const zone = this.zoneForTask(task);
    if (zone.dimension !== this.bot.game.dimension)
      throw Error("task dimension outside current world");
    const allowed = this.allowedForTask(task);
    const skills = new Skills(this.bot, zone, () => {
      if (!this.options.active()) return false;
      if (this.board.pulseTask(ticket, this.currentProgress, this.options.taskLeaseMs) === false)
        return false;
      return true;
    }, this.supervisor);
    skills.canChange = (point: Vec3) => {
      if (!allowed(point)) return false;
      if (this.options.canChange && this.options.canChange(point) === false)
        return false;
      return true;
    };
    skills.canHarvestAt = (point: Vec3) => {
      if (!allowed(point)) return false;
      if (this.options.canHarvestAt && this.options.canHarvestAt(point) === false)
        return false;
      return true;
    };
    skills.relocateFor = async () => {
      throw Error("no exposed material inside assigned task area");
    };
    const kind = task.kind;
    if (kind === "gather") return this.performGather(skills, ticket);
    if (kind === "deliver" || kind === "retrieve")
      return this.performChestTransfer(skills, ticket);
    if (kind === "build") return this.performBuild(skills, ticket);
    if (kind === "inspect") return this.performInspect(ticket);
    if (kind === "repair") return this.performRepair(skills, ticket);
    if (kind === "farm") return this.performFarm(skills, ticket);
    if (kind === "craft") return this.performCraft(skills, ticket);
    if (kind === "scout") return this.performScout(ticket);
    if (kind === "coordinate") {
      const status = this.board.status();
      return bounded(
        `coordinated team status: members=${status.members.length} pending=${status.tasks.filter((t) => t.status === "pending").length} running=${status.tasks.filter((t) => t.status === "running").length} done=${status.tasks.filter((t) => t.status === "done").length}`,
      );
    }
    throw Error(`unsupported team task kind: ${String(kind)}`);
  }

  private async performGather(
    skills: Skills,
    ticket: TaskTicket,
  ): Promise<string> {
    const task = ticket.task;
    const product = task.product;
    const quantity = task.quantity ?? 1;
    if (!product || !RAW_GATHER.has(product))
      throw Error(`unsupported gather product: ${String(product)}`);
    const before = skills.count(product);
    let failures = 0;
    for (
      let attempt = 0;
      attempt < quantity * 3 + 5 && skills.count(product) - before < quantity;
      attempt++
    ) {
      skills.check();
      if (this.bot.inventory.emptySlotCount() < 1)
        throw Error("inventory reserve exhausted during gather");
      this.progressText(
        ticket,
        `${product} ${skills.count(product) - before}/${quantity}`,
      );
      try {
        await skills.collect(product);
        failures = 0;
      } catch (error) {
        failures++;
        if (failures >= 2) throw error;
      }
    }
    const gained = skills.count(product) - before;
    if (gained < quantity)
      throw Error(`gather yield unverified: ${gained}/${quantity} ${product}`);
    return bounded(
      `gathered ${gained} ${product} in assigned area; inventory delta verified`,
    );
  }

  private chestConfigFor(task: TaskTicket["task"]) {
    if (!task.target) throw Error("chest target missing");
    const chest = this.config.shared.chests.find(
      (entry) =>
        entry.position.every((value, index) => value === task.target![index]) &&
        (!task.dimension || entry.dimension === task.dimension),
    );
    if (!chest) throw Error("task target is not a registered shared chest");
    if (!task.reservations.chests.includes(chest.id))
      throw Error("task does not hold the registered chest lock");
    return chest;
  }

  private async performChestTransfer(
    skills: Skills,
    ticket: TaskTicket,
  ): Promise<string> {
    const task = ticket.task;
    const item = task.product;
    const quantity = task.quantity ?? 1;
    if (!item || quantity < 1)
      throw Error("delivery/retrieval item or quantity missing");
    if (task.kind !== "deliver" && task.kind !== "retrieve")
      throw Error("chest transfer task kind invalid");
    const chestConfig = this.chestConfigFor(task);
    const chestPos = new Vec3(...chestConfig.position);
    const allowed = this.allowedForTask(task);
    if (!allowed(chestPos))
      throw Error("registered chest outside member task authorization");
    skills.check();
    await skills.approach(chestPos, 3);
    skills.check();
    const block = this.bot.blockAt(chestPos);
    if (!block || block.name !== "chest")
      throw Error("registered chest block missing");
    let properties: Record<string, unknown> = {};
    try {
      properties = block.getProperties?.() ?? {};
    } catch {}
    if (properties.type && properties.type !== "single")
      throw Error("registered chest must be a single chest");
    return await withControlLease(
      this.bot,
      this.supervisor,
      async (lease) => {
        skills.check();
        lease?.check();
        const chest = await this.bot.openContainer(block);
        try {
          const observed = () => {
            const chestItems = chest.containerItems() as any[];
            // While a container window is open the server updates the
            // window's player-inventory region; bot.inventory is only synced
            // again after the window closes.
            const windowInventory =
              typeof (chest as any).items === "function"
                ? ((chest as any).items() as any[])
                : (this.bot.inventory.items() as any[]);
            const emptySlots =
              typeof (chest as any).emptySlotCount === "function"
                ? Number((chest as any).emptySlotCount())
                : Number(this.bot.inventory.emptySlotCount?.() ?? 0);
            return {
              chestItems,
              carriedItems: windowInventory,
              emptySlots,
            };
          };
          let checkpoint = task.checkpoint;
          let itemType: number | undefined;
          let itemMetadata: number | null | undefined;
          if (checkpoint) {
            if (
              checkpoint.chestId !== chestConfig.id ||
              checkpoint.item !== item ||
              checkpoint.quantity !== quantity ||
              checkpoint.worker !== ticket.worker ||
              checkpoint.direction !== task.kind
            )
              throw Error("chest checkpoint identity mismatch");
            itemType = checkpoint.itemType;
            itemMetadata = checkpoint.itemMetadata;
          } else {
            const initial = observed();
            const source =
              task.kind === "deliver"
                ? initial.carriedItems.find((entry) => entry.name === item)
                : initial.chestItems.find((entry) => entry.name === item);
            if (!source || typeof source.type !== "number")
              throw Error(
                task.kind === "deliver"
                  ? `carried ${item} stack missing`
                  : `chest ${item} stack missing`,
              );
            itemType = source.type;
            itemMetadata =
              source.metadata === undefined || source.metadata === null
                ? null
                : Number(source.metadata);
            const chestBefore = countChestItems(
              initial.chestItems,
              { name: item, type: itemType, metadata: itemMetadata },
            );
            const carriedBefore = countChestItems(initial.carriedItems, { name: item, type: itemType, metadata: itemMetadata, });
            if (task.kind === "deliver") {
              if (carriedBefore < quantity)
                throw Error(
                  `carried ${item} insufficient for delivery: ${carriedBefore}/${quantity}`,
                );
              if (
                containerRoom(chest.containerItems() as any[], { name: item, type: itemType, metadata: itemMetadata }, 27) < quantity
              )
                throw Error("chest destination capacity insufficient");
            } else {
              if (chestBefore < quantity)
                throw Error(
                  `shared chest ${item} insufficient: ${chestBefore}/${quantity}`,
                );
              if (
                slotRoom(initial.carriedItems, { name: item, type: itemType, metadata: itemMetadata }, initial.emptySlots) <
                quantity
              )
                throw Error("inventory full for retrieval");
            }
            checkpoint = this.board.recordChestCheckpoint(ticket, {
              chestId: chestConfig.id,
              item,
              ...(itemType !== undefined ? { itemType } : {}),
              ...(itemMetadata !== undefined ? { itemMetadata } : {}),
              chestBefore,
              carriedBefore,
            }).checkpoint;
            ticket.task.checkpoint = checkpoint;
            this.log("TEAM_CHEST_CHECKPOINT", {
              member: this.identity.name,
              taskId: ticket.taskId,
              direction: checkpoint.direction,
              chestId: checkpoint.chestId,
              item,
              quantity,
              chestBefore,
              carriedBefore,
              epoch: ticket.epoch,
            });
          }
          const cp = checkpoint;
          if (!cp) throw Error("chest checkpoint missing after preparation");
          const currentCounts = () => {
            const items = observed();
            return {
              chest: countChestItems(items.chestItems, { name: item, type: cp.itemType, metadata: cp.itemMetadata }),
              carried: countChestItems(items.carriedItems, { name: item, type: cp.itemType, metadata: cp.itemMetadata }),
            };
          };
          const verify = () => {
            const now = currentCounts();
            return this.board.verifyChestTransfer(ticket, {
              chestId: chestConfig.id,
              item,
              ...(cp.itemType !== undefined ? { itemType: cp.itemType } : {}),
              ...(cp.itemMetadata !== undefined
                ? { itemMetadata: cp.itemMetadata }
                : {}),
              chestNow: now.chest,
              carriedNow: now.carried,
            });
          };
          skills.check();
          lease?.check();
          let verification = verify();
          if (verification.complete) {
            return bounded(
              `${cp.direction === "deliver" ? "delivered" : "retrieved"} ${cp.quantity} ${item} to registered chest ${chestConfig.id}; existing checkpoint verified complete with no new movement`,
            );
          }
          let remaining = verification.remaining;
          const chunkLimit = Math.max(
            1,
            Math.min(64, Math.floor(this.options.chestChunkSize ?? 64)),
          );
          let guard = 0;
          while (remaining > 0) {
            if (++guard > cp.quantity + 2)
              throw Error("chest transfer chunk loop exceeded");
            skills.check();
            lease?.check();
            const beforeCounts = currentCounts();
            if (task.kind === "deliver") {
              if (beforeCounts.carried < remaining)
                throw Error(
                  `carried ${item} insufficient for delivery: ${beforeCounts.carried}/${remaining}`,
                );
              if (
                containerRoom(chest.containerItems() as any[], { name: item, type: cp.itemType, metadata: cp.itemMetadata }, 27) <
                Math.min(chunkLimit, remaining)
              )
                throw Error("chest destination capacity insufficient");
              const stack = (observed().carriedItems as any[]).find(
                (entry) =>
                  matchesChestItem(entry, {
                    name: item,
                    type: cp.itemType,
                    metadata: cp.itemMetadata,
                  }) && typeof entry.type === "number",
              );
              if (!stack) throw Error(`carried ${item} stack missing`);
              const chunk = Math.max(
                1,
                Math.min(
                  chunkLimit,
                  remaining,
                  Number(stack.count ?? 1),
                ),
              );
              await runControlAction(
                this.bot,
                () =>
                  chest.deposit(stack.type!, stack.metadata ?? null, chunk),
                { cleanup: "window" },
              );
            } else {
              if (beforeCounts.chest < remaining)
                throw Error(
                  `shared chest ${item} insufficient: ${beforeCounts.chest}/${remaining}`,
                );
              if (
                slotRoom(observed().carriedItems, { name: item, type: cp.itemType, metadata: cp.itemMetadata }, observed().emptySlots) <
                Math.min(chunkLimit, remaining)
              )
                throw Error("inventory full for retrieval");
              const stack = (observed().chestItems as any[]).find(
                (entry) =>
                  matchesChestItem(entry, {
                    name: item,
                    type: cp.itemType,
                    metadata: cp.itemMetadata,
                  }) && typeof entry.type === "number",
              );
              if (!stack) throw Error(`chest ${item} stack missing`);
              const chunk = Math.max(
                1,
                Math.min(
                  chunkLimit,
                  remaining,
                  Number(stack.count ?? 1),
                ),
              );
              await runControlAction(
                this.bot,
                () =>
                  chest.withdraw(stack.type!, stack.metadata ?? null, chunk),
                { cleanup: "window" },
              );
            }
            let observedMoved = verification.moved;
            for (let wait = 0; wait < 30; wait++) {
              await delay(100);
              skills.check();
              lease?.check();
              const counts = currentCounts();
              const deltas = chestTransferDeltas(
                cp.direction,
                { chestBefore: cp.chestBefore, carriedBefore: cp.carriedBefore },
                { chestNow: counts.chest, carriedNow: counts.carried },
              );
              const chestDelta = deltas.chestDelta;
              if (
                deltas.equal &&
                Number.isSafeInteger(chestDelta) &&
                chestDelta > verification.moved &&
                chestDelta <= cp.quantity
              ) {
                observedMoved = chestDelta;
                break;
              }
            }
            if (observedMoved <= verification.moved)
              throw Error(
                `${cp.direction} chunk receipt mismatch: chest ${currentCounts().chest}, carried ${currentCounts().carried}`,
              );
            await this.options.onChestChunk?.({
              taskId: ticket.taskId,
              worker: ticket.worker,
              epoch: ticket.epoch,
              direction: cp.direction,
              chestId: cp.chestId,
              item,
              ...(cp.itemType !== undefined ? { itemType: cp.itemType } : {}),
              ...(cp.itemMetadata !== undefined
                ? { itemMetadata: cp.itemMetadata }
                : {}),
              quantity: cp.quantity,
              chunk: observedMoved - verification.moved,
              moved: observedMoved,
              remaining: cp.quantity - observedMoved,
            });
            verification = verify();
            if (verification.moved < observedMoved)
              throw Error(
                `verified checkpoint moved ${verification.moved} behind observed ${observedMoved}`,
              );
            remaining = verification.remaining;
          }
          if (!verification.complete || verification.moved !== cp.quantity)
            throw Error(
              `final chest checkpoint incomplete: ${verification.moved}/${cp.quantity}`,
            );
          this.log("TEAM_CHEST_VERIFIED", {
            member: this.identity.name,
            taskId: ticket.taskId,
            direction: cp.direction,
            chestId: cp.chestId,
            item,
            moved: verification.moved,
            remaining: verification.remaining,
          });
          return bounded(
            `${cp.direction === "deliver" ? "delivered" : "retrieved"} ${cp.quantity} ${item} ${cp.direction === "deliver" ? "to" : "from"} registered chest ${chestConfig.id}; cumulative checkpoint receipt ${verification.moved}/${cp.quantity} verified`,
          );
        } finally {
          try {
            chest.close();
          } catch {}
        }
      },
      { category: "window", label: "team-chest", owner: "team" },
    );
  }

  private async placeWithStandFallback(
    skills: Skills,
    point: Vec3,
    name: string,
  ): Promise<void> {
    try {
      await skills.place(point, name);
      return;
    } catch (firstError) {
      const message = bounded(firstError, 300);
      if (
        /occupied or forbidden|missing |no support|not enough|missing .* for blueprint/i.test(
          message,
        )
      )
        throw firstError;
      const travel =
        this.options.zone?.travel ??
        boxContaining(this.memberConfig.areas) ??
        undefined;
      const hazardous =
        /^(water|flowing_water|lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow|cactus|sweet_berry_bush)$/;
      const open = (p: Vec3) => {
        const nameAt = this.bot.blockAt(p)?.name;
        return nameAt === "air" || nameAt === "cave_air";
      };
      const candidates: Vec3[] = [];
      const seen = new Set<string>();
      for (let r = 1; r <= 5; r++)
        for (let dx = -r; dx <= r; dx++)
          for (let dz = -r; dz <= r; dz++)
            for (let dy = -4; dy <= 1; dy++) {
              const stand = new Vec3(
                point.x + dx,
                point.y + dy,
                point.z + dz,
              );
              if (stand.equals(point) || seen.has(stand.toString())) continue;
              const distance = stand.offset(0.5, 0.5, 0.5).distanceTo(
                point.offset(0.5, 0.5, 0.5),
              );
              if (distance > 5.4) continue;
              if (travel && !inside(travel, stand)) continue;
              if (this.options.allowed && !this.options.allowed(stand))
                continue;
              seen.add(stand.toString());
              if (!open(stand) || !open(stand.offset(0, 1, 0))) continue;
              if (
                hazardous.test(
                  this.bot.blockAt(stand.offset(0, -1, 0))?.name ?? "",
                )
              )
                continue;
              if (
                this.bot.blockAt(stand.offset(0, -1, 0))?.boundingBox !==
                "block"
              )
                continue;
              candidates.push(stand);
            }
      candidates.sort(
        (a, b) =>
          a.offset(0.5, 0.5, 0.5).distanceTo(point.offset(0.5, 0.5, 0.5)) -
            b.offset(0.5, 0.5, 0.5).distanceTo(point.offset(0.5, 0.5, 0.5)) ||
          a.distanceTo(this.bot.entity.position) -
            b.distanceTo(this.bot.entity.position),
      );
      let lastError: unknown = firstError;
      for (const stand of candidates.slice(0, 10)) {
        try {
          await skills.go(
            new pf.goals.GoalNear(
              stand.x + 0.5,
              stand.y,
              stand.z + 0.5,
              0.35,
            ),
            9000,
          );
          await skills.place(point, name);
          return;
        } catch (error) {
          lastError = error;
        }
      }
      throw Error(
        `${bounded(lastError)} at position ${this.bot.entity.position.x.toFixed(1)},${this.bot.entity.position.y.toFixed(1)},${this.bot.entity.position.z.toFixed(1)} for ${point.toString()} (${candidates.length} stand candidates)`,
      );
    }
  }

  private async performBuild(
    skills: Skills,
    ticket: TaskTicket,
  ): Promise<string> {
    const task = ticket.task;
    if (!task.project || !task.section)
      throw Error("build task requires project and section");
    if (!this.blueprint || this.blueprint.project !== task.project)
      throw Error("matching project blueprint unavailable in runtime");
    const cells = this.blueprint.cells
      .filter((cell) => cell.section === task.section)
      .slice()
      .sort(
        (a, b) =>
          a.at[1] - b.at[1] ||
          a.at[0] - b.at[0] ||
          a.at[2] - b.at[2],
      );
    if (!cells.length)
      throw Error(`blueprint section has no cells: ${task.section}`);
    const allowed = this.allowedForTask(task);
    let placed = 0;
    let skipped = 0;
    for (const cell of cells) {
      skills.check();
      const point = pos(cell.at);
      if (!allowed(point) || skills.canChange?.(point) === false)
        throw Error(
          `blueprint cell outside member/shared authorization: ${point.toString()}`,
        );
      const current = this.bot.blockAt(point)?.name;
      if (!current) throw Error(`cell chunk unloaded: ${point.toString()}`);
      if (current === cell.name) {
        skipped++;
        this.progressText(
          ticket,
          `${task.section}: verified existing ${skipped}, placed ${placed}/${cells.length}`,
        );
        continue;
      }
      if (!air(current))
        throw Error(
          `cell conflict at ${point.toString()}: found ${current}, expected air or ${cell.name}`,
        );
      const before = inventory(this.bot)[cell.name] ?? 0;
      if (before < 1)
        throw Error(`missing ${cell.name} for blueprint cell ${point.toString()}`);
      await this.placeWithStandFallback(skills, point, cell.name);
      // Block update and inventory slot packets can arrive in separate ticks;
      // wait a bounded moment for both verified effects before failing.
      let afterBlock = this.bot.blockAt(point)?.name;
      let after = inventory(this.bot)[cell.name] ?? 0;
      for (let wait = 0; wait < 24; wait++) {
        if (afterBlock === cell.name && after === before - 1) break;
        await delay(50);
        skills.check();
        afterBlock = this.bot.blockAt(point)?.name;
        after = inventory(this.bot)[cell.name] ?? 0;
      }
      if (afterBlock !== cell.name || after !== before - 1)
        throw Error(
          `placement receipt mismatch at ${point.toString()}: block=${afterBlock ?? "?"} inventory ${before}->${after}`,
        );
      placed++;
      this.progressText(
        ticket,
        `${task.section}: placed ${placed}, verified ${placed + skipped}/${cells.length}`,
      );
      try {
        await this.options.onPlacement?.({
          member: this.identity.name,
          taskId: task.id,
          project: task.project,
          section: task.section,
          placed,
          total: cells.length,
          cell,
        });
      } catch (error) {
        throw Error(`placement hook failed: ${bounded(error, 200)}`);
      }
    }
    const mismatched = cells.filter(
      (cell) => this.bot.blockAt(pos(cell.at))?.name !== cell.name,
    );
    if (mismatched.length)
      throw Error(
        `section verification failed for ${mismatched.length} cell(s) in ${task.section}`,
      );
    return bounded(
      `built section ${task.project}/${task.section}: placed ${placed}, already verified ${skipped}, total ${cells.length} cells strict-checked`,
    );
  }

  private performInspect(ticket: TaskTicket): string {
    const task = ticket.task;
    if (!task.target || !task.expected)
      throw Error("inspection requires target and expected block");
    const point = new Vec3(...task.target);
    if (!this.allowedForTask(task)(point))
      throw Error("inspection target outside task authorization");
    const actual = this.bot.blockAt(point)?.name;
    if (actual !== task.expected)
      throw Error(
        `inspection mismatch at ${point.toString()}: found ${actual ?? "unknown"}, expected ${task.expected}`,
      );
    return bounded(
      `confirmed ${actual} at ${point.toString()} in task area`,
    );
  }

  private async performRepair(
    skills: Skills,
    ticket: TaskTicket,
  ): Promise<string> {
    const task = ticket.task;
    const product = task.product ?? task.expected;
    if (!task.target || !product)
      throw Error("repair requires target and product/expected block");
    const point = new Vec3(...task.target);
    if (!this.allowedForTask(task)(point))
      throw Error("repair target outside task authorization");
    const current = this.bot.blockAt(point)?.name;
    if (current === product)
      return bounded(`repair already verified: ${product} at ${point.toString()}`);
    if (!air(current ?? "unknown"))
      throw Error(`repair target occupied by ${current}`);
    await skills.place(point, product);
    if (this.bot.blockAt(point)?.name !== product)
      throw Error("repair placement was not verified");
    return bounded(`repaired ${product} at ${point.toString()}`);
  }

  private async performFarm(
    skills: Skills,
    ticket: TaskTicket,
  ): Promise<string> {
    const task = ticket.task;
    if (!task.target) throw Error("farm task requires a crop target");
    const point = pos(task.target);
    const below = point.offset(0, -1, 0);
    if (!this.allowedForTask(task)(point) || skills.canChange?.(point) === false)
      throw Error("farm target outside authorization");
    if (this.bot.blockAt(below)?.name !== "farmland")
      throw Error("farm target has no farmland support");
    const block = this.bot.blockAt(point);
    if (!block) throw Error("farm target chunk unloaded");
    const definition = cropFor(block.name);
    if (!definition) throw Error(`no supported crop at farm target: ${block.name}`);
    let properties: Record<string, unknown> = {};
    try {
      properties = block.getProperties?.() ?? {};
    } catch {}
    const age = Number(properties.age);
    if (!Number.isFinite(age) || age < definition.age)
      throw Error(`crop not mature at ${point.toString()}`);
    const before = inventory(this.bot);
    const beforeHarvest = before[definition.produce] ?? 0;
    skills.check();
    await withControlLease(
      this.bot,
      this.supervisor,
      async () => {
        await runControlAction(this.bot, () => this.bot.dig(block, true), {
          cleanup: "dig",
        });
        for (let i = 0; i < 12; i++) {
          if ((inventory(this.bot)[definition.produce] ?? 0) > beforeHarvest)
            break;
          await delay(100);
          skills.check();
        }
      },
      { category: "dig", label: "team-farm", owner: "team" },
    );
    const gained = (inventory(this.bot)[definition.produce] ?? 0) - beforeHarvest;
    if (gained <= 0)
      throw Error(`crop harvest gain unverified for ${definition.produce}`);
    const seed = inventory(this.bot)[definition.replant] ?? 0;
    if (seed < 1) throw Error(`no ${definition.replant} reserve to replant`);
    const item = this.bot.inventory.items().find((entry) => entry.name === definition.replant);
    if (!item) throw Error(`missing replant stack ${definition.replant}`);
    await withControlLease(
      this.bot,
      this.supervisor,
      async () => {
        await runControlAction(this.bot, () => this.bot.equip(item, "hand"), {
          cleanup: "use",
        });
        skills.check();
        await runControlAction(
          this.bot,
          () => this.bot.activateBlock(this.bot.blockAt(below)!, new Vec3(0, 1, 0)),
          { cleanup: "use" },
        );
        await delay(250);
      },
      { category: "use", label: "team-replant", owner: "team" },
    );
    if (this.bot.blockAt(point)?.name !== definition.block)
      throw Error(`replant verification failed at ${point.toString()}`);
    return bounded(
      `harvested ${gained} ${definition.produce} and replanted ${definition.replant} at ${point.toString()}`,
    );
  }

  private async performCraft(
    skills: Skills,
    ticket: TaskTicket,
  ): Promise<string> {
    const task = ticket.task;
    const product = task.product;
    const quantity = task.quantity ?? 1;
    if (!product) throw Error("craft task requires a product");
    const before = inventory(this.bot)[product] ?? 0;
    for (
      let attempt = 0;
      attempt < 12 && (inventory(this.bot)[product] ?? 0) - before < quantity;
      attempt++
    ) {
      skills.check();
      await skills.craft(product);
      this.progressText(
        ticket,
        `${product} ${(inventory(this.bot)[product] ?? 0) - before}/${quantity}`,
      );
    }
    const gained = (inventory(this.bot)[product] ?? 0) - before;
    if (gained < quantity)
      throw Error(`craft yield unverified: ${gained}/${quantity} ${product}`);
    return bounded(`crafted ${gained} ${product}; inventory delta verified`);
  }

  private async performScout(ticket: TaskTicket): Promise<string> {
    const task = ticket.task;
    let point: Vec3 | undefined;
    if (task.target) point = pos(task.target);
    else if (task.expected) {
      const id = (this.bot as any).registry?.blocksByName?.[task.expected]?.id;
      if (typeof id !== "number")
        throw Error(`unknown scout block type ${task.expected}`);
      const found = this.bot.findBlocks({
        matching: id,
        point: this.bot.entity.position,
        maxDistance: 32,
        count: 16,
      });
      point = found.find((candidate) => inside(task.area, candidate));
    }
    if (!point) throw Error("scout found no target inside assigned area");
    if (!this.allowedForTask(task)(point))
      throw Error("scout target outside task authorization");
    const name = this.bot.blockAt(point)?.name;
    if (!name) throw Error("scout target chunk unloaded");
    if (task.expected && name !== task.expected)
      throw Error(`scout mismatch: found ${name}, expected ${task.expected}`);
    let factId: string | undefined;
    if (this.knowledge) {
      const kind: KnowledgeKind = /_(log|leaves|sapling)$/.test(name)
        ? "tree"
        : /_ore$/.test(name)
          ? "ore"
          : /^(water|flowing_water)$/.test(name)
            ? "water"
            : "station";
      const scope: Box = [
        point.x - 1,
        point.y - 1,
        point.z - 1,
        point.x + 1,
        point.y + 1,
        point.z + 1,
      ];
      const view = this.knowledge.publishKnowledge({
        kind,
        value: name,
        scope,
        observer: this.identity,
        source: "observed",
        confidence: 0.9,
        ttlMs: 300000,
        count: 1,
        payload: {
          x: point.x,
          y: point.y,
          z: point.z,
          block: name,
          dimension: this.bot.game.dimension,
        },
      });
      factId = view.id;
    }
    return bounded(
      `observed ${name} at ${point.toString()}${factId ? ` and published ${factId}` : ""}`,
    );
  }

  /** Publish one observed block as a team fact with provenance and bounds. */
  publishBlockKnowledge(
    point: Vec3,
    kind: KnowledgeKind,
    options: {
      value?: string;
      scopeRadius?: number;
      ttlMs?: number;
      confidence?: number;
    } = {},
  ): KnowledgeFactView {
    if (!this.knowledge) throw Error("knowledge store unavailable");
    const blockName = options.value ?? this.bot.blockAt(point)?.name;
    if (!blockName) throw Error("block observation unavailable");
    const r = Math.max(0, Math.min(8, Math.floor(options.scopeRadius ?? 2)));
    const scope: Box = [
      point.x - r,
      point.y - r,
      point.z - r,
      point.x + r,
      point.y + r,
      point.z + r,
    ];
    return this.knowledge.publishKnowledge({
      kind,
      value: blockName,
      scope,
      observer: this.identity,
      source: "observed",
      confidence: options.confidence ?? 0.8,
      ttlMs: options.ttlMs ?? 300000,
      count: 1,
      payload: {
        x: point.x,
        y: point.y,
        z: point.z,
        block: blockName,
        dimension: this.bot.game.dimension,
      },
    });
  }

  queryKnowledge(query: KnowledgeQuery = {}): KnowledgeFactView[] {
    if (!this.knowledge) return [];
    return this.knowledge.getKnowledgeForMember(this.identity, query);
  }

  /**
   * Re-read the world and validate a fact. Supplying expectedBlock marks the
   * fact confirmed when matched, depleted when air, or obstructed/changed when
   * another block now occupies the point.
   */
  validateBlockKnowledge(
    factId: string,
    options: { expectedBlock?: string; point?: Vec3; detail?: string } = {},
  ): KnowledgeValidationResult {
    if (!this.knowledge) throw Error("knowledge store unavailable");
    const fact = this.knowledge.getKnowledge(factId, this.identity);
    if (!fact) throw Error("knowledge fact unavailable to member bounds");
    let point = options.point;
    if (!point) {
      const payload = fact.payload as
        | { x?: number; y?: number; z?: number }
        | undefined;
      if (
        typeof payload?.x === "number" &&
        typeof payload?.y === "number" &&
        typeof payload?.z === "number"
      )
        point = new Vec3(payload.x, payload.y, payload.z);
    }
    if (!point) throw Error("knowledge fact has no observed point");
    const actual = this.bot.blockAt(point)?.name;
    if (!actual) throw Error("cannot validate at unloaded position");
    const expected = options.expectedBlock ?? String(fact.value);
    const status =
      actual === expected
        ? "confirmed"
        : air(actual)
          ? "depleted"
          : "obstructed";
    const detail =
      options.detail ??
      (status === "confirmed"
        ? `observed ${actual} at ${point.x},${point.y},${point.z}`
        : `found ${actual} instead of ${expected} at ${point.x},${point.y},${point.z}`);
    return this.knowledge.validateKnowledge(factId, this.identity, {
      status,
      detail,
      source: "observed",
      confidence: 0.95,
      ttlMs: 60000,
    });
  }
}

export function createTeamBotRuntime(options: TeamRuntimeOptions): TeamBotRuntime {
  return new TeamBotRuntime(options);
}

/** Run one runtime until stopped, claiming available tasks between heartbeats. */
export async function runTeamAgentLoop(
  runtime: TeamBotRuntime,
  options: { stop: () => boolean; pollMs?: number; taskId?: string } = {
    stop: () => false,
  },
): Promise<void> {
  runtime.start();
  const pollMs = Math.max(50, Math.min(5000, options.pollMs ?? 250));
  try {
    while (!options.stop() && !runtime.stopped) {
      if (!runtime.options.active()) {
        await delay(pollMs);
        continue;
      }
      const result = await runtime.claimAndRunOne(options.taskId);
      if (!result) await delay(pollMs);
      else await delay(Math.min(pollMs, 100));
    }
  } finally {
    runtime.stop("agent-loop-stopped");
  }
}
