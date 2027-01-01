import { classifyDriveSetsError, driveMediaUrl, withStreamErrorBody, DriveScopeInsufficientError, hasDriveReadScope, parseByteRange, setsFolderId, toSetVideo } from "../server/social-hub/drive-sets";
import test from "node:test";
import assert from "node:assert/strict";
import { validateSocialPost } from "@shared/social-hub";
import { memorySocialHubStore, SocialHub } from "../server/social-hub/scheduler";
import { SocialPublishError } from "../server/social-hub/providers";

const creds = { get: async (network: any, accountId: string) => ({ network, accountId, accessToken: "t" }) };
const base = { brand: "kong", caption: "hola", mediaKind: "video" as const, mediaUrls: ["https://x/v.mp4"], targets: [{ network: "instagram" as const, accountId: "1" }, { network: "tiktok" as const, accountId: "2" }] };

test("validation flags missing media and subreddit", () => {
  assert.ok(validateSocialPost({ ...base, mediaKind: "none", mediaUrls: [], createdBy: "robert" }).some((p) => p.includes("instagram")));
  assert.ok(validateSocialPost({ ...base, mediaKind: "none", mediaUrls: [], targets: [{ network: "reddit", accountId: "u" }], createdBy: "robert" }).some((p) => p.includes("subreddit")));
});

test("agent posts wait for approval; robert posts are scheduled", () => {
  const hub = new SocialHub({ store: memorySocialHubStore(), credentials: creds });
  assert.equal(hub.create({ ...base, createdBy: "factory:marketing" }).status, "pending_approval");
  assert.equal(hub.create({ ...base, createdBy: "robert", publishAt: "2026-01-01T00:00:00Z" }).status, "scheduled");
});

test("publishing is off unless enabled", async () => {
  const hub = new SocialHub({ store: memorySocialHubStore(), credentials: creds });
  const p = hub.create({ ...base, createdBy: "robert" });
  await assert.rejects(hub.publishNow(p.id));
});

test("runDue publishes, retries retryable errors, marks partial", async () => {
  let ig = 0;
  const hub = new SocialHub({
    store: memorySocialHubStore(), credentials: creds, publishingEnabled: true, now: () => new Date("2026-02-01T00:00:00Z"),
    providers: {
      instagram: { network: "instagram", publish: async () => { if (++ig < 2) throw new SocialPublishError("instagram", "500"); return { externalId: "ig1" }; } },
      tiktok: { network: "tiktok", publish: async () => { throw new SocialPublishError("tiktok", "bad", false); } },
    },
  });
  hub.create({ ...base, createdBy: "robert", publishAt: "2026-01-31T23:00:00Z" });
  const [done] = await hub.runDue();
  assert.equal(done.status, "partially_published");
  assert.equal(done.results[0].externalId, "ig1");
  assert.equal(done.results[0].attempts, 2);
  assert.equal(done.results[1].attempts, 1);
});

test("best time is in the future on the hour", () => {
  const now = new Date("2026-02-01T10:07:00Z");
  const hub = new SocialHub({ store: memorySocialHubStore(), credentials: creds, now: () => now });
  const at = hub.bestTime(["tiktok"]);
  assert.ok(at > now && at.getMinutes() === 0);
});

test("collectMetrics stores snapshots and analytics aggregates latest per post", async () => {
  const hub = new SocialHub({
    store: memorySocialHubStore(), credentials: creds, publishingEnabled: true, now: () => new Date("2026-02-01T00:00:00Z"),
    providers: { instagram: { network: "instagram", publish: async () => ({ externalId: "ig9" }) }, tiktok: { network: "tiktok", publish: async () => ({ externalId: "7400000000000000009" }) } },
    fetchImpl: (async (url: string) => new Response(JSON.stringify(
      String(url).includes("tiktok") ? { data: { videos: [{ id: "7400000000000000009", view_count: 100, like_count: 10, comment_count: 1, share_count: 2 }] } }
        : { data: [{ name: "views", values: [{ value: 50 }] }, { name: "likes", values: [{ value: 5 }] }] },
    ), { status: 200 })) as any,
  });
  hub.create({ ...base, createdBy: "robert", publishAt: "2026-01-31T00:00:00Z" });
  await hub.runDue();
  const r = await hub.collectMetrics();
  assert.equal(r.collected, 2);
  const a = hub.analytics();
  assert.equal(a.byNetwork.tiktok.views, 100);
  assert.equal(a.byNetwork.instagram.likes, 5);
  assert.equal(a.topPosts[0].network, "tiktok");
});

test("oauth: auth url has state+pkce, callback stores encrypted token, store resolves by handle", async () => {
  const { hydrateSocialHub, memoryBackend, kvFlush } = await import("../server/social-hub/persist");
  const backend = memoryBackend();
  await hydrateSocialHub(["state", "tokens"], backend);
  Object.assign(process.env, { SOCIAL_HUB_TOKEN_KEY: "k".repeat(32), SOCIAL_HUB_PUBLIC_URL: "https://ops.example", SH_TIKTOK_CLIENT_KEY: "ck", SH_TIKTOK_CLIENT_SECRET: "cs" });
  const { buildAuthUrl, completeOAuth, oauthCredentialStore } = await import("../server/social-hub/oauth");
  const url = new URL(buildAuthUrl("tiktok"));
  assert.equal(url.searchParams.get("client_key"), "ck");
  assert.ok(url.searchParams.get("code_challenge"));
  const f = (async (u: string) => new Response(JSON.stringify(String(u).includes("token") ? { access_token: "PLAIN_TOKEN_x", refresh_token: "RT", expires_in: 86400 } : { data: { user: { open_id: "oid_kong", username: "kongnightlife", display_name: "KONG" } } }), { status: 200 })) as any;
  const rows = await completeOAuth(url.searchParams.get("state")!, "code", f);
  assert.equal(rows[0].accountId, "oid_kong"); assert.equal(rows[0].label, "@kongnightlife");
  await kvFlush();
  const persisted = await backend.read("tokens");
  assert.ok(persisted && !persisted.includes("PLAIN_TOKEN_x"), "token is persisted encrypted");
  const store = oauthCredentialStore({ get: async () => null }, f);
  assert.equal((await store.get("tiktok", "@kongnightlife"))?.accessToken, "PLAIN_TOKEN_x");
  await assert.rejects(completeOAuth(url.searchParams.get("state")!, "code", f));

  // "Redeploy": fresh memory, same database → tokens and queue survive.
  const { persistentSocialHubStore } = await import("../server/social-hub/scheduler");
  persistentSocialHubStore().save({ posts: [], metrics: [{ network: "x", accountId: "1", capturedAt: "2026-01-01T00:00:00Z" }] });
  await kvFlush();
  await hydrateSocialHub(["state", "tokens"], backend);
  assert.equal((await store.get("tiktok", "kongnightlife"))?.accessToken, "PLAIN_TOKEN_x");
  assert.equal(persistentSocialHubStore().load().metrics.length, 1);
});

test("tiktok reuses the clippers app credentials when SH_TIKTOK_* is unset", async () => {
  const { oauthConfigured, buildAuthUrl } = await import("../server/social-hub/oauth");
  const saved = { ...process.env };
  delete process.env.SH_TIKTOK_CLIENT_KEY; delete process.env.SH_TIKTOK_CLIENT_SECRET;
  Object.assign(process.env, { TIKTOK_CLIENT_KEY: "clippers_ck", TIKTOK_CLIENT_SECRET: "clippers_cs", SOCIAL_HUB_PUBLIC_URL: "https://ops.example" });
  assert.equal(oauthConfigured("tiktok"), true);
  assert.equal(new URL(buildAuthUrl("tiktok")).searchParams.get("client_key"), "clippers_ck");
  process.env = saved;
});

test("social hub oauth callback is reachable without a browser session (state-protected)", async () => {
  const { isPublicApiPath } = await import("../server/user-context");
  assert.equal(isPublicApiPath("/api/social-hub/oauth/callback"), true);
  assert.equal(isPublicApiPath("/api/social-hub/oauth/start/facebook"), false);
  assert.equal(isPublicApiPath("/api/social-hub/connections"), false);
});

test("a failed database write is reported, never confirmed as saved", async () => {
  const { hydrateSocialHub, kvSet, kvFlushOrThrow, kvStatus } = await import("../server/social-hub/persist");
  await hydrateSocialHub(["state", "tokens"], { async read() { return null; }, async write() { throw new Error("db down"); }, async claim() { throw new Error("db down"); }, async swap() { throw new Error("db down"); } });
  kvSet("tokens", "x");
  await assert.rejects(kvFlushOrThrow(), /db down/);
  assert.equal(kvStatus().lastWriteError?.key, "tokens");
});

test("tiktok label falls back to display name when username is not granted", async () => {
  const { hydrateSocialHub, memoryBackend } = await import("../server/social-hub/persist");
  await hydrateSocialHub(["state", "tokens"], memoryBackend());
  Object.assign(process.env, { SOCIAL_HUB_TOKEN_KEY: "k".repeat(32), SOCIAL_HUB_PUBLIC_URL: "https://ops.example", SH_TIKTOK_CLIENT_KEY: "ck", SH_TIKTOK_CLIENT_SECRET: "cs" });
  const { buildAuthUrl, completeOAuth } = await import("../server/social-hub/oauth");
  const url = new URL(buildAuthUrl("tiktok"));
  assert.ok(url.searchParams.get("scope")!.includes("user.info.profile"));
  const f = (async (u: string) => new Response(JSON.stringify(
    String(u).includes("oauth/token") ? { access_token: "PLAIN_TOKEN_x", open_id: "oid_br", expires_in: 86400 }
      : String(u).includes("username") ? { error: { code: "scope_not_authorized" } }
      : { data: { user: { open_id: "oid_br", display_name: "Black Room" } } },
  ), { status: 200 })) as any;
  const rows = await completeOAuth(url.searchParams.get("state")!, "code", f);
  assert.deepEqual([rows[0].accountId, rows[0].label], ["oid_br", "Black Room"]);
});

test("uploads: only images/videos, served by id with byte ranges", async () => {
  const { memoryMediaStore, saveUpload, mediaRange, readMedia, mediaMaxBytes, MediaRejected } = await import("../server/social-hub/media");
  const store = memoryMediaStore();
  await assert.rejects(saveUpload(store, Buffer.from("x"), "text/html", "a.html"), MediaRejected);
  const out = await saveUpload(store, Buffer.from("0123456789"), "video/mp4", "clip.mp4");
  assert.equal(out.kind, "video");
  assert.match(out.id, /^[A-Za-z0-9_-]{24}\.mp4$/);
  const head = (await store.head(out.id))!, read = async (range?: string) => { const asked = mediaRange(head.bytes, range)!; let text = ""; for await (const part of readMedia(store, head, asked.start, asked.end)) text += part; return [asked.status, text]; };
  assert.deepEqual([await read(), await read("bytes=2-5"), await read("bytes=-3"), await read("bytes=8-")], [[200, "0123456789"], [206, "2345"], [206, "789"], [206, "89"]]);
  assert.equal(mediaRange(10, "bytes=10-12"), null);
  await assert.rejects(saveUpload(store, Buffer.from("12345"), "video/mp4", "x", 4), MediaRejected); await assert.rejects(saveUpload(store, Buffer.alloc(0), "video/mp4", "x"), MediaRejected);
  assert.deepEqual([undefined, "50", "nothing", "0", "999999"].map((mb) => mediaMaxBytes(mb) / 1048576), [200, 50, 200, 200, 300], "there is always a limit");
});

test("NY time conversion survives a disabled calendar and scheduled reads stay offline", async () => {
  const { METRICOOL_DISABLED } = await import("../shared/metricool-offline.mjs");
  const { zonedToIso, metricoolScheduled } = await import("../server/social-hub/metricool-calendar");
  assert.equal(zonedToIso("2026-11-25T11:00:00", "America/New_York"), "2026-11-25T16:00:00.000Z");
  assert.equal(zonedToIso("2026-07-01T11:00:00", "America/New_York"), "2026-07-01T15:00:00.000Z");
  const rows = [
    { id: 1, publicationDate: { dateTime: "2026-11-25T11:00:00", timezone: "America/New_York" }, text: "a", providers: [{ network: "tiktok", status: "PENDING" }] },
    { id: 2, publicationDate: { dateTime: "2026-11-25T12:00:00", timezone: "America/New_York" }, text: "b", draft: true, providers: [] },
    { id: 3, publicationDate: { dateTime: "2026-11-25T13:00:00", timezone: "America/New_York" }, text: "c", providers: [{ network: "facebook", status: "PUBLISHED" }] },
  ];
  let reads = 0;
  const f = async () => { reads++; return Response.json({ data: rows }); };
  const out = await metricoolScheduled(new Date("2026-11-25"), new Date("2026-11-26"), { token: "tttttttttttttt", userId: "1", fetcher: f });
  if (METRICOOL_DISABLED) {
    assert.equal(reads, 0);
    assert.deepEqual(out, { items: [], errors: ["METRICOOL_DISABLED"], configured: false });
  } else {
    assert.ok(out.items.length >= 1 && out.items.every((i) => i.id === "1"));
  }
});

test("agent API rejects missing or short tokens and accepts the configured one", async () => {
  const { registerSocialHubRoutes } = await import("../server/social-hub/routes");
  const routes: Record<string, any[]> = {};
  const app: any = { get: (p: string, ...h: any[]) => { routes["GET " + p] = h; }, post: (p: string, ...h: any[]) => { routes["POST " + p] = h; } };
  const hub: any = { list: () => [], metricsSince: () => [{ network: "facebook", externalId: "1" }] };
  registerSocialHubRoutes(app, { hub: () => hub, isOwner: () => false, media: { put: async () => {}, get: async () => null } });
  const call = async (auth?: string) => {
    let status = 200, body: any;
    const res: any = { status(c: number) { status = c; return res; }, json(b: any) { body = b; return res; }, set() { return res; } };
    await routes["GET /social-hub-agent/metrics"].at(-1)({ headers: auth ? { authorization: auth } : {}, query: {} }, res);
    return { status, body };
  };
  process.env.SOCIAL_HUB_AGENT_TOKEN = "short";
  assert.equal((await call("Bearer short")).status, 401);
  process.env.SOCIAL_HUB_AGENT_TOKEN = "a".repeat(40);
  assert.equal((await call()).status, 401);
  assert.equal((await call("Bearer " + "b".repeat(40))).status, 401);
  const ok = await call("Bearer " + "a".repeat(40));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.length, 1);
});

test("token endpoint 400 (bare Bad Request) is reported as drive_auth_failed", () => {
  const e = Object.assign(new Error("Bad Request"), { status: 400, config: { url: "https://oauth2.googleapis.com/token" }, response: { status: 400, data: { error: "invalid_grant", error_description: "Token has been expired or revoked." } } });
  const c = classifyDriveSetsError(e);
  assert.equal(c.code, "drive_auth_failed");
  assert.equal(c.status, 503);
  assert.match(c.upstream!, /invalid_grant/);
  assert.match(c.hint, /GOOGLE_DRIVE_REFRESH_TOKEN/);
});
test("missing connector and folder errors get specific codes", () => {
  assert.equal(classifyDriveSetsError(new Error("Google Drive is not connected. Open /api/google-drive/auth")).code, "drive_not_connected");
  assert.equal(classifyDriveSetsError(Object.assign(new Error("File not found: x"), { code: 404 })).code, "drive_folder_not_found");
  assert.equal(classifyDriveSetsError(Object.assign(new Error("Insufficient"), { code: 403 })).code, "drive_permission_denied");
  assert.equal(classifyDriveSetsError(Object.assign(new Error("Bad Request"), { code: 400 })).code, "drive_bad_request");
  assert.equal(classifyDriveSetsError(new Error("ID de Drive inválido.")).status, 400);
});

test("drive sets: env folder overrides the default and ranges are parsed for 9 GB files", () => {
  const prev = process.env.BLACKROOM_SETS_DRIVE_FOLDER_ID;
  process.env.BLACKROOM_SETS_DRIVE_FOLDER_ID = " 1RyEEx3TguPkatHuf2TZtDEM1TOPqQ6f_ ";
  assert.equal(setsFolderId(), "1RyEEx3TguPkatHuf2TZtDEM1TOPqQ6f_");
  if (prev === undefined) delete process.env.BLACKROOM_SETS_DRIVE_FOLDER_ID; else process.env.BLACKROOM_SETS_DRIVE_FOLDER_ID = prev;
  const size = 9_206_831_749;
  assert.deepEqual(parseByteRange("bytes=8000000000-", size), { start: 8_000_000_000, end: size - 1 });
  assert.deepEqual(parseByteRange("bytes=0-99", size), { start: 0, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-100", size), { start: size - 100, end: size - 1 });
  assert.equal(parseByteRange(undefined, size), null);
  assert.equal(parseByteRange("bytes=9999999999-", size), "invalid");
});

test("drive sets: drive.file-only token is reported as drive_scope_insufficient with re-auth hint", () => {
  assert.equal(hasDriveReadScope(["https://www.googleapis.com/auth/drive.file"]), false);
  assert.equal(hasDriveReadScope(["https://www.googleapis.com/auth/drive.readonly"]), true);
  assert.equal(hasDriveReadScope(["https://www.googleapis.com/auth/drive"]), true);
  assert.equal(hasDriveReadScope(null), true);
  const c = classifyDriveSetsError(new DriveScopeInsufficientError(["https://www.googleapis.com/auth/drive.file"]));
  assert.equal(c.code, "drive_scope_insufficient");
  assert.match(c.hint, /\/api\/google-drive\/auth/);
  const g = Object.assign(new Error("Request had insufficient authentication scopes."), { code: 403, response: { status: 403, data: { error: { errors: [{ reason: "insufficientPermissions" }] } } } });
  assert.equal(classifyDriveSetsError(g).code, "drive_scope_insufficient");
});

test("drive sets: shortcuts to videos resolve to their target; other files are skipped", () => {
  assert.deepEqual(toSetVideo({ id: "s1", name: "SET.mp4", mimeType: "application/vnd.google-apps.shortcut", shortcutDetails: { targetId: "t1", targetMimeType: "video/mp4" } }),
    { id: "t1", name: "SET.mp4", size: null, createdTime: null });
  assert.equal(toSetVideo({ id: "s2", name: "doc", mimeType: "application/vnd.google-apps.shortcut", shortcutDetails: { targetId: "t2", targetMimeType: "application/pdf" } }), null);
  assert.equal(toSetVideo({ id: "x", name: "a.mp4", mimeType: "video/mp4", size: "9600000000" })!.size, 9600000000);
});

test("driveMediaUrl targets googleapis with acknowledgeAbuse and rejects bad IDs", () => {
  assert.equal(driveMediaUrl("1mJ6NKJHjYdB5KXDeV2F3nns-sbENK7sO"), "https://www.googleapis.com/drive/v3/files/1mJ6NKJHjYdB5KXDeV2F3nns-sbENK7sO?alt=media&acknowledgeAbuse=true&supportsAllDrives=true");
  assert.throws(() => driveMediaUrl("../x?y"));
});

test("withStreamErrorBody reads a streamed Google error so the real reason is classified", async () => {
  const { Readable } = await import("node:stream");
  const body = JSON.stringify({ error: { code: 403, message: "This file has been identified as malware or spam", errors: [{ reason: "cannotDownloadAbusiveFile" }] } });
  const e: any = Object.assign(new Error("Request failed with status code 403"), { status: 403, response: { status: 403, data: Readable.from([Buffer.from(body)]) } });
  const out = await withStreamErrorBody(e);
  const c = classifyDriveSetsError(out);
  assert.match(c.upstream || "", /cannotDownloadAbusiveFile/);
});

// ---- Black Room agent working copies in Drive ----
import { agentUploadMetadata, isAgentUpload, AGENT_UPLOAD_PROP, NotAgentUploadError } from "../server/social-hub/drive-sets";

test("agent working copies are marked in Drive and manual sets are not", () => {
  const meta = agentUploadMetadata("RYZIO - DJ Set / Black Room [yt-aaaaaaaaaa1]", "aaaaaaaaaa1");
  assert.equal(meta.name, "RYZIO - DJ Set Black Room [yt-aaaaaaaaaa1].mp4");
  assert.deepEqual(meta.parents, [setsFolderId()]);
  assert.deepEqual(meta.appProperties, { [AGENT_UPLOAD_PROP]: "1", youtubeVideoId: "aaaaaaaaaa1" });
  assert.throws(() => agentUploadMetadata("x", "not-a-video-id!"));
  const agent = toSetVideo({ id: "a1", name: "x.mp4", mimeType: "video/mp4", appProperties: meta.appProperties })!;
  assert.equal(agent.agentUploaded, true);
  assert.equal(agent.youtubeVideoId, "aaaaaaaaaa1");
  const manual = toSetVideo({ id: "m1", name: "SET RYZIO.mp4", mimeType: "video/mp4" })!;
  assert.equal(manual.agentUploaded, undefined);
  assert.equal(isAgentUpload({ appProperties: { other: "1" } }), false);
  // A shortcut to a marked file is still a person's choice: never an agent upload.
  assert.equal(toSetVideo({ id: "s1", name: "SET.mp4", mimeType: "application/vnd.google-apps.shortcut", appProperties: meta.appProperties, shortcutDetails: { targetId: "t1", targetMimeType: "video/mp4" } })!.agentUploaded, undefined);
  const c = classifyDriveSetsError(new NotAgentUploadError());
  assert.equal(c.status, 409);
  assert.equal(c.code, "drive_not_agent_upload");
});

test("youtube: reuses the Drive Google client, own callback + scopes, per-channel token", async () => {
  const { hydrateSocialHub, memoryBackend } = await import("../server/social-hub/persist");
  await hydrateSocialHub(["state", "tokens"], memoryBackend());
  const saved = { ...process.env };
  delete process.env.SH_GOOGLE_CLIENT_ID; delete process.env.SH_GOOGLE_CLIENT_SECRET; delete process.env.SOCIAL_HUB_PUBLIC_URL; delete process.env.PUBLIC_APP_URL;
  Object.assign(process.env, { GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsec", SOCIAL_HUB_TOKEN_KEY: "k".repeat(32) });
  try {
    const { oauthConfigured, oauthMissing, buildAuthUrl, completeOAuth, loadTokens, oauthRedirectUri } = await import("../server/social-hub/oauth");
    assert.equal(oauthConfigured("youtube"), true);
    assert.deepEqual(oauthMissing("youtube"), []);
    assert.equal(oauthRedirectUri("youtube", "https://robplanner.replit.app"), "https://robplanner.replit.app/api/social-hub/youtube/oauth/callback");
    process.env.SOCIAL_HUB_PUBLIC_URL = "https://robertwebsites.com/";
    const url = new URL(buildAuthUrl("youtube", "https://ignored.example"));
    assert.equal(url.searchParams.get("client_id"), "gid");
    assert.equal(url.searchParams.get("redirect_uri"), "https://robertwebsites.com/api/social-hub/youtube/oauth/callback");
    assert.equal(url.searchParams.get("scope"), "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly");
    assert.equal(url.searchParams.get("access_type"), "offline");
    const state = url.searchParams.get("state")!;
    const calls: string[] = [];
    const f = (async (u: string, init?: any) => {
      calls.push(String(u));
      if (String(u).includes("oauth2.googleapis.com/token")) {
        assert.equal(new URLSearchParams(init.body).get("redirect_uri"), "https://robertwebsites.com/api/social-hub/youtube/oauth/callback");
        return new Response(JSON.stringify({ access_token: "YT_AT", refresh_token: "YT_RT", expires_in: 3600 }));
      }
      return new Response(JSON.stringify({ items: [{ id: "UCbr", snippet: { title: "Black Room Radio", customUrl: "@blackroomradio" } }] }));
    }) as any;
    // A YouTube state cannot be redeemed through the wrong callback.
    await assert.rejects(completeOAuth(state, "c", f, "tiktok" as any));
    const st2 = new URL(buildAuthUrl("youtube")).searchParams.get("state")!;
    const rows = await completeOAuth(st2, "c", f, "youtube");
    assert.equal(rows[0].label, "Black Room Radio (@blackroomradio)");
    const yt = loadTokens().find((t) => t.network === "youtube")!;
    assert.equal(yt.refreshToken, "YT_RT");
    assert.ok(calls.some((c) => c.includes("youtube/v3/channels?part=snippet&mine=true")));
  } finally { process.env = saved; }
});

test("youtube callback is public (state-protected)", async () => {
  const { isPublicApiPath } = await import("../server/user-context");
  assert.equal(isPublicApiPath("/api/social-hub/youtube/oauth/callback"), true);
});

test("youtube publisher: resumable Shorts upload with #Shorts and clear quota error codes", async () => {
  const { youtubeProvider, youtubeShortsMeta, YoutubePublishError } = await import("../server/social-hub/providers");
  const post: any = { id: "p", caption: "Ryzio en Black Room", mediaKind: "video", mediaUrls: ["https://x/clip.mp4"], targets: [], results: [] };
  const target: any = { network: "youtube", accountId: "UCbr", options: { title: "Ryzio en Black Room" } };
  const meta = youtubeShortsMeta(post, target);
  assert.match(meta.snippet.title, /#Shorts$/); assert.match(meta.snippet.description, /#Shorts/);
  assert.ok(meta.snippet.title.length <= 100);
  const seen: any[] = [];
  const ok = (async (u: string, init?: any) => {
    seen.push({ u: String(u), init });
    if (u === "https://x/clip.mp4") return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "video/mp4" } });
    if (String(u).includes("uploadType=resumable")) return new Response("", { status: 200, headers: { location: "https://upload.session/1" } });
    return new Response(JSON.stringify({ id: "vid123" }));
  }) as any;
  const out = await youtubeProvider.publish(post, target, { network: "youtube", accountId: "UCbr", accessToken: "AT" }, ok);
  assert.equal(out.externalId, "vid123"); assert.equal(out.url, "https://youtube.com/shorts/vid123");
  assert.equal(seen[2].u, "https://upload.session/1"); assert.equal(seen[2].init.method, "PUT");
  for (const reason of ["quotaExceeded", "uploadLimitExceeded"]) {
    const bad = (async (u: string) => u === "https://x/clip.mp4" ? new Response(new Uint8Array([1])) : new Response(JSON.stringify({ error: { code: 403, message: "x", errors: [{ reason }] } }), { status: 403 })) as any;
    await assert.rejects(youtubeProvider.publish(post, target, { network: "youtube", accountId: "UCbr", accessToken: "AT" }, bad), (e: any) => e instanceof YoutubePublishError && e.code === reason && e.retryable === false && e.message.includes(reason));
  }
});

test("youtube scheduler: max 3 Shorts per channel per day (dailyCapReached)", async () => {
  const day = "2026-12-02T18:00:00.000Z";
  const store = memorySocialHubStore();
  let uploads = 0;
  const hub = new SocialHub({ store, publishingEnabled: true, credentials: { get: async (n, a) => ({ network: n, accountId: a, accessToken: "t" }) },
    providers: { youtube: { network: "youtube", publish: async () => ({ externalId: `v${++uploads}` }) } } } as any);
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) {
    const p = hub.create({ brand: "blackroom", caption: "c #Shorts", mediaKind: "video", mediaUrls: ["https://x/v.mp4"], targets: [{ network: "youtube", accountId: "UCbr", options: { title: "t" } }], publishAt: day, createdBy: "robert" } as any);
    ids.push(p.id);
  }
  for (const id of ids) await hub.publishNow(id).catch(() => undefined);
  assert.equal(uploads, 3);
  const last = hub.list().find((p) => p.id === ids[3])!;
  assert.equal(last.status, "failed");
  assert.match(last.results[0].error!, /dailyCapReached/);
});

test("posts past expiresAt are cancelled, not published in a burst; posts without it are unchanged", async () => {
  let now = new Date("2026-02-01T00:00:00Z");
  const sent: string[] = [];
  const publish = (network: any) => ({ network, publish: async (p: any) => { sent.push(p.caption); now = new Date(now.getTime() + 40 * 60_000); return { externalId: "1" }; } });
  const store = memorySocialHubStore();
  const make = (publishingEnabled: boolean) => new SocialHub({ store, credentials: creds, publishingEnabled, now: () => now, autoApproveBrands: ["clips"], providers: { instagram: publish("instagram"), tiktok: publish("tiktok") } });
  const off = make(false);
  const targets = [{ network: "tiktok" as const, accountId: "2" }];
  const add = (caption: string, publishAt: string, expiresAt?: string, brand = "clips") => off.create({ ...base, brand, targets, caption, publishAt, expiresAt, createdBy: "office:x" });
  const old = [1, 2, 3].map((i) => add(`old${i}`, `2026-02-01T0${i}:00:00Z`, `2026-02-01T0${i + 1}:00:00Z`));
  const waiting = add("waiting", "2026-02-01T01:00:00Z", "2026-02-01T02:00:00Z", "other");
  add("plain", "2026-02-01T01:00:00Z");
  const near = add("near", "2026-02-02T00:00:00Z", "2026-02-02T01:00:00Z");
  const slow = add("slow", "2026-02-02T00:10:00Z", "2026-02-02T00:30:00Z");
  now = new Date("2026-02-02T00:10:00Z");
  assert.throws(() => off.approve(waiting.id), /venci/);
  await assert.rejects(make(true).publishNow(old[0].id), /venci/);
  const hub = make(true);
  await hub.runDue();
  assert.deepEqual(sent, ["plain", "near"]);
  for (const p of [...old, waiting, slow]) assert.equal(hub.get(p.id)!.status, "cancelled");
  assert.equal(hub.get(old[0].id)!.results[0].error, "expired");
  assert.equal(hub.get(near.id)!.status, "published");
  assert.ok(validateSocialPost({ ...base, targets, publishAt: "2026-02-02T00:00:00Z", expiresAt: "2026-02-01T00:00:00Z", createdBy: "x" }).length);
});

test("two files arriving at the same time are both kept, also behind one that stalls; only what is held in memory takes turns", async () => {
  const { memoryMediaStore, receiveUpload, oneUpload, MediaRejected } = await import("../server/social-hub/media");
  const { PassThrough } = await import("node:stream");
  const store = memoryMediaStore(), coming = () => Object.assign(new PassThrough(), { headers: { "content-type": "video/mp4" } });
  const slow = coming(), quick = coming();
  slow.write(Buffer.from("aaaa"));
  const first = receiveUpload(store, slow as never, "a.mp4"), second = receiveUpload(store, quick as never, "b.mp4");
  quick.end(Buffer.from("bb"));
  const b = await second; assert.ok(b.id, "the second does not wait for the first");
  slow.end(Buffer.from("cc")); const a = await first;
  assert.deepEqual([(await store.head(a.id))?.bytes, (await store.head(b.id))?.bytes], [6, 2]);
  let free = () => {}; const song = oneUpload(coming() as never, () => new Promise<void>((resolve) => { free = resolve; }));
  await assert.rejects(oneUpload(coming() as never, async () => undefined), MediaRejected); free(); await song;
  assert.equal(await oneUpload(coming() as never, async () => "ok"), "ok");
});
