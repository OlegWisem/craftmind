import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("unattended contributor launcher requires a committed development report", (t) => {
  const fixture = mkdtempSync(join(tmpdir(), "craftmind-contributor-"));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const repo = join(fixture, "repo");
  const bin = join(fixture, "bin");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(bin);
  const launcher = join(repo, "scripts", "run-contributor.sh");
  copyFileSync(
    new URL("../scripts/run-contributor.sh", import.meta.url),
    launcher,
  );
  chmodSync(launcher, 0o755);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git("init", "-qb", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@localhost");
  git("add", "scripts/run-contributor.sh");
  git("commit", "-qm", "Initial fixture");

  const stub = join(bin, "claude");
  writeFileSync(
    stub,
    `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
const cp = require('node:child_process');
const args = process.argv.slice(2);
const value = flag => args[args.indexOf(flag) + 1];
assert.equal(process.cwd(), process.env.CRAFTMIND_FIXTURE_REPO);
assert.equal(value('--model'), 'fixture-model');
assert.equal(value('--permission-mode'), 'dontAsk');
assert.equal(value('--permission-prompts'), 'none');
assert.match(value('--allowedTools'), /Agent/);
assert.match(value('--disallowedTools'), /AskUserQuestion/);
assert.match(value('--print'), /docs\\/development\\/mission.md/);
if (process.env.CRAFTMIND_FIXTURE_MODE === 'noop') process.exit(0);
let file = 'fixture-progress.txt';
if (process.env.CRAFTMIND_FIXTURE_MODE === 'report') {
  fs.mkdirSync('docs/development', { recursive: true });
  file = 'docs/development/result.md';
}
fs.writeFileSync(file, 'Synthetic result\\n');
cp.execFileSync('git', ['add', file]);
cp.execFileSync('git', ['commit', '-qm', 'Fixture contribution']);
`,
  );
  chmodSync(stub, 0o755);
  const run = (mode: string) =>
    spawnSync(launcher, ["--model", "fixture-model"], {
      cwd: fixture,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        CRAFTMIND_FIXTURE_MODE: mode,
        CRAFTMIND_FIXTURE_REPO: repo,
      },
      encoding: "utf8",
    });
  const noop = run("noop");
  assert.equal(noop.status, 1, noop.stderr);
  assert.match(noop.stderr, /without new descendant commits/);
  const withoutReport = run("commit-only");
  assert.equal(withoutReport.status, 1, withoutReport.stderr);
  const success = run("report");
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stderr, /Contribution commits/);
  assert.equal(
    git("show", "HEAD:docs/development/result.md"),
    "Synthetic result",
  );
});
