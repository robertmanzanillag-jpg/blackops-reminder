# The technical team's round without GitHub

`POST /api/integrations/kong/round` starts one round of the technical team (watcher, second watch, nightly report) in this
app's own server. Off by default: nothing changes until the published app has `KONG_TECH_TEAM_WEB_ENABLED=true`.

Two callers are accepted: KONG's always-on server, which signs with a key made from the read token that both already have (no
new secret), or any other clock with `Authorization: Bearer <KONG_ROUND_CLOCK_TOKEN>` (optional, 32 or more characters). While the
app is awake its own timer helps too (from pull request 678). All of them run the same round and take the same turn.

`200 ended` with counts · `202 running` (it goes on by itself) · `500 failed` with a fixed code · `401` not one of ours ·
`503` off or half configured. `GET /api/kong-round`, signed in as the owner, says what is `missing` (names only), why it is
`refused`, who did the `last` round (`web` or `github`) and whether last night's report went out (`lastNight`).

### Who wakes the app after 22:00

| | Asks of Robert | Cost a month | If that clock fails |
| --- | --- | --- | --- |
| **KONG's server calls every 15 minutes** (chosen) | Publish KONG once, with one switch | 0 in KONG, about 1 to 3 USD of Replit units here | KONG down = no wake from KONG. GitHub's job sees it and, after its own round, wakes this app with the same signed call, so that the outage is told. Without GitHub's job nobody would |
| A Replit scheduled job | A second project, with its secrets | 2 USD and its units | Nobody notices by itself |
| An outside clock | An account and a token in it | 0 | It is one more company; some switch a call off after failures |

If a night passes without a report, whoever has the messages says so the next morning from 9:00, once: "Anoche no salió el informe de
las 10". With `KONG_TECH_WATCH_V2` off a night without news has no report on purpose, and nothing is said. That also needs somebody to wake the app; `lastNight` shows it whenever the office is opened.

## Guarantees

- **One round, two clocks.** The GitHub job and this door call the same function (`server/kong-round.ts`). One turn in the
  database, seven minutes at most, plus the round's own half hour. Whoever comes second gets `busy` or `not_due`. After `busy` this
  app, while it is awake, looks again every two minutes, four times at most, so that the report goes out as soon as GitHub ends.
- **Five minutes at most**, counted from the first question to the database. After that the round cannot write any more, also
  when the machine was paused and wakes up later. Repairs and tests are waited for 12 minutes; one that hangs is not started twice.
- **A dead machine loses nothing.** Its turn ends by itself and the next call does the lost round at once.
- **Stopped is said.** A missing setting or a reason to refuse that lasts ten minutes is told on the phone once (the same cause never twice in a day), and shown in the panel
  with a message that could not leave. A message that Telegram itself refused is tried again every hour.
- **A message is never repeated.** One that was claimed and certainly never began to be sent is claimed again, once.
- **The same watching on both sides.** What decides which alerts exist (`KONG_TECH_WATCH_V2`, `KONG_WATCH_SIGNALS`,
  `KONG_WATCH_AREAS`, the private doors, the tests, the branch) is compared with what GitHub's job had in the last two hours. If it differs, this
  server does not measure: it only sends what is stored (urgent messages, the report, the notice of the morning after), and says
  once which names differ. `GET /api/kong-round` lists them in `differs`, and so does the phone panel, in Vigilante. Messages and
  repairs may be on in one place only.
- **No half round.** A server that lacks any setting refuses, so that it never takes the turn from the one that has them all.
- **Processor time.** An autoscaled app only works while it answers. A round lasts 30 to 40 seconds and a request at most 30,
  so while it runs the server keeps one call to itself open. That call never starts a round, there is one chain of them
  whoever is waiting, and a fixed maximum in each round.

- **The Social Hub shares the clock, not the turn.** With `SOCIAL_HUB_SCHEDULER=on` each call also gives the hub one visit (publish what
  is due, read metrics every 6 hours). It starts when KONG's round has ended, failed, hung past its limit or was not due, KONG's answer does
  not wait for it, and the server is kept awake for it four minutes at most. The looks after a busy turn give it no visit of their own. If KONG lacks a setting, the hub still gets its visit.

## Reasons to refuse

GitHub's job goes first, so it is always this app that waits. `refused` says it in Spanish:

- `MESSAGES_ON_IN_BOTH`: leave `KONG_TECH_TEAM_MESSAGES_ENABLED` on in one place only.
- `OWNER_NOT_SHARED`: each runner signs the owner it works for in one row that does not depend on the owner.
- `DATABASE_NOT_SHARED`: GitHub's job finished well less than two hours ago and left no sign in this database.
- `DATABASE_NOT_PROVEN`: GitHub did not answer and the two were never seen together here. Once proven, GitHub being down stops nothing.

## Settings of the published app

`script/replit-sync-from-github.sh` does **not** copy `.replit`: it ends with the list of the settings that differ, by name. Put these
by hand in Replit, in the production environment, before publishing: `KONG_TECH_TEAM_WEB_ENABLED=true`,
`KONG_TECH_TEAM_REPAIRS_ENABLED=true`, `KONG_TECH_TEAM_MESSAGES_ENABLED=true`. The rest is already there: `KONG_OFFICE_READ_TOKEN`,
`DEFAULT_USER_ID`, `DATABASE_URL`, `PUBLIC_BASE_URL`, `KONG_REPAIR_BRIDGE_ENABLED`, `KONG_RELEASE_BRANCH`, and Replit's GitHub connection.

## Switch over and back

1. Publish this code, and move `OFFICE_SOURCE_REF` to a commit that contains it. An older GitHub job does not know the turn and
   does not sign who it is. Leave `KONG_TECH_TEAM_MESSAGES_ENABLED` off in GitHub.
2. Put the three settings in Replit, publish, and check that `missing`, `refused` and `differs` are empty. `differs` compares
   with GitHub's last two hours, so look again after its next visit. A switch that decides what is watched changes on both sides together.
3. **Over:** publish KONG with `KONG_OFFICE_WAKE_ENABLED=true`. **Back:** set it, or `KONG_TECH_TEAM_WEB_ENABLED`, to `false`. GitHub needs
   no change: it stays as the spare clock and skips what is already done. The repository variable `KONG_ROUND_OFFICE_URL=off` stops its call.
4. After a week with `last.by` = `web`, set the repository variable `KONG_TECH_TEAM_ENABLED=false`. To go back, set it to `true`.

## What still depends on GitHub

| Today on GitHub | Replacement | Cost a month | Risk or what is missing |
| --- | --- | --- | --- |
| Clock and machine of the watcher and report | This door, called by KONG | about 1 to 3 USD of Replit units | Built, never run in production |
| Machine of the maker | This server, after the round (built, off) | cents of Replit units; the AI stays under its caps | Never run in production |
| Machine of the reviewer and the release review | One Scheduled project of their own, or a separate GitHub job | 2 USD base and about 1 USD of units | Not here on purpose, see below |
| KONG's tests | `script/kong-api-checks.ts` in a Claude sandbox (built, off) | up to about 0.20 USD a run, 10 a day | Can be started from here (built, off) |
| Screens | That same project or a sandbox, with a browser | about 2 to 5 USD, an estimate | Needs a machine with a browser; not in the web server, for memory |
| Secrets | Replit secrets, a separate set for each project | 0 | Copied by hand by the owner; GitHub cannot show them |
| Code, history, pull requests, marks, pending changes | Stay on GitHub, as storage | 0 | With GitHub down, the watch goes on and says that pending changes are not measured; no fix moves |

The last row should not leave. A repair is reserved with a reference that only one can create, is tied to one exact commit
and one base, and is approved against that commit; and the published app takes its code from there. Rebuilding that in a
database would remove the independent history that lets us undo a change. Nothing has to run there.

## Repairs and tests after the round (`KONG_ROUND_REPAIRS_HERE`, `KONG_ROUND_CHECKS_HERE`, both off)

After a round done here (not when GitHub did it), one after the other, this server may write one repair and start or read one run of KONG's tests. They come
after the watching and apart from it: late, failed or without money, the next round still starts.

| Way | Verdict |
| --- | --- |
| Two Scheduled projects | Strong separation, but two more things to install, pay for and keep the same |
| Maker and reviewer as Claude cloud sessions | No gain: neither of them runs or browses anything, each is one question and one text answer. A session adds uploads, a machine and a higher price, and a Claude maker would share its blind spots with a Claude reviewer |
| **The same single question, from here** (built) | No machine, nothing uploaded, no tool. The maker stays with OpenAI and the reviewer with Claude. Sandbox sessions are kept for what does run code: the tests |

- The maker is `script/kong-cloud-maker.mjs`, unchanged: one file excerpt, a text patch, all its checks here before a branch or a
  draft exists, one claim per repair for ever. Three handoffs a day, as before. GitHub's job can stay on: only one can claim.
- `KONG_API_CHECKS_ENABLED` decides whether tests are started and believed; `KONG_ROUND_CHECKS_HERE` only that this server drives them.
- `GET /api/kong-round` lists what these steps lack in `stepsMissing`. The prices and the pin must be equal to GitHub's.

**The reviewer and the release review do not run here.** They stay in a place of their own (a separate GitHub job, or one
Scheduled project), for two reasons that are not solved by code:

1. Whoever holds the reviewer's signing key can approve. Here it would sit beside the maker's key, in a server open to the
   internet; a separate process does not help, because its parent has both. A server that has that key refuses to write repairs.
2. The owner proof (`server/kong-release-owner.ts`) rests on what the platform itself says about the job: this repository, this
   branch. Here the app could only vouch for itself, and `server/build-provenance.ts` says that this is not attestation.

### Money

| | Expected for one repair | Hard limit | Most in a month |
| --- | --- | --- | --- |
| Watching and nightly report | 0 | no AI | 0 |
| Maker (OpenAI) | 0.02 to 0.10 USD | 0.25 USD, 3 a day | 22.50 |
| Reviewer (Claude) | 0.04 to 0.12 USD | 0.25 USD, 3 a day | 22.50 |
| KONG's tests (Claude), 1 or 2 runs | up to 0.40 USD | about 0.20 USD a run, 0.30 set aside, 10 a day | about 60 |
| **Together** | about 0.10 to 0.60 USD | | OpenAI 22.50 of 150, Claude 82.50 of 100 |

Expected figures are calculated from sizes and prices, not measured. Files of sign-in, money, prizes or start-up are never handed
over: a person repairs them. The office and the factory spend from the same two caps, each UTC month has to be opened by hand, and
the tests also from `OFFICE_ANTHROPIC_MONTHLY_BUDGET_USD`, which may be lower. What stops, in order: the tests, when less than 10 USD
of Claude's month would be left; then the reviewer (without it a person reviews) and the maker, each at its own provider's cap;
the watching, never.

### Pull request 678

Its timer and its delivery (whoever has messages on sends what the other one measured, once) are part of this, credited in their commits.
Its own round was replaced by the shared one, because two rounds could measure at the same moment right after KONG was published.
