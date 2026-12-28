# CraftMind development mission

Complete the remaining provider-backed and collaboration scenarios. Completion evidence, the fresh-world restart, the permanent natural-resource house, renewable supplies, onboarding/travel and live member exchange are closed; use the [verification report](result.md#mission-completion-pass--2026-12-28-natural-house-renewable-supplies-team-exchange) for the current baseline, [historical field notes](field-notes.md) for known failure patterns, and the [research references](research.md) for design and mechanics.

## Working defaults

- Use Node.js 26, the locked npm dependencies and Minecraft Java 26.1 with the vanilla adapter. Create new disposable profiles and local worlds. Derive authorized areas from observed spawn and use synthetic owner messages. Run game commands, transfers and failure injection only inside their designated fixtures.
- Use deterministic providers for regressions. Use an already authorized real provider for the model integration checks. Record its model and provider kind, or the specific missing prerequisite.
- Work on a feature branch. Follow [AGENTS.md](../../AGENTS.md) and the [lab instructions](../../lab/README.md). Preserve personal profiles and running bots. When a prerequisite is unavailable, record the failure and continue with independent work.

## 4. Verify broader acquisition and renewable supplies

- Run a real-provider owner order with a multi-stage prerequisite outside the common local orders. Prove station selection, actual fuel and output or net collection, handling of a missing input and a safe resume. Report coverage by recipe type and version, with explicit reasons for unsupported interactions.

## 5. Extend live team verification

Cover atomic exchange or loan repayment if implementing those operations. Verify model-backed replies with concurrent conversations, stale reply expiry and handoff, and verify a recovery case involving a worker death or provider failure. Keep the existing shared build, chest checkpoint and knowledge scenarios as regressions. Address legacy village migration only if there is a supported state format and a concrete migration case.

## Verification and delivery

Run `npm run check`, `npm test` and the relevant isolated labs. Use the short Java lab suite for integration regressions and keep the fresh-hour, restart and team scenarios individually reproducible. Run the manual Java workflow when its provisioned, authorized runner is available and record its actual result. Add commands, revisions, observed outcomes, fixture conditions and unresolved items to [result.md](result.md). Update operator documentation for changed behavior and commit reviewed changes without runtime state, credentials or private logs.
