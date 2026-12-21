// Real-survival placement checks for the stone/door/light/decor executor.
// Invoked via: bash lab/workshop-check --only --house-runtime
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import { writeFileSync } from "node:fs";
import type { HomesteadBot } from "../src/homestead.ts";
import {
  compileHouse,
  loadBlueprint,
  type CompiledCell,
  type HouseLayout,
  type HouseProject,
} from "../src/house.ts";
import {
  buildBill,
  buildPlan,
  initialBuildJournal,
  verifyHouse,
} from "../src/house-build.ts";
import { runHouseBuildSlice } from "../src/house-place.ts";
import { Skills } from "../src/skills.ts";
import { land } from "../src/land.ts";
import { xyz } from "../src/world.ts";

type Command = (lines: string) => Promise<void>;

export async function houseRuntimeLab(b: Bot, home: HomesteadBot, cmd: Command) {
  const blueprintPath = fileURLToPath(
    new URL("../test/fixtures/block-mechanics.json", import.meta.url),
  );
  const blueprint = loadBlueprint(blueprintPath);
  const project = {
    id: "block-mechanics",
    title: "runtime lab",
    status: "in_progress",
    phase: "acquisition-and-preparation",
    blueprint: blueprintPath,
    size: [14, 21, 16],
    replaceOldCabin: true,
    palette: {
      wood: { preferred: "spruce", alternative: "dark_oak", selected: "spruce" },
      wall: "polished_diorite",
      roof: {
        preferred: "cobbled_deepslate",
        alternatives: ["deepslate_bricks", "polished_blackstone_bricks"],
        selected: "cobbled_deepslate",
      },
    },
    plot: {
      marker: [-144, 63, 134],
      knownHorizontalBounds: [-152, 126, -136, 142],
      candidateOrigin: [-150, 64, 127],
      confirmedOrigin: [-150, 64, 127],
    },
  } as HouseProject;
  const full = compileHouse(project, blueprint);
  // Independent synthetic states for mechanics without a matching fixture cell.
  const extra:Record<string,{name:string;state:Record<string,string>}>= {
    "top slab": {name:"spruce_slab",state:{type:"top",waterlogged:"false"}},
    "stairs top north": {name:"spruce_stairs",state:{half:"top",facing:"north",shape:"straight",waterlogged:"false"}},
    "open trapdoor": {name:"spruce_trapdoor",state:{open:"true",half:"bottom",facing:"north",waterlogged:"false",powered:"false"}},
    "bed": {name:"gray_bed",state:{part:"foot",facing:"north",occupied:"false"}},
    "bed head": {name:"gray_bed",state:{part:"head",facing:"north",occupied:"false"}},
    "fence gate": {name:"spruce_fence_gate",state:{facing:"east",open:"true",in_wall:"false",powered:"false"}},
    "shelf": {name:"spruce_shelf",state:{facing:"north"}},
    "wall sign": {name:"spruce_wall_sign",state:{facing:"west",waterlogged:"false"}},
    "hanging lantern": {name:"lantern",state:{hanging:"true",waterlogged:"false"}},
    "chain": {name:"iron_chain",state:{axis:"y",waterlogged:"false"}},
    "lever": {name:"lever",state:{face:"wall",facing:"north",powered:"true"}},
    "potted flower": {name:"potted_blue_orchid",state:{}},
    "stripped wood z": {name:"stripped_spruce_wood",state:{axis:"z"}},
    "plate": {name:"spruce_pressure_plate",state:{powered:"false"}},
    "barrel east": {name:"barrel",state:{facing:"east",open:"false"}},
    "bookshelf": {name:"chiseled_bookshelf",state:{facing:"north"}},
    "pot north": {name:"decorated_pot",state:{facing:"north",waterlogged:"false"}},
    "loom": {name:"loom",state:{facing:"north"}},
    "stonecutter": {name:"stonecutter",state:{facing:"north"}},
  };
  const pick = (predicate:(c:CompiledCell)=>boolean,label:string):CompiledCell => {
    const cell=full.cells.find(predicate);
    if(cell)return {...cell,state:{...cell.state}};
    if(!extra[label])throw Error("missing mechanics sample "+label);
    return {...extra[label],at:[0,0,0],local:[0,0,0],phase:"lower"};
  };
  const samples: {
    cell: CompiledCell;
    at: [number, number, number];
    supports?: [number, number, number][];
  }[] = [
    {
      cell: pick((c) => c.name === "polished_diorite", "diorite"),
      at: [14, -59, 6],
    },
    {
      cell: pick(
        (c) => c.name === "stripped_spruce_log" && c.state.axis === "x",
        "log x",
      ),
      at: [16, -59, 6],
      supports: [[15, -59, 6]],
    },
    {
      cell: pick(
        (c) => c.name === "spruce_slab" && c.state.type === "top",
        "top slab",
      ),
      at: [18, -59, 6],
      supports: [[18, -58, 6]],
    },
    {
      cell: pick(
        (c) =>
          c.name === "spruce_stairs" &&
          c.state.facing === "north" &&
          c.state.half === "top",
        "stairs top north",
      ),
      at: [20, -59, 6],
      supports: [[20, -59, 5]],
    },
    {
      cell: pick(
        (c) =>
          c.name === "spruce_trapdoor" &&
          c.state.open === "true" &&
          c.state.half === "bottom" &&
          c.state.facing === "north",
        "open trapdoor",
      ),
      at: [22, -59, 6],
      supports: [[22, -59, 7]],
    },
    {
      cell: pick(
        (c) =>
          c.name === "spruce_door" &&
          c.state.half === "lower" &&
          c.state.facing === "south" &&
          c.state.hinge === "left",
        "door",
      ),
      at: [24, -59, 6],
    },
    {
      cell: pick(
        (c) =>
          c.name === "spruce_door" &&
          c.state.half === "upper" &&
          c.state.facing === "south" &&
          c.state.hinge === "left",
        "door upper",
      ),
      at: [24, -58, 6],
    },
    {
      cell: pick(
        (c) =>
          c.name === "gray_bed" &&
          c.state.part === "foot" &&
          c.state.facing === "north",
        "bed",
      ),
      at: [26, -59, 6],
    },
    {
      cell: pick(
        (c) =>
          c.name === "gray_bed" &&
          c.state.part === "head" &&
          c.state.facing === "north",
        "bed head",
      ),
      at: [26, -59, 5],
    },
    {
      cell: pick(
        (c) =>
          c.name === "spruce_fence_gate" &&
          c.state.facing === "east" &&
          c.state.open === "true",
        "fence gate",
      ),
      at: [28, -59, 6],
    },
    {
      cell: pick(
        (c) => c.name === "spruce_shelf" && c.state.facing === "north",
        "shelf",
      ),
      at: [14, -59, 8],
      supports: [[15, -59, 8]],
    },
    {
      cell: pick(
        (c) => c.name === "spruce_wall_sign" && c.state.facing === "west",
        "wall sign",
      ),
      at: [16, -59, 8],
      supports: [[17, -59, 8]],
    },
    {
      cell: pick(
        (c) => c.name === "lantern" && c.state.hanging === "false",
        "lantern",
      ),
      at: [18, -59, 8],
    },
    {
      cell: pick(
        (c) => c.name === "lantern" && c.state.hanging === "true",
        "hanging lantern",
      ),
      at: [20, -59, 8],
      supports: [[20, -58, 8]],
    },
    {
      cell: pick((c) => c.name === "iron_chain", "chain"),
      at: [22, -59, 8],
      supports: [[22, -58, 8]],
    },
    {
      cell: pick(
        (c) =>
          c.name === "lever" &&
          c.state.face === "wall" &&
          c.state.facing === "north" &&
          c.state.powered === "true",
        "lever",
      ),
      at: [24, -59, 8],
      supports: [[24, -59, 9]],
    },
    {
      cell: pick(
        (c) => c.name === "potted_blue_orchid",
        "potted flower",
      ),
      at: [26, -59, 8],
    },
    {
      cell: pick(
        (c) => c.name === "stripped_spruce_wood" && c.state.axis === "z",
        "stripped wood z",
      ),
      at: [28, -59, 8],
      supports: [[28, -59, 7]],
    },
    {
      cell: pick((c) => c.name === "spruce_pressure_plate", "plate"),
      at: [14, -59, 10],
    },
    {
      cell: pick(
        (c) => c.name === "barrel" && c.state.facing === "east",
        "barrel east",
      ),
      at: [16, -59, 10],
    },
    {
      cell: pick(
        (c) => c.name === "chiseled_bookshelf",
        "bookshelf",
      ),
      at: [18, -59, 10],
    },
    {
      cell: pick(
        (c) => c.name === "decorated_pot" && c.state.facing === "north",
        "pot north",
      ),
      at: [20, -59, 10],
    },
    {
      cell: pick((c) => c.name === "loom", "loom"),
      at: [22, -59, 10],
    },
    {
      cell: pick((c) => c.name === "stonecutter", "stonecutter"),
      at: [24, -59, 10],
    },
  ];
  const cells:CompiledCell[] = samples.map(({cell,at})=>({...cell,at,local:[at[0]-14,at[1]+59,at[2]-6]}));
  const supports = samples.flatMap((s) => s.supports ?? []);
  const bounds: [number, number, number, number, number, number] = [
    12, -62, 4, 30, -52, 20,
  ];
  const layout: HouseLayout = {
    project,
    blueprint,
    origin: [14, -59, 6],
    rotation: 0,
    size: [17, 8, 17],
    bounds,
    cells,
    mainDoorLower: [],
    palette: { wood: "spruce", wall: "polished_diorite", roof: "cobbled_deepslate" },
  };
  const plan = buildPlan(layout);
  const bill = buildBill(layout);
  const setup = [
    "difficulty peaceful",
    "time set noon",
    "gamemode survival LabAtlas",
    "clear LabAtlas",
    "fill 10 -60 4 30 -60 20 stone",
    "fill 10 -59 4 30 -56 20 air",
    ...supports.map(([x, y, z]) => `setblock ${x} ${y} ${z} stone`),
    ...Object.entries(bill).map(([name, n]) => `give LabAtlas ${name} ${n}`),
    "give LabAtlas iron_axe 1",
    "give LabAtlas iron_pickaxe 1",
    "give LabAtlas iron_sword 1",
    "tp LabAtlas 13.5 -59 6.5",
  ];
  await cmd(setup.join("\n"));
  await delay(900);
  const skills = new Skills(
    b,
    {
      home: [14, -59, 6],
      mine: [10, -62, 4, 30, -52, 20],
      build: [10, -62, 4, 30, -52, 20],
      travel: [0, -63, 0, 40, -45, 30],
      dimension: b.game.dimension,
    },
    () => b.health > 0,
  );
  if (process.env.HOUSE_WALK_PROBE) {
    console.log("PROBE_POS", b.entity.position.toString());
    const goal = new (await import("mineflayer-pathfinder")).default.goals.GoalNear(18.5, -59, 10.5, 0.35);
    console.log("PROBE_REACH", await skills.reachable(goal, true, 3000));
    try {
      await skills.go(goal);
      console.log("PROBE_GO_OK", b.entity.position.toString());
    } catch (e) {
      console.log("PROBE_GO_ERR", String(e));
    }
    return;
  }
  const zones = land();
  for (const key of Object.keys(bill)) {
    // Inventory must have all materials before any placement begins.
    assert.equal(skills.count(key), bill[key], "missing lab item " + key);
  }
  const journalFile = "state/house-runtime-lab.json";
  const attempts: string[] = [];
  const result = await runHouseBuildSlice(
    {
      bot: b,
      skills,
      layout,
      plan,
      journalFile,
      zones,
      onAttempt: (text) => {
        attempts.push(text);
        console.log("PLACE", text);
      },
      onProgress: (r) => {
        if (r.cell) console.log("PROGRESS", r.status, r.action ?? "", r.cell.local.join(","));
      },
    },
    125,
  );
  const verification = verifyHouse(layout, {
    allowed: (c) => {
      const [x, y, z] = c.at;
      return (
        x >= bounds[0] && x <= bounds[3] &&
        y >= bounds[1] && y <= bounds[4] &&
        z >= bounds[2] && z <= bounds[5]
      );
    },
    read: (c) => {
      const block = b.blockAt(new Vec3(...c.at));
      return block
        ? { name: block.name, state: block.getProperties() as Record<string, string> }
        : undefined;
    },
  }, plan);
  if (!verification.complete) {
    console.log("RUNTIME_VERIFY_FAIL", JSON.stringify(verification));
    for (const s of samples) {
      const block = b.blockAt(new Vec3(...s.at));
      console.log(
        "CELL",
        s.at.join(","),
        s.cell.name,
        JSON.stringify(s.cell.state),
        "=>",
        block?.name,
        JSON.stringify(block?.getProperties()),
      );
    }
  }
  assert.equal(verification.complete, true, verification.firstIssue);
  assert.equal(result.status, "complete");
  for (const [item, count] of Object.entries(bill))
    assert.equal(skills.count(item), 0, "unused lab item " + item);
  // A second run must not consume or place anything.
  const before = attempts.length;
  const again = await runHouseBuildSlice(
    { bot: b, skills, layout, plan, journalFile, zones, onAttempt: (t) => attempts.push(t) },
    5,
  );
  assert.equal(again.status, "complete");
  assert.equal(attempts.length, before);
  console.log(
    "HOUSE_RUNTIME_OK",
    verification.matching,
    "cells",
    attempts.length,
    "placements",
  );
}
