// Temporary empirical placement orientation probe for the local lab world.
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";

type Command = (s: string) => Promise<void>;

export async function houseProbe(b: Bot, cmd: Command) {
  const cases: { item: string; half?: "top" | "bottom"; clearExtra?: number[][] }[] = [
    { item: "barrel" },
    { item: "chiseled_bookshelf" },
    { item: "loom" },
    { item: "stonecutter" },
    { item: "decorated_pot" },
    { item: "spruce_shelf" },
    { item: "spruce_fence_gate" },
    { item: "spruce_door", clearExtra: [[0, 1, 0]] },
    { item: "gray_bed", clearExtra: [[0, 0, 0]] },
    { item: "spruce_trapdoor", half: "top" },
    { item: "spruce_stairs", half: "top" },
    { item: "spruce_slab", half: "top" },
    { item: "spruce_pressure_plate" },
    { item: "lantern" },
    { item: "oak_log" },
  ];
  await cmd(
    [
      "difficulty peaceful",
      "time set noon",
      "gamemode survival LabAtlas",
      "clear LabAtlas",
      "fill 10 -60 4 30 -60 20 stone",
      "fill 10 -59 4 30 -56 20 air",
      ...cases.map((c) => `give LabAtlas ${c.item} 8`),
      "give LabAtlas iron_sword 1",
    ].join("\n"),
  );
  await delay(700);
  const tx = 20,
    ty = -59,
    tz = 12;
  const target = new Vec3(tx, ty, tz);
  const stands = [
    ["south", 0, 2],
    ["west", -2, 0],
    ["north", 0, -2],
    ["east", 2, 0],
  ] as const;
  for (const c of cases) {
    const results: string[] = [];
    for (const [label, dx, dz] of stands) {
      await cmd(
        `tp LabAtlas ${tx + dx + 0.5} ${ty} ${tz + dz + 0.5}\n` +
          `setblock ${tx} ${ty} ${tz} air\n` +
          `setblock ${tx} ${ty + 1} ${tz} air\n` +
          `setblock ${tx} ${ty} ${tz - 1} air\n`,
      );
      // Fix lines: setblock needs y before coords.
      await delay(150);
      const block = b.blockAt(target.offset(0, -1, 0));
      if (!block) continue;
      const itemObj = b.inventory.items().find((i) => i.name === c.item);
      if (!itemObj) {
        results.push(label + ":NOITEM");
        break;
      }
      await b.equip(itemObj, "hand");
      await delay(100);
      const raw = b as unknown as {
        _placeBlockWithOptions: (
          ref: NonNullable<ReturnType<Bot["blockAt"]>>,
          face: Vec3,
          options: { half?: "top" | "bottom"; forceLook?: boolean | "ignore"; swingArm?: "right" },
        ) => Promise<void>;
      };
      try {
        await raw._placeBlockWithOptions(block, new Vec3(0, 1, 0), {
          half: c.half,
          forceLook: true,
          swingArm: "right",
        });
        await delay(220);
        const placed = b.blockAt(target);
        results.push(label + ":" + (placed?.name ?? "air") + " " + JSON.stringify(placed?.getProperties()));
      } catch (e) {
        results.push(label + ":ERR " + String(e).slice(0, 60));
      }
    }
    console.log("PROBE", c.item, c.half ?? "", results.join(" || "));
  }
  // Wall-mounted probes: support block at south of target, stand north/east/west.
  await cmd("clear LabAtlas\ngive LabAtlas spruce_wall_sign 4\ngive LabAtlas lever 4\ngive LabAtlas stone_button 4\ngive LabAtlas spruce_trapdoor 4\ngive LabAtlas spruce_shelf 4\ngive LabAtlas grindstone 4");
  await delay(500);
  for (const item of ["spruce_wall_sign", "lever", "stone_button", "spruce_trapdoor", "spruce_shelf", "grindstone"]) {
    const results: string[] = [];
    for (const [label, dx, dz] of stands.slice(0, 3)) {
      await cmd(
        `tp LabAtlas ${tx + dx + 0.5} ${ty} ${tz + dz + 0.5}\n` +
          `setblock ${tx} ${ty} ${tz} air\n` +
          `setblock ${tx} ${ty} ${tz + 1} stone\n`,
      );
      await delay(150);
      const anchor = b.blockAt(new Vec3(tx, ty, tz + 1));
      if (!anchor) continue;
      const itemObj = b.inventory.items().find((i) => i.name === item);
      if (!itemObj) { results.push(label + ":NOITEM"); break; }
      await b.equip(itemObj, "hand");
      await delay(100);
      const raw = b as unknown as {
        _placeBlockWithOptions: (ref: NonNullable<ReturnType<Bot["blockAt"]>>, face: Vec3, options: { forceLook?: boolean | "ignore"; swingArm?: "right" }) => Promise<void>;
      };
      try {
        await raw._placeBlockWithOptions(anchor, new Vec3(0, 0, -1), { forceLook: true, swingArm: "right" });
        await delay(220);
        const placed = b.blockAt(new Vec3(tx, ty, tz));
        results.push(label + ":" + (placed?.name ?? "air") + " " + JSON.stringify(placed?.getProperties()));
      } catch (e) {
        results.push(label + ":ERR " + String(e).slice(0, 60));
      }
    }
    console.log("WALLPROBE", item, results.join(" || "));
  }
}
