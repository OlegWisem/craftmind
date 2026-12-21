import { get } from "node:http";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
const config = JSON.parse(readFileSync("config.json", "utf8"));
const url = "http://127.0.0.1:" + config.dashboardPort;
const cli = (cmd: string) =>
  JSON.parse(execFileSync(process.execPath, ["src/cli.ts",cmd], { encoding: "utf8" }));
const state = cli("status");
assert.equal(state.phase, "ready");
assert.equal(state.server, "127.0.0.1:25576");
assert.equal(statSync("state/control.sock").mode & 0o077, 0);
const report = cli("report");
assert.equal(report.monitoring.length, 2);
assert.ok((await (await fetch(url)).text()).includes("CraftMind"));
const snapshot = (await (await fetch(url + "/status")).json()) as {
  username: string;
  map: string[];
  buildings: { cells: string[][] }[];
};
assert.equal(snapshot.username, state.username);
assert.equal(snapshot.map.length, 25);
assert.ok(snapshot.map.every((row) => row.length === 25));
assert.ok(snapshot.buildings.length >= 1);
assert.ok(snapshot.buildings[0].cells.length >= 96);
assert.equal((await fetch(url + "/task", { method: "POST" })).status, 403);
const code = await new Promise((ok, fail) =>
  get(url + "/status", { headers: { Host: "invalid.example" } }, (res) => {
    res.resume();
    ok(res.statusCode);
  }).on("error", fail),
);
assert.equal(code, 403);
console.log(
  "Loopback dashboard, socket, report, Host checks and read-only access OK",
);
