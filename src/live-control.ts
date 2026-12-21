import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomBytes } from "node:crypto";

export type LiveResponse = {
  id?: string;
  ok: boolean;
  output?: string;
  error?: string;
  state?: Record<string, unknown>;
};

export type LiveHandler = (
  command: string,
) => Promise<LiveResponse> | LiveResponse;

export type LiveServer = { close: () => void };

function paths(base: string) {
  return {
    alive: base + ".alive",
    input: base + ".in",
    output: base + ".out",
  };
}

// Directory queues avoid network listeners and FIFO creation in restricted
// environments. Long commands cannot block a state probe, and a disconnected
// client cannot cancel work already started by the bot.
export async function serveLive(
  base: string,
  handler: LiveHandler,
): Promise<LiveServer> {
  const p = paths(base);
  rmSync(p.input, { recursive: true, force: true });
  rmSync(p.output, { recursive: true, force: true });
  mkdirSync(p.input, { recursive: true, mode: 0o700 });
  mkdirSync(p.output, { recursive: true, mode: 0o700 });
  writeFileSync(p.alive, String(process.pid), { mode: 0o600 });
  let closed = false;
  let busyScan = false;
  const timer = setInterval(async () => {
    if (closed || busyScan) return;
    busyScan = true;
    try {
      for (const name of readdirSync(p.input).sort()) {
        if (!name.endsWith(".cmd")) continue;
        const file = join(p.input, name);
        let request: { id?: string; cmd?: string };
        try {
          request = JSON.parse(readFileSync(file, "utf8"));
        } catch {
          rmSync(file, { force: true });
          continue;
        }
        rmSync(file, { force: true });
        const id = request.id;
        void (async () => {
          let response: LiveResponse;
          try {
            response = await handler(String(request.cmd ?? ""));
          } catch (error) {
            response = { ok: false, error: String(error) };
          }
          if (id && response.id === undefined) response.id = id;
          if (id) {
            const reply = join(p.output, id + ".json");
            try {
              const temporary = reply + ".tmp";
              writeFileSync(temporary, JSON.stringify(response), {
                mode: 0o600,
              });
              renameSync(temporary, reply);
            } catch {}
          }
        })();
      }
    } catch {}
    busyScan = false;
  }, 50);
  timer.unref();
  return {
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      rmSync(p.alive, { force: true });
      rmSync(p.input, { recursive: true, force: true });
      rmSync(p.output, { recursive: true, force: true });
    },
  };
}

let requestCounter = 0;
export async function sendLive(
  base: string,
  command: string,
  timeoutMs = 120000,
): Promise<LiveResponse> {
  const p = paths(base);
  if (!existsSync(p.alive) || !existsSync(p.input) || !existsSync(p.output))
    throw Error("live session not running");
  const id = `${Date.now()}-${process.pid}-${requestCounter++}-${randomBytes(4).toString("hex")}`;
  const temporary = join(p.input, id + ".tmp");
  const request = join(p.input, id + ".cmd");
  writeFileSync(
    temporary,
    JSON.stringify({ id, cmd: command }),
    { mode: 0o600 },
  );
  renameSync(temporary, request);
  const reply = join(p.output, id + ".json");
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      if (existsSync(reply)) {
        const text = readFileSync(reply, "utf8");
        rmSync(reply, { force: true });
        return JSON.parse(text) as LiveResponse;
      }
      await delay(50);
    }
    throw Error("live command timeout");
  } finally {
    rmSync(reply, { force: true });
  }
}

export async function liveProbe(
  base: string,
  timeoutMs = 1500,
): Promise<LiveResponse | undefined> {
  const p = paths(base);
  if (!existsSync(p.alive) || !existsSync(p.input) || !existsSync(p.output))
    return;
  try {
    return await sendLive(base, "__state", timeoutMs);
  } catch {
    return;
  }
}
