# KONG CEO software repair bridge

This bridge is separate from the Asistente-only proposal factory. Its allowlist
is company `kong` and repository `robertmanzanillag-jpg/kong-nightlife`. It does
not remove the existing factory's KONG/path denials or admit paid stages.

KONG's deterministic report loop links native Product & Reliability
`manual_followup` backlog priorities to concrete persisted `error_events` report
tasks. It marks each concrete task before network delivery, saves its signed
request in the existing `ceo_handoffs` outbox, and polls the exact BlackOps repair
key. Creative callbacks, source disappearance, admin "done", retention and
ordinary report-task verification cannot close linked software repairs.

The preferred transport is the existing read-only office connection: BlackOps polls
KONG’s SELECT-only operations projection every 15 minutes with its existing
KONG_OFFICE_READ_TOKEN. The local KONG report loop persists source linkage
separately. BlackOps validates exact scope, source freshness, canonical key and
payload digest. Optional signed delivery verifies the canonical HMAC envelope. Its council namespace `kong-software-repairs-v1` stores durable
request/replay claims, handoff state, maker fences and verification receipts.
Identical delivery and fresh signed delivery of the same payload resolve the same
repair. Ambiguous GitHub issue creation remains `dispatch_unknown`; a delivery
retry never creates another issue.

A handoff is a private GitHub issue with an immutable canonical source marker,
SHA-256 digest, exact approved release branch/SHA, original task/error IDs and
occurrence generation. Issue creation is not model execution. The subscription
worker is a separately reviewed local consumer. Its GitHub-only mode uses an
atomic `codex/repair-claim/<digest>` ref at the approved SHA and a trusted parent
publisher; it needs no local HMAC secret. Existing claims and stale approved
bases are held, never replayed or automatically rebased. The signed worker RPC
is optional, separately flagged and fenced; its expired leases become unknown.

Owner status and signed KONG status polls reconcile the actual GitHub claim,
source-bound PR and current head. A source-owner-supplied PR number or SHA alone
cannot close work. Verification requires passing exact-head checks, independent
review and App QA, a merged commit observed on the actual KONG `/api/ready`
deployment, and an attributable production regression receipt. Unsupported
scenarios remain pending App QA; generic readiness does not prove an arbitrary
bug fixed.

The initial production catalog supports only `api_ready_contract`, and KONG may
select it only for a real `/api/ready` source error with HTTP status >=500. Its
standalone workflow/script must already exist in the approved source baseline;
both are compared byte-for-byte with the deployed version, actions are pinned,
and no candidate code is imported by the verifier. The successful artifact name
binds repair digest, deployed SHA and scenario. Other source routes use
`unsupported`; add a reviewed, issue-specific catalog scenario before granting
production closure. The maker may not edit the workflow or verifier script.

KONG independently rechecks GitHub proof, its own deployed SHA and the unchanged
source under database locks, then atomically records the callback replay claim,
source error closure, CEO task completion and handoff artifact. External reads
finish before locks. It requires its existing GitHub read credential for this
independent verification; absence leaves closure unconfirmed, never fabricated.

## Activation and evidence

The GitHub Actions cloud worker reads the BlackOps repository secret
`KONG_FACTORY_GITHUB_TOKEN`. Scope this credential to
`robertmanzanillag-jpg/kong-nightlife` with Contents, Pull requests and Issues
write access (the worker posts receipts on source issues), Checks read access,
and repository metadata read access. Configure `FACTORY_OWNER_ID` with the
real BlackOps owner for release reviews. The existing shared OpenAI credit
ledger and API key remain the source of the repair budget.

Only after PRs, independent review and QA:

- KONG: `KONG_REPAIR_BRIDGE_ENABLED=true` and the existing report-task worker
  running. Its operations GET projects only persisted repair sources. Existing
  GitHub authorization, including the ephemeral Replit connector, independently
  verifies private repository access and closure evidence.
- BlackOps: `KONG_REPAIR_BRIDGE_ENABLED=true`,
  `KONG_REPAIR_HANDOFF_ENABLED=true`, `KONG_REPAIR_PULL_ENABLED=true`, existing
  `KONG_OFFICE_READ_TOKEN` and private KONG GitHub connector access. Both sides
  pin `KONG_REPAIR_CHECKER_ENGINE_COMMIT` to the reviewed maker engine commit.
  Preflight reads happen before reserving an issue write; failures remain
  `blocked_no_github`. An ambiguous actual issue POST remains quarantined.
- Local maker: install/enable the independently reviewed signed-in subscription
  worker after QA. Its real atomic claim, PR and parent checker receipt establish
  pickup and checking. Issue creation alone establishes neither.
- Optional HMAC delivery uses the existing configured signing capability and
  host allowlist; pull-only operation needs no new signing secret. Optional
  signed maker RPC additionally needs `KONG_REPAIR_MAKER_ENABLED=true` and
  explicit `KONG_REPAIR_WORKER_IDS`.

Owner status separates configuration, actual private GitHub preflight, durable
source-read timestamps (fresh within three polling intervals: one lost read is not a lost connection), actual maker
heartbeat (fresh within 30 minutes), checking and deployed verification. A
recent idle poll means an idle connected worker, not missing execution.
Independent checking may use the immutable receipt produced by a separate fresh
checker process outside the maker sandbox, bound to the exact source/head and
reviewed parent engine. It does not require a different GitHub account. App QA
remains a separate requirement.

After verified production evidence, BlackOps publishes a source-bound closure
receipt and closes the private issue, then confirms its actual closed state.
Lost acknowledgment leaves delivery explicitly unknown; reconciliation reads
the existing receipt before an idempotent close and never republishes an
ambiguous comment. The KONG source independently rechecks its own closure.

The actual shared-credit state is reported separately. `blocked_unknown_credit`
continues to block paid provider work; deterministic ingestion, investigation
and authorized subscription handoffs do not consume or release those credits.
The existing uncertain News execution is neither replayed nor cancelled.

Observe original source task/error IDs, repair key, durable queue acceptance,
actual maker claim, PR/head, independent checker, deployed commit and final
callback receipt. Aggregate counts, an avatar, a running process or an issue URL
alone are not this evidence chain. No merge or Replit deployment is performed by
the bridge; each deployment still requires explicit approval.

Rollback: disable bridge/handoff flags, stop the local consumer, then revert the
reviewed source changes. Preserve council/outbox/claim/receipt history; never
clear unknown work to obtain a green status. No new database table is required.
The bounded journal stops at capacity and has no automatic history pruning.

Maker heartbeat evidence has a distinct 45-minute budget for its 30-minute
scheduled worker and bounded auth/GitHub/cache delays. The worker publishes at a
20-minute minimum to avoid skipping the next healthy tick despite bounded scan/auth timing variation. Server and
UI use the same maker expiry and recalculate cached age; CEO source evidence
still expires after 30 minutes. These windows describe dated observed evidence,
not proof that every intervening attempt or model run succeeded.

## Repair lane V2: one published branch

`KONG_REPAIR_LANE_V2=true` replaces the hard-coded base branch with `KONG_RELEASE_BRANCH` in the handoff, both
makers, the release review and the improvement scouts (`server/kong-release-lane.ts`). There is no default: a
missing or invalid branch stops new work. Off = previous behavior.

- Cards handed off on another branch become `superseded_old_branch`. Claims are kept and nothing is replayed.
- A repair waiting only for the owner (release review passed, or merged and not published) no longer holds one of
  the three places. The limit of three handoffs a day is unchanged.
- `no_eligible_work` reports `repairIssues` and `skipped` (fixed reasons and counts; the logs are public).
- Set both values in the repository variables, in the BlackOps web and in KONG, which needs its own matching change.
  The web must also have `KONG_CLOUD_WORKER_ENABLED=true`, or its issues are addressed to the local subscription
  worker and the cloud maker skips them (`NOT_FOR_CLOUD_MAKER`). Re-pin `KONG_REPAIR_CHECKER_ENGINE_COMMIT` on both
  sides to a commit that contains this lane. The BlackOps web, KONG and the GitHub repository variable must hold the same
  commit: an issue handed off with another one is skipped by the cloud maker (`ENGINE_PIN_MISMATCH`).

**Order.** Every reader of the repair journal needs this code BEFORE V2 is enabled anywhere: the BlackOps web
(Replit), `kong-cloud-repairs.yml` (main) and the office worker (`OFFICE_SOURCE_REF`), plus KONG's matching change.
V2 writes a new status and a `baseBranch` field that older code rejects as `REPAIR_JOURNAL_INVALID`.

**Rollback.** Turn `KONG_REPAIR_LANE_V2` off and keep this code. Reverting the code after V2 has written once makes
the journal unreadable to the older version and stops all KONG repairs. Never edit the journal to work around it.

## Places and reading

- Three open repairs at most. A failed draft, a discarded pull request and a fix KONG already runs free their place; the
  claim and the record stay and nothing is replayed. An uncertain attempt keeps its place. Three handoffs a day, as before.
- KONG is read by `script/kong-tech-team.ts` in the cloud office job every 15 minutes, and by the web's timer while it is
  awake. One reader at a time (`["kong-repair-pull-turn-v1", owner]`, five minutes at most).
- That job reads and queues. To hand off from there too it needs `GITHUB_TOKEN`, `KONG_REPAIR_HANDOFF_ENABLED`,
  `KONG_REPAIR_CHECKER_ENGINE_COMMIT` and `KONG_CLOUD_WORKER_ENABLED` in its environment; otherwise the web does it.

## KONG's checks in the cloud (`KONG_API_CHECKS_ENABLED`, off by default)

`script/kong-api-checks.ts` runs KONG's own pull request checks in a Claude Managed Agents sandbox: the published branch's
tip first, then each new pull request head, one at a time, `KONG_API_CHECKS_PER_DAY` (10, at most 40).

- The commands are read from the published branch's workflow files when a run starts; a pull request cannot choose them.
- The sandbox gets the exact commit as one file (`server/kong-check-source.ts`) and no credential: no GitHub token, no API
  key. The code under test can read that commit and the list of commands, nothing else of ours.
- Only pull requests of KONG's own repository are run, never of a fork.
- The model (Haiku) only starts `script/kong-check-runner.py` and waits. The verdict comes from the platform's record of
  that exact command. Every job gets a new user, a new home, a new copy and new processes; nothing passes to the next one.
- Green = every step ended in zero, nothing failed or was skipped, and each job ran at least as many tests as the newest
  measured published version that the pull request contains. Without one it needs updating and is not run.
- Machine, network or time problems are "not run", not "failed": three tries, half an hour apart, then the commit is marked.
- What the documentation does not promise is checked: no root = nothing runs and everything stops (`halted`) until this code
  changes; a process that did not survive between commands = "not run"; each command lasts under two minutes; uploaded files
  are deleted by us and leftovers are swept.
- Money: 30 cents are reserved per run in the office's Claude ledger and the monthly authority; the session stops itself at
  about 20. It is settled at the platform's list cost, never above the reservation and never as "unknown", so one odd run
  cannot stop the other Claude calls of the office.
- The result is a commit status with one fixed context. The nightly report and the release review believe it only when our
  own record says the same and one of `KONG_REPAIR_SOURCE_ACTORS` wrote it. `KONG_FACTORY_GITHUB_TOKEN` needs "Commit
  statuses: write".
- The session of a failed run is kept for its log, three days at most; every other one is deleted when it ends.
- To stop, set the variable to `false` (do not delete it): the next rounds stop the session, settle its cost and delete the
  files and sessions, and start nothing new.

## KONG technical team

`script/kong-tech-team.ts` runs inside `office-worker-cloud.yml`, at most once every 30 minutes, without AI. State:
council namespace `kong-tech-team-v1`. Screen: "Equipo técnico de KONG" in the software factory panel.

- `KONG_TECH_TEAM_ENABLED`: watcher, history, incidents, report. Set it as a repository variable (watcher) and in the
  BlackOps web (panel; without it the panel neither shows nor polls).
- `KONG_TECH_TEAM_REPAIRS_ENABLED`: open incidents enter this repair journal (two a day). The watcher sees KONG from
  outside, so it never knows a file and line; those entries end as `blocked_insufficient_evidence` by design.
- `KONG_TECH_TEAM_MESSAGES_ENABLED`: urgent messages and one daily report through the owner channel of the release review.
  Limits: once per episode, six hours per cause, three urgent a day, then one summary.
  With the second watch on, everything that is not an emergency waits for the nightly report (from 22:00 Miami, every
  night). Its first line says ready, nothing new or not yet and why (`shared/kong-publish-report.ts`): publishing takes the
  whole branch, so it is "ready" only when every pending change has three tests ended in success. A reviewed repair is told
  there too; `kong-repair-release.ts` sends its own message unless a report names it or the next one still can (36 hours).
  Events, venues and promo tables failing together are an emergency; one of them alone waits for the night.
- `KONG_RELEASE_BRANCH`: also needed to list what is merged and not published.
- `KONG_TECH_TEAM_WEB_ENABLED`: the same round inside the published web app. Without it the switches above do nothing in Replit: the web
  only shows the panel. Everything about it, who wakes it and when it refuses: `docs/kong-round-clock.md`.
- An incident follows KONG's own error, and its repair, only when one with a file and line has the same route, the same time and the same
  answer, and there is one place only. Otherwise it says "lo tiene que ver una persona".

Optional root field of KONG's operations snapshot, absent today: `legalChecks` (checkType, passed, ranAt).

### Second watch (`KONG_TECH_WATCH_V2`, off by default, needs `KONG_TECH_TEAM_ENABLED`)

Set it as a repository variable (watcher) and in the BlackOps web (panel). State: namespace `kong-tech-watch-v2`, apart
from the first watch, so turning it off or going back a version leaves the first one readable. Its failure never stops
the first watch. It reads optional root fields of the operations snapshot; absent or malformed = "no medido":

- `techHealth` { generatedAt, status, lastHour { measured, minutesMeasured, requests, errors5xx, errorRatePct, p95Ms },
  topRoutes [{ route, errors5xx, requests, p95Ms }], alerts [{ key, severity, text }], restartsLastHour, dbWaitingMax }.
  The hour is judged only when all of it comes after minute 10 of the start, so from minute 70. Restarts are judged at
  any age. More errors than requests = "no medido". `text` is ignored; keys become fixed words.
- `dailyNumbers`: signUps, activeUsers, eventViews, buyTaps, paidOrders, guestlistEntries, each with yesterday,
  last7Days and previous7Days, plus `day` (the last closed day in Miami). Any other day, or none, is "no medido".
  Zero in 7 days is an alert only after a week of 5 or more. "Medición rota" needs 3 or more over 7 days against zero.
- `release` { sha, startedAt, mergedPullRequests }: used only for the version that is running.

What a publish left out comes from GitHub (`KONG_RELEASE_BRANCH`, `KONG_FACTORY_GITHUB_TOKEN`). A change is called
missing only when the files prove it: none of it is running, a file is still as before, and the branch still carries it.
Reverts, rebased or partial changes, incomplete lists and versions outside the branch are "no lo pude comprobar". "Ya
estaba fusionado" also needs that this watch saw the version change, and a merge at least 15 minutes before the start.

Doors are asked once a day and after a publish, GET and without a session; bodies are never kept. This repository is
public: it only names well-known server files. KONG's private addresses come from the optional secret
`KONG_WATCH_PRIVATE_DOORS`, a JSON list of up to 16 `{ "path": "/…", "label": "words for the owner", "file": true? }`.
Absent or malformed = "no medido", never an error and never printed. At most three immediate messages a day, then one.
 Open = data in sight; closed = KONG itself refuses; challenge pages, other hosts and anything else = "no medida".
A publish or restart is noticed by one light question between rounds (15 min) and checked at once.

Phone screens are read from the row of `script/kong-screens.ts` (`["kong-screens-v1", owner]`). Blank in the two latest
runs that could look = critical. A screen KONG advertises and does not have yet is told in one daily report, once. Older than 7 hours or absent = "no medido".

Critical alerts send a message; the rest go in the panel and the daily report.

### Every city (`KONG_WATCH_AREAS`, off by default, needs `KONG_TECH_WATCH_V2`)

State: namespace `kong-watch-areas-v1`. Public GET requests only, no session and no AI. Each round reads the four public
lists of 4 of the 24 cities and 3 images, one at a time with 1.5 s between them and 75 s at most: about 19 requests, and all
the cities in six rounds (3 hours, half on peak nights). A city with a doubt is read again in the next round.

- Told after two bad readings in a row. A list that is empty counts only where it had 3 or more before,
  and is told one night: after it, empty is normal there. "No medido" when a
  city, or the whole part, was not read. Urgent only for a whole city, places (venues, restaurants) and
  agenda (events, tables) both; everything else waits for the nightly report. Readings under 5 minutes apart are one.
- Content (the first page of events of each city, 40): already over, repeated, without photo, date or place, more than
  150 km from the city, a price of 0 not marked as free or impossible for its currency, no new event in 5 days.
- Images: does not load, over 3 MB, or over 6 s. One that refuses machines (401, 403, 429) is not judged, and
  one whose event is over is forgotten.
- Peak nights (Thursday to Sunday, 20:00 to 4:00 in Miami): a round in every visit of the office (15 minutes) instead of
  every 30, two bad readings at most 45 minutes apart, and a city where nothing answers is asked twice before it counts.
- Urgent messages of the other watches go out first, and the cities stop 150 s after the round began. In the report they
  only take the space the other watches leave.
- With the variable also set in the BlackOps web, the panel stops saying that only Miami is
  measured.

### KONG's own signals (`KONG_WATCH_SIGNALS`, off by default, needs `KONG_TECH_WATCH_V2`)

Set it as a repository variable (watcher) and in the BlackOps web (panel). KONG may send an optional block `signals`, at the
root of the operations snapshot or inside `techHealth`. Every value may be null = "no medido"; so are impossible numbers,
dates in the future, a window other than 24 hours and a block older than 75 minutes (KONG answers with its last measurement). Unknown fields are ignored.
`{ version: 1, generatedAt, readers: { whatsapp: { lastReadAt, state: "ok"|"stale"|"off", lastCheckAt?, downSince? }, cities: [{ market, lastSuccessAt, failing, overdue, jobs? }] },
money: { windowHours: 24, paidWithoutTicket, paidWithoutTicketDays?, refundsWaitingOver24h, paidTwice, webhookFailures, oldestPendingMinutes },
delivery: { windowHours: 24, codes|emails|push: { sent, failed } }, app: { windowHours: 24, versions: [{ platform, version, opens, crashes }] } }`

- `sent` = accepted and `failed` = refused, apart from each other. `failing` and `overdue` count sources of a city, never the same one twice; without `jobs` a city has 8.
  `lastReadAt` = the last message that came in, so it is never judged; `state` is KONG's verdict on the connection `lastCheckAt` its last proof and `downSince` when it stopped.
  `paidWithoutTicketDays` = how far back unsolved ones are counted; without it, one day. `paidTwice` (equal purchases in a row, often a group) is only a line of the report. `platform` = ios, android or web; `version` = numbers and dots.
- Two measurements with a different `generatedAt` confirm an alert; the same one read twice does not.
- Critical: a payment without its ticket (sent at once, outside the daily maximum, and again when there are new ones, at most
  once an hour) and the WhatsApp reader stopped for 24 hours (18 since it is seen, when KONG does not say since when). High:
  refunds waiting over 24 hours, 3 failed payment notices, the reader off or stopped, a city with most
  of its sources failing or late, 20 % of 20 or more deliveries failing (at least 5), and an app version that crashes in 2 % of
  100 or more opens and twice as much as the ones before (5 % when there is nothing to compare).
- State in its own row, `["kong-watch-signals-v1", owner]`. No text from KONG is kept or shown. These alerts never become an
  incident, so nothing about payments can reach the repair journal.

## Automatic reviewer (`KONG_AUTO_REVIEW_ENABLED`, off by default)

Another AI may take the place of the person who reviews the factory's own KONG repairs. The owner still publishes;
nothing merges, publishes or gets a standing approval from it. People in `KONG_REPAIR_REVIEW_ACTORS` keep working, and
a "changes requested" review always stops it, also after a later plain comment.

- `script/kong-auto-review.ts` runs in a job of its own, with a Claude model (the maker is OpenAI's) and without the
  maker's key. Fixed rules decide first, free of charge (`refuseWithoutModel` and `script/kong-repair-rules.mjs`).
- What a machine may repair and which checks it needs is a private list in KONG, read at KONG's live base commit, never
  at the repair's. Missing, empty or unreadable = nothing is approved.
- Then the model may only say no to what the rules accept. Unsure, malformed, cut, late or lost = not approved, never
  asked again. It never reads the title, description, commit or comments of the pull request.
- Money: the factory's Claude ledger and the monthly authority. 0.25 USD at most per question, one per run, three a day.
- The approval is signed for one exact version and expires. Its message to the owner says that a machine reviewed it and
  that nobody tried it by hand.

The setup steps are in KONG's own documentation, not here.
