# BlackOps Social Hub (Metricool propio)

Goal: replace Metricool. One queue for all networks — Facebook, Instagram, Threads, TikTok, YouTube, X, LinkedIn, Reddit — fed by Robert, la fábrica and la oficina.

## Ownership (Claude ↔ Codex, avoid same-file edits)
| Area | Owner | Files |
|---|---|---|
| Queue core, approval gate, retries, best time | Claude | `server/social-hub/scheduler.ts`, `shared/social-hub.ts` |
| Network publishers | Claude | `server/social-hub/providers.ts` |
| HTTP API | Claude | `server/social-hub/routes.ts` |
| Factory/BlackRoom integration (replace `blackroom-metricool-bridge`, clippers → hub) | Codex | new `server/social-hub/factory-bridge.ts` + callers |
| Confirmation (receipts verified by re-reading the post) + dedup | Codex | new `server/social-hub/receipts.ts`, `dedup.ts` |
| Analytics collectors per network + summary | Claude | `server/social-hub/analytics.ts` |
| Inbox (comments/DMs) | open | new `server/social-hub/inbox/*` |
| OAuth "Conectar" for 8 networks, encrypted token store, auto-refresh | Claude | `server/social-hub/oauth.ts` |
| Drizzle tables `social_posts`, `social_metrics` (replace file store) | open | `shared/schema.ts` |
| UI panel (calendar, composer, approvals, analytics) | Codex | `client/src/components/social-hub/*` |
| X media upload, LinkedIn media | open | `providers.ts` — coordinate with Claude first |

## Queue contract
**Input** (`SocialPostInput`): `brand`, `caption`, `mediaKind` (`none|image|video|carousel`), `mediaUrls` (public URLs), `targets[]` (`network`, `accountId`, optional `caption`, `options` — `subreddit`/`title` for Reddit, `title` for YouTube, `privacy`), `publishAt` (ISO or `"best"`), `createdBy` (`robert` | `factory:<role>` | `office:<agent>`).

Agents call in-process: `queueAgentSocialPost("factory:clippers", input)`.

**States**: `draft → pending_approval → scheduled → publishing → published | partially_published | failed`, plus `cancelled`.
- `createdBy: "robert"` → `scheduled`. Agents → `pending_approval` unless brand is in `SOCIAL_HUB_AUTO_APPROVE_BRANDS`.
- `partially_published` can be re-run with `publishNow`; already-published targets are skipped (no double post). So can a `draft_sent` post with a network that failed; the draft is not sent again.
- A `scheduled` post more than 24 hours late never goes out by itself: it stays `scheduled` with `held` (the reason, in Spanish) until the owner moves it, cancels it or uses `publishNow`.
- A failure written by the older server with one or more attempts does not say whether it went out. It is read as unconfirmed and never sent again; with 0 attempts it can be.
- YouTube: at most 3 a day per channel, counted by the day they really went out (Pacific time) and by the day they were planned for.
- Accounts are read from storage before each publication. If they cannot be read, nothing goes out on that visit.

- `expiresAt` (optional ISO): past it a waiting post is `cancelled` (`error: expired`) and never published late. Hubs that enforce it answer `X-Social-Hub-Features: post-expiry` on `GET /social-hub-agent/accounts`.

- Nothing that goes to an account of KONG (or says the brand `kong`) is ever approved by `SOCIAL_HUB_AUTO_APPROVE_BRANDS`, whatever brand the post says.
- Right before it sends a piece of Redes KONG the hub asks that team (`guard`): KONG has to have confirmed the event less than half an hour ago. Otherwise the post waits with its reason (`held` + `recheck`), is looked at again on every visit, and is never sent more than 55 minutes late.
- Files go in and out in pieces of at most 4 MB, one upload at a time. `SOCIAL_HUB_MEDIA_MAX_MB` is 200 by default and 300 at most.
- Inside this server, `create(input, id)` gives the same post when asked twice, and `withdraw(id, planned)` takes one back for good: no copy of the server can start it later.
- Instagram target option `shareToFeed: false`: the Reel stays out of the feed.

**Receipts** (`results[]` per target): `network`, `accountId`, `status` (`pending|published|failed`), `externalId`, `url`, `error`, `attempts`. Retryable errors (429/5xx) retry up to 3 times; 4xx stop.

## Safety switches
- `SOCIAL_HUB_PUBLISHING_ENABLED=true` required for any external post (default off).
- `SOCIAL_HUB_SCHEDULER=on` starts the 1-minute runner.
- `SOCIAL_HUB_ACCOUNTS='[{"network":"instagram","accountId":"<ig_user_id>","tokenEnv":"IG_TOKEN_BR"}]'` — tokens live only in env/secrets.

## API (owner-only)
`GET /api/social-hub/networks` · `GET|POST /api/social-hub/posts` · `POST /api/social-hub/posts/:id/{approve,cancel,reschedule,publish-now}` · `GET /api/social-hub/analytics?days=30` → `{byNetwork, topPosts}` · `POST /api/social-hub/analytics/refresh` · `GET /api/social-hub/best-time?networks=tiktok,instagram`

## Platform approvals Robert must get (outside code)
Meta app review (`pages_manage_posts`, `instagram_content_publish`, `threads_content_publish`), TikTok Content Posting API audit (unaudited apps post private-only), YouTube Data API quota, X API paid tier for posting, LinkedIn Community Management API, Reddit API app.

## Conectar cuentas
Env per app: `SH_META_CLIENT_ID/SECRET` (FB+IG), `SH_THREADS_CLIENT_ID/SECRET`, `SH_TIKTOK_CLIENT_KEY/SECRET`, `SH_GOOGLE_CLIENT_ID/SECRET`, `SH_X_CLIENT_ID/SECRET`, `SH_LINKEDIN_CLIENT_ID/SECRET`, `SH_REDDIT_CLIENT_ID/SECRET`, plus `SOCIAL_HUB_PUBLIC_URL` and `SOCIAL_HUB_TOKEN_KEY`.
Redirect URI to register in every app: `<SOCIAL_HUB_PUBLIC_URL>/api/social-hub/oauth/callback`.
Open `/api/social-hub/oauth/start/<network>` logged in as Robert. One Meta login connects every Page and its Instagram. Tokens: `data/social-hub/tokens.enc` (AES-256-GCM, git-ignored).

## Redes KONG (`server/kong-social*.ts`, off without `KONG_SOCIAL_ENABLED=true`)
The factory's team for KONG's own pages. It reads KONG's public agenda, fills the week (three videos a day for Instagram, YouTube and Facebook, two flyer photos for Facebook, and TikTok's own pieces), and waits for the owner. His yes is tied to a hash of text, title, file, networks and hour; any change voids it. Approved pieces go to this queue once (`createdBy: factory:redes-kong`). TikTok is never sent by the API: he programs it in TikTok Studio. Real videos and songs are only the files that he uploads. No AI. A file is deleted when its piece is rejected, a day after it stops, or after the reading of the seventh day.
