# Clippers streamer pages (cloud)

The NY News (6595747) and Miami News (6591612) Metricool brands are now streamer clip pages.
Default page names: Miami (6591612) is "Clipwave Miami" (suggested handle `@clipwave.mia`) and NYC (6595747) is
"Clipwave NYC" (suggested handle `@clipwave.nyc`). The repository variable `CLIPPERS_CITY_PAGE_NAMES` overrides them per brand, for example
`{"6591612":{"name":"Clipwave Miami","handle":"@clipwave.mia"}}`. Brands left out keep the default.
The local-news Metricool sender is retired (`CLIPPERS_LOCAL_NEWS_SENDER_ENABLED` must be `"true"` to resume it).
Its ledgers stay on disk and are read-only.

## Clip policy
- Downloading or publishing requires positive owner-reviewed rights for the exact source, including audio; see the authorization section below. A prohibition always blocks it: Twitch user description, YouTube channel description,
  `KNOWN_PROHIBITED_CREATORS`, or a takedown (`shared/clippers-streamer-policy.mjs`, Spanish and English patterns).
  Twitch panels are not exposed by the Helix API, so they are not checked automatically. Add them to the known list by hand.
- Every caption credits `@handle` and links the source. Clips are short (60 s or less) and edited. Full streams and VODs are never posted.
- `POST /api/clippers/streamers/takedown` (owner only) blocks a creator, group or clip forever and starts a 24 h removal clock.
  The office shows `takedown_overdue` once that clock runs out. Remove the live post in Metricool.

## Pipeline
| Stage | Where | Notes |
|---|---|---|
| Discovery | `.github/workflows/clippers-streamers.yml` → `script/clippers-streamer-discovery.mjs` | Twitch Helix (app token): top live, top categories, last-24 h clips. YouTube Data API: channel snippets, uploads, trending gaming. About 30–60 units per run, and `search.list` is never used. |
| State | PostgreSQL `agent_council_state`, namespace `clippers-streamers:<owner>` | Uses the existing council store. No new table. |
| Approval | `pending_actions` (`clippers.streamer_clip_publish`) | Shows in the existing pending-actions panel. `CLIPPERS_STREAMER_AUTO_PUBLISH=true` pre-approves rows. It is off by default. |
| Download | Cloud: `.github/workflows/clippers-streamers-publish.yml` → `script/clippers-streamer-cloud-worker.mjs` | Only approved rows (`approved`/`executed`) with separate positive rights evidence. `yt-dlp` (`bin/yt-dlp`, or pip with `CLIPPERS_YTDLP_FROM_PIP=true`) downloads only the needed section. YouTube tries `--impersonate chrome` first (curl-cffi). Twitch clips are picked from the official Helix clip metadata. |
| Render | Cloud: `script/clippers-streamer-cloud-render.mjs` | ffmpeg only, with no shell, ImageMagick, zsh or BSD `stat`. The output is 1080×1920 with a blurred fill, the hook text and the `Créditos: @handle` credit burned in using the bundled `assets/fonts/DejaVuSans-Bold.ttf`, plus loudness normalization. It is at most 60 s (`CLIPPERS_STREAMER_CLIP_SECONDS`, default 45). Long YouTube videos are cut at the "most replayed" heatmap peak. ffprobe checks size, audio and duration. |
| Publish | Existing Metricool adapter `script/clippers-portfolio-metricool.mjs` | The policy is checked again at publish time: the stored policy, a live re-read of the creator's description, takedowns, the known list, the credit and the 60 s limit. It is checked once more inside the owner lock right before each write. The media is staged as a temporary asset on the `clippers-media-staging` prerelease of this repository and deleted only once Metricool holds its own SHA-verified copy or the slot is 2 h past. It is never deleted while a write is uncertain, and leftovers are swept after 48 h. The adapter verifies the destination identity and publish permission, enforces the daily cap of 5 and checks for slot, caption and media duplicates before each write. A write with an uncertain outcome is never sent again: it is reconciled read-only. |
| Learning | Same job, `script/clippers-streamer-cloud-learning.mjs` | Reads Metricool post analytics 24–48 h after the slot. It runs an A/B test on the burned hook (`title` vs `teaser`) per destination with the existing `evaluateExperiments`, and orders creators by relative median views. |
| Office | Orchestra role `clippers-streamers` + `GET /api/clippers/streamers/status` | Shows held reasons such as `missing_secret:TWITCH_CLIENT_ID`. `cloudPublish` lists the recent posts (use it to remove posts after a takedown) and the learning summary. |

### Platforms
YouTube answers GitHub-hosted runner IPs with "Sign in to confirm you're not a bot", even with `--impersonate chrome` and a working curl-cffi. That was verified on 2026-11-19. The cloud lane therefore takes **Twitch clips only** (`CLIPPERS_STREAMER_CLOUD_PLATFORMS`, default `twitch`).
While the cloud publisher is on, discovery creates approval rows only for those platforms, so unpublishable YouTube approvals don't fill the open-approval budget. This also means **no new YouTube approvals are created for the Mac lane** while the cloud publisher is on. Add `youtube` to `CLIPPERS_STREAMER_CLOUD_PLATFORMS`, or turn the publisher off, to get them back.
A YouTube bot check is reported as `SOURCE_BOT_CHECK`, and the run stops trying other YouTube clips. Every failed clip prints a log-safe line: `clip diagnostics: {platform, step, impersonate, exitCode, detail}`. The detail is the last stderr line, with URLs, paths, e-mails and long tokens removed.

### Testing a branch
A `workflow_dispatch` of the publish workflow on a branch other than `main` runs the `branch-dry-run` job. That job:
- fails unless `dry_run=true`
- gets no Metricool token and only a read-only `GITHUB_TOKEN`
- renders only, keeping the renders as a 1-day artifact, and writes no state

Dispatches on `main`, and all scheduled runs, use the reviewed `OFFICE_SOURCE_REF` (or `main`). Discovery always runs `OFFICE_SOURCE_REF`/`main`.

### Destinations and schedule
The adapter allowlist (`script/clippers-portfolio-metricool.mjs`) matches the live Metricool identities (getBrandSettings, 2026-11-19): `6431685/tiktok/streamersus` (memes), `6431687/tiktok/streamersclipusa` (SPORT), `6591612/tiktok/news305miami` and `6591612/facebook/1193011863901514`.
Ledger rows written under the old account names `streamersclips` and `ynb4b6r6` still resolve to the same destination through `LEGACY_ACCOUNT_ALIASES`, so they keep counting toward the caps and duplicate checks.
By default this lane posts only to the **three TikTok accounts**. Add Facebook by listing it in `CLIPPERS_STREAMER_CLOUD_DESTINATIONS`, for example `6431685:tiktok:streamersus,6431687:tiktok:streamersclipusa,6591612:tiktok:news305miami,6591612:facebook:1193011863901514`.

Legacy account names in this variable (`6431685:tiktok:streamersclips`, `6591612:tiktok:ynb4b6r6`) are accepted and mapped to the current account; any other unlisted key is held as `destination_not_allowlisted:<key>`. The funnel line now ends with `held_by_lane[...]` counts.
`6595747` (NY, Facebook only) stays held until it is added to that allowlist.
The default slots are 11:00, 13:30, 16:00, 18:30 and 21:00 America/New_York (`CLIPPERS_STREAMER_CLOUD_SLOTS`). Destinations are staggered by 7 minutes. There are at most 5 posts per destination per day (all lanes, enforced by Metricool preflight) and 2 clips per run (`CLIPPERS_STREAMER_CLOUD_CLIPS_PER_RUN`, max 5). The job runs after the office worker, between 09:00 and 19:59 New York time, at most once every 3 h (`CLIPPERS_STREAMER_CLOUD_MIN_INTERVAL_MINUTES`). The repository is public, so standard runners cost $0. A run takes a few minutes and has a 30-minute timeout.

### Enable / pause
1. Add the repository Actions secrets `METRICOOL_USER_TOKEN` and `METRICOOL_USER_ID`. These are the same names the Metricool adapter already uses. The Twitch/YouTube secrets are listed below.
2. Set `CLIPPERS_CITY_PAGE_NAMES`. Test with `CLIPPERS_STREAMER_CLOUD_PUBLISH_ENABLED=true` plus a manual dispatch with `dry_run` checked: the renders are kept as a 1-day artifact, nothing is uploaded or posted, and no clip state is written (approvals stay queued).
3. Go live by leaving `CLIPPERS_STREAMER_CLOUD_DRY_RUN` unset. Approvals still come from the pending-actions panel unless `CLIPPERS_STREAMER_AUTO_PUBLISH=true`.
4. Kill switch: `CLIPPERS_STREAMER_CLOUD_KILL_SWITCH=true` stops every later run (the job `if` and the script start both check it). A run that is already in progress cannot see variable changes, so cancel it in Actions. Each run takes no new clip after 20 min (`CLIPPERS_STREAMER_CLOUD_RUN_DEADLINE_MINUTES`). `CLIPPERS_STREAMERS_CLOUD_ENABLED=false` pauses discovery and publishing together.

`node --import tsx script/clippers-streamer-discovery.mjs --export-local-queue` still prints the approved queue for a manual Mac run.

Secrets (repository Actions): `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `YOUTUBE_API_KEY`, plus `METRICOOL_USER_TOKEN` and `METRICOOL_USER_ID` for publishing. The workflows also use
`OFFICE_DATABASE_URL` and `OFFICE_OWNER_ID`, which already exist. Set the `CLIPPERS_STREAMERS_CLOUD_ENABLED=false` variable to pause.

## Account lanes and growth loop (2-week test from 2026-11-20)

Code: `shared/clippers-account-lanes.mjs`, `script/clippers-streamer-cloud-worker.mjs` (`laneTarget`, `refreshGrowth`),
`script/clippers-streamer-cloud-learning.mjs` (`computeGrowth`). On by default; `CLIPPERS_STREAMER_LANES_ENABLED=false`
restores the legacy fan-out.

| Lane | Account | Language | Creators / content |
|---|---|---|---|
| memes | 6431685 TikTok @streamersus | EN | Kai Cenat, IShowSpeed, Adin Ross, Jynxzi, Duke Dennis, xQc, Agent00; English default |
| sports | 6431687 TikTok @streamersclipusa | EN | sports content (NBA/NFL/FIFA/2K/football keywords, Sports category), PlaqueBoyMax, Castro |
| miami | 6591612 Clipwave Miami (TikTok; Facebook when listed in `CLIPPERS_STREAMER_CLOUD_DESTINATIONS`) | ES only | Latin/Spanish streamers (Westcol, ElMariana, JuanSGuarnizo, Rivers, Spreen, Ibai, ...), any Spanish clip |
| nyc | 6595747 Clipwave NYC (Facebook Reels) | EN | Fanum, NYC IRL content. Held until a Facebook Page is connected in the adapter allowlist |

- **One video file -> one account.** The worker checks and claims a media ledger entry (same rendered SHA-256, same
  source clip, or same Twitch VOD within 60 s) inside the owner lock before each write, and Metricool's brand-wide
  calendars (drafts included, day +-1) are read before each write (`crossAccountPreflight`). Follow-up clips of a stream
  stay on the account that used it first. Other languages are not routed.
- **Edit:** peak-first cut (loudest ebur128 moment at ~1 s), 15-35 s (default 28), 3-6 word upper-case hook in the top
  third, burned word-by-word captions when `CLIPPERS_WHISPER_BIN` + `CLIPPERS_WHISPER_MODEL` are set (otherwise none).
- **Caption:** curiosity line + question + creator name and credit/source + 3-5 hashtags; duet, stitch and comments on.
- **Slots:** 10/12/16/18/20 ET, with a five-slot baseline on weekends; 8 a day (6 on weekends) once the weekly median passes 1k. Metricool
  best-time (read-only, refreshed weekly) reorders hours 09-22 when it has data.
- **Owner override (on now):** `CLIPPERS_LANES_AUTOPUBLISH_OVERRIDE` defaults to `memes:tiktok,sport:tiktok,miami:tiktok`
  (@streamersus 6431685, @streamersclipusa 6431687, @news305miami 6591612). Those TikTok accounts auto-publish
  without the 1k median gate (stale/missing analytics no longer force drafts there) and their clips skip the BlackOps
  owner approval (`CLIPPERS_STREAMER_AUTO_PUBLISH` unset = `lanes`). One account per clip, language, prohibition/takedown,
  per-account/network daily caps (five every day until the real median passes 1k) and slots stay enforced. Facebook and NYC can never be overridden.
  Office/Panel growth view shows `auto (owner override)`. **Kill switch:** set repo variable
  `CLIPPERS_LANES_AUTOPUBLISH_OVERRIDE` to `""` (env) or `off` (GitHub variables cannot be empty) -> drafts + owner approval.
- **Auto-publish gate:** per account, weekly median >= 1k views over >= 5 posts. Below that, posts go to Metricool as
  drafts (`draft:true, autoPublish:false`) for owner approval. `CLIPPERS_STREAMER_LANE_AUTOPUBLISH=false` keeps all drafts.
- **Growth loop (cloud):** job `growth` in `clippers-streamers-publish.yml` daily at 08:00 NY (and every 6 h inside the
  publish job): kill a creator / hook / hour with median < 300 after 6 posts; > 10k views in 24 h -> 3 more clips from
  that stream/creator on that account within 24 h and promote the hour; > 100k -> double that creator's share.

### Review follow-ups (2026-11-20)

- Language is normalised (`es-419` -> `es`). Only `en` and `es` are routed, and only to a lane with that language;
  unknown or other languages are never posted (an English Ibai clip goes to an English lane, a Spanish Kai Cenat clip to Miami).
- Auto-publish requires a growth pass < 36 h old computed from Metricool account analytics; otherwise drafts.
- `CLIPPERS_STREAMER_LANES_ENABLED=false` never restores the fan-out: one account (first planned) and drafts only.
- Pauses (kills) expire 14 days after the arm's newest post. Pre-write defers drop their media-ledger claim.
  `crossAccountPreflight` is required on the lane path. Without a Twitch VOD, broadcaster + clip time +-60 s is the segment.
- Metricool drafts read back as `draft:true, autoPublish:false`, provider `PENDING`, `publicationDate` in America/New_York;
  `confirmSchedule` matches exactly that for draft writes.

### Note for the Facebook owner-action hold lane (`claude/clippers-facebook-identity-hold`)

`laneTarget` already skips any destination whose `cloudPublish.holds[key].status === 'held_owner_action'` (it picks the
lane's other destination, e.g. Miami Facebook vs TikTok, or holds the clip with `lane_destination_held:<lane>`). When the
hold lane merges on top of lanes:
1. In lane mode, compute `heldTargets` only from the picked destination (`lanePick.destination`), never from
   `config.destinations`, so a held copy is queued for at most one account.
2. Queue it with the lane fields (`lane`, `streamKey`, `segment`, `dailyLimit`, `countDrafts`, `allowDuetStitch`) and
   `draft` from `lanePick` (pass `lane: lanePick` to `postItem` on release).
3. In the release transaction, run the same `mediaConflict(mediaEntriesOf(c), ...)` check and `mediaEntry` claim as the
   main write path, and `dropClaim` when the release is deferred before any Metricool write; call `crossAccountPreflight`
   after `preflight`.

## Word-by-word captions (cloud) and the Mac lanes on the shared ledger

- **Cloud captions.** `clippers-streamers-publish.yml` builds whisper.cpp `v1.8.7` (commit `48f628a8`, cmake, static) and
  downloads the multilingual `ggml-base.bin` (SHA-1 from the upstream models README; optional extra SHA-256 pin in the
  repository variable `CLIPPERS_WHISPER_MODEL_SHA256` — the run logs the observed SHA-256). Both are cached with
  `actions/cache`. Only the rendered 15-35 s cut is transcribed, with `-l es` for Clipwave Miami and `-l en` for the
  other lanes. Best effort: on any failure the clip still renders and the clip ledger records
  `captions: transcription_failed | whisper_not_configured | no_speech | word_by_word` (+ `captionsError`).
  Turn off with `CLIPPERS_WHISPER_ENABLED=false`.
- **Mac lanes.** `clippers-metricool-autopilot.mjs`, `clippers-daily-learning.mjs` and `clippers-weekly-scheduler.mjs`
  call `script/clippers-mac-ledger-guard.mjs` right before every Metricool write. It refuses (fail closed) a clip whose
  source/segment/file hash is already on another account, a stream owned by another account, a creator routed to
  another lane, or a caption/language that does not match the account (es only on Clipwave Miami). The Metricool
  cross-brand calendar check always runs. With `OFFICE_DATABASE_URL` + `OFFICE_OWNER_ID` in the Mac config root's
  env file the claim is written to the same Postgres ledger the cloud worker reads; without them a local ledger
  (`clippers_workspace/reports/clippers-media-ledger.json`) is used and mirrored on the next run that has the database.
  `CLIPPERS_LEDGER_REQUIRE_DATABASE=true` makes the database mandatory.


## Positive rights authorization (required before enabling publication)

A channel description without a prohibition, a public clip URL, credit, a scheduler approval,
`AUTO_PUBLISH`, and a lane override **do not establish rights**. Discovery may continue to research
these candidates, but the cloud worker holds downloads, renders, public staging and Metricool writes
until the trusted owner's streamer-state ledger has a positive source authorization. No environment
variable bypasses this requirement. Existing records without this evidence remain retryable holds.

The ledger is `sourceAuthorizations[candidateId]` in the existing owner-scoped streamer state.
The v1 record has these required fields:

- `schemaVersion: 1`, `status: "approved"`, and `basis: "owned" | "licensed" | "permission"`.
- Exact `candidateId`, `sourceUrl`, `creatorKey`, and a nonempty `rightsHolder`.
- `review: { actor: "owner", id, at }`, recording the actual owner review and its real timestamp.
- `evidence: { reference, sha256 }`, linking to the reviewed ownership/license/permission document
  in the private evidence vault, with the exact document digest. Do not put private documents in git.
- `scope` explicitly permits `video`, `audio`, `editing`, `commercialSocial`, `wholeSource`, and
  `publicMediaStaging`. Every value must be `true`. GitHub release staging is public, so a license
  limited to a social account without this delivery permission is insufficient for this transport.
- `validFrom` and `validUntil` are timestamps with a zone; the current operation and the actual
  publication slot must fall inside `[validFrom, validUntil)`.
- `destinations` lists exact canonical `brandId:network:account` keys, without wildcards.

Only a trusted owner/operator may record or revoke this state after examining the actual rights
and all audio/music. A candidate's own metadata and automatic discovery approval cannot populate
it. This change intentionally adds **no public grant endpoint**, no automatic grant importer and no
permission by inference. An operator must use the existing approved owner maintenance path; if that
path/evidence is unavailable, keep publication paused. The record is an auditable statement by the
owner, not a cryptographic assertion that the worker can independently authenticate a license.
Narrow segment-only rights are not accepted as whole-source permissions. The owned-content lane
remains separate; original motivational videos must not be disguised as Twitch/YouTube candidates.
Existing destination/slot/media/engine-bound editorial grants are not automatically converted.

The worker checks source rights before downloading (including language detection), before rendering,
before public staging, inside the write-intent transaction, and again after asynchronous provider
preflights immediately before the actual send. Held Facebook releases use the same checks and retain
rights-held queue items for later valid authorization. The final read does not make a remote API call
atomic with a future owner revocation; the existing single cloud writer/concurrency rule still applies.
Never retry an uncertain prior send just because its rights grant subsequently changes.

This gate does not prove five publications per account per day. Rights supply, Facebook identity,
actual provider limits and the existing brand-wide quota accounting must be reconciled separately;
five scheduled or draft rows are not five published videos. Keep the kill switch on until the exact
reviewed code, current rights evidence and pending-write reconciliation are verified.


### Revocation and existing deliveries

Rights changes are observed on the next non-paused worker pass; they are not a push subscription.
A revoked/expired or unbound held source moves to `held_rights`. Its temporary public staging asset
stops being pinned solely by that rights-held queue. Cleanup still requires no uncertain send and no
known scheduled delivery depending on the original URL; those deliveries need verified copies or
manual cancellation/reconciliation first. This check also runs while Facebook identity remains held.
The queue/source metadata stays available until a fresh authorized render retires the old media binding.
A candidate with another active scheduled/uncertain delivery requires manual reconciliation; it is
not automatically re-rendered or copied to a second account. Restoring valid permission for an
otherwise unassigned candidate requires a fresh render/staging
binding if that asset was removed; the old URL is never resent. Unknown prior sends must first be
reconciled, and their staging assets remain protected pending that reconciliation.

**Revoking a source grant does not cancel an already scheduled Metricool post or remove a published
post.** The owner/operator must immediately pause the publisher, reconcile the exact post UUIDs and
cancel future unauthorized posts in Metricool (and remove published copies where required), then
remove any remaining public staging assets once uncertain sends are resolved. A paused worker does
not perform cleanup. Do not interpret this PR or a ledger revocation as completed takedown. This
manual cancellation/reconciliation step is required before activation; no automatic unschedule
operation is introduced by this change.

Held releases also require the queue's exact source, creator, rendered SHA, caption and hook to match
its staged clip. Missing or conflicting media bindings stay in `held_media_review` for owner
reconciliation rather than being inferred from a new grant. If an asset-removal attempt failed,
restoring a still-matching grant restores the held clip state without generating a second render.


## Daily target and reservations

The five-video baseline is a local policy per connected social account/network and New York day,
including Saturday and Sunday. It is not a brand-wide limit imposed by Metricool. The portfolio
adapter and marketplace TikTok reader already filter the relevant network, so Miami can have five
TikTok and five Facebook deliveries without sharing one five-post pool. Cross-account media/content
reuse checks still apply separately.

A row counts as a definite nonpublishing draft only when `draft:true`, `autoPublish:false` and its
provider reports a compatible draft/pending/scheduled state. It reserves its original hour, caption,
media and identity; it contributes zero active coverage. Missing or contradictory flags, publishing,
awaiting confirmation and failed-attempt uncertainty remain conservative quota reservations until
reconciled. Existing drafts are not moved, approved or replaced by this change. Five preferred hours
can still be short of five active videos if one is reserved by a draft; that requires reconciliation,
not invented capacity or a claim that the draft published. Weekly proofs expose draft reservations
separately and exclude them from active calendar IDs.

Metricool documents [limits per social account](https://help.metricool.com/basic-guide-for-api-integration-r97af)
and [network-specific rolling limits](https://help.metricool.com/daily-posting-limits-on-social-media-sh58j):
Facebook Reels has a 30-per-rolling-24-hour limit; TikTok does not disclose a numeric daily ceiling,
and Metricool recommends at least five minutes between TikTok posts. Failed attempts may also affect
provider quotas. The local five-post policy does not override provider errors, account restrictions,
rights gates or unknown-send holds, and does not attest the account's current subscription quota.

## Auto-aprobación por política (`CLIPPERS_AUTO_APPROVE_ENABLED`, apagada por defecto)

Con `CLIPPERS_AUTO_APPROVE_ENABLED=true` el publicador cloud aprueba sin revisión manual toda fila `pending` que pase todas las puertas automáticas, salvo que el streamer prohíba clips/resubidas. Señales revisadas (en descubrimiento y otra vez en publicación, con lectura fresca de la descripción): descripción/About con el detector de prohibición, `clipsDisabled`, política del creador `prohibited`, lista conocida, takedowns/quejas y la lista negra. Cualquier takedown agrega al creador a `cloudPublish.autoApproveBlocklist` de forma permanente. Requisitos que el streamer pida (crédito, enlace, `#ad`) se añaden al caption; el carril nunca añade música. Un rechazo del dueño nunca se anula. Regla del dueño (“si el streamer no tiene nada en contra, hay permiso”): al pasar la política se registra en `sourceAuthorizations` una concesión permanente del dueño con `basis: owner_default_policy`, `policy.version: 1`, sha de la evidencia y validez de 48 h; nunca reemplaza una concesión real y cualquier takedown, lista negra o prohibición posterior la revoca (no se vuelve a emitir). Con el interruptor apagado no se crea ninguna concesión.

- `CLIPPERS_AUTO_APPROVE_DAILY_CAP_PER_ACCOUNT` (defecto 3) — tope de posts auto-aprobados por cuenta y día.
- `CLIPPERS_AUTO_APPROVE_BLOCKLIST` — lista negra manual: `creatorKey` (`twitch:<id>`, `youtube:<channelId>`) o `creatorGroupId`, separados por comas.
- Auditoría: `cloudPublish.autoApprovals` (regla, evidencia revisada, fila `pending_actions` marcada `approved_by=clippers-auto-approve-policy`).

## Publicación directa por el Social Hub (sin Metricool)

El paso `Publish through the Social Hub` de `clippers-streamers-publish.yml` (`--hub`) aprueba por política y programa en el Social Hub. Antes de tocar nada comprueba las cuentas; si ninguna está lista sale sin aprobar, descargar ni escribir, así que no se acumulan clips viejos. Sigue mandando el límite de antigüedad de la fuente, un tope total de 3 clips por cuenta y día de Nueva York (cuentan auto-aprobados, aprobados a mano, reintentos y envíos inciertos o fallidos), las prohibiciones, los takedowns, la lista negra y `CLIPPERS_STREAMER_CLOUD_KILL_SWITCH`.

Para que publique hacen falta:

1. La cuenta clipper conectada en `/social-hub`. TikTok se reconoce por `@usuario` exacto y Facebook por el id de la página; una cuenta de otra marca nunca coincide.
2. TikTok: la auditoría de la app aprobada y `CLIPPERS_TIKTOK_AUDIT_APPROVED=true` (variable, no secreto). Sin auditoría TikTok sólo admite publicaciones privadas y el paso se detiene. El dominio del hub también debe estar verificado en TikTok.
3. En el servidor del hub: `SOCIAL_HUB_AUTO_APPROVE_BRANDS` incluye `clippers-streamers`, `SOCIAL_HUB_PUBLISHING_ENABLED=true` y `SOCIAL_HUB_SCHEDULER=on`.
4. Facebook de Clipwave Miami sólo entra si se lista en `CLIPPERS_STREAMER_CLOUD_DESTINATIONS`. El hub no tiene borradores: listarla aquí equivale a publicar directo, sin la puerta de mediana de 1k que usaba Metricool.

Bloqueos en el log: `account_not_connected`, `tiktok_audit_pending`, `hub_brand_not_preapproved`, `hub_not_publishing`, `hub_update_required`, `recent_failures`. Apagar: `CLIPPERS_STREAMER_HUB_PUBLISH_ENABLED=false`. La API de agentes del hub no permite cancelar, así que un clip se programa como mucho 4 horas antes: tras un takedown, una prohibición o el interruptor, lo ya programado puede salir en ese plazo salvo que se cancele en el panel. Cada post vence 1 hora después de su hora (`expiresAt`): el hub lo cancela en vez de publicarlo tarde. Hace falta republicar el servidor con ese cambio; hasta entonces el paso se detiene con `hub_update_required`. `published` en TikTok significa que TikTok aceptó el envío, no que el video ya sea visible.

### Aprender de lo publicado

Cada visita del worker pide al hub `POST /social-hub-agent/tick` (publica lo que toca y lee métricas si pasaron 6 h de reloj) y luego `GET /social-hub-agent/metrics?history=1`. Sólo se une un resultado con su post por red, cuenta e id exactos; nunca por la hora. TikTok contesta primero con un `publish_id`: el hub lo cambia por el id público del video antes de medir, y marca como fallido lo que TikTok rechaza después.

- Se guarda la primera lectura entre 24 y 48 h desde la hora real de publicación. Una lectura más tardía se guarda con su edad real y no cuenta para aprender.
- Se aplica solo, en la misma visita: gancho ganador por cuenta (5 clips por opción y 20 % de mejora; 8 de cada 10), orden de creadores y horas (5 clips medidos por hora; parte de los días se sigue probando otra hora). Ninguna de estas lecciones pasa por el Trust Center.
- Se pausa 14 días el gancho, la hora o el creador con mediana menor de 300 vistas tras 6 clips medidos. Si los dos ganchos quedan en pausa se siguen comparando.
- El tope de tres por cuenta y día, las prohibiciones, los retiros y el interruptor de emergencia van antes que cualquier lección.
- No se mide: cuánto del video se ve ni los guardados en TikTok; en Facebook el hub no recibe vistas, así que esas páginas no aprenden todavía.
- Resumen semanal en español en la nota del puesto de aprendizaje de Clippers y en `cloudPublish.weekly`. No manda mensajes.

El hub vive en Replit Autoscale: dormido no publica, y un clip vence una hora después de su turno. Lo despierta el reloj compartido (`docs/kong-round-clock.md`), sin GitHub: cada llamada hace primero la ronda de KONG y después la visita del hub (`runSocialHubTick`), aunque la ronda falle. Hace falta `SOCIAL_HUB_SCHEDULER=on`.

**Una sola vez.** Antes de publicar, el servidor reserva esa publicación en una fila propia de la base de datos. Si hay dos copias del servidor sólo una la envía; la otra toma su resultado. Si la que empezó murió, a los 15 minutos queda como `sin confirmar` y no se repite. Un post que una versión anterior del servidor dejó en `Publicando` tampoco se repite: queda `sin confirmar` en la primera visita. En todas las redes, si se envió el paso que lo hace público y no llegó respuesta (o llegó un 5xx), queda `sin confirmar` y no se repite: hay que mirarlo en la red y, si no salió, crear un post nuevo. Sólo se reintenta cuando hay prueba de que no salió: la red lo rechazó (429), nunca hubo conexión, o falló un paso anterior al público.

**La cola no se pisa.** Cada copia guarda sólo si nadie cambió la fila desde que la leyó; si cambió, junta los dos cambios post por post y vuelve a guardar. No hace falta migración. Si dos copias tocan el mismo post, gana lo que ya pasó sobre lo planeado, y una cancelación sobre un envío que aún no salió. Las cuentas conectadas se juntan igual, cuenta por cuenta.

**TikTok por una sola puerta.** Publicar, saber el id público y leer números pasan por `SocialProvider` (`server/social-hub/providers.ts`). Sólo existe `official`, nuestra propia app: no se paga ningún servicio externo. Las normas de TikTok para publicar directo dan por no aceptables las herramientas para subir a cuentas propias y las que copian contenido de otras plataformas, así que la auditoría puede ser rechazada.

### TikTok como borrador (gratis, apagado por defecto)

Con `SOCIAL_HUB_TIKTOK_INBOX_ENABLED=true` en el servidor del hub, mientras no haya auditoría, el clip llega a la bandeja de TikTok de la cuenta (`/v2/post/publish/inbox/video/init/`, permiso `video.upload`). El dueño abre el aviso, pega el texto (botón **Copiar texto** en `/social-hub`) y publica. TikTok no admite texto en este envío; el crédito al streamer va además grabado en el video.

- El hub dice **Borrador enviado**. Sólo pasa a **Publicado** cuando TikTok contesta `PUBLISH_COMPLETE`, y sólo se aprende con el id público, contando desde la hora real de publicación.
- TikTok admite 5 borradores sin publicar por cuenta en 24 horas; el hub no manda el sexto. Sigue nuestro tope de 3 por día.
- La app tiene que estar aprobada para `video.upload` y el dominio del hub verificado. Si una app sin auditoría puede usar esta vía: **no se sabe**. Las páginas de TikTok hablan de la auditoría sólo para publicar directo.

### Facebook (gratis)

Los clips salen como Reel de la página propia (`/video_reels`, v25.0) y sus vistas se leen con `video_insights` (`blue_reels_play_count`). Para encenderlo:

1. En `/social-hub`, conectar Facebook con `SH_META_CLIENT_ID` y `SH_META_CLIENT_SECRET`, con una persona que administre la página y tenga un papel en la app. La app en modo *Live*: en desarrollo, lo publicado sólo lo ven quienes tienen un papel en ella. La página correcta es la `1193011863901514` (Miami News): el número sale al lado del nombre en `/social-hub`.
2. En GitHub, `CLIPPERS_STREAMER_CLOUD_DESTINATIONS=6591612:facebook:1193011863901514`. Esta lista reemplaza a la de por defecto: para seguir con TikTok hay que añadir sus tres cuentas.
3. Los mismos interruptores del hub de arriba, y republicar.

Sólo recibe clips en español o de Miami. La página de Nueva York no tiene carril asignado. Una retención vieja de Facebook termina al reconectar la página. Las páginas de Meta no coinciden en el permiso para las vistas (`read_insights` con `pages_read_engagement`, que el hub ya pide, o con `pages_manage_engagement`, que no pide): si lo niega, no se mide y se dice. La versión de Meta de todo el hub está en un solo sitio, `server/social-hub/meta.ts` (v25.0, disponible hasta el 29 de julio de 2028).
