import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { resumeHouse } from "./resume.mjs";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { Vec3 } from "vec3";
import { compileHouse,loadHouseProject,loadBlueprint,matchesHouseState } from "../../src/house.ts";
import { survivalLayout } from "../../src/house-survival.ts";
import { buildPlan } from "../../src/house-build.ts";
import { constructionFixture } from "../../test/construction-fixture.ts";
import { matchesBuildState, placementMeta } from "../../src/house-build.ts";
import { acceptsLook, clickDelta, placementCandidates } from "../../src/house-pose.ts";

const [, , cwd, cp] = process.argv;
const game = spawn("java", ["-Xmx1400m", "-cp", ".:" + cp, "HouseWorld"], {
  cwd, stdio: ["pipe", "pipe", "inherit"],
});
const exited = once(game, "exit");
const lines = createInterface({ input: game.stdout })[Symbol.asyncIterator]();
async function request(command) {
  if (command) game.stdin.write(command + "\n");
  for (;;) {
    const { value, done } = await lines.next();
    if (done) throw Error("GameTest ended unexpectedly");
    if (!value.startsWith(">>")) continue;
    if (value.startsWith(">>ERROR")) throw Error(value + " for " + command);
    return value.slice(2);
  }
}
function parse(raw) {
  const [name, properties] = raw.replace("]", "").split("[");
  const state = Object.fromEntries(properties ? properties.split(",").map((pair) => pair.split("=")) : []);
  return { name, state };
}
const xyz = (p) => [p.x,p.y,p.z].join(" ");
const side = (d) => d.x ? d.x > 0 ? "EAST" : "WEST" : d.y ? d.y > 0 ? "UP" : "DOWN" : d.z > 0 ? "SOUTH" : "NORTH";
const set = (p, state) => request("set " + xyz(p) + " " + state);
async function use(anchor, pose, item, feet, sneak = true) {
  const delta = clickDelta(pose);
  const aim = anchor.plus(delta).minus(feet.offset(0, 1.62, 0));
  const yaw = Math.atan2(-aim.x, aim.z)*180/Math.PI;
  const pitch = -Math.atan2(aim.y, Math.hypot(aim.x,aim.z))*180/Math.PI;
  const result = await request(["use",xyz(anchor),side(pose.dir),item,xyz(feet),yaw,pitch,sneak,xyz(delta)].join(" "));
  const [left, clicked, placed, consumed] = result.split(" ");
  return { left: Number(left), clicked: parse(clicked), placed: parse(placed), success: consumed === "true" };
}
const project = process.argv.includes("--current") ? loadHouseProject() : undefined;
const layout = project ? compileHouse(project,loadBlueprint(project.blueprint)) : constructionFixture().layout;
const fixed = buildPlan(survivalLayout(layout));
const target = new Vec3(4,70,4);
function findFeet(anchor, pose, at=target) {
  const point = anchor.plus(clickDelta(pose));
  for (const y of [0,-1,-2,1,-3,2,-4])
    for (const x of [2,-2,1,-1,0,3,-3])
      for (const z of [2,-2,1,-1,0,3,-3]) {
        const feet = at.offset(x+0.5,y,z+0.5);
        if (!x && !z || feet.floored().equals(anchor)) continue;
        const aim = point.minus(feet.offset(0,1.62,0));
        if (aim.norm() < 4.25 && acceptsLook(pose,aim)) return feet;
      }
}
async function checkPoses(plan) {
  const seen = new Set(), failures = [];
  let checked = 0, shutters = 0;
  for (const [i,c] of plan.cells.entries()) {
    if (plan.meta[i].secondary) continue;
    const {name, state:{facing, half, type, hinge, open, axis, hanging, rotation}} = c;
    const key = [name,facing,half,type,hinge,open,axis,hanging,rotation].join("/");
    if (seen.has(key)) continue;
    seen.add(key);
    const meta = placementMeta(c);
    let tried = 0;
    for (const pose of placementCandidates(c)) {
      const anchor = target.minus(pose.dir);
      const feet = findFeet(anchor, pose);
      if (!feet) continue;
      tried++;
      const secondary = plan.pairPrimary.get(i);
      const other = secondary == null ? undefined : target.plus(new Vec3(...plan.cells[secondary].at).minus(new Vec3(...c.at)));
      if (other) await set(other,"air");
      await set(target, "air");
      await set(anchor, "stone");
      // Anvils, carpets, bed feet, flowers and similar cells need ground.
      if (/anvil|_bed$|_carpet$/.test(name)) await set(target.offset(0,-1,0),"stone");
      if (name.endsWith("_bed")) await set(other.offset(0,-1,0),"stone");
      const result = await use(anchor,pose,meta.item,feet);
      let actual = result.placed;
      if (meta.finish && actual.name !== "air") {
        const item = meta.finish === "plant" ? meta.plantItem : meta.finish === "strip" ? "iron_axe" : "empty";
        const finish = await use(target,{dir:new Vec3(0,1,0)},item,feet,false);
        actual = finish.clicked;
      }
      if (!result.success || result.left !== 0 || !matchesBuildState(c,actual.name,actual.state))
        failures.push([key,side(pose.dir),actual]);
      if (other) {
        const paired = parse(await request("get " + xyz(other)));
        if (!matchesBuildState(plan.cells[secondary],paired.name,paired.state))
          failures.push([key,"pair",paired]);
        await set(other,"air");
        if (name.endsWith("_bed")) await set(other.offset(0,-1,0),"air");
      }
      await set(target,"air");
      await set(anchor,"air");
      await set(target.offset(0,-1,0),"air");
      if (name.endsWith("_trapdoor")) shutters++;
      checked++;
    }
    assert.ok(tried, "no pose for " + key);
  }
  console.log("VANILLA_POSES", { variants: seen.size, checked, shutters, failed: failures.length });
  if (failures.length) console.log(JSON.stringify(failures.slice(0,30)));
  assert.equal(failures.length,0);
}
const encode = (name,state) => {
  const values = Object.entries(state).map(([k,v])=>[k,v].join("="));
  return values.length ? name+"["+values.join(",")+"]" : name;
};
async function checkNeighbours(plan) {
  const point = (c) => new Vec3(...c.local).offset(32,64,32);
  for (const c of plan.cells) {
    if (c.local[1] === 0) await set(point(c).offset(0,-1,0),"stone");
    await set(point(c),encode(c.name,c.state)+" 18");
  }
  const changed = [];
  for (const c of plan.cells) {
    const actual = parse(await request("settle " + xyz(point(c))));
    if (c.name !== actual.name || !matchesHouseState(c,actual.state))
      changed.push([c.local,c.name,c.state,actual]);
  }
  console.log("VANILLA_NEIGHBOURS", {cells: plan.cells.length, changed:changed.length});
  if (changed.length) console.log(JSON.stringify(changed.slice(0,30)));
  assert.equal(changed.length,0);
}
try {
  assert.equal(await request(), "READY");
  if (!process.argv.includes("--skip-poses") && !process.argv.includes("--resume")) await checkPoses(fixed);
  if (!process.argv.includes("--resume")) await checkNeighbours(fixed);
  if(!process.argv.includes("--skip-resume"))await resumeHouse({request,set,use,findFeet,encode,parse,source:process.argv.includes("--current")?layout:undefined});
} finally {
  game.stdin.end();
  const [code] = await exited;
  assert.equal(code,0);
}
