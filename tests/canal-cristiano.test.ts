import assert from "node:assert/strict";
import test from "node:test";
import { channelAccounts, copyFor, freeSlots, orderParts, parseNetworks, pickTimes, reconcile, DEFAULT_TIMES } from "../script/canal-cristiano";
import { youtubeDailyCap } from "../server/social-hub/scheduler";

const own = [
  { network: "youtube", accountId: "UCcanal", label: "Caminando con Dios (@caminandoconDios175)" },
  { network: "facebook", accountId: "999", label: "Caminando con Dios" },
  { network: "tiktok", accountId: "open-1", label: "@caminandocondios97" },
];
const blackRoom = [
  { network: "youtube", accountId: "UCi__qHBfHLlYg0fu86BUA8g", label: "Black Room (@blackroom_us)" },
  { network: "facebook", accountId: "1290355464151585", label: "Black Room" },
];

test("only the channel's own accounts are chosen, never another brand's", () => {
  const ok = channelAccounts([...blackRoom, ...own], ["youtube", "facebook", "tiktok"]);
  assert.deepEqual(ok.missing, []);
  assert.equal(ok.found.facebook!.accountId, "999");
  assert.deepEqual(channelAccounts(blackRoom, ["youtube", "facebook"]).missing, ["youtube", "facebook"]);
  // A pinned id cannot point at Black Room either.
  assert.deepEqual(channelAccounts(blackRoom, ["facebook"], { facebook: "1290355464151585" }).missing, ["facebook"]);
  assert.deepEqual(channelAccounts([own[1], { ...own[1], accountId: "1000" }], ["facebook"]).missing, ["facebook"]);
  assert.throws(() => parseNetworks("youtube,x"), /x/);
});

test("Mateo goes first, chapters and parts in order", () => {
  const p = (id: string, libro: string, cap: number, parte: number) => ({ id, libro, cap, parte });
  assert.deepEqual(orderParts([p("e1", "enoc", 1, 1), p("m2", "mateo", 2, 1), p("m1b", "mateo", 1, 2), p("m1a", "mateo", 1, 1)], ["mateo", "enoc"]).map((x) => x.id), ["m1a", "m1b", "m2", "e1"]);
});

test("captions accept a per-network override and need text", () => {
  const part = { id: "mateo-01-p01", libro: "mateo", cap: 1, parte: 1, de_partes: 5, titulo: "Una familia" };
  const captions = { "mateo-01-p01": { caption: "general", tiktok: "corto", youtube: { title: "T" } } };
  assert.equal(copyFor(captions, part, "tiktok")!.caption, "corto");
  assert.deepEqual(copyFor(captions, part, "youtube"), { caption: "general", title: "T" });
  assert.equal(copyFor(captions, part, "facebook")!.title, "Mateo 1 (1/5): Una familia");
  assert.equal(copyFor({}, part, "facebook"), null);
});

test("five New York slots a day, future only, taken ones skipped", () => {
  const now = new Date("2026-12-26T11:45:00Z"); // 06:45 in New York
  const all = freeSlots({ parts: {} }, now, DEFAULT_TIMES, 2);
  assert.equal(all.length, 9); // 07:00 today is less than 30 minutes away
  assert.equal(all[0], "2026-12-26T15:00:00.000Z");
  const next = freeSlots({ parts: { a: { postId: "1", publishAt: all[0], networks: [] } } }, now, DEFAULT_TIMES, 2);
  assert.equal(next.includes(all[0]), false);
  assert.deepEqual(pickTimes(DEFAULT_TIMES, 3), ["07:00", "13:00", "20:00"]);
});

test("a queued part is remembered even if the ledger was not saved", () => {
  const l = reconcile({ parts: {} }, [{ id: "p1", status: "published", publishAt: "2026-12-26T15:00:00.000Z", targets: [{ network: "youtube", options: { partId: "mateo-01-p01" } }] }]);
  assert.equal(l.parts["mateo-01-p01"].status, "published");
});

test("the YouTube cap is raised only for the listed channel", () => {
  assert.equal(youtubeDailyCap("UCcanal", "UCcanal=5"), 5);
  assert.equal(youtubeDailyCap("UCotro", "UCcanal=5"), 3);
  assert.equal(youtubeDailyCap("UCcanal", ""), 3);
});
