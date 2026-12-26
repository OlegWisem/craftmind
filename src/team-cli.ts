#!/usr/bin/env node
/**
 * Host-local operator controls and status for a durable team state directory.
 *
 * Usage:
 *   node src/team-cli.ts <team-state-dir> <command> [args]
 *
 * Commands: init <team.json> [stock.json], plan <plan.json>, status, members,
 * pause [reason], resume [reason], halt [reason], events [limit],
 * expire, reconcile-task <id> pending|done|cancelled <evidence>,
 * reassign-task <id> <pending-target|-> <evidence>
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  TeamBoard,
  type PlanInput,
  type Stock,
  type TeamConfig,
} from "./team.ts";

const [stateArg, command = "status", ...args] = process.argv.slice(2);
if (!stateArg) {
  console.error(
    "usage: team-cli.ts <state-dir> init|plan|status|members|pause|resume|halt|events|expire|reconcile-task|reassign-task ...",
  );
  process.exit(2);
}
const stateDir = resolve(stateArg);
const readJson = <T>(file: string): T =>
  JSON.parse(readFileSync(resolve(file), "utf8")) as T;
const actor = process.env.CRAFTMIND_TEAM_ACTOR?.trim() || "operator";
const reason = args.join(" ").trim() || undefined;
const board = new TeamBoard(join(stateDir, "team.db"));
try {
  let output: unknown;
  switch (command) {
    case "init": {
      if (!args[0]) throw Error("init requires team.json");
      const config = readJson<TeamConfig>(args[0]);
      const stock = args[1] ? readJson<Stock>(args[1]) : {};
      output = board.init(config, stock);
      break;
    }
    case "plan": {
      if (!args[0]) throw Error("plan requires plan.json");
      output = board.addPlan(readJson<PlanInput>(args[0]));
      break;
    }
    case "status":
      output = board.status();
      break;
    case "members":
      output = board.listMembers();
      break;
    case "pause":
      output = board.pauseTeam(true, { actor, ...(reason ? { reason } : {}) });
      break;
    case "resume":
      output = board.resumeTeam({ actor, ...(reason ? { reason } : {}) });
      break;
    case "halt":
      output = board.haltTeam({ actor, ...(reason ? { reason } : {}) });
      break;
    case "events": {
      const limit = args[0] ? Number(args[0]) : 50;
      if (!Number.isSafeInteger(limit) || limit < 1)
        throw Error("events limit must be a positive integer");
      output = board.history(limit);
      break;
    }
    case "expire":
      output = board.expireLeases();
      break;
    case "reconcile-task": {
      const [id, decision, ...rest] = args;
      if (!id || !decision || !rest.join(" ").trim())
        throw Error(
          "reconcile-task <id> pending|done|cancelled <evidence>",
        );
      if (!["pending", "done", "cancelled"].includes(decision))
        throw Error("invalid reconciliation decision");
      output = board.reconcileTask(
        id,
        decision as "pending" | "done" | "cancelled",
        rest.join(" "),
      );
      break;
    }
    case "reassign-task": {
      const [id, target, ...rest] = args;
      if (!id || !rest.join(" ").trim())
        throw Error("reassign-task <id> <pending-target|-> <evidence>");
      output = board.reassignTask(id, {
        ...(target && target !== "-" ? { to: target } : {}),
        evidence: rest.join(" "),
      });
      break;
    }
    default:
      throw Error("unknown team command: " + command);
  }
  console.log(JSON.stringify(output ?? { ok: true }, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  board.close();
}
