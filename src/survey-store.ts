import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { runtimePath } from "./runtime-state.ts";
import type { SiteSurvey } from "./survey.ts";

export const SURVEY_MAX_AGE = 6 * 3600000;
const MARK_LIMIT = 24 * 3600000;
type Marks = Record<string, { at: number; until: number }>;

function readJson(file: string): any {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function writeJson(file: string, value: unknown) {
  writeFileSync(file + ".tmp", JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(file + ".tmp", file);
}

export const surveyFile = () => runtimePath("survey.json");
export const marksFile = () => runtimePath("depleted.json");

export function readSurvey(file = surveyFile()): SiteSurvey | undefined {
  const s = readJson(file);
  return s?.version === 1 &&
    Array.isArray(s.center) &&
    s.center.length === 3 &&
    s.center.every(Number.isFinite) &&
    typeof s.resources === "object" && s.resources &&
    typeof s.palette === "object" && s.palette
    ? s
    : undefined;
}

export const writeSurvey = (survey: SiteSurvey, file = surveyFile()) =>
  writeJson(file, survey);

// Depleted or unreachable trip targets, kept across restarts until they expire.
export function depletedMarks(now = Date.now(), file = marksFile()): Marks {
  const saved = readJson(file);
  return Object.fromEntries(
    Object.entries((typeof saved === "object" && saved ? saved : {}) as Marks).filter(
      ([, m]) => m && m.until > now && m.until <= now + MARK_LIMIT,
    ),
  );
}

export function noteDepleted(key: string, ms: number, now = Date.now(), file = marksFile()) {
  try {
    writeJson(file, { ...depletedMarks(now, file), [key]: { at: now, until: now + ms } });
  } catch (error) {
    console.log("MARK_SKIP", String(error).slice(0, 100));
  }
}

export function surveyDue(saved: SiteSurvey | undefined, marks: Marks, now = Date.now()) {
  if (!saved) return true;
  const checked = saved.refreshedAt ?? saved.at;
  return !(now - checked < SURVEY_MAX_AGE) || Object.values(marks).some((m) => m.at > checked);
}
