import { houseFixture } from "./house-fixture.ts";
import { compileHouse, loadBlueprint } from "../src/house.ts";
import { buildPlan, type BuildCellState } from "../src/house-build.ts";
import { inside, pos, type Box, type Point } from "../src/world.ts";

export function constructionFixture() {
  const snapshot = { bounds: [-1,-2,0,14,20,15] as Box };
  const project = houseFixture();
  project.phase = "construction";
  project.plot.confirmedOrigin = project.plot.candidateOrigin;
  project.palette.wood.selected = "oak";
  project.palette.wood.analogApproved = true;
  project.survivalVariants = { enabled: true };
  const layout = compileHouse(project, loadBlueprint(project.blueprint));
  const plan = buildPlan(layout);
  const world = new Map<string, BuildCellState>();
  const at = (p: Point) => p.map((v, i) => v + layout.origin[i]) as Point;
  const readAt = (p: Point) => {
    if (!inside(snapshot.bounds, pos(p).minus(pos(layout.origin)))) return undefined;
    return world.get(p.join(",")) ?? { name: "air", state: {} };
  };
  const io = { allowed: () => true, read: (c: { at: Point }) => readAt(c.at), readAt };
  return { snapshot, layout, plan, io, world, at };
}
