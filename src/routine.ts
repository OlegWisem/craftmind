import { miningOrder } from "./mining-order.ts";
import { statSync } from "node:fs";
import type { HomesteadBot } from "./homestead.ts";

// A single player owns the controls. The outer live controller yields to
// operator commands between slices. A slice never owns the TCP connection.
export class Routine {
  enabled = false;
  private running = false;
  private next = 0;
  private failures = 0;
  private slices = 0;
  private lastError = "";
  start(home: HomesteadBot) {
    if (!home.ready()) throw Error("survival unavailable");
    const state = home.load();
    if (!state.claimed || !state.respawn || state.job.status === "blocked")
      throw Error("verified home and unblocked job required");
    this.enabled = true;
    home.halted = false;
    this.failures = this.next = 0;
    this.lastError = "";
  }
  status() {
    return {
      enabled: this.enabled,
      running: this.running,
      slices: this.slices,
      failures: this.failures,
      retryAt: this.next,
      lastError: this.lastError,
    };
  }
  due(home: HomesteadBot) {
    return (
      this.enabled &&
      !this.running &&
      !home.halted &&
      home.ready() &&
      Date.now() >= this.next
    );
  }
  async tick(
    home: HomesteadBot,
    work?: (home: HomesteadBot, args: string[]) => Promise<unknown>,
  ) {
    if (!this.due(home)) return;
    this.running = true;
    try {
      const state = home.load();
      if (state.job.status === "blocked") {
        this.enabled = false;
        throw Error("home job blocked");
      }
      const task = state.tasks?.find((t) =>
        ["queued", "running"].includes(t.status),
      );
      if (state.job.status !== "done" || (task && !miningOrder(state.tasks)))
        await home.shift(1);
      else if (work) await work(home, ["auto", "60"]);
      else {
        // Reload the campaign module between slices so code fixes can be
        // applied on the same live connection without reconnecting.
        const { workshop } = await import(
          "./workshop.ts?revision=" +
            statSync(new URL("./workshop.ts", import.meta.url)).mtimeMs
        );
        await workshop(home, ["auto", "60"]);
      }
      this.slices++;
      this.lastError = "";
      this.failures = 0;
      this.next = Date.now() + 250;
    } catch (e) {
      this.lastError = String(e).slice(0, 160);
      this.next =
        Date.now() + Math.min(60000, 2000 * 2 ** Math.min(5, this.failures++));
      console.log("LIFE_RETRY", this.lastError, this.next);
    } finally {
      if (home.halted) this.enabled = false;
      this.running = false;
    }
  }
}
