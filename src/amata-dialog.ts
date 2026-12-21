import type { Bot } from "mineflayer";
import nbt from "prismarine-nbt";
type Button = {
  label: unknown;
  tooltip?: unknown;
  action?: { type: string; id: string };
};
type Dialog = { title: unknown; actions?: Button[]; exit_action?: Button };
function plain(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  if (Array.isArray(value)) return value.map(plain).join("");
  const v = value as Record<string, unknown>;
  return plain(v.text) + plain(v[""]) + plain(v.extra);
}
export class AmataDialog {
  current?: Dialog;
  constructor(bot: Bot) {
    this.bot = bot;
    bot._client.on("show_dialog", (packet) => {
      const data = packet.dialog?.data;
      this.current = data
        ? (nbt.simplify(data) as unknown as Dialog)
        : undefined;
      this.show();
    });
    bot._client.on("clear_dialog", () => {
      this.current = undefined;
    });
    bot.on("spawn", () => {
      this.current = undefined;
    });
  }
  bot: Bot;
  show() {
    const d = this.current;
    if (!d) return;
    console.log(
      "DIALOG",
      plain(d.title),
      d.actions?.map((b, i) => [i, plain(b.label), plain(b.tooltip)]),
    );
  }
  find(pattern: RegExp) {
    return (
      this.current?.actions?.findIndex((b) => pattern.test(plain(b.label))) ??
      -1
    );
  }
  click(index: number) {
    const button =
      index === -1 ? this.current?.exit_action : this.current?.actions?.[index];
    const action = button?.action;
    if (
      !action ||
      action.type !== "minecraft:dynamic/custom" ||
      !action.id.startsWith("mctools:window_")
    )
      throw Error("unsupported dialog action");
    this.current = undefined;
    const client = this.bot._client;
    const params = { id: action.id, nbt: nbt.comp({}) };
    if (this.bot.version !== "26.3")
      return client.write("custom_click_action", params);
    // 26.3 encodes the empty compound with a byte length, not an option flag.
    const packet = client.serializer.createPacketBuffer({
      name: "custom_click_action",
      params,
    });
    if (!packet.subarray(-3).equals(Buffer.from([1, 10, 0])))
      throw Error("unexpected custom action codec");
    packet[packet.length - 3] = 2;
    client.writeRaw(packet);
  }
}
