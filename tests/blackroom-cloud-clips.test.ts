import test from "node:test";
import assert from "node:assert/strict";
import { addDays, backoffMs, chunkRanges, driveErrorReason, isRetryableDrive, clipsOnDay, describeBadReply, pickSetSource, redactBearer, withHttpInput, djsOnCooldown, pickDrops, planSetDays, parseSetDj, isDownloadQuotaError, runOutcome, trashProcessedEnabled, adoptOrphanPosts, cloudRenderArgs, type CloudState } from "../script/blackroom-cloud-clips";

const st = (dj: string, days: string[]): CloudState => ({ failures: {}, sets: { a: { name: dj, dj, processedAt: "", clips: days.map((day, i) => ({ postId: `p${i}`, publishAt: "", day, duration: 30, offset: 0 })) } } });

test("cloud clips never repeat a DJ within 15 days", () => {
  const s = st("Mau", ["2026-12-01"]);
  assert.equal(djsOnCooldown(s, "2026-12-10").has("mau"), true);
  assert.equal(djsOnCooldown(s, "2026-12-16").has("mau"), false);
  assert.equal(planSetDays(s, "MAU", "2026-12-05"), null);
  assert.deepEqual(planSetDays(s, "Other", "2026-12-05"), ["2026-12-05", "2026-12-06", "2026-12-07"]);
});

test("cloud clips spread one set over different days", () => {
  const days = planSetDays({ sets: {}, failures: {} }, "X", "2026-12-01")!;
  assert.equal(new Set(days).size, days.length);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(clipsOnDay(st("A", ["2026-12-01", "2026-12-01"]), "2026-12-01"), 2);
});

test("15-day rule is between sets of a DJ; a full day pushes the clip to the next day", () => {
  const s = st("Mau", ["2026-12-02", "2026-12-02", "2026-12-02", "2026-12-02"]);
  assert.deepEqual(planSetDays(s, "Other", "2026-12-02", 3, { days: [0, 1, 2, 3, 4, 5, 6], times: ["12:00", "15:00", "18:00", "21:00"] }), ["2026-12-03", "2026-12-04", "2026-12-05"]);
  assert.equal(planSetDays(s, "Mau", "2026-12-16"), null);
  assert.ok(planSetDays(s, "Mau", "2026-12-17"));
});

test("cloud clips pick distinct drops away from intro and end", () => {
  const samples = Array.from({ length: 1200 }, (_, t) => ({ timeSeconds: t, rmsDb: [300, 700, 1000].includes(t) ? -5 : -30 }));
  const drops = pickDrops(samples, 1200, 3);
  assert.equal(drops.length, 3);
  for (const d of drops) assert.ok(d > 60);
  const sorted = [...drops].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i] - sorted[i - 1] >= 180);
});

test("cloud clips report status, path and content-type for a non-JSON reply", () => {
  const h = (m: Record<string, string>) => ({ get: (n: string) => m[n.toLowerCase()] ?? null });
  const html = describeBadReply("GET", "/social-hub-agent/state/blackroom-cloud", { status: 200, headers: h({ "content-type": "text/html; charset=utf-8" }) }, "<!DOCTYPE html><html>");
  assert.match(html, /^GET \/social-hub-agent\/state\/blackroom-cloud -> 200 content-type=text\/html/);
  assert.match(html, /SOCIAL_HUB_URL/);
  const moved = describeBadReply("GET", "/social-hub-agent/accounts", { status: 301, headers: h({ location: "https://www.example.com/x" }) }, "");
  assert.match(moved, /301 content-type=\(none\) location=https:\/\/www\.example\.com\/x/);
});

test("cloud clips read huge sets over HTTP with Range seeks instead of a full download", () => {
  const args = withHttpInput(["-y", "-ss", "120", "-i", "set.mp4", "-t", "30", "out.mp4"], "https://hub/x/sets/abc", "tok");
  assert.deepEqual(args.slice(0, 3), ["-y", "-ss", "120"]);
  assert.ok(args.includes("https://hub/x/sets/abc") && !args.includes("set.mp4"));
  assert.ok(args.includes("Authorization: Bearer tok\r\n"));
  assert.deepEqual(args.slice(-3), ["-t", "30", "out.mp4"]);
});

test("pickSetSource prefers the direct googleapis URL with its short-lived token, else the hub proxy", () => {
  const d = pickSetSource("https://hub.example", "abcdefghij12", "HUB", { url: "https://www.googleapis.com/drive/v3/files/abcdefghij12?alt=media&acknowledgeAbuse=true", accessToken: "ya29.x" });
  assert.deepEqual(d, { url: "https://www.googleapis.com/drive/v3/files/abcdefghij12?alt=media&acknowledgeAbuse=true", token: "ya29.x", direct: true });
  assert.deepEqual(pickSetSource("https://hub.example", "abcdefghij12", "HUB", null), { url: "https://hub.example/social-hub-agent/drive/sets/abcdefghij12", token: "HUB", direct: false });
  // Never send the Google token to a non-Google host.
  assert.equal(pickSetSource("https://hub.example", "abcdefghij12", "HUB", { url: "https://evil.example/x", accessToken: "ya29.x" }).direct, false);
});

test("redactBearer hides tokens echoed by execFile errors", () => {
  const msg = redactBearer("Command failed: ffprobe -headers Authorization: Bearer ya29.SECRET-tok\r\n -i https://x");
  assert.ok(!msg.includes("ya29.SECRET"));
  assert.match(msg, /Bearer \[redacted\]/);
});

test("driveErrorReason surfaces Drive's reason without leaking tokens", () => {
  const body = JSON.stringify({ error: { code: 403, message: "The download quota for this file has been exceeded.", errors: [{ reason: "downloadQuotaExceeded" }] } });
  assert.match(driveErrorReason(403, body), /HTTP 403 reason=downloadQuotaExceeded message=The download quota/);
  assert.doesNotMatch(driveErrorReason(403, "nope Bearer ya29.SECRET"), /SECRET/);
});

test("isRetryableDrive retries rate limits and 5xx, not hard 403s", () => {
  assert.equal(isRetryableDrive(403, "HTTP 403 reason=userRateLimitExceeded"), true);
  assert.equal(isRetryableDrive(429, ""), true);
  assert.equal(isRetryableDrive(503, ""), true);
  assert.equal(isRetryableDrive(403, "HTTP 403 reason=downloadQuotaExceeded"), false);
  assert.equal(isRetryableDrive(403, "HTTP 403 reason=cannotDownloadAbusiveFile"), false);
  assert.ok(backoffMs(0) >= 2000 && backoffMs(10) <= 121_000);
});

test("chunkRanges covers the file exactly and resumes mid-file", () => {
  assert.deepEqual(chunkRanges(10, 0, 4), [[0, 3], [4, 7], [8, 9]]);
  assert.deepEqual(chunkRanges(10, 5, 4), [[5, 8], [9, 9]]);
  const r = chunkRanges(6_000_000_000);
  assert.equal(r[0][0], 0); assert.equal(r.at(-1)![1], 5_999_999_999);
});

test("parseSetDj extracts the DJ from Drive filenames", () => {
  const cases: Array<[string, string]> = [
    ["SET BLACKROOM RADIO RYZIO.mp4", "Ryzio"],
    ["SET ANGEL MORA BR RADIO.mp4", "Angel Mora"],
    ["HERESICKA EDITADO BR.mp4", "Heresicka"],
    ["SET HANNAH BR RADIO X YOUTH.mp4", "Hannah"],
    ["MADTRIM EDITADO BR.mp4", "Madtrim"],
    ["GERARD SET EDITADO BR RADIO.mp4", "Gerard"],
    ["FEDERICO BLANK SET BR RADIO EDITADO.mp4", "Federico Blank"],
    ["WIZZARD SET EDITADO BR RADIO.mp4", "Wizzard"],
    ["SET MORET BR RADIO X YOUTH.mp4", "Moret"],
    [" 01 LUCÍA REINA - DJ SET at Black Room Radio.mp4", "Lucía Reina"],
    ["01 LUCI\u0301A REINA - DJ SET at Black Room Radio.mov", "Lucía Reina"],
  ];
  for (const [file, dj] of cases) assert.equal(parseSetDj(file), dj, file);
});

test("parseSetDj returns empty for noise-only names so the set is skipped", () => {
  for (const f of ["SET BR RADIO.mp4", "SET EDITADO BLACK ROOM RADIO 02.mp4", "", "001.mp4"]) assert.equal(parseSetDj(f), "", f);
});

test("parsed DJ names keep the 15-day rule working across differently named files", () => {
  const s = st(parseSetDj("SET BLACKROOM RADIO RYZIO.mp4"), ["2026-12-01"]);
  assert.equal(planSetDays(s, parseSetDj("RYZIO SET EDITADO BR RADIO.mp4"), "2026-12-05"), null);
});

test("master sets are trashed only with BLACKROOM_CLOUD_TRASH_PROCESSED=true", () => {
  assert.equal(trashProcessedEnabled({}), false);
  assert.equal(trashProcessedEnabled({ BLACKROOM_CLOUD_TRASH_PROCESSED: "1" }), false);
  assert.equal(trashProcessedEnabled({ BLACKROOM_CLOUD_TRASH_PROCESSED: "false" }), false);
  assert.equal(trashProcessedEnabled({ BLACKROOM_CLOUD_TRASH_PROCESSED: "true" }), true);
});

test("run outcome: all sets failing exits 1, download quota is a soft retry-tomorrow", () => {
  assert.equal(isDownloadQuotaError("Drive rechazó la descarga (bytes 0-9): HTTP 403 reason=downloadQuotaExceeded message=x"), true);
  assert.equal(isDownloadQuotaError("HTTP 403 reason=forbidden"), false);
  assert.deepEqual(runOutcome({ attempted: 0, ok: 0, failed: 0, quota: false }), { exitCode: 0, warning: null });
  assert.deepEqual(runOutcome({ attempted: 2, ok: 2, failed: 0, quota: false }), { exitCode: 0, warning: null });
  assert.equal(runOutcome({ attempted: 2, ok: 0, failed: 2, quota: false }).exitCode, 1);
  const partial = runOutcome({ attempted: 2, ok: 1, failed: 1, quota: false });
  assert.equal(partial.exitCode, 0); assert.match(partial.warning!, /1 de 2/);
  const quota = runOutcome({ attempted: 1, ok: 0, failed: 0, quota: true });
  assert.equal(quota.exitCode, 0); assert.match(quota.warning!, /downloadQuotaExceeded/);
});

// ---- YouTube ingestion, multi-network publishing, agent-copy trash ----
import { youtubeDj, trashDecision, networkUseOnDay, clipNetworks, ytKey, CLIP_DONE_STATUSES, UPLOAD_CHUNK_BYTES } from "../script/blackroom-cloud-clips";
import {
  BLACKROOM_YT_CHANNEL_ID, blackRoomAccounts, blackRoomFeedUrls, classifyYtDlpFailure, clipCaption, clipTargets, isOwnChannelVideo, isRunnerBlock,
  missingNetworks, networkCaps, parseYoutubeFeed, selectYoutubeCandidates, shortsTitle, redactYtDlpOutput, stopsYoutubeForRun, ytDlpDownloadArgs, ytDlpFormatSummary, ytDlpListFormatsArgs, ytDlpMetaArgs,
} from "../server/social-hub/blackroom-ingest";
import { NETWORK_CAPABILITIES, validateSocialPost } from "../shared/social-hub";

const entry = (id: string, title: string, channel = BLACKROOM_YT_CHANNEL_ID, published = "2026-11-20T18:00:00+00:00") =>
  `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><yt:channelId>${channel}</yt:channelId><title>${title}</title><published>${published}</published></entry>`;

test("the feed is Black Room's own channel only; entries of any other channel are dropped", () => {
  for (const u of blackRoomFeedUrls()) assert.match(u, /^https:\/\/www\.youtube\.com\/feeds\/videos\.xml\?(playlist_id=UULFi__qHBfHLlYg0fu86BUA8g|channel_id=UCi__qHBfHLlYg0fu86BUA8g)$/);
  const xml = `<feed>${entry("aaaaaaaaaa1", "RYZIO - DJ Set at Black Room Radio &amp; Friends")}${entry("bbbbbbbbbb2", "Someone else", "UCX6OQ3DkcsbYNE6H8uQQuVA")}${entry("aaaaaaaaaa1", "dup")}${entry("bad id", "x")}</feed>`;
  assert.deepEqual(parseYoutubeFeed(xml), [{ id: "aaaaaaaaaa1", title: "RYZIO - DJ Set at Black Room Radio & Friends", publishedAt: "2026-11-20T18:00:00+00:00" }]);
  assert.equal(isOwnChannelVideo({ channel_id: BLACKROOM_YT_CHANNEL_ID }), true);
  assert.equal(isOwnChannelVideo({ channel_id: "UCX6OQ3DkcsbYNE6H8uQQuVA" }), false);
  assert.equal(isOwnChannelVideo(null), false);
});

test("youtubeDj reads the DJ from a channel title", () => {
  assert.equal(youtubeDj("RYZIO - DJ Set at Black Room Radio | Miami"), "Ryzio");
  assert.equal(youtubeDj("Black Room Radio 012 - Lucía Reina"), "Lucía Reina");
  assert.equal(youtubeDj("HANNAH DJ Set at Black Room"), "Hannah");
  assert.equal(youtubeDj("Black Room Radio"), "");
});

test("a YouTube set is never clipped twice and never duplicates a set already in Drive", () => {
  const videos = [
    { id: "aaaaaaaaaa1", title: "RYZIO - DJ Set", publishedAt: "2026-11-20T00:00:00Z" },
    { id: "bbbbbbbbbb2", title: "HANNAH - DJ Set", publishedAt: "2026-11-21T00:00:00Z" },
    { id: "cccccccccc3", title: "Black Room Radio", publishedAt: "2026-11-22T00:00:00Z" },
    { id: "dddddddddd4", title: "MAU - DJ Set", publishedAt: "2026-11-23T00:00:00Z" },
    { id: "eeeeeeeeee5", title: "HANNAH - DJ Set vol 2", publishedAt: "2027-03-01T00:00:00Z" },
  ];
  const ledger = { aaaaaaaaaa1: { title: "RYZIO - DJ Set", dj: "Ryzio", processedAt: "2026-11-21T00:00:00Z" } };
  const { candidates, skipped } = selectYoutubeCandidates(videos, ledger, youtubeDj, [{ dj: "hannah", at: "2026-11-10T00:00:00Z" }]);
  // Hannah's November upload is the set already in Drive; her March one is a new set.
  assert.deepEqual(candidates.map((c) => [c.id, c.dj]), [["dddddddddd4", "Mau"], ["eeeeeeeeee5", "Hannah"]]);
  assert.deepEqual(skipped.map((s) => s.reason), ["YOUTUBE_ALREADY_PROCESSED", "YOUTUBE_DUPLICATE_OF_DRIVE_SET", "YOUTUBE_DJ_UNKNOWN"]);
  // Unknown dates are treated as the same set (never re-clip on doubt).
  assert.equal(selectYoutubeCandidates([videos[4]], {}, youtubeDj, [{ dj: "Hannah", at: null }]).candidates.length, 0);
  assert.equal(ytKey("dddddddddd4"), "yt:dddddddddd4");
});

test("a runner block gets its own reason code so the run falls back to Drive", () => {
  assert.equal(classifyYtDlpFailure("ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies"), "YOUTUBE_BLOCKED_RUNNER");
  assert.equal(classifyYtDlpFailure("ERROR: unable to download video data: HTTP Error 403: Forbidden"), "YOUTUBE_BLOCKED_RUNNER");
  assert.equal(classifyYtDlpFailure("spawn yt-dlp ENOENT"), "YTDLP_MISSING");
  assert.equal(classifyYtDlpFailure("ERROR: [youtube] x: Private video. Sign in if you've been granted access"), "YOUTUBE_VIDEO_UNAVAILABLE");
  assert.equal(classifyYtDlpFailure("ERROR: ffmpeg merge failed"), "YOUTUBE_DOWNLOAD_FAILED");
  assert.equal(isRunnerBlock("YOUTUBE_BLOCKED_RUNNER"), true);
  assert.equal(isRunnerBlock("YTDLP_MISSING"), true);
  assert.equal(isRunnerBlock("YOUTUBE_VIDEO_UNAVAILABLE"), false);
});

test("yt-dlp only ever gets a watch URL built from a valid video id, capped at 1080p", () => {
  const args = ytDlpDownloadArgs("aaaaaaaaaa1", "/tmp/set.mp4");
  assert.equal(args.at(-1), "https://www.youtube.com/watch?v=aaaaaaaaaa1");
  assert.ok(args.includes("--no-playlist") && args.includes("--ignore-config") && args.join(" ").includes("height<=1080"));
  assert.ok(ytDlpMetaArgs("aaaaaaaaaa1").includes("--skip-download"));
  assert.throws(() => ytDlpDownloadArgs("https://evil.example/x", "/tmp/o.mp4"));
  assert.throws(() => ytDlpMetaArgs("--exec=rm"));
  assert.throws(() => ytDlpListFormatsArgs("--exec=rm"));
});

test("yt-dlp metadata step has no format selector and tolerates no-formats; download selector has fallbacks", () => {
  const meta = ytDlpMetaArgs("dLYskXfA59o");
  assert.ok(!meta.includes("-f") && !meta.includes("--format"));
  assert.ok(meta.includes("--ignore-no-formats-error") && meta.includes("--dump-json"));
  assert.ok(meta.includes("--js-runtimes") && meta.includes("deno") && meta.includes("node"));
  const dl = ytDlpDownloadArgs("dLYskXfA59o", "/tmp/set.mp4");
  assert.equal(dl[dl.indexOf("-f") + 1], "bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b");
  assert.equal(dl[dl.indexOf("--merge-output-format") + 1], "mp4");
  assert.ok(ytDlpListFormatsArgs("dLYskXfA59o").includes("--list-formats"));
});

test("'Requested format is not available' is YOUTUBE_FORMAT_UNAVAILABLE, not an unavailable video, and stops YouTube for the run", () => {
  const err = "ERROR: [youtube] dLYskXfA59o: Requested format is not available. Use --list-formats for a list of available formats";
  assert.equal(classifyYtDlpFailure(err), "YOUTUBE_FORMAT_UNAVAILABLE");
  assert.equal(classifyYtDlpFailure("ERROR: [youtube] x: No video formats found!"), "YOUTUBE_FORMAT_UNAVAILABLE");
  assert.equal(classifyYtDlpFailure("ERROR: [youtube] x: Video unavailable. This video is not available"), "YOUTUBE_VIDEO_UNAVAILABLE");
  assert.equal(classifyYtDlpFailure(`${err} Sign in to confirm you're not a bot`), "YOUTUBE_BLOCKED_RUNNER");
  assert.equal(classifyYtDlpFailure("WARNING: [youtube] The provided YouTube account cookies are no longer valid. WARNING: [youtube] Sign in to confirm you’re not a bot. WARNING: No video formats found! WARNING: Requested format is not available"), "YOUTUBE_BLOCKED_RUNNER");
  assert.equal(isRunnerBlock("YOUTUBE_FORMAT_UNAVAILABLE"), false);
  assert.equal(stopsYoutubeForRun("YOUTUBE_FORMAT_UNAVAILABLE"), true);
  assert.equal(stopsYoutubeForRun("YOUTUBE_BLOCKED_RUNNER"), true);
  assert.equal(stopsYoutubeForRun("YOUTUBE_VIDEO_UNAVAILABLE"), false);
});

test("format summary counts streams without URLs; yt-dlp output is redacted for logs", () => {
  const meta = { formats: [
    { format_id: "sb0", vcodec: "none", acodec: "none", url: "https://i.ytimg.com/sb/secret" },
    { format_id: "140", vcodec: "none", acodec: "mp4a.40.2", url: "https://rr1.googlevideo.com/videoplayback?sig=SECRET" },
    { format_id: "137", vcodec: "avc1", acodec: "none", height: 1080, url: "https://rr1.googlevideo.com/videoplayback?sig=SECRET" },
    { format_id: "313", vcodec: "vp9", acodec: "none", height: 2160 },
  ] };
  const s = ytDlpFormatSummary(meta);
  assert.deepEqual({ video: s.video, audio: s.audio, images: s.images, maxHeight: s.maxHeight }, { video: 2, audio: 1, images: 1, maxHeight: 2160 });
  assert.equal(s.ids, "sb0,140,137,313");
  assert.ok(!JSON.stringify(s).includes("SECRET"));
  assert.deepEqual(ytDlpFormatSummary({}), { video: 0, audio: 0, images: 0, maxHeight: 0, ids: "" });
  const red = redactYtDlpOutput("WARNING: x https://rr1.googlevideo.com/videoplayback?sig=SECRET&pot=TOKEN\n ERROR: [youtube] https://www.youtube.com/watch?v=dLYskXfA59o bad");
  assert.ok(!red.includes("SECRET") && !red.includes("TOKEN") && red.includes("[url]") && red.includes("watch?v=dLYskXfA59o"));
});

const ACCOUNTS = [
  { network: "facebook", accountId: "1290355464151585", label: "Black Room" },
  { network: "facebook", accountId: "1251688224688420", label: "Kong" },
  { network: "instagram", accountId: "178414000000", label: "blackroom_us" },
  { network: "tiktok", accountId: "kongnightlife", label: "@kongnightlife" },
  { network: "youtube", accountId: "UCi__qHBfHLlYg0fu86BUA8g", label: "BLACKROOM" },
  { network: "x", accountId: "blackroom", label: "Black Room" },
];

test("clips go to every connected Black Room network, never to another brand's account", () => {
  const connected = blackRoomAccounts(ACCOUNTS);
  assert.deepEqual(Object.keys(connected), ["facebook", "instagram", "youtube"]);
  assert.equal(connected.facebook!.accountId, "1290355464151585");
  assert.deepEqual(missingNetworks(connected), ["tiktok"]);
  const targets = clipTargets(connected, "Ryzio", {}, networkCaps({}), "https://www.youtube.com/watch?v=aaaaaaaaaa1");
  assert.deepEqual(targets.map((t) => t.network), ["facebook", "instagram", "youtube"]);
  assert.equal(targets[2].options!.title, "Ryzio en Black Room #Shorts");
  // The hub accepts the post as built (captions inside each network's limit, YouTube title present).
  assert.deepEqual(validateSocialPost({ brand: "blackroom", caption: "x", mediaKind: "video", mediaUrls: ["https://h/social-hub-media/a.mp4"], targets, createdBy: "office:blackroom-cloud" }), []);
  assert.deepEqual(blackRoomAccounts([]), {});
});

test("per-network daily caps and captions", () => {
  const connected = blackRoomAccounts([...ACCOUNTS, { network: "tiktok", accountId: "blackroom.clipss", label: "clips" }]);
  assert.deepEqual(networkCaps({}), { facebook: 4, instagram: 3, tiktok: 3, youtube: 3 });
  const caps = networkCaps({ BLACKROOM_CLOUD_CAP_TIKTOK: "0", BLACKROOM_CLOUD_CAP_FACEBOOK: "2", BLACKROOM_CLOUD_CAP_YOUTUBE: "nope" });
  assert.deepEqual(caps, { facebook: 2, instagram: 3, tiktok: 0, youtube: 3 });
  assert.deepEqual(clipTargets(connected, "Mau", { facebook: 2, instagram: 2 }, caps).map((t) => t.network), ["instagram", "youtube"]);
  assert.deepEqual(clipTargets(connected, "Mau", { facebook: 2, instagram: 3, youtube: 3 }, caps), []);
  const long = "D".repeat(6000);
  for (const n of ["facebook", "instagram", "tiktok", "youtube"] as const) {
    assert.ok(clipCaption(n, long, "https://www.youtube.com/watch?v=aaaaaaaaaa1").length <= NETWORK_CAPABILITIES[n].maxCaptionChars, n);
    assert.match(clipCaption(n, "Mau"), /Mau en Black Room/);
  }
  assert.match(clipCaption("youtube", "Mau"), /#Shorts/);
  assert.match(clipCaption("tiktok", "Mau"), /#fyp/);
  assert.ok(shortsTitle(long).length <= 100);
});

test("network use per day counts legacy Facebook-only clips", () => {
  const s: CloudState = { failures: {}, sets: {
    old: { name: "A", dj: "A", processedAt: "", clips: [{ postId: "1", publishAt: "", day: "2026-12-01", duration: 30, offset: 0 }] },
    "yt:aaaaaaaaaa1": { name: "B", dj: "B", processedAt: "", clips: [{ postId: "2", publishAt: "", day: "2026-12-01", duration: 30, offset: 0, networks: ["facebook", "tiktok"] }] },
  } };
  assert.deepEqual(networkUseOnDay(s, "2026-12-01"), { facebook: 2, tiktok: 1 });
  assert.deepEqual(clipNetworks(s.sets.old.clips[0]), ["facebook"]);
  assert.ok(CLIP_DONE_STATUSES.includes("partially_published") && !CLIP_DONE_STATUSES.includes("failed"));
  assert.equal(UPLOAD_CHUNK_BYTES % (256 * 1024), 0);
});

test("only the agent's own working copy is trashed; Robert's manual sets stay unless the flag is on", () => {
  assert.deepEqual(trashDecision("yt:aaaaaaaaaa1", { youtubeId: "aaaaaaaaaa1", driveId: "driveCopy12345", agentUploaded: true }, false), { decision: "agent-copy", driveId: "driveCopy12345" });
  // YouTube set whose Drive upload was skipped: nothing to trash, and the yt: key is never used as a Drive id.
  assert.deepEqual(trashDecision("yt:aaaaaaaaaa1", { youtubeId: "aaaaaaaaaa1" }, true), { decision: "keep", driveId: null });
  assert.deepEqual(trashDecision("manualDriveId123", {}, false), { decision: "keep", driveId: null });
  assert.deepEqual(trashDecision("manualDriveId123", {}, true), { decision: "manual-master", driveId: "manualDriveId123" });
});

test("orphan hub posts count for the calendar and the DJ cooldown", () => {
  const s: CloudState = { sets: {}, failures: {} };
  const posts = [{ id: "p1", status: "scheduled", publishAt: "2026-12-02T17:00:00.000Z", caption: "DR.K en Black Room 🔊\n#blackroom", targets: [{ network: "facebook" }] }, { id: "p2", status: "cancelled", publishAt: "2026-12-02T17:00:00.000Z", caption: "X en Black Room" }];
  assert.equal(adoptOrphanPosts(s, posts), 1);
  assert.equal(clipsOnDay(s, "2026-12-02"), 1);
  assert.equal(djsOnCooldown(s, "2026-12-10").has("dr.k"), true);
  assert.equal(adoptOrphanPosts(s, posts), 0);
});

test("cloud clips render at 3 Mb/s so a 60 s clip fits the hub upload", () => {
  const a = cloudRenderArgs(["-c:v", "libx264", "-b:v", "8M", "-maxrate", "8M", "-bufsize", "10M", "out.mp4"]);
  assert.deepEqual(a, ["-c:v", "libx264", "-b:v", "3M", "-maxrate", "3M", "-bufsize", "6M", "out.mp4"]);
});
