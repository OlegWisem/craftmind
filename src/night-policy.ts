import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/** A chat request protects this many nights from being skipped. */
export const NIGHT_HOLD_NIGHTS = 3;

export type NightChatIntent = "hold" | "allow";

// Ask not to skip the night: "не скипай ночь", "не пропускай ночи",
// "не спи", "оставь ночь" and similar short Russian phrases. Past tense
// ("не скипал") is not a request.
const holdPatterns: RegExp[] = [
  /(?:^|[^\p{L}\p{M}\d_])(?:не|ни|н[ие])\s+(?:надо\s+|будем\s+|давай(?:те)?\s+)?(?:скип(?:ай|айте|ать|ни|ните|ывай|ывайте|ывать|нуть)|пропуск(?:ай|айте|ать|айте|ите|нуть)|промот(?:ай|айте|ать|ните)|промат(?:ывай|ывайте|ывать)|перемот(?:ай|айте|ать|ните))(?=$|[^\p{L}\p{M}\d_])/iu,
  /(?:^|[^\p{L}\p{M}\d_])(?:не|ни|н[ие])\s+(?:спи(?:те)?|лож(?:ись|итесь)(?:\s+спать)?|засыпай(?:те)?)(?=$|[^\p{L}\p{M}\d_])/iu,
  /(?:остав(?:ь|ьте)|не\s+трогай(?:те)?)\s+(?:эту\s+|следующую\s+)?ноч(?:ь|и|ью)/iu,
  /без\s+(?:скип(?:а|ать|ания)?|пропуск(?:а|ать|ания)?)\s+ноч(?:и|ей)/iu,
];

// Someone allows skipping the night again: "теперь можно", "можно скипать",
// "можешь спать", "скипай ночь", "разрешаю".
const allowPatterns: RegExp[] = [
  /^(?:да[,!\s]+)?(?:теперь\s+|уже\s+)?можно[!.…\s]*$/iu,
  /(?:теперь|уже)\s+можно(?=$|[^\p{L}\p{M}\d_])/iu,
  /(?:можно|можешь|можете|разрешаю|разрешено|давай|давайте)\s+(?:уже\s+|теперь\s+|снова\s+|опять\s+)?(?:скип(?:ать|ай|айте|нуть|ни|ывать)|пропуск(?:ать|ай|айте|ать|ите)|промот(?:ать|ай|айте)|промат(?:ывать|ывай|ывайте)|спать|лечь|ложиться|заснуть|уснуть)(?=$|[^\p{L}\p{M}\d_])/iu,
  /(?:^|[^\p{L}\p{M}\d_])(?:скипай|скипайте|пропускай|пропускайте|промотай|промотайте|проматывай|проматывайте|перемотай|перемотайте|ложись\s+спать|иди\s+спать|спи\s+уже|давай\s+спать|пора\s+спать)(?=$|[^\p{L}\p{M}\d_])/iu,
];

export function nightChatIntent(text: string): NightChatIntent | undefined {
  const clean = text.trim();
  if (!clean) return undefined;
  // Negated requests ("не скипай", "не ложись спать") contain the positive
  // imperative as a substring, so they must be recognized first.
  if (holdPatterns.some((re) => re.test(clean))) return "hold";
  if (allowPatterns.some((re) => re.test(clean))) return "allow";
  return undefined;
}

type Saved = {
  remaining?: number;
  nightActive?: boolean;
  requestedBy?: string;
  requestedAt?: number;
  releasedBy?: string;
  releasedAt?: number;
};

/** Durable night-skip restriction. Nights are counted by the day/night
 * transition so a reconnect does not lose the remaining nights. */
export class NightPolicy {
  private file?: string;
  private remaining = 0;
  private nightActive = false;
  private requestedBy?: string;
  private requestedAt?: number;
  private releasedBy?: string;
  private releasedAt?: number;
  private stayAwake: boolean;

  constructor(file?: string, stayAwake = false) {
    this.file = file;
    this.stayAwake = stayAwake;
    if (!file || !existsSync(file)) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
      if (Number.isFinite(saved.remaining))
        this.remaining = Math.max(0, Math.min(NIGHT_HOLD_NIGHTS, Math.floor(saved.remaining!)));
      this.nightActive = saved.nightActive === true;
      if (typeof saved.requestedBy === "string")
        this.requestedBy = saved.requestedBy.slice(0, 32);
      if (Number.isFinite(saved.requestedAt))
        this.requestedAt = saved.requestedAt;
      if (typeof saved.releasedBy === "string")
        this.releasedBy = saved.releasedBy.slice(0, 32);
      if (Number.isFinite(saved.releasedAt))
        this.releasedAt = saved.releasedAt;
    } catch {
      // A broken policy file must not stop the player. Start unrestricted.
      this.file = undefined;
      console.log("NIGHT_POLICY_READ_ERROR");
    }
  }

  private save() {
    if (!this.file) return;
    const data: Saved = {
      remaining: this.remaining,
      nightActive: this.nightActive,
      requestedBy: this.requestedBy,
      requestedAt: this.requestedAt,
      releasedBy: this.releasedBy,
      releasedAt: this.releasedAt,
    };
    try {
      const tmp = this.file + ".tmp";
      writeFileSync(tmp, JSON.stringify(data) + "\n", { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      console.log("NIGHT_POLICY_WRITE_ERROR");
    }
  }

  requested(by = "", now = Date.now()) {
    this.remaining = Math.max(this.remaining, NIGHT_HOLD_NIGHTS);
    this.requestedBy = by.slice(0, 32);
    this.requestedAt = now;
    this.save();
    return this.remaining;
  }

  released(by = "", now = Date.now()) {
    this.remaining = 0;
    this.releasedBy = by.slice(0, 32);
    this.releasedAt = now;
    this.save();
    return this.remaining;
  }

  /** True while the next sleep would skip a night that chat asked to keep,
   * or permanently when the profile chose to stay awake. */
  hold() {
    return this.stayAwake || this.remaining > 0;
  }

  /** Track day/night transitions and count one completed night at sunrise. */
  observe(timeOfDay: number | null | undefined) {
    const heldBefore = this.remaining > 0;
    if (timeOfDay == null || !Number.isFinite(timeOfDay))
      return {
        started: false,
        ended: false,
        remaining: this.remaining,
        heldBefore,
      };
    const nightNow = timeOfDay >= 12500 && timeOfDay < 23000;
    let started = false,
      ended = false;
    if (nightNow && !this.nightActive) {
      this.nightActive = true;
      started = true;
      this.save();
    } else if (!nightNow && this.nightActive) {
      this.nightActive = false;
      ended = true;
      if (this.remaining > 0) this.remaining--;
      this.save();
    }
    return {
      started,
      ended,
      remaining: this.remaining,
      heldBefore,
    };
  }

  status() {
    return {
      remaining: this.remaining,
      protected: this.hold(),
      stayAwake: this.stayAwake,
      nightActive: this.nightActive,
      requestedBy: this.requestedBy,
      requestedAt: this.requestedAt,
      releasedBy: this.releasedBy,
      releasedAt: this.releasedAt,
    };
  }
}
