# Multi-bot team architecture

CraftMind's earlier `src/village.ts`, `src/village-worker.ts` and
`src/village-cli.ts` were an experimental starting point: a single JSON blob
held static citizens and one kind of order, with only a partial lease/stock
model and no separate identities, authorization policy, shared knowledge,
transfers, or multi-party chat arbitration. This document describes the
reusable multi-bot core that replaces those assumptions:

- `src/team.ts` — configuration validation, `TeamBoard`: durable member
  lifecycle, coordinator election, controls, shared plans/tasks, stock/chest
  reservations, transactional transfers and offers/loans/exchanges.
- `src/team-knowledge.ts` — `KnowledgeStore`: shared facts with provenance,
  scopes, permissions, freshness, receiver validation and conflict resolution.
- `src/team-chat.ts` — `TeamChatArbiter`: multi-party attention, persisted
  conversation ownership, rate/loop suppression and a bounded bot-to-bot
  protocol (`formatBotMessage` / `parseBotMessage`).

All three modules are deterministic, accept an injectable clock, take file
paths from the caller, and have no mineflayer/network dependency. They can be
tested with our local suites and wired into independent runner processes.

## State layout and storage

Each database path is owned by the caller (for example under a private,
`0700` state directory). Nothing in the core chooses a path or stores
credentials, AI provider configuration, profile keys, or private per-bot
memory.

| File (caller chosen) | Tables | Contents |
| --- | --- | --- |
| `team.db` | `team_state`, `team_events` | Canonical normalized team config, control flags, shared stock ledger, member records, coordinator lease, plans, tasks, reservations, transfers, offers, loans, deterministic counters; append-only event log retained to 5,000 rows with bounded fields |
| `knowledge.db` | `knowledge_state`, `knowledge_events` | Explicitly published shared facts, validation provenance, validation expiry and supersede links; append-only event log retained to 5,000 rows with bounded fields |
| `chat.db` | `chat_state` | Presence snapshots, bounded recent conversation context, conversation ownership/epoch/token/expiry, bounded recent message metadata for dedupe/replies, reply and bot-protocol rate windows |

Every operation runs in a short `BEGIN IMMEDIATE` SQLite transaction with
`PRAGMA busy_timeout=5000` and WAL journaling. Multiple processes/connections
can share the same files safely; no transaction is held open during a game
action. JSON bodies are compared before writing so read-only/status calls do
not rewrite state unless expiry/normalization changed something. Events are
inserted in the same transaction as the state change and roll back with it.

`TeamBoard.status()`, `KnowledgeStore.getKnowledgeForMember()` and
`TeamChatArbiter.status()` return whitelisted views. Lease/reply tokens,
`privateStateKey`, observer/validator profile identifiers, and raw internal
records are not exposed in status snapshots. Tokens are monotonic fencing
identifiers (`task-*`, `transfer-*`, `chat-*`, `coord-*`), not authentication
secrets: local filesystem permissions and process identity are the trust
boundary.

## Team configuration and authorization

`validateTeamConfig(raw)` accepts a strict, bounded shape and returns a
normalized copy with defaults applied. Unknown fields anywhere are rejected
(this also rejects accidental `password`, `token`, `apiKey`, `chatHistory`
style fields).

A `TeamConfig` has:

- `version: 1`, `teamId`, `world`.
- `members[]`: unique Minecraft-safe `name` (3–16 letters/digits/underscore,
  case-insensitive uniqueness), unique `profileId`, unique `privateStateKey`,
  `role`, supported `skills[]`, authorized `areas: Box[]`, optional `home`
  inside an authorized area, `dimension` (default `overworld`),
  `minHealth`, `minFood`, `night` work policy, and optional bounded chat
  presentation fields (`persona`, `language`, `radius`, `enabled`).
  Role is one of `owner`, `builder`, `gatherer`, `crafter`, `scout`,
  `coordinator`, or a custom role declared in `roles` with allowed skills.
  A custom role constrains its members' skill lists.
- `access`: required nonempty `owners`, optional `authorized` external
  players, unique and disjoint from team member names; `allowGuestChat`
  defaults false.
- `shared`: `editAreas` (team shared edit zones), `protectedAreas` (must not
  overlap any shared edit zone, including partially), registered `chests`
  (unique id/position/dimension, position inside an edit area, not
  protected), and `overlapGap` (0–16, default 2) for area lock conflict
  checks.
- `policy`: explicit capability switches, all **default deny**:
  `allowSharedEdits`, `allowTransfers`, `allowLoans`, `allowExchange`. It
  also carries bounded limits (`maxTransferQuantity`, `maxOfferQuantity`,
  `maxLoanQuantity`, task/member/transfer/reservation/offer TTLs, task pool
  and record capacities).
- `coordinator`: eligible roles (default `coordinator`, `owner`), optional
  preferred member order, lease duration. At least one member must have an
  eligible role.
- `chat.rolePriority`: optional responder role order (defaults to owner,
  coordinator, builder, gatherer, crafter, scout, then custom roles).

Authorization is always the intersection of:

1. Team policy (`allowSharedEdits` for plans/tasks, `allowTransfers` for
   transfers and give/take offers, `allowLoans`, `allowExchange`).
2. Shared team bounds (`shared.editAreas`, registered chest coordinates,
   non-protected positions).
3. The acting member's configured authorized areas and dimension.
4. Task/skill/role eligibility and any explicit assignment.
5. Identity: supplied `MemberIdentity { name, profileId }` must match the
   configured member and its private state binding.

The team config never embeds profiles' private state. A runner passes
`privateStateKey` only at registration; the board verifies it against the
configured binding and rejects attempts to bind another member's profile or
state. Registration is idempotent; leaving and registering again makes a
left member registered without erasing another profile's state. Heartbeats
must carry the same profile identity; `boundsRevision` must not decrease.
Positions and dimensions are bounded/validated. Shared edit zones can contain
multiple members' authorized areas; a task area must be fully contained in a
shared edit zone and the claimant's own area.

## Members, coordinator and failover

`TeamBoard` operations:

- `init(config, initialStock?)`, `getConfig()`, `close()`.
- `registerMember({ name, profileId, privateStateKey })`,
  `heartbeat(identity + health/food/night/position/dimension/busy/status/
  boundsRevision)`, `leaveMember(identity, reason?)`,
  `offlineMember(identity, reason?)`, `member(name)`, `members()` /
  `listMembers()`, `status()`, `history(limit?)`.
- Coordinator: `electCoordinator(ttlMs?)`, `renewCoordinator({ member,
  token }, ttlMs?)`, `resignCoordinator({ member, token })`,
  `coordinatorView()`.
- Controls: `pauseTeam(paused, opts)`, `haltTeam(opts)`,
  `resumeTeam(opts)`, `setMemberPaused(name, paused, opts)`,
  `expireLeases()`.

Heartbeat statuses are derived from config/identities plus observed vitals.
`health <= 0` transitions a member to `incapacitated`; an explicit
`offline` heartbeat or heartbeat timeout (`memberTimeoutMs`) transitions to
`offline`; `leaveMember` transitions to `left`. Any transition away from
`online` (timeout, offline, incapacitated, leave, local pause) immediately:

- releases the coordinator lease if that member held it,
- quarantines that member's running tasks into `review` with no active token
  while retaining their reservations/locks,
- quarantines that member's open transfers into `review` while retaining
  holds/locks (the physical world may already have changed),
- releases that member's standalone stock/chest reservations (those are
  planning holds, not a license for unaccounted physical movement).

Coordinator election is deterministic: eligible online, non-paused,
healthy/fed members with roles in `coordinator.eligibleRoles` are ranked by
`coordinator.preferred` order, then config member order, then name. The
elected lease has a monotonic epoch/token and expires at `now + leaseMs`.
A healthy heartbeat from the current coordinator renews its lease while it
remains eligible; an unhealthy/low-vital transition releases it
immediately. Any connection can call `electCoordinator()`; if an unexpired
lease exists it is returned unchanged, otherwise the same deterministic
winner is chosen (or `undefined` if nobody is eligible). A restarted
connection observes the persisted lease; after lease expiry or failure any
surviving member's board can elect the next coordinator without depending on
a particular bot process. `resumeTeam`/`resume` reopens claims/plans; halted
or paused running work is always quarantined for reconciliation rather than
silently resumed.

## Shared plans, task leases and reservations

`addPlan({ id, title?, priority?, createdBy?, tasks: TaskInput[] })` validates
the whole plan before writing. A task has:

- `id`, `kind` (one of the supported skills), `phase?`, `priority?`,
  `skills?` (defaults to `[kind]`, must contain `kind`), `area: Box`,
  `target?` inside the area, `product?`, `quantity?`, `expected?`,
  `project?` + `section?` (adding a cell lock `cell:<project>/<section>`),
  `dimension?`, optional fixed `worker`, `after?` dependencies in the same
  plan, and `reservations?: { stock?, chests?, cells?, areas? }`.

Validation rejects duplicate plan/task ids, missing/cyclic dependencies,
unsupported kinds/skills, invalid or protected/outside-shared areas,
reservation areas outside shared edit zones, unknown chest reservations,
invalid stock counts, task areas covering a registered chest except
delivery/retrieval tasks, and any task with no eligible configured member.
Delivery/retrieval tasks require a chest at `target`, a matching chest lock,
`product` and `quantity`; delivery may not reserve consuming stock, while
retrieval must reserve exactly `{ product: quantity }`. `project`/`section`
must be paired and automatically add a cell lock. Total tasks/plans are
bounded by policy.

Task lifecycle:

`pending -> running` via `claimTask(identity, { ttlMs?, taskId? })`.
Claims run in a SQLite transaction and require team not paused/halted, member
online/not paused/not externally busy, vitals above the member thresholds,
night policy satisfied, no other running/review task owned by that member,
required skills and authorized areas (for the task area and all reservation
areas), dependencies `done`, no conflicting active task area/extra area
overlap using `shared.overlapGap`, no overlapping chest/cell locks, and
available free stock covering every reserved item. Eligible tasks are ordered
by plan priority, task priority, attempts ascending, creation sequence, id.
Claiming increments the task epoch, issues a fencing token and expiry
(`taskLeaseMs`), and returns a `TaskTicket` containing the token and task.
Only one of several racing connections/processes can win a claim.

While running, `pulseTask(ticket, progress?, ttlMs?)` renews the lease only
with the exact token/epoch, online healthy member, and no team pause/halt.
`completeTask(ticket, evidence)` requires a non-empty bounded evidence string,
the current token/epoch, running status and an unpaused team. It atomically:
consumes the task's reserved stock, credits `product * quantity` for
`deliver` tasks, marks `done`, clears token/lease and releases all locks/holds.
`blockTask(ticket, detail)` moves the task to `review`, invalidates the token
and keeps reservations/locks quarantined.

Expiry (`leaseUntil <= now`), member timeout/offline/incapacitation/pause,
team pause/halt, or an explicit coordinator quarantine moves running tasks to
`review` with a new epoch and no token. Review holds keep stock, chests,
cells and areas quarantined so another worker cannot claim overlapping work
or spend the same reserved stock while the physical outcome is unknown.
`reconcileTask(taskId, "pending" | "done" | "cancelled", evidence)`:

- is allowed only from `review` and requires non-empty evidence;
- `done` checks stock affordability, consumes reservations, credits delivery
  output, and marks done exactly once;
- `pending`/`cancelled` release holds/locks; `pending` clears worker and
  assignment so any eligible member may claim;
- does not allow double reconciliation or negative stock.

`reassignTask(taskId, { to?, evidence })` moves a review task to `pending`,
optionally fixing it to an eligible member and clearing the old worker.
Recovery after a builder dies/disconnects is therefore: timeout or explicit
offline -> task enters review with quarantined holds -> inspect physical
state -> reconcile to pending/cancelled, or reassign to another member and
claim with a fresh token. Stale/forged/duplicate tickets never complete,
pulse, block or reconcile a second time.

Stock holds are derived from all active tasks (`running` or `review`),
active standalone reservations, and open/review transfers whose source is
the shared ledger. `status()` reports `stock`, `holds`, and `free = stock -
holds`; all completion/reconciliation paths verify the invariant that stock
never goes below holds and never goes negative.

### Recovering a chest task

A live `deliver` or `retrieve` task records its direction, registered chest,
worker, exact stack identity, target quantity and the opening chest and
carried counts before moving items. One window lease covers observation,
moves and close. Carried counts come from the player slots in the open window.

After an interrupted move, the task enters `review` with its original holds.
The original eligible worker can claim a fresh token with `resumeChestTask`.
The worker checks both counts in the registered chest session. Delivery
requires the chest increase to equal the decrease in carried items. Retrieval
requires the inverse. Matching deltas within the target authorize only the
remaining movement. A fully moved quantity can complete without another
transfer. Verified completion posts the stock ledger once and releases holds.

A mismatch or regressed movement count sets `checkpointBlocked`, keeps the
holds and stops automatic resume. Inspect the task status and its checkpoint
to diagnose the discrepancy. Generic reassign
and reconcile operations reject tasks with chest checkpoints. Older tasks
without checkpoints follow the legacy review path and need their own
physical evidence.

## Standalone reservations and transactional transfers

`reserveStock(identity, items, { ttlMs?, reason? })` atomically holds a
bounded item basket from free stock and returns a fencing ticket;
`reserveChest(identity, chestId, ...)` locks an authorized registered chest
until expired/released/offline. `releaseReservation(ticket)` requires the
exact member/token and releases only an active reservation. Expiry releases
standalone holds automatically. `restock(stock, evidence)` sets the ledger
only if every active hold remains covered.

Transfers move physical items under a durable intent:

- `planTransfer({ id?, provider, receiver?, item, count, source,
  destination, preconditions?, ttlMs? })` returns `{ transfer, token }` or
  `undefined` when stock/locks are contended. Policy and authorization checks
  are hard errors. Endpoints are `{ kind: "stock" }`, `{ kind: "chest",
  chestId }`, `{ kind: "member", member }` or `{ kind: "drop", position,
  dimension? }`. Chest/drop endpoints must be inside shared edit zones, not
  protected, in the provider's dimension, and inside the provider's
  authorized areas. Member endpoints must be configured members; source
  member must be the provider; a member destination requires a matching
  `receiver` identity; same/source=destination/self transfers are rejected.
  Source-stock transfers reserve stock; chest endpoints acquire chest locks
  (using the same lock set as tasks/manual reservations). Preconditions are
  bounded `sourceAtLeast` and `destinationCapacity` values.
- `confirmTransfer({ transferId, token, provider, receiver?, receipt })`
  validates: open status, token fencing, provider identity and registration,
  receiver identity when the destination is a member, exact item/count and
  receipt deltas (`sourceBefore - sourceAfter === count` and
  `destinationAfter - destinationBefore === count`), observedAt not before
  the intent or in the future, non-empty receipt evidence, and preconditions.
  On success it posts the shared stock ledger exactly once (debit for
  source `stock`, credit for destination `stock`), marks `confirmed`, and
  releases holds/locks. Repeating confirmation is rejected and cannot double
  post.
- `failTransfer({ transferId, token, provider, receiver?, reason,
  retryable?, receipt? })` requires the open intent/token/identity. A
  retryable failure (for example a full destination inventory) may include a
  zero-movement receipt, keeps the intent open and its hold/lock reserved, and
  extends expiry so the caller can retry the same intent later. A
  non-retryable failure marks `failed` and releases holds/locks without
  changing the ledger. A receipt showing movement is rejected here and must
  go through reconciliation.
- Expiry moves open intents to `review` without releasing stock/chest holds
  or locks, because physical movement may have happened before a crash.
  `reconcileTransfer({ transferId, provider, receiver?, outcome, movedCount?,
  token?, receipt?, evidence })` handles interruption/restart:
  - `not-moved`: releases holds/locks, no ledger change, marks `failed`;
  - `moved`: requires an exact full receipt and posts the ledger once, marks
    `confirmed`;
  - `partial`: `movedCount` is between 1 and count-1, requires an exact
    receipt for that partial amount, posts only `movedCount`, releases the
    remaining reservation, and marks terminal `partial`.
  Reconciliation from `review` is authorized by provider (and receiver)
  identity and evidence; an open intent still requires its token. Terminal
  transfers reject further reconciliation.

Stock conservation in all paths: stock is debited/credited only in the single
transaction that commits the confirmed/partial state; holds cover pending
stock debits; failed/not-moved returns the reservation; partial releases the
unmoved remainder while accounting the moved amount once.

`createOffer({ id?, kind, from, to?, items, want?, note?, ttlMs?, dueAt? })`
supports `give`, `take` (a request to take `items` from an acceptor),
`loan` and `exchange` (`exchange` requires `want`; `loan` defaults repayment
to `items` with a policy quantity cap). Policy must allow the relevant
capability. `acceptOffer(offerId, memberIdentity)` atomically chooses exactly
one acceptor for an open, unexpired, correctly targeted offer (not the
sender), records ownership (`acceptedBy`, `acceptedAt`) and creates a durable
loan obligation for accepted loans. `declineOffer` and `cancelOffer` record
bounded terminal ownership changes. Offers are agreements/ownership state,
not proof of physical movement and never mutate the stock ledger themselves:
physical delivery/exchange must use `planTransfer`/`confirmTransfer` receipts.
Expired/terminal offers cannot be accepted or changed.

The isolated `--team-exchange` lab (`test/team-exchange-lab.ts`, run through `lab/workshop-check`) exercises an accepted exchange between two real Minecraft clients. A competing member cannot take the accepted offer. The destination starts with a full inventory and a retryable zero-movement failure keeps the same transfer intent open while its capacity precondition is unmet. Both members then physically toss and pick up their legs; the provider disconnects before settlement, the team is halted to quarantine both transfer intents, and a restarted connection reconciles the exact before/after inventory receipts. Mismatched receipt deltas are rejected before settlement. Member-to-member transfers conserve the shared stock ledger because neither endpoint is shared stock.

## Shared knowledge semantics and freshness

Private per-bot observations stay in each bot's profile state. Publishing to
`KnowledgeStore` is an explicit act with fields:

`id?`, `kind` (`tree`, `ore`, `cave`, `water`, `animal`, `station`,
`container`, `route`, `hazard`, `denied`, `claim`), `value` (bounded string,
finite number or boolean), optional `payload` (plain nested JSON up to depth
3, 16 fields/32 array items, 120-char strings, ~1 KiB total, no sensitive
keys such as password/token/secret/credential/api key/private key/authorization
/cookie/session/chatlog/messages/history/profile/private state), optional
`count` (integer 0..1,000,000), `scope: Box`, `dimension?`, optional
`permissions: { members?: string[] }` (restricted visibility; empty/unknown
members rejected), `observer: MemberIdentity`, `source` (`observed`,
`reported`, `inferred`, `stale`), `observedAt?`, `expiresAt?` or `ttlMs?`,
`confidence` 0..1.

The scope must be fully inside the observer's authorized areas and its
dimension must match the observer's configured dimension. Invalid,
future-dated, over-long or already malformed facts are rejected. `source:
"stale"` or already-expired publication is stored as `stale`. The fact view
contains only whitelisted provenance fields (observer name, source,
timestamps, confidence, status, validation records by member name) — never
private state keys, credentials, raw profile identifiers or chat.

Queries (`getKnowledgeForMember(identity, { kinds?, area?,
includeInactive? })`, `getKnowledge(id, identity)`) always filter by:

1. fact dimension equals the querying member's configured dimension,
2. fact permission list includes that member (or is team-visible),
3. fact scope is fully contained in one of the member's authorized areas,
4. default queries return only actionable facts (status `fresh` or
   `confirmed` and unexpired); `includeInactive` exposes stale/depleted/
   obstructed/forbidden/invalidated/superseded facts for audit,
5. optional query kinds/area filters; a query area must itself be inside the
   member's bounds.

Facts expire automatically in transactions: expired `fresh`/`confirmed`
facts become `stale` (`statusDetail: "expired"`) and disappear from default
actionable queries. Every returned view carries `status`, `actionable`,
`validated`, `validationRequired: true`, and validation history. Shared facts
never directly authorize an action: the receiving runner must validate them
against current world/inventory state.

`validateKnowledge(id, validatorIdentity, evidence)` requires the validator
to be configured with matching profile identity and able to see the fact
(permissions + bounds + dimension). Evidence requires a bounded `detail` and
`status` in `fresh | confirmed | depleted | obstructed | stale | forbidden |
invalidated`, optional observedAt (not before the fact observation, not in
the future), source, confidence, value/count/payload updates, and
expiresAt/ttlMs for fresh/confirmed. It appends a bounded validation record
with provenance, updates `lastValidatedAt`/`lastValidatedBy`/`lastEvidenceAt`
and status, and refreshes expiry for fresh/confirmed evidence.

Conflict resolution is deliberately **not majority voting**. Two actionable
facts conflict when they have the same kind and dimension, overlapping
scope, and a different `{value, count, payload}` signature. When a fact is
validated to `fresh` or `confirmed`:

- if an existing conflicting validated fact has a newer-or-equal
  `lastEvidenceAt` than the new observation, the new fact is marked
  `superseded` by that fact (deterministic tie-break: existing validated
  evidence wins);
- otherwise the newly validated fact wins and every other actionable
  conflicting report — validated older or unvalidated, regardless of how many
  reported the other value — is marked `superseded` with `supersededBy` and
  `statusDetail`.

Two identical reports do not conflict. Re-validating a superseded fact with
newer current evidence can restore it and supersede the previous winner.
Non-positive validation statuses (`depleted`, `obstructed`, `forbidden`,
`stale`, `invalidated`) update only the target fact and remove it from
actionable results; the runner should re-survey before planning.

## Multi-party chat arbitration and bot protocol

`TeamChatArbiter` stores only bounded routing/context state (presence,
conversation ownership, up to 20 recent context entries per conversation,
bounded recent metadata/messages for dedupe/reply lookup, rate windows). It
does not store credentials, profiles or private chat. Inputs are strict and
bounded; unknown fields are rejected. All chat text is untrusted data.

`decideChatResponse(memberIdentity, message)` validates and records the
message (deduping per receiver by message id; same id with conflicting
content is suppressed as `duplicate-id-conflict`). Message fields: `id?`,
`speaker`, optional display `name`, claimed `role?`, bounded `text`,
`mentions?`, `replyTo?`, `conversationKey?`, optional `position`/
`dimension`, `timestamp?`, optional `presence` snapshot, `fragment?`.

Roles are derived from configuration, not trusted claims: configured team
members resolve to `team`, configured owners to `owner`, configured
authorized players to `authorized`; `server`/`system` sentinels are accepted
only when the adapter supplies the matching sentinel role/speaker; everyone
else is `guest`. A player claiming a higher role is downgraded to the derived
role. Guest chatter is ignored unless `access.allowGuestChat` is true.
Server/system notices never trigger replies. Messages mentioning another
external player (or replying to another external player) are treated as
directed elsewhere and ignored.

Conversation keys are derived deterministically: explicit `conversationKey`,
else parent key for `replyTo`, else a direct key for one team mention, a
bounded hashed group key for multiple mentions, else the speaker's most recent
live chat conversation (for follow-ups) or a per-speaker group key. Broadcast
keywords (`team`, `everyone`, `bots`) start a per-speaker group conversation.
Protocol messages always use `bot:<taskId>:<nonce>`.

Presence (`updateChatPresence(identity, { online, busy, incapacitated,
paused, health, food, position, dimension })` or message snapshots) is
required for availability and expires after `presenceTimeoutMs`. A member is
eligible to answer only if its presence is fresh, online, not busy/
incapacitated/paused, vitals meet its thresholds, its chat is enabled, the
dimension matches, it is within the directed/broadcast radius rule where
positions are known, and it does not already own another active conversation.

Election order for player conversations:

1. Explicit team addressee(s) from mentions/text (case-insensitive whole-name
   mention or `@Name`), or reply-owner continuity if multiple mentioned.
2. Active unexpired conversation owner for the same conversation key.
3. Reply-preferred member (the bot responder of the replied-to outbound
   message, or a team member who sent the parent message) if no active owner.
4. Broadcast ranking: configured `chat.rolePriority`, then squared distance
   to the message position (closer wins when both positions/dimensions are
   known), then config member order, then name. Broadcast candidates outside
   their chat radius are skipped when positions are known.

If the chosen member is unavailable, the same chain hands off to the next
eligible member (reason includes `handoff-busy`, `handoff-incapacitated`,
`handoff-offline`, `handoff-paused`, `handoff-in-other-conversation`,
`handoff-outside-radius`, etc.), skipping members busy in another active
conversation. Explicit-addressee changes in the same conversation supersede
ownership immediately and advance the epoch/token.

`decideChatResponse` returns:

```ts
{
  shouldReply: boolean;
  member: string | null;             // elected responder, if any
  reason: string;                    // explicit-addressee, conversation-owner,
                                     // handoff-busy, broadcast-election, ...
  conversationKey: string;
  conversationOwner: string | null;  // persisted owner (may be another bot)
  expiresAt: number | null;
  token?: string;                    // only for the elected receiver
  mergedText?: string;               // bounded merged fragment context
  messageIds?: string[];
  protocol?: BotEnvelope;            // parsed team protocol message, if any
  responderProfile?: { persona?: string; language?: string; radius: number };
  suppressed: {
    duplicates: boolean;
    rateLimit: boolean;
    loop: boolean;
    unaddressed: boolean;
  };
}
```

Calling convention: each bot process calls `decideChatResponse` with its own
identity for its locally received message; a central router may instead call
the elected member directly. The first call commits the deterministic base
decision for that message id; other receivers get `not-elected` with
`suppressed.unaddressed` (the sender/elected member gets the token), so
exactly one bot answers regardless of call order. Duplicate delivery to the
same receiver returns `duplicates`. Conversation ownership is persisted with
an expiry (`conversationTtlMs`); if the owner crashes or goes unavailable,
expiry or handoff elects the next available member and advances the token, so
a crashed bot cannot silence the team.

Fragments: messages with `fragment: true` are merged into the bounded context
without electing a responder (`reason: "fragment-merged"`); the next normal
message receives `mergedText` merging consecutive same-speaker fragments
within `fragmentWindowMs`, capped to 8 entries and 500 characters, and context
entries are capped at 20.

`recordChatReply(memberIdentity, { token, text, conversationKey?, messageId? })`
commits a reply only if the conversation is unexpired, owner matches, token
matches, and the member is currently available. It checks the reply rate
limit, rotates the single-use token (so replaying the same token cannot send
two replies), resets ownership expiry (`now + conversationTtlMs`), records
the outbound message id for future `replyTo` chains and bounded context, and
returns `{ ok, reason?, conversationKey, conversationOwner, expiresAt, epoch,
outboundMessageId }`. Stale tokens after ownership change/expiry/reply are
rejected (`stale-token`, `expired`, `not-owner`, `member-unavailable`,
`rate-limit`). Per-member reply rate windows bound chat floods.

### Bot-to-bot protocol

Wire format: `[cm-bot]` followed by compact JSON (total <= 256 characters)
with fields:

- `nonce` (1–32 `[A-Za-z0-9_-]`), `taskId` (bounded id), `round` (0..maxRounds),
- `from` (must be a configured member), `type` (`request`, `offer`, `ack`,
  `handoff`, `status`, `done`), optional `to` (configured member, not self),
  optional bounded one-line `text` (<=80 chars).

`formatBotMessage(input, config, maxRounds=4)` validates and formats (throwing
on invalid/long input); `parseBotMessage(text, config, senderName?, maxRounds=4)`
returns `undefined` on any invalid shape, unknown sender/recipient, wrong
claimed sender, invalid type/round or oversized wire. When a game chat
message comes from resolved role `team`, the arbiter parses
`text` using the resolved canonical member name as `senderName`; spoofed
`from` fields, malformed prefixed messages, plain bot chatter and bot messages
claiming owner authority are ignored (`invalid-bot-protocol` /
`bot-chatter-ignored`, with `suppressed.loop` and `suppressed.unaddressed`).
Bot messages never become owner instructions or actions on the board.

Threads are keyed by `bot:<taskId>:<nonce>`. Incoming actionable types
(`request`, `offer`, `status`, `handoff`) elect one responder using explicit
`to` (or thread responder continuity, else broadcast ranking excluding the
sender), with handoff if the target is unavailable/busy/in another
conversation. `ack` and `done` are terminal: they clear ownership and mark the
thread terminal; any later message on that thread is suppressed (`loop`) and
never answered. Message id and wire-content duplicates per thread are
suppressed (`duplicates`). Per-sender bot message rate limits
(`maxBotMessagesPerMinute`) and per-member reply limits bound floods, while
max rounds and required increasing reply rounds bound conversations. Replies
in bot conversations must themselves parse as protocol messages matching the
thread/task/nonce with a round greater than the last seen round; invalid/too
old replies are rejected (`invalid-protocol-reply`, `stale-protocol-round`)
and terminal replies end the thread. This gives bounded turn-taking with no
automatic loop.

## Implemented runtime integration

The durable core is wired to real clients through two new modules that leave
the existing solo profile/runner path unchanged:

- `src/team-runtime.ts` — per-bot `TeamBotRuntime` adapter. It opens the
  shared stores supplied by the caller, registers/heartbeats its own profile
  identity, syncs chat presence, calls `expireLeases()`/`electCoordinator()`
  every heartbeat, and performs coordinator recovery for quarantined
  idempotent build/repair tasks whose worker is offline. It claims tasks with
  `TeamBoard.claimTask`, creates a task-scoped `Skills` executor on its own
  `ControlSupervisor`, verifies world/inventory/container evidence, and calls
  `completeTask` or `blockTask`. Supported live task kinds are
  `gather`, `deliver`, `retrieve`, `build` (blueprint sections with strict
  per-cell block + inventory deltas and idempotent resume), `inspect`,
  `repair`, `farm`, `craft`, `scout` (publishes a provenance fact) and
  `coordinate`. Helpers publish/query/validate block knowledge against live
  world evidence and route chat events through `TeamChatArbiter`; only the
  elected responder sends and commits a reply. Task completion emits one
  bounded `[cm-bot]` `done` protocol message.
- `src/team-agent.ts` — independent process entry point:

  ```sh
  node src/team-agent.ts --config team.json --runtime runtime.json --member LabMiner
  ```

  `team.json` is the validated `TeamConfig`; `runtime.json` holds the private
  server connection settings, shared state directory, optional blueprint,
  heartbeat/task lease timings, chat timings and deterministic reply text.
  Credentials/provider configuration stay outside team files. The process
  owns its own Mineflayer connection, pathfinder, `ControlSupervisor`, SQLite
  store connections and heartbeat timer; killing it cannot stop another
  member's loop. SIGTERM/SIGINT closes its heartbeat as offline and releases
  local stores.
- `src/team-cli.ts` — host-local operator controls on a team state directory:
  `init <team.json> [stock.json]`, `plan <plan.json>`, `status`, `members`,
  `pause [reason]`, `resume [reason]`, `halt [reason]`, `events [limit]`,
  `expire`, `reconcile-task ...`, `reassign-task ...`. Chat/game text cannot
  invoke these controls; only filesystem-authorized operator commands do.

### Live multi-client verification

Reproduce with `bash lab/multi-bot-check` (isolated flat Minecraft Java 26.1
world, seed 1567, port `127.0.0.1:25684`, disposable `/tmp/multibot-lab.*`
state). `test/multi-bot-lab.ts` launches three real `team-agent.ts`
processes (`LabMiner`, `LabBuilder`, `LabHelper`) plus an external owner
client (`LabOwner`). It uses deterministic reply text rather than a live model
provider.

Observed in the recorded Java 26.1 run and summarized in the [verification report](development/result.md#independent-reliability-review--2026-12-28).

- **Shared plan and construction:** one plan with 10 original waystation tasks
  plus the scout task; 11/11 tasks completed. 92/92 permanent blueprint cells
  matched strictly (`mismatches=0`), no foreign blocks inside the house
  volume, no leftover temporary scaffolds. Sections and permanent access steps
  are cell-locked; completion evidence records exact placed vs already-present
  cell counts.
- **Supply chain and accounting.** Gather three dirt, deliver to the
  registered depot and retrieve by the builder. Both delivery and retrieval
  killed the worker after one unit moved. Each original worker restarted and
  moved the remaining two units. The ledger, holds and physical chest ended
  empty, with three dirt verified in the recipient's inventory.
- **Worker kill, coordinator failover and resume:** the lab failpoint kills
  `LabHelper` (the preferred coordinator) after the first verified placement
  of `build-floor`. Heartbeat timeout quarantines the running task; the
  surviving builder elects coordinator, reassigns the review task and resumes
  it idempotently: `placed 24, already verified 1, total 25`. `build-floor`
  attempts=2, one reassignment, duplicate placements=0.
- **Shared knowledge:** the miner's `scout` task publishes `oak_log` fact
  `k-1` with observer/source/scope/expiry; builder receives it, re-reads the
  live block and validates `confirmed`; after `setblock ... air`, builder
  validates `depleted`; the fact disappears from actionable queries and was
  never visible to the helper whose authorized area excluded it.
- **Multi-party chat:** while paused/idle, direct messages to `LabMiner` and
  `LabBuilder` plus a `team` broadcast produced exactly one reply each from
  the intended/role-prioritized member (`LabHelper` for the group message),
  with zero cross-answers or duplicate replies. After helper death, a group
  broadcast handed off to `LabBuilder` exactly once. Team bots emitted 11
  bounded `[cm-bot]` terminal messages (one per completed task including
  reassignment) and then no further traffic during the quiet loop window.
- **Concurrent startup:** three agent processes opening cold SQLite team,
  knowledge and chat files initially exposed a WAL startup lock race;
  `openTeamDatabase()` now retries transient `SQLITE_BUSY`/locked opens
  within a bounded wall-clock budget and has a multi-process regression test
  in `test/team.test.ts`.

Run `node --test --test-isolation=none test/team.test.ts test/chest-transfer.test.ts`
for the focused SQLite, checkpoint and transfer regressions. Use
`bash lab/java-labs-ci team` to run the real-client fixture and record its summary.

## Limits and failure modes

- SQLite contention: short `BEGIN IMMEDIATE` transactions with a 5s busy
  timeout serialize writers across connections/processes, and cold opens retry
  transient WAL/lock contention. Long game actions are never inside a
  transaction; exhausted retries remain a caller error and never leave
  partial in-memory state.
- Tokens are fencing identifiers stored in local SQLite, not cryptographic
  authentication. Protect the state directories and profile files with
  filesystem permissions; anyone with write access to the database can
  simulate team members.
- Clocks are injected/shared wall-clock values; receipt/evidence timestamps
  are validated against intent creation and a small future skew tolerance.
  In production use one NTP-synchronized wall clock across member processes;
  deterministic tests inject a shared clock.
- Crash after a physical move but before confirm/expiry: expiry moves the
  transfer to `review` and retains holds and locks. Checkpointed chest tasks
  can resume on the original worker after physical verification. Standalone
  transfers require a reconciled receipt. The coordinator can reassign
  idempotent build and repair tasks.
- Full inventory/destination capacity failures: retryable `failTransfer`
  keeps the intent and its reservation; non-retryable failure releases it.
  A zero-movement receipt is required when reporting a retryable failure with
  a receipt so a real partial/moved transfer cannot be hidden.
- Worker death/disconnect/timeout: running task enters `review` with holds;
  surviving coordinator elects fresh token after lease expiry; reconcile or
  reassign; old tokens always rejected.
- Coordinator death: heartbeat timeout/offline/incapacitation releases the
  lease immediately; lease expiry clears it; any surviving member's board can
  elect the next deterministic eligible member. Persisted controls survive
  restarts and are reconciled explicitly.
- Chat owner crash: ownership persists only until expiry; expiry or
  unavailability hands off to the next eligible member and changes the token;
  stale reply tokens are rejected.
- Bot loop/flood: plain bot chatter is ignored; protocol rounds are bounded,
  replies must advance rounds, ack/done terminate threads, duplicate ids and
  identical content are suppressed, and per-minute sender/reply rate limits
  cap traffic.
- Knowledge staleness/conflict: facts expire to `stale`; only receiver
  validation with current evidence resolves conflicts; newer validated
  evidence wins over majority reports; old conflicting reports are marked
  superseded and excluded from actionable queries.
- Offer races: concurrent accepts serialize in SQLite and only one wins;
  expired/terminal offers reject changes.
- Bounded capacities: max 16 members, 16 areas/member, 32 shared chests,
  max 32 stock keys, max 64 tasks/plan (configurable up to 256) and 512 total
  tasks, max 128 active transfers/offers by default (configurable), 2,000
  knowledge facts default (configurable up to 20,000), 20 context entries per
  conversation, 1,000 recent chat messages default, wire length 256, and
  bounded payload/evidence/text sizes. Capacity errors are explicit and leave
  state unchanged.

### Remaining limits and extensions

- Live chat replies in the lab are deterministic configured texts; a
  model-backed persona/language generator can be injected through the runtime
  `reply` callback, but long generated replies must be bounded to Minecraft
  chat lengths and provider failure must remain silent-safe.
- The live resource-exchange flow uses verified chest `deliver`/`retrieve`
  tasks and the shared stock ledger. Transactional `planTransfer` /
  `confirmTransfer` / `failTransfer` / `reconcileTransfer` are covered by the
  real SQLite core tests and runtime chest counting helpers, but a dedicated
  live member-to-member drop/trade adapter and richer atomic exchange swaps
  remain future work.
- Loan settlement/repayment beyond accepted obligation tracking, full live
  profile/runner (`src/runner.ts`) team-mode integration and migration of
  legacy `village*.ts` state are not implemented; teams run through
  `team-agent.ts` without disturbing solo profiles.
- Mismatched chest checkpoints remain in review with their holds. An operator
  reconciliation workflow for blocked checkpoints and pre-checkpoint state
  migration remain open.
