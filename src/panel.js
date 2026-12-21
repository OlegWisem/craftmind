const label = (k) => String(k ?? "").replaceAll("_", " ");
function detail(e) {
  if (e.kind !== "snapshot") return e.detail;
  try {
    const m = JSON.parse(e.detail);
    return (
      label(m.activity) +
      " · XYZ " +
      m.p.join(" ") +
      " · ♥ " +
      m.hp +
      " · food " +
      m.food
    );
  } catch {
    return "Snapshot unavailable";
  }
}
const put = (id, t) => (document.getElementById(id).textContent = t);
const placed = (scene) =>
  scene.cells.filter((c) => !["missing", "unknown", "conflict"].includes(c[3]))
    .length;
async function render() {
  try {
    const s = await (await fetch("/status")).json(),
      j = s.job ?? s.last;
    const project = s.buildings?.find((v) => v.id === j?.id);
    const progress = project
      ? j.progress?.replace(/^\d+\//, placed(project) + "/")
      : j?.progress;
    put(
      "badge",
      s.paused ? "Paused" : label(s.phase) + " · " + label(s.activity),
    );
    put(
      "vitals",
      "♥ " + (s.health ?? "—") + " / 20   ·   Food " + (s.food ?? "—") + " / 20",
    );
    put(
      "job",
      j
        ? [
            j.goal,
            label(j.status),
            progress
              ?.replace("starter kit ready", "Starter kit ready")
              .replace(/[a-z_]+/g, label),
            j.error,
          ]
            .filter(Boolean)
            .join("\n")
        : "Awaiting task",
    );
    put(
      "items",
      Object.entries(s.inventory)
        .map(([k, v]) => label(k) + " × " + v)
        .join("\n") || "Empty",
    );
    put("map", s.map.join("\n"));
    updateHouses(s.buildings);
    put(
      "info",
      "XYZ " +
        s.position?.join("  ") +
        "  ·  AI calls in 24 hours " +
        s.calls +
        " / " +
        s.dailyLimit +
        " · " +
        (s.model ?? "—") +
        (s.survival
          ? " · Crops " +
            s.survival.sown +
            "/" +
            s.survival.plots +
            " · Food in inventory " +
            s.survival.foodItems
          : "") +
        "  ·  " +
        new Date().toLocaleTimeString("en-US"),
    );
    put(
      "events",
      s.events
        .map(
          (e) =>
            new Date(e.t).toLocaleTimeString("en-US") +
            "  " +
            label(e.kind) +
            "  " +
            detail(e),
        )
        .join("\n"),
    );
  } catch {
    put("badge", "Disconnected");
  }
}
render();
setInterval(render, 2000);

function blocks(canvas, building, level) {
  const ctx = canvas.getContext("2d"),
    { width: w, length: l, cells } = building;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const scale = Math.min(560 / (w + l), 370 / ((w + l) * 0.46 + 5.9));
  const depth = 0.46 * scale,
    h = 0.92 * scale;
  function poly(points, color) {
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = "#19242055";
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
  function paint(x, y, z, material) {
    const cx = 310 + (x + z - (w + l - 2) / 2) * scale,
      cy = 385 - (w - 1 - x + z + 1) * depth - y * h;
    const top = [cx, cy - depth],
      left = [cx - scale, cy],
      bottom = [cx, cy + depth],
      right = [cx + scale, cy];
    if (material === "missing" || material === "unknown") {
      if (y === 0) poly([top, left, bottom, right], "#3b514855");
      return;
    }
    const colors =
      material === "conflict"
        ? ["#ea7268", "#a74948", "#692d2e"]
        : material === "cobblestone"
          ? ["#b2bfc1", "#7f9193", "#536263"]
          : material.endsWith("_log")
            ? ["#c98b54", "#915531", "#59301c"]
            : ["#f5cb89", "#cf9355", "#a26938"];
    const down = ([x, y]) => [x, y + h];
    poly([left, bottom, down(bottom), down(left)], colors[1]);
    poly([bottom, right, down(right), down(bottom)], colors[2]);
    poly([top, left, bottom, right], colors[0]);
  }
  for (const cell of [...cells].sort(
    ([x, y, z], [u, v, t]) => y - v || x - z - u + t,
  ))
    if (cell[1] <= level) paint(...cell);
}
let scenes = [],
  selected = 0;
function redraw() {
  const scene = scenes.find((b) => b.id === selected) ?? scenes.at(-1);
  document.getElementById("house").hidden = !scene;
  if (!scene) return;
  const max = scene.roof === "flat" ? 4 : 5,
    slider = document.getElementById("layer");
  slider.max = max;
  const n = placed(scene);
  put(
    "score",
    n + " / " + scene.cells.length + " blocks · XYZ " + scene.base.join(" "),
  );
  put("floor", "Layers 1–" + (Number(slider.value) + 1));
  blocks(document.getElementById("scene"), scene, Number(slider.value));
}
function updateHouses(data) {
  scenes = data ?? [];
  const box = document.getElementById("buildings");
  if (
    [...box.options].map((o) => o.value).join() !==
    scenes.map((b) => b.id).join()
  ) {
    box.replaceChildren(...scenes.map((b) => new Option("Building #" + b.id, b.id)));
    box.selectedIndex = scenes.length - 1;
    selected = scenes.at(-1)?.id ?? 0;
  }
  redraw();
}
document.getElementById("buildings").onchange = (e) => {
  selected = Number(e.target.value);
  redraw();
};
document.getElementById("layer").oninput = redraw;
