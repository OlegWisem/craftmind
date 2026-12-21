import { Board, type Village } from "./village.ts";
import { readFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { land } from "./land.ts";
import { executeOne } from "./village-worker.ts";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { simple, classic, smithy, palette, requirements } from "./smithy.ts";
import { bill } from "./estate.ts";
import { Vec3 } from "vec3";
const [cmd, world, ...args] = process.argv.slice(2);
const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
if (cmd === "estimate") {
  const items = world ? read(world) : {};
  const chosen = world ? palette(items) : classic;
  const cells = smithy(new Vec3(0, 0, 0), chosen);
  console.log(
    JSON.stringify(
      {
        chosen,
        count: cells.length,
        materials: bill(cells),
        missing: requirements(cells, items),
      },
      null,
      2,
    ),
  );
} else {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(world ?? ""))
    throw Error("expected village command and world id");
  const dir = join("state", "villages", world);
  const dbFile = join(dir, "village.db");
  if (cmd !== "init" && !existsSync(dbFile)) throw Error("no village " + world);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const board = new Board(dbFile);
  try {
    switch (cmd) {
      case "init": {
        const config: Village = read(args[0]);
        if (config.world !== world) throw Error("world mismatch");
        board.init(config, args[1] ? read(args[1]) : {});
        break;
      }
      case "add":
        board.add(read(args[0]));
        break;
      case "events":
        console.log(JSON.stringify(board.history(), null, 2));
        break;
      case "pause":
      case "resume":
        board.pause(cmd === "pause");
        break;
      case "stock":
        board.restock(read(args[0]));
        break;
      case "resolve":
        board.reconcile(
          args[0],
          args[1] as "pending" | "cancelled" | "done",
          read(args[2]),
          args.slice(3).join(" "),
        );
        break;
      case "status":
        break;
      case "local": {
        const port = Number(args[0]),
          seconds = Number(args[1]);
        if (
          !Number.isInteger(port) ||
          port < 1024 ||
          port > 65535 ||
          !Number.isInteger(seconds) ||
          seconds < 1 ||
          seconds > 28800
        )
          throw Error("expected local port and seconds");
        const status = board.status();
        if (status.paused || !status.jobs.some((j) => j.status === "pending"))
          throw Error("no runnable village");
        const zones = land(join(dir, "land.json"));
        const peers = new Map<string, mf.Bot>();
        const deadline = Date.now() + seconds * 1000;
        let running = true;
        const finish = () => {
          running = false;
          for (const b of peers.values()) b.quit();
        };
        const timeout = setTimeout(finish, seconds * 1000);
        process.once("SIGTERM", finish);
        process.once("SIGINT", finish);
        try {
          const results = await Promise.allSettled(
            status.people.map(async (person) => {
              const b = mf.createBot({
                host: "127.0.0.1",
                port,
                version: "26.1",
                auth: "offline",
                username: person.name,
                respawn: false,
              });
              peers.set(person.name, b);
              b.loadPlugin(pf.pathfinder);
              let online = true;
              b.once("end", () => {
                online = false;
              });
              const active = () => online && running && Date.now() < deadline;
              try {
                await new Promise<void>((ok, fail) => {
                  b.once("spawn", ok);
                  b.once("error", fail);
                  b.once("end", () => fail(Error("disconnected before spawn")));
                });
                await b.waitForChunksToLoad();
                while (active()) {
                  const jobs = board.status();
                  if (
                    jobs.paused ||
                    jobs.jobs.every(
                      (j) => j.status !== "running" && j.status !== "pending",
                    )
                  )
                    break;
                  const result = await executeOne(b, board, {
                    dir,
                    world,
                    zones,
                    dimension: "overworld",
                    active,
                    palette: args[2] === "classic" ? classic : simple,
                    retreat: () => b.quit(),
                  });
                  if (result) console.log(person.name, result);
                  else await delay(1200);
                }
              } finally {
                peers.delete(person.name);
                if (online) b.quit();
              }
            }),
          );
          for (const r of results)
            if (r.status === "rejected") {
              console.error(String(r.reason));
              process.exitCode = 1;
            }
        } finally {
          clearTimeout(timeout);
          finish();
        }
        break;
      }
      default:
        throw Error(
          "use init, add, status, events, pause, resume, stock, resolve, estimate or local",
        );
    }
    if (cmd !== "events") console.log(JSON.stringify(board.status(), null, 2));
  } finally {
    board.close();
  }
}
