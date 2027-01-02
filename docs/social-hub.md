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

Kinds of video (`server/kong-social-formats.ts`): animated flyer, still photo made for a song, short loop, hook first, real video of the club, and a list of three nights. Each week has a bit of each, spread over hours, clubs and days; a still photo goes to YouTube or Facebook only with the owner's song file. Each network is judged apart with the readings of the first day: with 6 measured posts in 42 days and 1.2 times better, a kind only "seems" better and takes half of the slots. To win it needs 14 posts on both sides and a difference larger than luck (a rank test). The winner then takes about three of every four slots; the rest keeps trying the others, and a former winner comes back after three weeks. Only after both YouTube and Facebook have a winner are the text and the hour tried, one at a time. Views always count; time watched, shares and clicks count only where the network gives them for every kind that is compared. What is missing is unknown, never 0.

What the owner posts by hand in TikTok or Instagram counts once he pastes its link (`POST items/:id/tiktok-link` or `instagram-link`); its numbers are read through the connected account. Videos that he publishes himself from the Social Hub on KONG's accounts count as real videos. `POST formats` changes the kind of pieces that still wait for him; approved ones are never touched, and the new file needs a new yes.

`KONG_STARTS` holds the first day of a network: nothing is planned, asked for or sent there before. TikTok's own file is at most 3.6 MB (two passes, 1080x1920, 30 frames), because the browser where he uploads it takes 3.8 MB; the other networks keep the master.

**General videos and the agenda of the week.** A video that the owner uploads as "Video general de la noche" (`POST /api/kong-social/clips/upload?general=1&venue=<where it was filmed>`, or the same choice under "Mis videos"; column `kong_social_clips.general`, made at start) belongs to no event. The place is kept for him and is never published. It only goes under the format `week`: "THIS WEEK IN MIAMI" with three to five real nights of KONG between that hour and the Sunday, each in another club, with the guestlist only of the nights that have one open. It is one more format that is tried and measured, at most once a day and three times a week in each network (also when it wins), and no video comes back in a network until all of them went out there. In a week that was filled before the videos arrived (`server/kong-social-week.ts`), up to three per network take the place of plain pieces that are still free: waiting without a yes, or with the standing one and only for somebody to put them in the app by hand. Nothing that is in the queue, tapped, edited, scheduled, about a guestlist or a real video is touched. If the queue already has the three videos of a day for YouTube and Facebook, Facebook alone gets one more at 19:00, only on a day with fewer than five posts there.

The agenda has five looks (`kong_social_items.design`: `list`, `one`, `ask`, `days`, `strip`), shared out equally in each network; a video never repeats its look in a network until all five went out with it. `/week` answers `designs`: which one is winning, only once all five have at least six measured posts, each post against what is normal for an agenda in its network. These pieces keep the sound of their own video (`media.sound = "own"`): no other song is put on them, on Instagram they go out by themselves, and the list for TikTok says "Ya lleva su música: no añadir canción". TikTok's file is at most 12 seconds and, when it has to be made smaller, 720x1280.

When a network says something about the music, the piece becomes `failed` with the reason and is never sent again. Facebook (`copyright_check_information`) and YouTube (`rejectionReason`, `regionRestriction`) are read with the numbers, every six hours. Instagram is asked before it publishes (`copyright_check_status`, only for this team): with a match the Reel does not go out. TikTok, and a Reel posted by hand, do not say it through their API.

"Publicar solo" is the owner's standing yes. It is off until he switches it on in his own session on the Redes KONG screen (`POST auto`); no environment value, agent or key can do it, and every order is kept with who and when (`kong_social_auto`). While it is on, a piece of this team gets its yes by itself (`approved_by = standing`) only if: its words are exactly the templates' for those nights, every rule passes, KONG confirmed the event less than half an hour ago, he has not changed it, a real video is one that he reviewed, its file is the one that was made, the account is connected, it fits in the day, and there are at least two hours left. The guard before sending stays the same and also looks at whether the yes still holds. Switching it off takes those pieces back; "Parar todo" (`POST stop`) also takes back what he approved himself. `GET tiktok` lists what has to be scheduled in TikTok by hand. Posts of other brands or agents are held as before.

When a file cannot be made, the visit stops making files (the next one would fail too) and that piece is tried again after 5 minutes, 15 minutes and then every hour until near its hour; a restart in the middle does not count as a try. With "Publicar solo" on, the office's card is blocked and the owner gets one message through the CEO alert gate when nothing is queued for 24 hours, files keep failing, or the last three posts did not go out, and one more when it is over.

An open guestlist is news (`server/kong-social-guestlists.ts`). Every quarter of an hour the small list of open guestlists is asked for; when there is a new one the whole agenda is read, the pieces of that night that have not gone out are made again to say it, and it takes the next good place of each network from the plain piece that matters least. Three or more of the same kind go together in a list. Nothing that the owner approved with a tap, changed or scheduled is altered: there the guestlist has its own piece. While none is open, no text speaks of guestlists. On Instagram half of the pieces go by themselves without a song and half wait for him to add the DJ's song; both halves are compared apart.
