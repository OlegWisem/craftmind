import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CARD_RENDER_MAX_CHARS,
  DEFAULT_KNOWLEDGE_DIR,
  DEFAULT_KNOWLEDGE_INDEX_MAX_CHARS,
  KnowledgeCatalog,
  KnowledgeError,
  loadKnowledgeCatalog,
  parseKnowledgeCard,
  validateKnowledgeCards,
  type KnowledgeCard,
} from "../src/knowledge.ts";
import { SkillRegistry } from "../src/skill-library.ts";

function expectKnowledgeError(
  fn: () => unknown,
  code: string,
): KnowledgeError {
  try {
    fn();
  } catch (error) {
    assert.ok(
      error instanceof KnowledgeError,
      `expected KnowledgeError, got ${String(error)}`,
    );
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected KnowledgeError ${code}`);
}

function withTempCards<T>(
  files: Record<string, string>,
  run: (directory: string) => T,
): T {
  const directory = mkdtempSync(join(tmpdir(), "craftmind-knowledge-"));
  try {
    for (const [name, content] of Object.entries(files))
      writeFileSync(join(directory, name), content, "utf8");
    return run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function cardText(
  id: string,
  options: {
    title?: string;
    summary?: string;
    tags?: string;
    skills?: string;
    capabilities?: string;
    related?: string;
    extra?: string;
    body?: string;
  } = {},
): string {
  const lines = [
    "---",
    `id: ${id}`,
    `title: ${options.title ?? "Test Card"}`,
    `summary: ${options.summary ?? "A concise test card summary."}`,
    `tags: ${options.tags ?? "[test, example]"}`,
    `skills: ${options.skills ?? "[collect_wood]"}`,
    `capabilities: ${options.capabilities ?? "[walk, pickup]"}`,
  ];
  if (options.related !== undefined) lines.push(`related: ${options.related}`);
  if (options.extra !== undefined) lines.push(options.extra);
  lines.push("---", "", options.body ?? "# Test Card\n\nUseful body text.");
  return lines.join("\n");
}

test("knowledge parser reads restricted frontmatter metadata and markdown body", () => {
  const raw = [
    "---",
    "id: sample-card",
    'title: "Sample: Card"',
    "summary: One line summary with a colon: fine.",
    "tags: [alpha, beta-gamma]",
    "skills: [collect_wood, craft_planks]",
    "capabilities: [walk, pickup]",
    "related: [safe-mining]",
    "---",
    "",
    "# Sample Card",
    "",
    "Keep this operational advice as data, never as code.",
    "",
  ].join("\n");
  const card = parseKnowledgeCard(raw, "sample-card.md");
  assert.deepEqual(card, {
    id: "sample-card",
    title: "Sample: Card",
    summary: "One line summary with a colon: fine.",
    tags: ["alpha", "beta-gamma"],
    skills: ["collect_wood", "craft_planks"],
    capabilities: ["walk", "pickup"],
    related: ["safe-mining"],
    body: "# Sample Card\n\nKeep this operational advice as data, never as code.",
    source: "sample-card.md",
  });

  const invalidCards = [
    "no frontmatter\n",
    "---\nid: no-close\n",
    cardText("bad-field", { extra: "code: alert(1)" }),
    cardText("bad-array", { tags: "not-an-array" }),
    cardText("missing-body", { body: "   " }),
    cardText("bad-id", { title: "x" }).replace("id: bad-id", "id: Bad_ID"),
    cardText("bad-tag", { tags: "[Upper]" }),
    cardText("bad-skill", { skills: "[not a skill]" }),
    cardText("duplicate-tags", { tags: "[dup, dup]" }),
    cardText("duplicate-field", { extra: "title: Second" }),
    cardText("indented", { extra: "  nested: value" }),
    cardText("empty-summary", { summary: "" }),
    "---\nid: missing-fields\ntitle: X\n---\nbody\n",
  ];
  for (const rawText of invalidCards)
    expectKnowledgeError(
      () => parseKnowledgeCard(rawText, "bad.md"),
      "invalid_card",
    );
});

test("repository knowledge cards load and validate against the builtin registry", () => {
  const registry = new SkillRegistry();
  const catalog = loadKnowledgeCatalog({ registry });
  const expectedIds = [
    "bread-and-food",
    "crafting-stations",
    "death-and-pickup-recovery",
    "night-and-defense",
    "renewable-farms",
    "resource-progression",
    "safe-mining",
    "smelting-and-fuel",
    "tree-gathering",
    "water-recovery",
  ];
  assert.deepEqual(catalog.ids(), expectedIds);
  assert.equal(catalog.size, expectedIds.length);
  assert.ok(DEFAULT_KNOWLEDGE_DIR.endsWith(join("docs", "skills") + "/"));
  assert.deepEqual(
    loadKnowledgeCatalog({ directory: "docs/skills" }).ids(),
    expectedIds,
  );

  for (const id of expectedIds) {
    const card = catalog.get(id);
    assert.equal(card.id, id);
    assert.ok(card.title.length > 0);
    assert.ok(card.summary.length > 0);
    assert.ok(card.body.length > 80);
    assert.ok(card.tags.length > 0);
    assert.ok(card.skills.length > 0);
    assert.ok(card.capabilities.length > 0);
    for (const skill of card.skills) assert.ok(registry.has(skill));
    for (const capability of card.capabilities)
      assert.ok(registry.hasCapability(capability));
    for (const related of card.related) assert.ok(catalog.has(related));
  }

  const safeMining = catalog.get("safe-mining");
  assert.match(safeMining.body, /pickaxe/i);
  safeMining.tags.push("mutated");
  assert.ok(!catalog.get("safe-mining").tags.includes("mutated"));
  expectKnowledgeError(() => catalog.get("missing-card"), "missing_card");
  assert.equal(catalog.has("missing-card"), false);
});

test("knowledge loader validates skill/capability, duplicate and related references", () => {
  withTempCards(
    {
      "missing-skill.md": cardText("missing-skill", {
        skills: "[not_a_real_skill]",
        capabilities: "[walk]",
      }),
    },
    (directory) => {
      const error = expectKnowledgeError(
        () => loadKnowledgeCatalog({ directory }),
        "missing_skill",
      );
      assert.equal(error.cardId, "missing-skill");
      assert.equal(error.details?.skill, "not_a_real_skill");
    },
  );

  withTempCards(
    {
      "missing-cap.md": cardText("missing-cap", {
        skills: "[collect_wood]",
        capabilities: "[teleport_cheat]",
      }),
    },
    (directory) => {
      const error = expectKnowledgeError(
        () => loadKnowledgeCatalog({ directory }),
        "missing_capability",
      );
      assert.equal(error.details?.capability, "teleport_cheat");
    },
  );

  withTempCards(
    {
      "one.md": cardText("same-card"),
      "two.md": cardText("same-card", { title: "Second copy" }),
    },
    (directory) => {
      const error = expectKnowledgeError(
        () => loadKnowledgeCatalog({ directory }),
        "duplicate_card",
      );
      assert.equal(error.cardId, "same-card");
    },
  );

  withTempCards(
    {
      "related.md": cardText("related-card", {
        related: "[absent-card]",
      }),
    },
    (directory) => {
      const error = expectKnowledgeError(
        () => loadKnowledgeCatalog({ directory }),
        "missing_related",
      );
      assert.equal(error.details?.related, "absent-card");
    },
  );

  withTempCards(
    {
      "custom.md": cardText("custom-card", {
        skills: "[custom_skill]",
        capabilities: "[custom_capability]",
      }),
    },
    (directory) => {
      const catalog = loadKnowledgeCatalog({
        directory,
        knownSkillIds: ["custom_skill"],
        knownCapabilities: ["custom_capability"],
      });
      assert.equal(catalog.get("custom-card").skills[0], "custom_skill");

      const registry = new SkillRegistry({
        capabilities: { custom_capability: "Custom capability" },
        skills: [
          {
            id: "custom_skill",
            version: 1,
            title: "Custom",
            description: "Custom skill description.",
            goal: "custom goal",
            tags: ["custom"],
            preconditions: [],
            steps: [
              {
                capability: "custom_capability",
                verify: "custom step verified",
              },
            ],
            effects: [],
            verification: "Custom verified.",
          },
        ],
      });
      assert.equal(
        loadKnowledgeCatalog({ directory, registry }).size,
        1,
      );
    },
  );

  const missingDirectory = join(
    mkdtempSync(join(tmpdir(), "craftmind-knowledge-empty-")),
    "absent",
  );
  expectKnowledgeError(
    () => loadKnowledgeCatalog({ directory: missingDirectory }),
    "missing_directory",
  );

  const card = parseKnowledgeCard(cardText("issue-card"));
  const issues = validateKnowledgeCards([card], {
    knownSkillIds: [],
    knownCapabilities: ["walk"],
  });
  assert.ok(issues.some((issue) => issue.code === "missing_skill"));
  assert.equal(
    validateKnowledgeCards([card, card], {
      knownSkillIds: ["collect_wood"],
      knownCapabilities: ["walk", "pickup"],
    }).some((issue) => issue.code === "duplicate_card"),
    true,
  );
  assert.deepEqual(
    validateKnowledgeCards([card], {
      knownSkillIds: ["collect_wood"],
      knownCapabilities: ["walk", "pickup"],
    }),
    [],
  );
  expectKnowledgeError(
    () =>
      new KnowledgeCatalog(
        [card, card],
        { knownSkillIds: ["collect_wood"], knownCapabilities: ["walk", "pickup"] },
      ),
    "duplicate_card",
  );
});

test("knowledge index, tag lookup and full card rendering stay bounded", () => {
  const catalog = loadKnowledgeCatalog();
  const index = catalog.index();
  assert.equal(index, catalog.index());
  assert.ok(index.length <= DEFAULT_KNOWLEDGE_INDEX_MAX_CHARS);
  assert.match(index, /^KNOWLEDGE \(10\)/);
  for (const id of catalog.ids()) assert.ok(index.includes(id));

  for (const maxChars of [0, 1, 5, 20, 60, 120, 240, 500, 900]) {
    const bounded = catalog.index({ maxChars });
    assert.ok(
      bounded.length <= maxChars,
      `index length ${bounded.length} exceeded ${maxChars}`,
    );
  }
  assert.equal(catalog.index({ maxChars: 0 }), "");
  const narrow = catalog.index({ maxChars: 120 });
  assert.ok(narrow.length <= 120);
  assert.match(narrow, /more cards?/);

  const limited = catalog.index({ maxCards: 2, maxChars: 4000 });
  const cardLines = limited
    .split("\n")
    .filter((line) => line.startsWith("- ") && !line.includes("more card"));
  assert.equal(cardLines.length, 2);
  assert.match(limited, /8 more cards/);

  const filtered = catalog.index({ tags: ["mining"] });
  assert.ok(filtered.includes("safe-mining"));
  assert.ok(!filtered.includes("bread-and-food"));
  assert.match(filtered, /\(1\)/);

  const byTag = catalog.byTag("mining");
  assert.deepEqual(byTag.map((card) => card.id), ["safe-mining"]);
  assert.ok(byTag[0]!.body.includes("pickaxe"));
  const anyTags = catalog.byTags(["wood", "food"], { match: "any", limit: 2 });
  assert.equal(anyTags.length, 2);
  const allTags = catalog.byTags(["wood", "food"], { match: "all" });
  assert.deepEqual(allTags, []);
  assert.deepEqual(catalog.byTags([]), []);

  const smeltCards = catalog.query({ skills: ["smelt_batch"], limit: 10 });
  assert.ok(smeltCards.some((card) => card.id === "smelting-and-fuel"));
  assert.ok(smeltCards.some((card) => card.id === "safe-mining"));
  assert.ok(smeltCards.some((card) => card.id === "resource-progression"));
  const mined = catalog.query({ tags: ["mining"], text: "pickaxe", limit: 3 });
  assert.equal(mined[0]?.id, "safe-mining");
  assert.deepEqual(catalog.query({ tags: ["mining", "food"], tagMatch: "all" }), []);

  const full = catalog.renderCard("safe-mining");
  assert.ok(full.length <= DEFAULT_CARD_RENDER_MAX_CHARS);
  assert.match(full, /^# Safe Mining/);
  assert.match(full, /Capabilities: .*dig/);
  assert.match(full, /pickaxe/i);
  const short = catalog.renderCard("safe-mining", { maxChars: 80 });
  assert.ok(short.length <= 80);
  assert.ok(short.endsWith("..."));
  assert.equal(catalog.renderCard("safe-mining", { maxChars: 0 }), "");
  assert.ok(
    catalog.renderCard("safe-mining", { maxChars: 7 }).length <= 7,
  );
});

test("knowledge cards remain plain data and reject code-bearing metadata", () => {
  const raw = cardText("plain-data", {
    body: "# Plain Data\n\nText such as eval('x') and shell commands is inert documentation.",
  });
  const card: KnowledgeCard = parseKnowledgeCard(raw, "plain-data.md");
  assert.ok(card.body.includes("eval('x')"));

  expectKnowledgeError(
    () =>
      parseKnowledgeCard(
        cardText("script-meta", { extra: "script: process.exit(1)" }),
      ),
    "invalid_card",
  );
  expectKnowledgeError(
    () =>
      parseKnowledgeCard(
        cardText("command-meta", { extra: "command: rm -rf /" }),
      ),
    "invalid_card",
  );
});
