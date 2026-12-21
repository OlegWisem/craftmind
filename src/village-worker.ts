import { selectFood } from "./expedition.ts";
import type { Bot } from "mineflayer";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Board, type Ticket } from "./village.ts";
import { Skills, stop, canMine } from "./skills.ts";
import { pos, xyz, inside, air } from "./world.ts";
import { clearArea, permitted, denied, type Land } from "./land.ts";
import { isNight, durable } from "./survival-policy.ts";
import { simple, works, precinct, type Palette } from "./smithy.ts";
import { guard } from "./defense.ts";

type Options = {
  dir: string;
  zones: Land;
  world: string;
  dimension: string;
  active: () => boolean;
  palette?: Palette;
  retreat: () => void;
};
export async function executeOne(b: Bot, board: Board, options: Options) {
  const status = board.status();
  if (status.world !== options.world || b.game.dimension !== options.dimension)
    throw Error("wrong world");
  const citizen = status.people.find((p) => p.name === b.username);
  if (!citizen) throw Error("unregistered player");
  if (!options.active()) return;
  if (b.health > 0 && b.food < 18 && !b.currentWindow) {
    const meal = selectFood(b);
    if (meal) {
      await b.equip(meal, "hand");
      await b.consume();
    }
  }
  const ticket = board.claim(
    citizen.name,
    { health: b.health, food: b.food, night: isNight(b.time.timeOfDay) },
    20000,
    xyz(b.entity.position),
  );
  if (!ticket) return;
  const { order } = ticket;
  let interrupted = false,
    progress = "starting",
    reason = "";
  const active = () =>
    !interrupted &&
    options.active() &&
    b.health > 0 &&
    b.game.dimension === options.dimension;
  const watch = guard(b, active, options.retreat);
  const allowed = () =>
    active() &&
    watch.ok() &&
    b.health >= citizen.minHealth &&
    b.food >= citizen.minFood &&
    (!isNight(b.time.timeOfDay) || citizen.night) &&
    board.live(ticket);
  const area = order.area;
  const skills = new Skills(
    b,
    {
      home: xyz(b.entity.position),
      build: area,
      mine: area,
      travel: area,
      dimension: options.dimension,
    },
    allowed,
  );
  const zones = options.zones;
  skills.canChange = (p) => inside(area, p) && permitted(zones, p, "estate");
  skills.canHarvestAt = (p) =>
    inside(area, p) &&
    permitted(zones, p, "quarry") &&
    clearArea(skills.read, p, zones, true) &&
    skills.read(p) !== "cobblestone";
  skills.relocateFor = async () => {
    throw Error("no exposed material in approved plot");
  };
  const cancel = (why: string) => {
    reason = why;
    interrupted = true;
    stop(b);
  };
  const feedback = (message: string, kind: string) => {
    if (kind === "system" && denied(message)) cancel("land denied");
  };
  const death = () => cancel("death or disconnect");
  b.on("messagestr", feedback);
  b.on("death", death);
  b.on("end", death);
  const timer = setInterval(() => {
    try {
      if (!allowed() || !board.pulse(ticket, progress))
        cancel("lease or safety check failed");
    } catch {
      cancel("board unavailable");
    }
  }, 2000);
  try {
    watch.tick();
    skills.check();
    const result = await perform(ticket, skills, options, (v) => {
      progress = v;
    });
    skills.check();
    if (!board.finish(ticket, result)) throw Error("lease lost");
    return { id: ticket.id, result };
  } catch (error) {
    if (!watch.ok() && active()) await watch.resolve().catch(() => stop(b));
    board.block(ticket, reason || String(error));
    throw error;
  } finally {
    clearInterval(timer);
    watch.close();
    stop(b);
    b.off("messagestr", feedback);
    b.off("death", death);
    b.off("end", death);
  }
}

async function perform(
  { order }: Ticket,
  s: Skills,
  options: Options,
  progress: (value: string) => void,
) {
  const { target, kind, product, quantity = 1 } = order,
    b = s.b;
  const point = () => {
    if (!target || !inside(order.area, pos(target)))
      throw Error("missing target");
    return pos(target);
  };
  if (kind === "inspect") {
    const p = point(),
      observed = s.read(p);
    if (!observed || !order.expected || observed !== order.expected)
      throw Error("inspection mismatch " + observed);
    return "confirmed " + observed + " at " + p;
  }
  if (kind === "gather") {
    if (
      !product ||
      ![
        "cobblestone",
        "raw_iron",
        "raw_copper",
        "coal",
        "diamond",
        "lapis_lazuli",
        "redstone",
        "raw_gold",
        "sand",
        "dirt",
      ].includes(product)
    )
      throw Error("unsupported product");
    const before = s.count(product);
    for (
      let i = 0;
      i < quantity + 4 && s.count(product) - before < quantity;
      i++
    ) {
      s.check();
      if (s.b.inventory.emptySlotCount() < 2) throw Error("inventory reserve");
      if (
        !["sand", "dirt"].includes(product) &&
        !b.inventory.items().some((i) => canMine(product, i.name) && durable(i))
      )
        throw Error("need suitable tool");
      await s.collect(product);
      progress(product + " " + (s.count(product) - before) + "/" + quantity);
    }
    const actual = s.count(product) - before;
    if (actual < quantity) throw Error("pickup missing");
    return "picked up " + actual + " " + product;
  }
  if (kind === "deliver" || kind === "retrieve") {
    const p = point();
    if (
      !product ||
      product === "gold_nugget" ||
      (kind === "deliver" && s.count(product) < quantity) ||
      !permitted(options.zones, p, "estate") ||
      s.read(p) !== "chest" ||
      !order.locks.includes("chest-" + target!.join("_"))
    )
      throw Error("invalid delivery or stock");
    await s.approach(p);
    s.check();
    const block = b.blockAt(p);
    if (block?.name !== "chest" || block.getProperties().type !== "single")
      throw Error("expected registered single chest");
    const chest = await b.openContainer(block);
    try {
      const count = () =>
        chest
          .containerItems()
          .filter((i) => i.name === product)
          .reduce((n, i) => n + i.count, 0);
      const carried = () =>
        chest
          .items()
          .filter((i) => i.name === product)
          .reduce((n, i) => n + i.count, 0);
      const before = count(),
        held = carried(),
        item = (
          kind === "retrieve" ? chest.containerItems() : chest.items()
        ).find((i) => i.name === product);
      if (!item) throw Error("delivery stock moved");
      s.check();
      if (kind === "retrieve") {
        if (before < quantity || s.b.inventory.emptySlotCount() < 2)
          throw Error("storage mismatch");
        await chest.withdraw(item.type, item.metadata, quantity);
      } else await chest.deposit(item.type, item.metadata, quantity);
      await delay(350);
      const delta = kind === "deliver" ? quantity : -quantity;
      if (count() - before !== delta || held - carried() !== delta)
        throw Error("transfer unconfirmed");
      if (kind === "retrieve")
        return "received " + quantity + " " + product + " at " + p;
      return "stored " + quantity + " " + product + " at " + p;
    } finally {
      chest.close();
    }
  }
  if (kind === "farm") {
    const p = point(),
      below = p.offset(0, -1, 0);
    if (
      !s.canChange?.(p) ||
      !s.canChange(below) ||
      s.read(below) !== "farmland"
    )
      throw Error("unregistered farmland");
    await s.approach(below);
    const wheat = b.blockAt(p);
    if (!s.count("wheat_seeds")) throw Error("reserve seed first");
    if (wheat?.name === "wheat" && Number(wheat.getProperties().age) === 7) {
      s.check();
      await b.dig(wheat, true);
      await delay(400);
    }
    if (!air(s.read(p))) throw Error("crop not ready");
    await b.equip(b.registry.itemsByName.wheat_seeds.id, "hand");
    s.check();
    if (!air(s.read(p)) || s.read(below) !== "farmland")
      throw Error("field changed");
    await b.activateBlock(b.blockAt(below)!, pos([0, 1, 0]));
    await delay(350);
    if (s.read(p) !== "wheat") throw Error("sowing unconfirmed");
    return "wheat planted at " + p;
  }
  if (kind === "repair") {
    const p = point();
    if (
      product &&
      ["torch", "lantern"].includes(product) &&
      s.read(p) === product
    )
      return "light intact " + p;
    if (
      !product ||
      !["torch", "lantern"].includes(product) ||
      !s.canChange?.(p) ||
      !air(s.read(p))
    )
      throw Error("repair requires empty registered light point");
    await s.place(p, product);
    return "restored " + product + " at " + p;
  }
  const entry = point();
  const bounds = precinct(entry);
  if (
    !order.project ||
    !order.locks.includes("project-" + order.project) ||
    ![0, 1, 2].every(
      (i) => bounds[i] >= order.area[i] && bounds[i + 3] <= order.area[i + 3],
    )
  )
    throw Error("project exceeds assigned site");
  const project = works(
    s,
    options.zones,
    join(options.dir, order.project + ".smithy.json"),
    xyz(entry),
    options.palette ?? simple,
  );
  while (true) {
    s.check();
    const done = await project.step();
    const report = project.report();
    progress(report.built + "/" + report.total);
    if (done) {
      project.verify();
      return "verified " + report.total + " blocks";
    }
    await delay(100);
  }
}
