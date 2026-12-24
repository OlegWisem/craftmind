import { planMission } from "./mission.ts";
import {
  advise,
  decide,
  converse,
  type Advice,
  type BrainModel,
  type Recovery,
  type Decision,
  type Usage,
  pickDesign,
  recover as askRecovery,
} from "./brain.ts";

export type AdvisorOptions = {
  model?: BrainModel;
  maxCalls?: number;
  windowMs?: number;
  retryMs?: number;
  initialCalls?: number[];
  saveCalls?: (calls: number[]) => void;
  log?: (message: string) => void;
};

export class Advisor {
  model: BrainModel;
  maxCalls: number;
  windowMs: number;
  retryMs: number;
  calls: number[] = [];
  retryAfter = 0;
  totalCalls = 0;
  lastError = "";
  private log: (message: string) => void;
  private saveCalls?: (calls: number[]) => void;

  constructor(options: AdvisorOptions = {}) {
    this.model = options.model ?? "deepseek-v4.1-flash-fast";
    this.maxCalls = options.maxCalls ?? 20;
    this.windowMs = options.windowMs ?? 3600000;
    this.retryMs = options.retryMs ?? 300000;
    this.calls = [...(options.initialCalls ?? [])];
    this.saveCalls = options.saveCalls;
    this.log = options.log ?? ((message) => console.log(message));
  }

  private backoff = new Map<string, number>();
  private limitFor(kind: string) {
    if (!Number.isFinite(this.maxCalls) || this.maxCalls <= 0) return Infinity;
    return kind !== "chat"
      ? Math.max(0, this.maxCalls - Math.floor(this.maxCalls / 5))
      : this.maxCalls;
  }
  private available(kind: string) {
    const now = Date.now();
    this.calls = this.calls.filter((t) => now - t < this.windowMs);
    return (
      now >= (this.backoff.get(kind) ?? 0) &&
      this.calls.length < this.limitFor(kind)
    );
  }

  private async call<T>(
    kind: string,
    fn: (signal: AbortSignal) => Promise<{ value: T; usage?: Usage }>,
  ): Promise<T | undefined> {
    if (!this.available(kind)) {
      if (kind === "chat") this.log("CHAT_AI_DEFER budget or provider backoff");
      return;
    }
    const now = Date.now();
    this.calls.push(now);
    this.saveCalls?.([...this.calls]);
    this.totalCalls++;
    try {
      const { value, usage } = await fn(
        AbortSignal.timeout(kind === "chat" ? 12000 : 95000),
      );
      if (kind !== "mission") this.log(
        "AI_CALL " +
          JSON.stringify({
            kind,
            model: this.model,
            ok: true,
            usage: usage
              ? {
                  input: usage.input_tokens,
                  cached: usage.cached_input_tokens,
                  output: usage.output_tokens,
                }
              : null,
          }),
      );
      return value;
    } catch (error) {
      this.lastError = String(error).slice(0, 160);
      this.retryAfter =
        Date.now() +
        (kind === "chat" ? Math.min(this.retryMs, 10000) :
          kind === "mission" ? Math.min(this.retryMs, 30000) : this.retryMs);
      this.backoff.set(kind, this.retryAfter);
      this.log(
        "AI_CALL " +
          JSON.stringify({
            kind,
            model: this.model,
            ok: false,
            error: this.lastError,
          }),
      );
      return;
    }
  }

  async mission(data: Record<string, unknown>, homestead: boolean, signal: AbortSignal) {
    return this.call("mission", async (timeout) => ({
      value: await planMission(data, this.model, homestead, AbortSignal.any([signal, timeout])),
    }));
  }

  async planGoal(
    goal: string,
    context: Record<string, unknown>,
  ): Promise<Decision | undefined> {
    return this.call("task", async (signal) => {
      const { decision, usage } = await decide(
        { ...context, kind: "task", goal },
        this.model,
        signal,
      );
      return { value: decision, usage };
    });
  }

  async campaign(
    context: Record<string, unknown>,
  ): Promise<Advice | undefined> {
    return this.call("campaign", async (signal) => {
      const { advice, usage } = await advise(context, this.model, signal);
      return { value: advice, usage };
    });
  }

  async recover(context: Record<string, unknown>, cancel?: AbortSignal): Promise<Recovery | undefined> {
    return this.call("recovery", async (signal) => {
      const { advice, usage } = await askRecovery(context, this.model,
        cancel ? AbortSignal.any([cancel, signal]) : signal);
      return { value: advice, usage };
    });
  }

  async design(data: Parameters<typeof pickDesign>[0]) {
    return this.call("design", (signal) => pickDesign(data, this.model, signal));
  }

  async reply(message: string, context: Record<string, unknown>) {
    return this.call("chat", (signal) =>
      converse({ ...context, msg: message }, this.model, signal),
    );
  }

  status() {
    const now = Date.now();
    return {
      model: this.model,
      callsLastWindow: this.calls.filter((t) => now - t < this.windowMs).length,
      maxCalls: Number.isFinite(this.maxCalls) ? this.maxCalls : null,
      totalCalls: this.totalCalls,
      retryAfter: this.retryAfter,
      backoff: Object.fromEntries(this.backoff),
      lastError: this.lastError,
    };
  }
}
