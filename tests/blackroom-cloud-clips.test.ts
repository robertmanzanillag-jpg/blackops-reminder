import test from "node:test";
import assert from "node:assert/strict";
import { addDays, clipsOnDay, describeBadReply, withHttpInput, djsOnCooldown, pickDrops, planSetDays, type CloudState } from "../script/blackroom-cloud-clips";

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
