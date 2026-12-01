import test from "node:test";
import assert from "node:assert/strict";
import { addDays, backoffMs, chunkRanges, driveErrorReason, isRetryableDrive, clipsOnDay, describeBadReply, pickSetSource, redactBearer, withHttpInput, djsOnCooldown, pickDrops, planSetDays, type CloudState } from "../script/blackroom-cloud-clips";

const st = (dj: string, days: string[]): CloudState => ({ failures: {}, sets: { a: { name: dj, dj, processedAt: "", clips: days.map((day, i) => ({ postId: `p${i}`, publishAt: "", day, duration: 30, offset: 0 })) } } });

test("cloud clips never repeat a DJ within 15 days", () => {
  const s = st("Mau", ["2026-12-01"]);
  assert.equal(djsOnCooldown(s, "2026-12-10").has("mau"), true);
  assert.equal(djsOnCooldown(s, "2026-12-16").has("mau"), false);
  assert.equal(planSetDays(s, "MAU", "2026-12-05"), null);
  assert.deepEqual(planSetDays(s, "Other", "2026-12-05"), ["2026-12-05", "2026-12-21", "2027-01-06"]);
});

test("cloud clips spread one set over different days", () => {
  const days = planSetDays({ sets: {}, failures: {} }, "X", "2026-12-01")!;
  assert.equal(new Set(days).size, days.length);
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(clipsOnDay(st("A", ["2026-12-01", "2026-12-01"]), "2026-12-01"), 2);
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
