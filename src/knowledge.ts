/**
 * Bounded, data-only operational knowledge cards for CraftMind.
 *
 * Cards live as Markdown files under docs/skills/*.md with a small restricted
 * frontmatter header. This module parses and validates them against a skill
 * registry (or explicit known identifiers) and never executes card content.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILTIN_SKILLS,
  CRAFTMIND_CAPABILITIES,
  type CapabilitySource,
  type SkillRegistry,
} from "./skill-library.ts";

export const DEFAULT_KNOWLEDGE_DIR = fileURLToPath(
  new URL("../docs/skills/", import.meta.url),
);
export const DEFAULT_KNOWLEDGE_INDEX_MAX_CHARS = 2200;
export const DEFAULT_CARD_RENDER_MAX_CHARS = 4000;
export const MAX_KNOWLEDGE_CARD_CHARS = 12000;

const CARD_ID_PATTERN = /^[a-z][a-z0-9-]{1,63}$/;
const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const SKILL_ID_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const CAPABILITY_ID_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const META_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
const ALLOWED_META_KEYS = new Set([
  "id",
  "title",
  "summary",
  "tags",
  "skills",
  "capabilities",
  "related",
]);
const REQUIRED_META_KEYS = [
  "id",
  "title",
  "summary",
  "tags",
  "skills",
  "capabilities",
] as const;

export interface KnowledgeCard {
  id: string;
  title: string;
  summary: string;
  tags: string[];
  skills: string[];
  capabilities: string[];
  related: string[];
  body: string;
  source: string;
}

export type KnowledgeCardSummary = Omit<KnowledgeCard, "body">;

export type KnowledgeErrorCode =
  | "invalid_card"
  | "invalid_catalog"
  | "duplicate_card"
  | "missing_card"
  | "missing_skill"
  | "missing_capability"
  | "missing_related"
  | "missing_directory";

export interface KnowledgeIssue {
  code: KnowledgeErrorCode;
  message: string;
  cardId?: string;
  source?: string;
  details?: Record<string, unknown>;
}

export class KnowledgeError extends Error {
  code: KnowledgeErrorCode;
  cardId?: string;
  source?: string;
  details?: Record<string, unknown>;

  constructor(
    code: KnowledgeErrorCode,
    message: string,
    options: {
      cardId?: string;
      source?: string;
      details?: Record<string, unknown>;
    } = {},
  ) {
    super(message);
    this.name = "KnowledgeError";
    this.code = code;
    this.cardId = options.cardId;
    this.source = options.source;
    this.details = options.details;
  }
}

export interface KnowledgeReferenceOptions {
  /** Skill registry used to validate referenced skill and capability ids. */
  registry?: Pick<SkillRegistry, "ids" | "capabilityIds">;
  /** Overrides registry/builtin skill ids when supplied. */
  knownSkillIds?: Iterable<string>;
  /** Overrides registry/builtin capabilities when supplied. */
  knownCapabilities?: CapabilitySource;
  /** Validate related card references. Defaults to true. */
  validateRelated?: boolean;
}

export interface KnowledgeCatalogOptions extends KnowledgeReferenceOptions {
  /** Directory containing *.md cards. Defaults to docs/skills in the repo. */
  directory?: string;
}

export interface KnowledgeIndexOptions {
  maxChars?: number;
  maxCards?: number;
  tags?: string[];
}

export interface KnowledgeQuery {
  tags?: string[];
  /** Whether multiple query tags must all match. Defaults to "any". */
  tagMatch?: "any" | "all";
  skills?: string[];
  capabilities?: string[];
  text?: string;
  limit?: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function cloneCard(card: KnowledgeCard): KnowledgeCard {
  return structuredClone(card);
}

function cardSummary(card: KnowledgeCard): KnowledgeCardSummary {
  return {
    id: card.id,
    title: card.title,
    summary: card.summary,
    tags: [...card.tags],
    skills: [...card.skills],
    capabilities: [...card.capabilities],
    related: [...card.related],
    source: card.source,
  };
}

function parseScalar(value: string, field: string, source: string): string {
  const trimmed = value.trim();
  if (!trimmed)
    throw new KnowledgeError(
      "invalid_card",
      `Card ${source}: field "${field}" is empty`,
      { source, details: { field } },
    );
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.length < 2)
      throw new KnowledgeError(
        "invalid_card",
        `Card ${source}: field "${field}" has an unterminated quote`,
        { source, details: { field } },
      );
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith('"'))
      return inner
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .trim();
    return inner.replace(/''/g, "'").trim();
  }
  return trimmed;
}

function parseArray(
  value: string,
  field: string,
  source: string,
  pattern: RegExp,
): string[] {
  const trimmed = value.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]"))
    throw new KnowledgeError(
      "invalid_card",
      `Card ${source}: field "${field}" must be an inline [a, b] array`,
      { source, details: { field } },
    );
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  const parts = inner.split(",");
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const item = parseScalar(part, field, source);
    if (!pattern.test(item))
      throw new KnowledgeError(
        "invalid_card",
        `Card ${source}: field "${field}" contains invalid value "${item}"`,
        { source, details: { field, value: item } },
      );
    if (seen.has(item))
      throw new KnowledgeError(
        "invalid_card",
        `Card ${source}: field "${field}" contains duplicate "${item}"`,
        { source, details: { field, value: item } },
      );
    seen.add(item);
    result.push(item);
  }
  return result;
}

/**
 * Parse one Markdown card. Frontmatter supports only flat `key: value` lines
 * and inline comma-separated arrays. Unknown fields and malformed headers are
 * rejected so documentation cannot silently carry executable or stale data.
 */
export function parseKnowledgeCard(
  raw: string,
  source = "<memory>",
): KnowledgeCard {
  if (typeof raw !== "string")
    throw new KnowledgeError(
      "invalid_card",
      `Card ${source}: content must be a string`,
      { source },
    );
  if (raw.length > MAX_KNOWLEDGE_CARD_CHARS)
    throw new KnowledgeError(
      "invalid_card",
      `Card ${source}: exceeds maximum length of ${MAX_KNOWLEDGE_CARD_CHARS} characters`,
      { source, details: { length: raw.length } },
    );
  const text = raw.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---")
    throw new KnowledgeError(
      "invalid_card",
      `Card ${source}: missing opening frontmatter delimiter`,
      { source },
    );
  let closeIndex = -1;
  for (let index = 1; index < lines.length; index++) {
    if (lines[index]!.trim() === "---") {
      closeIndex = index;
      break;
    }
  }
  if (closeIndex < 0)
    throw new KnowledgeError(
      "invalid_card",
      `Card ${source}: missing closing frontmatter delimiter`,
      { source },
    );
  const meta = new Map<string, string>();
  for (let index = 1; index < closeIndex; index++) {
    const line = lines[index]!;
    if (!line.trim()) continue;
    if (/^\s/.test(line))
      throw new KnowledgeError(
        "invalid_card",
        `Card ${source}: multiline frontmatter values are not supported (line ${index + 2})`,
        { source },
      );
    const colon = line.indexOf(":");
    if (colon <= 0)
      throw new KnowledgeError(
        "invalid_card",
        `Card ${source}: malformed frontmatter line ${index + 2}`,
        { source },
      );
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!META_KEY_PATTERN.test(key))
      throw new KnowledgeError(
        "invalid_card",
        `Card ${source}: invalid frontmatter key "${key}"`,
        { source, details: { key } },
      );
    if (!ALLOWED_META_KEYS.has(key))
      throw new KnowledgeError(
        "invalid_card",
        `Card ${source}: unknown frontmatter field "${key}"`,
        { source, details: { key } },
      );
    if (meta.has(key))
      throw new KnowledgeError(
        "invalid_card",
        `Card ${source}: duplicate frontmatter field "${key}"`,
        { source, details: { key } },
      );
    meta.set(key, value);
  }
  for (const key of REQUIRED_META_KEYS) {
    if (!meta.has(key))
      throw new KnowledgeError(
        "invalid_card",
        `Card ${source}: missing required frontmatter field "${key}"`,
        { source, details: { field: key } },
      );
  }
  const id = parseScalar(meta.get("id")!, "id", source);
  if (!CARD_ID_PATTERN.test(id))
    throw new KnowledgeError(
      "invalid_card",
      `Card ${source}: id "${id}" must match ${CARD_ID_PATTERN}`,
      { source, details: { id } },
    );
  const title = parseScalar(meta.get("title")!, "title", source);
  if (title.length > 120)
    throw new KnowledgeError(
      "invalid_card",
      `Card ${id}: title is too long`,
      { cardId: id, source },
    );
  const summary = parseScalar(meta.get("summary")!, "summary", source);
  if (summary.length > 240)
    throw new KnowledgeError(
      "invalid_card",
      `Card ${id}: summary must be at most 240 characters`,
      { cardId: id, source },
    );
  const tags = parseArray(meta.get("tags")!, "tags", source, TAG_PATTERN);
  const skills = parseArray(
    meta.get("skills")!,
    "skills",
    source,
    SKILL_ID_PATTERN,
  );
  const capabilities = parseArray(
    meta.get("capabilities")!,
    "capabilities",
    source,
    CAPABILITY_ID_PATTERN,
  );
  const related = meta.has("related")
    ? parseArray(meta.get("related")!, "related", source, CARD_ID_PATTERN)
    : [];
  const body = lines
    .slice(closeIndex + 1)
    .join("\n")
    .trim();
  if (!body)
    throw new KnowledgeError(
      "invalid_card",
      `Card ${id}: body is empty`,
      { cardId: id, source },
    );
  return {
    id,
    title,
    summary,
    tags,
    skills,
    capabilities,
    related,
    body,
    source,
  };
}

function capabilityIdsOf(source: CapabilitySource): Set<string> {
  if (source instanceof Map)
    return new Set([...source.keys()].map((id) => String(id)));
  if (isPlainRecord(source)) return new Set(Object.keys(source));
  if (
    typeof source === "object" &&
    source !== null &&
    typeof (source as Iterable<unknown>)[Symbol.iterator] === "function"
  ) {
    const ids = new Set<string>();
    for (const id of source as Iterable<unknown>) {
      if (typeof id !== "string")
        throw new KnowledgeError(
          "invalid_catalog",
          "Known capability identifiers must be strings",
        );
      ids.add(id);
    }
    return ids;
  }
  throw new KnowledgeError(
    "invalid_catalog",
    "Known capabilities must be a record, map or iterable of identifiers",
  );
}

function resolveKnownSkills(options: KnowledgeReferenceOptions): Set<string> {
  if (options.knownSkillIds !== undefined)
    return new Set(options.knownSkillIds);
  if (options.registry) return new Set(options.registry.ids());
  return new Set(BUILTIN_SKILLS.map((skill) => skill.id));
}

function resolveKnownCapabilities(
  options: KnowledgeReferenceOptions,
): Set<string> {
  if (options.knownCapabilities !== undefined)
    return capabilityIdsOf(options.knownCapabilities);
  if (options.registry) return new Set(options.registry.capabilityIds());
  return new Set(Object.keys(CRAFTMIND_CAPABILITIES));
}

export function validateKnowledgeCards(
  cards: readonly KnowledgeCard[],
  options: KnowledgeReferenceOptions = {},
): KnowledgeIssue[] {
  const issues: KnowledgeIssue[] = [];
  const knownSkills = resolveKnownSkills(options);
  const knownCapabilities = resolveKnownCapabilities(options);
  const seenIds = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const card of cards) {
    if (seenIds.has(card.id)) {
      duplicateIds.add(card.id);
      issues.push({
        code: "duplicate_card",
        message: `Knowledge card id "${card.id}" is duplicated (${card.source})`,
        cardId: card.id,
        source: card.source,
      });
    }
    seenIds.add(card.id);
  }
  const validateRelated = options.validateRelated !== false;
  const cardIds = new Set(cards.map((card) => card.id));
  for (const card of cards) {
    for (const skill of card.skills) {
      if (!knownSkills.has(skill)) {
        issues.push({
          code: "missing_skill",
          message: `Knowledge card "${card.id}" references unknown skill "${skill}"`,
          cardId: card.id,
          source: card.source,
          details: { skill },
        });
      }
    }
    for (const capability of card.capabilities) {
      if (!knownCapabilities.has(capability)) {
        issues.push({
          code: "missing_capability",
          message: `Knowledge card "${card.id}" references unknown capability "${capability}"`,
          cardId: card.id,
          source: card.source,
          details: { capability },
        });
      }
    }
    if (validateRelated) {
      for (const related of card.related) {
        if (!cardIds.has(related)) {
          issues.push({
            code: "missing_related",
            message: `Knowledge card "${card.id}" references missing related card "${related}"`,
            cardId: card.id,
            source: card.source,
            details: { related },
          });
        }
      }
    }
  }
  return issues;
}

function packBoundedLines(
  header: string,
  lines: readonly string[],
  hiddenAfter: number,
  maxChars: number,
): string {
  if (maxChars <= 0) return "";
  if (header.length > maxChars) return header.slice(0, maxChars);
  const out = [header];
  let used = header.length;
  const total = lines.length + hiddenAfter;
  const markerFor = (hidden: number) =>
    `- ... ${hidden} more card${hidden === 1 ? "" : "s"}`;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const remainingAfter = total - index - 1;
    const marker = remainingAfter > 0 ? markerFor(remainingAfter) : "";
    const needed =
      1 + line.length + (remainingAfter > 0 ? 1 + marker.length : 0);
    if (used + needed <= maxChars) {
      out.push(line);
      used += 1 + line.length;
    } else {
      const hidden = total - index;
      if (hidden > 0) {
        const fallback = markerFor(hidden);
        if (used + 1 + fallback.length <= maxChars) {
          out.push(fallback);
          used += 1 + fallback.length;
        }
      }
      return out.join("\n");
    }
  }
  if (hiddenAfter > 0) {
    const marker = markerFor(hiddenAfter);
    if (used + 1 + marker.length <= maxChars) out.push(marker);
  }
  return out.join("\n");
}

function truncateText(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  if (maxChars <= 3) return text.slice(0, maxChars);
  return text.slice(0, maxChars - 3).replace(/\s+$/, "") + "...";
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
}

export class KnowledgeCatalog {
  #cards: Map<string, KnowledgeCard>;

  constructor(
    cards: readonly KnowledgeCard[],
    options: KnowledgeReferenceOptions = {},
  ) {
    const issues = validateKnowledgeCards(cards, options);
    if (issues.length > 0) {
      const first = issues[0]!;
      throw new KnowledgeError(first.code, first.message, {
        cardId: first.cardId,
        source: first.source,
        details: first.details,
      });
    }
    this.#cards = new Map();
    for (const card of cards) this.#cards.set(card.id, cloneCard(card));
  }

  get size(): number {
    return this.#cards.size;
  }

  ids(): string[] {
    return [...this.#cards.keys()].sort(compareIds);
  }

  has(id: string): boolean {
    return this.#cards.has(id);
  }

  get(id: string): KnowledgeCard {
    const card = this.#cards.get(id);
    if (!card)
      throw new KnowledgeError(
        "missing_card",
        `Unknown knowledge card "${id}"`,
        { cardId: id },
      );
    return cloneCard(card);
  }

  list(options: { tags?: string[] } = {}): KnowledgeCardSummary[] {
    const wanted = options.tags?.map((tag) => tag.trim().toLowerCase());
    return [...this.#cards.values()]
      .filter(
        (card) =>
          !wanted ||
          wanted.length === 0 ||
          card.tags.some((tag) => wanted.includes(tag)),
      )
      .sort((a, b) => compareIds(a.id, b.id))
      .map(cardSummary);
  }

  byTag(tag: string): KnowledgeCard[] {
    return this.byTags([tag]);
  }

  byTags(
    tags: readonly string[],
    options: { match?: "any" | "all"; limit?: number } = {},
  ): KnowledgeCard[] {
    const wanted = [
      ...new Set(
        tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean),
      ),
    ];
    if (wanted.length === 0) return [];
    const match = options.match ?? "any";
    const limit = clampInt(options.limit ?? 20, 0, 200);
    if (limit === 0) return [];
    return [...this.#cards.values()]
      .filter((card) => {
        const hits = wanted.filter((tag) => card.tags.includes(tag)).length;
        return match === "all" ? hits === wanted.length : hits > 0;
      })
      .sort((a, b) => {
        const aHits = wanted.filter((tag) => a.tags.includes(tag)).length;
        const bHits = wanted.filter((tag) => b.tags.includes(tag)).length;
        return bHits - aHits || compareIds(a.id, b.id);
      })
      .slice(0, limit)
      .map(cloneCard);
  }

  query(query: KnowledgeQuery = {}): KnowledgeCard[] {
    const limit = clampInt(query.limit ?? 10, 0, 50);
    if (limit === 0) return [];
    const wantedTags = [
      ...new Set(
        (query.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean),
      ),
    ];
    const wantedSkills = new Set(query.skills ?? []);
    const wantedCapabilities = new Set(query.capabilities ?? []);
    const textTokens = [
      ...new Set(tokenize(query.text ?? "")),
    ].sort(compareIds);
    const match = query.tagMatch ?? "any";
    const scored: Array<{ card: KnowledgeCard; score: number }> = [];
    for (const card of this.#cards.values()) {
      if (wantedTags.length > 0) {
        const hits = wantedTags.filter((tag) => card.tags.includes(tag)).length;
        if (match === "all" ? hits !== wantedTags.length : hits === 0) continue;
      }
      if (
        wantedSkills.size > 0 &&
        !card.skills.some((skill) => wantedSkills.has(skill))
      )
        continue;
      if (
        wantedCapabilities.size > 0 &&
        !card.capabilities.some((capability) =>
          wantedCapabilities.has(capability),
        )
      )
        continue;
      let score = 0;
      if (wantedTags.length > 0)
        score +=
          wantedTags.filter((tag) => card.tags.includes(tag)).length * 3;
      if (textTokens.length > 0) {
        const searchable = new Set(
          tokenize(
            [
              card.id,
              card.title,
              card.summary,
              card.tags.join(" "),
              card.body,
            ].join(" "),
          ),
        );
        const hits = textTokens.filter((token) => searchable.has(token));
        if (hits.length === 0) continue;
        score += hits.length;
      }
      scored.push({ card, score });
    }
    scored.sort(
      (a, b) => b.score - a.score || compareIds(a.card.id, b.card.id),
    );
    return scored.slice(0, limit).map((entry) => cloneCard(entry.card));
  }

  index(options: KnowledgeIndexOptions = {}): string {
    const maxChars = clampInt(
      options.maxChars ?? DEFAULT_KNOWLEDGE_INDEX_MAX_CHARS,
      0,
      100000,
    );
    if (maxChars === 0) return "";
    const maxCards = clampInt(options.maxCards ?? 50, 1, 200);
    const wanted = options.tags?.map((tag) => tag.trim().toLowerCase());
    const cards = [...this.#cards.values()]
      .filter(
        (card) =>
          !wanted ||
          wanted.length === 0 ||
          card.tags.some((tag) => wanted.includes(tag)),
      )
      .sort((a, b) => compareIds(a.id, b.id));
    const sliced = cards.slice(0, maxCards);
    const hidden = cards.length - sliced.length;
    const header = `KNOWLEDGE (${cards.length})`;
    const lines = sliced.map(
      (card) =>
        `- ${card.id} [${card.tags.slice(0, 5).join(",")}]: ${card.title} - ${card.summary}`,
    );
    return packBoundedLines(header, lines, hidden, maxChars);
  }

  renderCard(
    id: string,
    options: { maxChars?: number } = {},
  ): string {
    const card = this.get(id);
    const maxChars = clampInt(
      options.maxChars ?? DEFAULT_CARD_RENDER_MAX_CHARS,
      0,
      100000,
    );
    if (maxChars === 0) return "";
    const text = [
      `# ${card.title}`,
      "",
      card.summary,
      "",
      `Tags: ${card.tags.join(", ") || "(none)"}`,
      `Skills: ${card.skills.join(", ") || "(none)"}`,
      `Capabilities: ${card.capabilities.join(", ") || "(none)"}`,
      `Related: ${card.related.join(", ") || "(none)"}`,
      "",
      card.body,
    ].join("\n");
    return truncateText(text, maxChars);
  }
}

export function loadKnowledgeCatalog(
  options: KnowledgeCatalogOptions = {},
): KnowledgeCatalog {
  const directory = options.directory
    ? resolve(options.directory)
    : DEFAULT_KNOWLEDGE_DIR;
  let entries: string[];
  try {
    entries = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort(compareIds);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR")
      throw new KnowledgeError(
        "missing_directory",
        `Knowledge card directory not found: ${directory}`,
        { details: { directory } },
      );
    throw error;
  }
  const cards = entries.map((name) =>
    parseKnowledgeCard(readFileSync(join(directory, name), "utf8"), name),
  );
  return new KnowledgeCatalog(cards, options);
}

export function parseKnowledgeCards(
  inputs: ReadonlyArray<{ source: string; content: string }>,
): KnowledgeCard[] {
  return inputs.map((input) =>
    parseKnowledgeCard(input.content, input.source),
  );
}
