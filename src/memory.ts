import { runtimePath } from "./runtime-state.ts";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Persistent local memory for the live bot. The world is huge and most of it
// is cheap to read from loaded chunks, so this database stores structural and
// resource blocks, containers, inventory snapshots and small facts that must
// survive reconnects and deaths. Calls are best-effort: a memory failure must
// never stop the player from acting.
const plantNames =
  /^(short_grass|tall_grass|fern|large_fern|dead_bush|vine|seagrass|tall_seagrass|kelp|kelp_plant|dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|sweet_berry_bush|snow|bamboo_sapling)$/;

export type MemoryBlock = { x: number; y: number; z: number; name: string };

export class WorldMemory {
  private db?: DatabaseSync;
  private setBlockStmt?: ReturnType<DatabaseSync["prepare"]>;
  private delBlockStmt?: ReturnType<DatabaseSync["prepare"]>;
  private insertItemStmt?: ReturnType<DatabaseSync["prepare"]>;
  private delContainerStmt?: ReturnType<DatabaseSync["prepare"]>;
  private setMetaStmt?: ReturnType<DatabaseSync["prepare"]>;
  private setInvStmt?: ReturnType<DatabaseSync["prepare"]>;
  private clearInvStmt?: ReturnType<DatabaseSync["prepare"]>;
  private kvStmt?: ReturnType<DatabaseSync["prepare"]>;
  private eventStmt?: ReturnType<DatabaseSync["prepare"]>;
  private lastInventory = "";
  private disabled = false;

  constructor(file = runtimePath("memory.db")) {
    try {
      if (file !== ":memory:") {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        if (!existsSync(file)) {
          // DatabaseSync creates the file itself; chmod right after opening.
        }
      }
      const db = new DatabaseSync(file);
      if (file !== ":memory:") {
        try {
          chmodSync(file, 0o600);
        } catch {}
      }
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      db.exec("PRAGMA busy_timeout = 2000");
      db.exec(`
        CREATE TABLE IF NOT EXISTS blocks (
          x INTEGER NOT NULL,
          y INTEGER NOT NULL,
          z INTEGER NOT NULL,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          updated INTEGER NOT NULL,
          PRIMARY KEY (x, y, z)
        );
        CREATE INDEX IF NOT EXISTS blocks_name_idx ON blocks (name);
        CREATE INDEX IF NOT EXISTS blocks_kind_idx ON blocks (kind);
        CREATE TABLE IF NOT EXISTS containers (
          x INTEGER NOT NULL,
          y INTEGER NOT NULL,
          z INTEGER NOT NULL,
          item TEXT NOT NULL,
          count INTEGER NOT NULL,
          updated INTEGER NOT NULL,
          PRIMARY KEY (x, y, z, item)
        );
        CREATE TABLE IF NOT EXISTS container_meta (
          x INTEGER NOT NULL,
          y INTEGER NOT NULL,
          z INTEGER NOT NULL,
          slots INTEGER NOT NULL,
          updated INTEGER NOT NULL,
          PRIMARY KEY (x, y, z)
        );
        CREATE TABLE IF NOT EXISTS inventory (
          item TEXT PRIMARY KEY,
          count INTEGER NOT NULL,
          updated INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS kv (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          kind TEXT NOT NULL,
          data TEXT NOT NULL
        );
      `);
      this.db = db;
      this.setBlockStmt = db.prepare(
        "INSERT OR REPLACE INTO blocks (x,y,z,name,kind,updated) VALUES (?,?,?,?,?,?)",
      );
      this.delBlockStmt = db.prepare(
        "DELETE FROM blocks WHERE x=? AND y=? AND z=?",
      );
      this.insertItemStmt = db.prepare(
        "INSERT OR REPLACE INTO containers (x,y,z,item,count,updated) VALUES (?,?,?,?,?,?)",
      );
      this.delContainerStmt = db.prepare(
        "DELETE FROM containers WHERE x=? AND y=? AND z=?",
      );
      this.setMetaStmt = db.prepare(
        "INSERT OR REPLACE INTO container_meta (x,y,z,slots,updated) VALUES (?,?,?,?,?)",
      );
      this.setInvStmt = db.prepare(
        "INSERT OR REPLACE INTO inventory (item,count,updated) VALUES (?,?,?)",
      );
      this.clearInvStmt = db.prepare("DELETE FROM inventory");
      this.kvStmt = db.prepare(
        "INSERT OR REPLACE INTO kv (key,value,updated) VALUES (?,?,?)",
      );
      this.eventStmt = db.prepare(
        "INSERT INTO events (at,kind,data) VALUES (?,?,?)",
      );
    } catch {
      this.disabled = true;
    }
  }

  private kindOf(name: string) {
    if (/(^|_)log$/.test(name) || /^(sand|gravel|clay|dirt|grass_block|stone|deepslate|tuff|granite|diorite|andesite|calcite|obsidian)$/.test(name))
      return "terrain";
    if (/_ore$/.test(name) || /^(coal|raw_iron|raw_copper|raw_gold|diamond|lapis_lazuli|redstone|emerald)$/.test(name))
      return "ore";
    if (/^(chest|trapped_chest|barrel|furnace|blast_furnace|smoker|crafting_table|brewing_stand|enchanting_table|anvil|bed)$/.test(name) || /_bed$/.test(name))
      return "station";
    if (/^(water|lava|magma_block)$/.test(name)) return "liquid";
    if (/_(planks|door|trapdoor|fence|fence_gate|slab|stairs|sign|wall|log|leaves|sapling)$/.test(name) || /^(cobblestone|stone_bricks|glass|glass_pane|concrete|terracotta|torch|wall_torch|lantern|rail|dirt_path)$/.test(name))
      return "built";
    return "block";
  }

  private tx<T>(fn: () => T): T | undefined {
    if (this.disabled || !this.db) return;
    try {
      this.db.exec("BEGIN");
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch {
      try {
        this.db.exec("ROLLBACK");
      } catch {}
      return;
    }
  }

  setBlock(x: number, y: number, z: number, name: string | undefined) {
    if (this.disabled || !this.db) return;
    try {
      if (!name || name === "air" || name === "cave_air" || name === "void_air" || plantNames.test(name)) {
        this.delBlockStmt?.run(x, y, z);
      } else {
        this.setBlockStmt?.run(x, y, z, name, this.kindOf(name), Date.now());
      }
    } catch {}
  }

  noteBlock(x: number, y: number, z: number, name: string | undefined) {
    this.setBlock(x, y, z, name);
  }

  scanArea(
    read: (x: number, y: number, z: number) => string | undefined,
    center: { x: number; y: number; z: number },
    halfX = 36,
    halfZ = 36,
    yMin = 38,
    yMax = 92,
  ) {
    if (this.disabled || !this.db) return { scanned: 0, stored: 0 };
    let scanned = 0;
    let stored = 0;
    const now = Date.now();
    const cx = Math.floor(center.x);
    const cz = Math.floor(center.z);
    const rows: [number, number, number, string, string][] = [];
    for (let x = cx - halfX; x <= cx + halfX; x++)
      for (let z = cz - halfZ; z <= cz + halfZ; z++)
        for (let y = yMax; y >= yMin; y--) {
          const name = read(x, y, z);
          if (name === undefined) continue;
          scanned++;
          if (!name || name === "air" || name === "cave_air" || plantNames.test(name))
            continue;
          rows.push([x, y, z, name, this.kindOf(name)]);
        }
    this.tx(() => {
      for (const [x, y, z, name, kind] of rows) {
        this.setBlockStmt?.run(x, y, z, name, kind, now);
        stored++;
      }
      this.kvStmt?.run("last_scan", String(now), now);
    });
    return { scanned, stored };
  }

  lastScan() {
    const row = this.getKV("last_scan");
    return row ? Number(row) : 0;
  }

  findBlocks(name: string, center: { x: number; y: number; z: number }, radius: number): MemoryBlock[] {
    if (this.disabled || !this.db) return [];
    try {
      const cx = Math.floor(center.x);
      const cz = Math.floor(center.z);
      const cy = Math.floor(center.y);
      const rows = this.db
        .prepare(
          "SELECT x,y,z,name FROM blocks WHERE name=? AND x BETWEEN ? AND ? AND z BETWEEN ? AND ? AND y BETWEEN ? AND ?",
        )
        .all(
          name,
          cx - radius,
          cx + radius,
          cz - radius,
          cz + radius,
          cy - radius,
          cy + radius,
        ) as unknown as MemoryBlock[];
      return rows.sort(
        (a, b) =>
          Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz),
      );
    } catch {
      return [];
    }
  }

  findKind(kind: string, center: { x: number; y: number; z: number }, radius: number): MemoryBlock[] {
    if (this.disabled || !this.db) return [];
    try {
      const cx = Math.floor(center.x);
      const cz = Math.floor(center.z);
      const cy = Math.floor(center.y);
      const rows = this.db
        .prepare(
          "SELECT x,y,z,name FROM blocks WHERE kind=? AND x BETWEEN ? AND ? AND z BETWEEN ? AND ? AND y BETWEEN ? AND ?",
        )
        .all(
          kind,
          cx - radius,
          cx + radius,
          cz - radius,
          cz + radius,
          cy - radius,
          cy + radius,
        ) as unknown as MemoryBlock[];
      return rows.sort(
        (a, b) =>
          Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz),
      );
    } catch {
      return [];
    }
  }

  noteContainer(
    x: number,
    y: number,
    z: number,
    items: { name: string; count: number }[],
    slots = 27,
  ) {
    if (this.disabled || !this.db) return;
    const now = Date.now();
    this.tx(() => {
      this.delContainerStmt?.run(x, y, z);
      const merged = new Map<string, number>();
      for (const item of items)
        merged.set(item.name, (merged.get(item.name) ?? 0) + item.count);
      for (const [item, count] of merged)
        this.insertItemStmt?.run(x, y, z, item, count, now);
      this.setMetaStmt?.run(x, y, z, slots, now);
    });
  }

  getContainer(x: number, y: number, z: number) {
    if (this.disabled || !this.db) return [];
    try {
      return this.db
        .prepare(
          "SELECT item,count FROM containers WHERE x=? AND y=? AND z=? ORDER BY item",
        )
        .all(x, y, z) as unknown as { item: string; count: number }[];
    } catch {
      return [];
    }
  }

  findContainersWith(item: string) {
    if (this.disabled || !this.db) return [];
    try {
      return this.db
        .prepare(
          "SELECT x,y,z,item,count FROM containers WHERE item=? AND count>0",
        )
        .all(item) as unknown as (MemoryBlock & { item: string; count: number })[];
    } catch {
      return [];
    }
  }

  noteInventory(items: Record<string, number>) {
    if (this.disabled || !this.db) return;
    const normalized = Object.entries(items)
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => a.localeCompare(b));
    const key = JSON.stringify(normalized);
    if (key === this.lastInventory) return;
    this.lastInventory = key;
    const now = Date.now();
    this.tx(() => {
      this.clearInvStmt?.run();
      for (const [item, count] of normalized)
        this.setInvStmt?.run(item, count, now);
    });
  }

  setKV(key: string, value: string) {
    if (this.disabled || !this.db) return;
    try {
      this.kvStmt?.run(key, value, Date.now());
    } catch {}
  }

  getKV(key: string): string | undefined {
    if (this.disabled || !this.db) return;
    try {
      const row = this.db
        .prepare("SELECT value FROM kv WHERE key=?")
        .get(key) as unknown as { value?: string } | undefined;
      return row?.value;
    } catch {
      return;
    }
  }

  event(kind: string, data: unknown) {
    if (this.disabled || !this.db) return;
    try {
      this.eventStmt?.run(Date.now(), kind, JSON.stringify(data).slice(0, 500));
      const count = (this.db.prepare("SELECT count(*) AS n FROM events").get() as unknown as { n: number }).n;
      if (count > 500)
        this.db.exec("DELETE FROM events WHERE id IN (SELECT id FROM events ORDER BY id LIMIT " + (count - 500) + ")");
    } catch {}
  }

  summary() {
    if (this.disabled || !this.db) return { disabled: true };
    try {
      const blocks = (this.db.prepare("SELECT count(*) AS n FROM blocks").get() as unknown as { n: number }).n;
      const kinds = this.db
        .prepare("SELECT kind, count(*) AS n FROM blocks GROUP BY kind ORDER BY n DESC")
        .all();
      const containers = this.db
        .prepare("SELECT count(*) AS n FROM container_meta")
        .all();
      const inventory = this.db
        .prepare("SELECT item,count FROM inventory ORDER BY item")
        .all();
      return {
        blocks,
        kinds,
        containers,
        inventory,
        lastScan: this.getKV("last_scan") ?? null,
      };
    } catch {
      return { error: true };
    }
  }

  close() {
    try {
      this.db?.close();
    } catch {}
    this.db = undefined;
  }
}

let shared: WorldMemory | undefined;
export function getMemory() {
  shared ??= new WorldMemory();
  return shared;
}
