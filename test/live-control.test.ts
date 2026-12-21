import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveLive, sendLive, liveProbe } from "../src/live-control.ts";

test("live socket serves commands and survives command errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "craftmind-live-"));
  const socket = join(dir, "live.sock");
  try {
    const server = await serveLive(socket, async (cmd) => {
      if (cmd === "fail") throw Error("boom");
      if (cmd === "__state" || cmd === "state")
        return { ok: true, state: { ready: true } };
      return { ok: true, output: "ok:" + cmd };
    });
    assert.equal(statSync(socket + ".alive").mode & 0o077, 0);
    const status = await sendLive(socket, "status");
    assert.equal(status.ok, true);
    assert.equal(status.output, "ok:status");
    assert.equal((await liveProbe(socket))?.state?.ready, true);
    const failed = await sendLive(socket, "fail");
    assert.equal(failed.ok, false);
    assert.match(failed.error ?? "", /boom/);
    assert.equal((await sendLive(socket, "again")).ok, true);
    server.close();
    assert.equal(await liveProbe(socket, 200), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
