import { test } from "node:test";
import assert from "node:assert/strict";
import { WorldMemory } from "../src/memory.ts";

test("world memory stores bounded blocks, containers, inventory and events", () => {
  const memory = new WorldMemory(":memory:");
  try {
    memory.setBlock(1, 64, 2, "oak_log");
    memory.setBlock(2, 64, 2, "iron_ore");
    memory.setBlock(3, 64, 2, "chest");
    memory.setBlock(4, 64, 2, "short_grass");
    memory.setBlock(1, 64, 2, "air");
    assert.deepEqual(memory.findBlocks("oak_log", { x: 0, y: 64, z: 0 }, 8), []);
    const ores = memory.findBlocks("iron_ore", { x: 0, y: 64, z: 0 }, 8);
    assert.equal(ores.length, 1);
    assert.equal(ores[0].x, 2);
    const stations = memory.findKind("station", { x: 0, y: 64, z: 0 }, 8);
    assert.deepEqual(
      stations.map((b) => b.name),
      ["chest"],
    );

    const scanned = memory.scanArea(
      (x, y, z) => {
        if (y === 63 && x === 5 && z === 5) return "grass_block";
        if (y === 63 && x === 6 && z === 5) return "water";
        return "air";
      },
      { x: 5, y: 63, z: 5 },
      1,
      1,
      63,
      63,
    );
    assert.deepEqual(scanned, { scanned: 9, stored: 2 });
    assert.ok(memory.lastScan() > 0);
    assert.equal(
      memory.findBlocks("grass_block", { x: 5, y: 63, z: 5 }, 2).length,
      1,
    );

    memory.noteContainer(3, 64, 2, [
      { name: "cobblestone", count: 64 },
      { name: "cobblestone", count: 32 },
      { name: "bread", count: 2 },
    ]);
    assert.deepEqual(
      memory.getContainer(3, 64, 2).map((row) => ({ ...row })),
      [
        { item: "bread", count: 2 },
        { item: "cobblestone", count: 96 },
      ],
    );
    assert.equal(memory.findContainersWith("bread")[0].x, 3);

    memory.noteInventory({ cobblestone: 16, stick: 4 });
    memory.noteInventory({ cobblestone: 16, stick: 4 });
    memory.setKV("home", "verified");
    assert.equal(memory.getKV("home"), "verified");
    memory.event("supply", { action: "timber" });
    const summary = memory.summary();
    assert.equal(summary.disabled, undefined);
    assert.ok((summary.blocks as number) >= 3);
    assert.deepEqual(
      (summary.inventory as { item: string; count: number }[]).map((row) => ({
        ...row,
      })),
      [
        { item: "cobblestone", count: 16 },
        { item: "stick", count: 4 },
      ],
    );
  } finally {
    memory.close();
  }
});
