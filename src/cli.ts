import { get } from "node:http";
const [, , cmd = "status", ...args] = process.argv;
get(
  {
    socketPath:
      process.env.CRAFTMIND_PROFILE === "survival"
        ? "state/survival.sock"
        : "state/control.sock",
    path:
      "/" +
      encodeURIComponent(cmd) +
      "?arg=" +
      encodeURIComponent(args.join(" ")),
  },
  (res) => {
    let out = "";
    res.on("data", (d) => (out += d));
    res.on("end", () => {
      console.log(JSON.stringify(JSON.parse(out), null, 2));
      if (res.statusCode !== 200) process.exitCode = 1;
    });
  },
).on("error", (e) => {
  console.error("Service unavailable", e.message);
  process.exitCode = 1;
});
