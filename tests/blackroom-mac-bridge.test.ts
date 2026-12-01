import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import {
  BRIDGE_STATE_KEY, CLIPS_STATE_KEY, DEFAULT_SCHEDULE, findDevice, hashToken, isOnline, newDeviceToken, normalizeBridgeState, processedIds,
  registerBlackRoomBridgeRoutes, renderInstaller, sanitizeHeartbeat, validateSchedule, installCommand,
} from "../server/social-hub/blackroom-bridge";
import { agentUploadMetadata, toSetVideo, MAC_BRIDGE_SOURCE } from "../server/social-hub/drive-sets";
import { isPublishDay, macBridgeActive, macBridgeSets, planSetDays, publishPlan, rollToPublishDay } from "../script/blackroom-cloud-clips";
// @ts-ignore plain .mjs worker (runs on the Mac without a build step)
import * as worker from "../script/blackroom-mac-bridge.mjs";

const ID = "aaaaaaaaaa1";

async function server(opts: { owner?: boolean; seed?: Record<string, string> } = {}) {
  const kv = new Map<string, string>(Object.entries(opts.seed || {}));
  const sessions: any[] = [];
  const app = express();
  app.use(express.json());
  registerBlackRoomBridgeRoutes(app, {
    isOwner: () => opts.owner !== false,
    ready: async () => undefined,
    load: async (k) => kv.get(k) ?? null,
    save: async (k, v) => { kv.set(k, v); },
    uploadSession: (async (input: any) => { sessions.push(input); return { uploadUrl: "https://www.googleapis.com/upload/drive/v3/files?upload_id=x", name: input.name, folderId: "f" }; }) as any,
    scriptDir: path.resolve("script"),
  });
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const call = async (method: string, p: string, body?: unknown, token?: string) => {
    const r = await fetch(`${base}${p}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* text */ }
    return { status: r.status, json, text };
  };
  return { kv, sessions, call, close: () => srv.close() };
}

test("schedule validation: days, HH:MM times, posts per day bounded by times", () => {
  assert.deepEqual(validateSchedule({ days: [5, 1, 1], times: ["21:00", "12:00"], perDay: 2 }), { days: [1, 5], times: ["12:00", "21:00"], perDay: 2, timezone: "America/New_York" });
  assert.throws(() => validateSchedule({ days: [], times: ["12:00"] }));
  assert.throws(() => validateSchedule({ days: [1], times: ["25:00"] }));
  assert.throws(() => validateSchedule({ days: [1], times: ["12:00"], perDay: 3 }));
  assert.deepEqual(normalizeBridgeState(null).clips.schedule, DEFAULT_SCHEDULE);
});

test("device tokens: only the hash is stored, revoked tokens never match", () => {
  const token = newDeviceToken();
  assert.match(token, /^brb_[A-Za-z0-9_-]{40,}$/);
  const s = normalizeBridgeState({ devices: [{ id: "d1", name: "Mac", tokenHash: hashToken(token), createdAt: "", lastSeenAt: null, revokedAt: null, heartbeat: null }] });
  assert.equal(findDevice(s, token)?.id, "d1");
  assert.equal(findDevice(s, `${token}x`), null);
  assert.equal(JSON.stringify(s).includes(token), false);
  s.devices[0].revokedAt = "2026-12-01T00:00:00Z";
  assert.equal(findDevice(s, token), null);
});

test("online comes from a recent heartbeat; shutdown heartbeat marks offline", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const d = { lastSeenAt: "2026-12-01T11:59:00Z", revokedAt: null, heartbeat: { phase: "downloading" } as any };
  assert.equal(isOnline(d, now), true);
  assert.equal(isOnline({ ...d, lastSeenAt: "2026-12-01T11:50:00Z" }, now), false);
  assert.equal(isOnline({ ...d, heartbeat: { phase: "offline" } as any }, now), false);
});

test("heartbeat is sanitised: no URLs, tokens or bearer values reach the panel", () => {
  const hb = sanitizeHeartbeat({ phase: "uploading", lastError: "PUT https://www.googleapis.com/upload/x?upload_id=SECRET Bearer abc brb_secretsecret", current: { videoId: ID, title: "t", bytesDone: 5, bytesTotal: 10 }, queue: [{ videoId: "bad" }, { videoId: ID, title: "x" }] });
  assert.equal(hb.phase, "uploading");
  assert.ok(!/SECRET|abc|secretsecret/.test(hb.lastError!));
  assert.deepEqual(hb.queue, [{ videoId: ID, title: "x" }]);
  assert.equal(sanitizeHeartbeat({ phase: "hack" }).phase, "idle");
});

test("processed ids combine the bridge ledger and the cloud clips ledger", () => {
  const s = normalizeBridgeState({ processed: { bbbbbbbbbb2: { title: "", at: "" } } });
  assert.deepEqual(processedIds(s, { youtube: { [ID]: {} }, sets: { "yt:ccccccccc_3": {}, drive1: { youtubeId: "dddddddddd4" } } }), ["bbbbbbbbbb2", "ccccccccc_3", "dddddddddd4", ID].sort());
});

test("routes: owner creates a device, Mac heartbeats, uploads once, marks done; pause is respected", async () => {
  const h = await server({ seed: { [CLIPS_STATE_KEY]: JSON.stringify({ youtube: { zzzzzzzzzz9: {} }, sets: {} }) } });
  try {
    const created = await h.call("POST", "/api/blackroom-bridge/devices", { name: "MacBook" });
    assert.equal(created.status, 200);
    const token = created.json.token;
    assert.match(created.json.installCommand, /^curl -fsSL http:\/\/127\.0\.0\.1:\d+\/blackroom-bridge\/install\.sh \| bash$/);
    assert.equal(h.kv.get(BRIDGE_STATE_KEY)!.includes(token), false);

    assert.equal((await h.call("POST", "/blackroom-bridge-agent/heartbeat", {}, "brb_wrongwrongwrongwrongwrongwrongwrongwrong")).status, 401);
    const hb = await h.call("POST", "/blackroom-bridge-agent/heartbeat", { phase: "downloading", current: { videoId: ID, title: "RYZIO", bytesDone: 1, bytesTotal: 2 } }, token);
    assert.equal(hb.status, 200);
    assert.equal(hb.json.paused, false);
    assert.deepEqual(hb.json.processed, ["zzzzzzzzzz9"]);

    const st = await h.call("GET", "/api/blackroom-bridge/status");
    assert.equal(st.json.bridge.online, true);
    assert.equal(st.json.bridge.device.heartbeat.phase, "downloading");
    assert.equal(JSON.stringify(st.json).includes("tokenHash"), false);

    assert.equal((await h.call("POST", "/blackroom-bridge-agent/upload-session", { youtubeVideoId: "zzzzzzzzzz9", name: "x", size: 10 }, token)).status, 409);
    const up = await h.call("POST", "/blackroom-bridge-agent/upload-session", { youtubeVideoId: ID, name: "RYZIO [yt-x].mp4", size: 10, publishedAt: "2026-11-30T00:00:00Z" }, token);
    assert.equal(up.status, 200);
    assert.equal(h.sessions[0].source, MAC_BRIDGE_SOURCE);
    assert.equal((await h.call("POST", "/blackroom-bridge-agent/done", { youtubeVideoId: ID, title: "RYZIO" }, token)).status, 400);
    assert.equal((await h.call("POST", "/blackroom-bridge-agent/done", { youtubeVideoId: ID, title: "RYZIO", driveId: "drive_file_1" }, token)).status, 200);
    assert.equal((await h.call("POST", "/blackroom-bridge-agent/upload-session", { youtubeVideoId: ID, name: "x", size: 10 }, token)).status, 409);
    assert.ok((await h.call("POST", "/blackroom-bridge-agent/heartbeat", {}, token)).json.processed.includes(ID));

    const paused = await h.call("POST", "/api/blackroom-bridge/control", { agent: "bridge", action: "pause" });
    assert.equal(paused.json.bridge.paused, true);
    assert.equal((await h.call("POST", "/blackroom-bridge-agent/heartbeat", {}, token)).json.paused, true);
    assert.equal((await h.call("POST", "/blackroom-bridge-agent/upload-session", { youtubeVideoId: "eeeeeeeeee5", name: "x", size: 10 }, token)).status, 423);
    await h.call("POST", "/api/blackroom-bridge/control", { agent: "bridge", action: "start" });
    assert.equal((await h.call("POST", "/blackroom-bridge-agent/heartbeat", {}, token)).json.paused, false);

    const sched = await h.call("POST", "/api/blackroom-bridge/schedule", { days: [1, 3, 5], times: ["13:00", "19:00"], perDay: 2 });
    assert.deepEqual(sched.json.clips.schedule.days, [1, 3, 5]);
    assert.equal((await h.call("POST", "/api/blackroom-bridge/schedule", { days: [1], times: ["13:00"], perDay: 4 })).status, 400);
    assert.equal((await h.call("POST", "/api/blackroom-bridge/control", { agent: "clips", action: "pause" })).json.clips.paused, true);

    const id = st.json.bridge.devices[0].id;
    await h.call("POST", `/api/blackroom-bridge/devices/${id}/revoke`);
    assert.equal((await h.call("POST", "/blackroom-bridge-agent/heartbeat", {}, token)).status, 401);
  } finally { h.close(); }
});

test("routes: non-owners cannot control; installer and worker are public and carry no secret", async () => {
  const h = await server({ owner: false });
  try {
    assert.equal((await h.call("GET", "/api/blackroom-bridge/status")).status, 403);
    assert.equal((await h.call("POST", "/api/blackroom-bridge/devices", {})).status, 403);
    const sh = await h.call("GET", "/blackroom-bridge/install.sh");
    assert.equal(sh.status, 200);
    assert.ok(!sh.text.includes("__BLACKROOM_HUB_URL__"));
    assert.match(sh.text, /HUB="http:\/\/127\.0\.0\.1:\d+"/);
    assert.match(sh.text, /read -rs TOKEN < \/dev\/tty/);
    assert.match(sh.text, /com\.blackroom\.mac-bridge/);
    assert.match(sh.text, /RunAtLoad/);
    assert.match(sh.text, /uninstall/);
    const js = await h.call("GET", "/blackroom-bridge/worker.mjs");
    assert.equal(js.status, 200);
    assert.match(js.text, /cookies-from-browser/);
  } finally { h.close(); }
});

test("installer template only accepts a plain hub URL", () => {
  assert.throws(() => renderInstaller("x", "https://a.com/$(rm)"));
  assert.equal(renderInstaller("H=__BLACKROOM_HUB_URL__", "https://robertwebsites.com"), "H=https://robertwebsites.com");
  assert.equal(installCommand("https://robertwebsites.com"), "curl -fsSL https://robertwebsites.com/blackroom-bridge/install.sh | bash");
});

test("drive: Mac bridge copies are marked and read back", () => {
  const meta = agentUploadMetadata("RYZIO [yt-aaaaaaaaaa1]", ID, { source: MAC_BRIDGE_SOURCE, publishedAt: "2026-11-30T10:00:00Z" });
  assert.equal(meta.appProperties.blackroomSource, "mac-bridge");
  const v = toSetVideo({ id: "f1", name: "x.mp4", mimeType: "video/mp4", appProperties: meta.appProperties })!;
  assert.equal(v.source, "mac-bridge");
  assert.equal(v.youtubePublishedAt, "2026-11-30T10:00:00.000Z");
  assert.equal(agentUploadMetadata("x", ID, { source: "other" }).appProperties.blackroomSource, undefined);
});

test("cloud clips follow the office schedule and pick up Mac bridge sets once", () => {
  const plan = publishPlan({ clips: { schedule: { days: [1, 3], times: ["19:00", "13:00", "21:00"], perDay: 2 } } });
  assert.deepEqual(plan, { days: [1, 3], times: ["13:00", "19:00"] });
  assert.equal(isPublishDay(plan, "2026-11-30"), true); // Monday
  assert.equal(isPublishDay(plan, "2026-12-01"), false);
  assert.equal(rollToPublishDay(plan, "2026-12-01"), "2026-12-02");
  for (const d of planSetDays({ sets: {}, failures: {} }, "X", "2026-11-30", 3, plan)!) assert.equal(isPublishDay(plan, d), true);
  assert.equal(publishPlan(null).times.length, 4);
  assert.equal(macBridgeActive({ devices: [{ revokedAt: null }] }), true);
  assert.equal(macBridgeActive({ devices: [{ revokedAt: "x" }] }), false);
  const files = [
    { id: "f1", name: "a", size: 1, agentUploaded: true, source: "mac-bridge", youtubeVideoId: ID },
    { id: "f2", name: "b", size: 1, agentUploaded: true, source: "mac-bridge", youtubeVideoId: "bbbbbbbbbb2" },
    { id: "f3", name: "c", size: 1, agentUploaded: true, youtubeVideoId: "cccccccccc3" },
    { id: "f4", name: "d", size: 1 },
  ];
  assert.deepEqual(macBridgeSets(files, { sets: {}, youtube: { bbbbbbbbbb2: { title: "", dj: "", processedAt: "" } } }).map((f) => f.id), ["f1"]);
  assert.deepEqual(macBridgeSets(files, { sets: { [`yt:${ID}`]: {} as any }, youtube: {} }).map((f) => f.id), ["f2"]);
});

test("worker: own channel only, oldest first, never a processed id, resumable yt-dlp, browser cookies", () => {
  const xml = `<feed><entry><yt:videoId>${ID}</yt:videoId><yt:channelId>${worker.CHANNEL_ID}</yt:channelId><title>A &amp; B</title><published>2026-11-02T00:00:00Z</published></entry>
<entry><yt:videoId>bbbbbbbbbb2</yt:videoId><yt:channelId>UCother</yt:channelId><title>x</title></entry>
<entry><yt:videoId>cccccccccc3</yt:videoId><yt:channelId>${worker.CHANNEL_ID}</yt:channelId><title>C</title><published>2026-11-01T00:00:00Z</published></entry></feed>`;
  const v = worker.parseFeed(xml);
  assert.deepEqual(v.map((x: any) => x.id), [ID, "cccccccccc3"]);
  assert.equal(v[0].title, "A & B");
  assert.deepEqual(worker.pickQueue(v, []).map((x: any) => x.id), ["cccccccccc3", ID]);
  assert.deepEqual(worker.pickQueue(v, ["cccccccccc3"]).map((x: any) => x.id), [ID]);
  const args = worker.downloadArgs(ID, "/tmp/dl", "safari");
  assert.ok(args.includes("--continue"));
  assert.ok(!args.includes("--force-overwrites"));
  assert.deepEqual(args.slice(args.indexOf("--cookies-from-browser"), args.indexOf("--cookies-from-browser") + 2), ["--cookies-from-browser", "safari"]);
  assert.ok(!args.includes("--cookies"));
  assert.throws(() => worker.cookieArgs("netscape"));
  assert.throws(() => worker.metaArgs("bad", "chrome"));
  assert.equal(worker.classifyFailure("Sign in to confirm you’re not a bot"), "YOUTUBE_BLOCKED");
  assert.equal(worker.classifyFailure("could not find chrome cookies database"), "COOKIES_UNREADABLE");
});

test("worker: resumes Drive uploads from the server offset and never logs secrets", () => {
  assert.equal(worker.resumeOffset(308, "bytes=0-33554431"), 33554432);
  assert.equal(worker.resumeOffset(308, null), 0);
  assert.equal(worker.resumeOffset(201, null), "done");
  assert.equal(worker.resumeOffset(404, null), null);
  assert.deepEqual(worker.chunks(10, 4, 4), [[4, 7], [8, 9]]);
  assert.equal(worker.UPLOAD_CHUNK % (256 * 1024), 0);
  const tok = "brb_abcdefghijklmnopqrstuvwxyz0123456789";
  const out = worker.redact(`PUT https://www.googleapis.com/upload/drive/v3/files?upload_id=XYZ Bearer ${tok} SAPISID=secretcookie; ok https://www.youtube.com/watch?v=${ID}`, [tok]);
  assert.ok(!/XYZ|abcdefghij|secretcookie/.test(out));
  assert.ok(out.includes(`https://www.youtube.com/watch?v=${ID}`));
  assert.equal(worker.driveName("A/B", ID), `A B [yt-${ID}].mp4`);
});

test("installer: launchd agent auto-starts, token read hidden, config is owner-only", async () => {
  const sh = await readFile("script/blackroom-mac-bridge-install.sh", "utf8");
  assert.match(sh, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(sh, /<key>KeepAlive<\/key><true\/>/);
  assert.match(sh, /chmod 600 "\$DIR\/config.json"/);
  assert.ok(!/echo[^\n]*\$TOKEN/.test(sh), "the token is never echoed");
  assert.match(sh, /main "\$@"\s*$/);
});
