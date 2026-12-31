import assert from "node:assert/strict";
import test from "node:test";
import { kongPlaceOf, KONG_PLACE_MARGIN_MS } from "../server/kong-incident-place";
import { kongCameBack, runKongTechTeam, kongTechNamespace, type KongTechDeps } from "../server/kong-tech-team";
import { createKongRepairBridge, KONG_REPAIR_REPOSITORY, repairKey, type KongRepairPayload } from "../server/kong-repair-bridge";
import { KONG_TECH_TARGETS, kongTechRepairText, parseKongTechState } from "../shared/kong-tech-team";
import { randomUUID } from "node:crypto";

const T0 = Date.parse("2026-12-30T15:00:00Z"), HALF = 30 * 60_000, iso = (at: number) => new Date(at).toISOString();
const error = (over: object = {}, evidence: object = {}): KongRepairPayload => ({ company: "kong", repository: KONG_REPAIR_REPOSITORY, sourceTaskId: "task", errorId: "error", fingerprint: "a".repeat(64), generation: 1, summary: "x", regressionScenario: "unsupported", reportedAt: iso(T0 + 60_000),
  evidence: { route: "/api/venues", httpMethod: "GET", httpStatus: 500, errorClass: "TypeError", message: "x is undefined", locations: [{ filePath: "server/exampleList.ts", lineNumber: 7 }], ...evidence }, ...over }) as KongRepairPayload;
const card = (payload: KongRepairPayload) => ({ key: repairKey(payload), payload, status: "queued" as const });
const incident = (over: object = {}) => ({ target: "venues", kind: "caido", openedAt: iso(T0), lastSeenAt: iso(T0 + HALF), evidence: [{ at: iso(T0), code: "HTTP_500", ms: 1, bytes: 0 }], ...over }) as Parameters<typeof kongPlaceOf>[0];
const found = (payload: KongRepairPayload, row = incident()) => !!kongPlaceOf(row, [card(payload)]);

test("the same route, at the same time and with the same answer: KONG's own error gives the place", () => {
  assert.equal(found(error()), true); assert.equal(found(error({}, { route: "/API/venues/?market=x" })), true); assert.equal(found(error({ reportedAt: iso(T0 - KONG_PLACE_MARGIN_MS) })), true);
  assert.equal(found(error({}, { httpStatus: undefined })), true);
});
test("anything that is not clearly the same is not chosen", () => {
  for (const [why, payload] of Object.entries({ route: error({}, { route: "/api/venues/7" }), "no route": error({}, { route: undefined }), "no place": error({}, { locations: [] }), method: error({}, { httpMethod: "POST" }), answer: error({}, { httpStatus: 404 }), before: error({ reportedAt: iso(T0 - KONG_PLACE_MARGIN_MS - 1) }), after: error({ reportedAt: iso(T0 + HALF + KONG_PLACE_MARGIN_MS + 1) }), own: error({ sourceTaskId: "vigilante:venues:caido" }) })) assert.equal(found(payload), false, why);
  for (const row of [incident({ kind: "lento" }), incident({ kind: "pesado" }), incident({ target: "site" }), incident({ target: "js" }), incident({ target: "events" })]) assert.equal(found(error(), row), false);
  const other = error({ errorId: "two", fingerprint: "b".repeat(64) }, { locations: [{ filePath: "server/other.ts", lineNumber: 7 }] });
  assert.equal(kongPlaceOf(incident(), [card(error()), card(other)]), null, "two places: guessing is not allowed");
  assert.equal(kongPlaceOf(incident(), [card(error()), card(error({ generation: 2, reportedAt: iso(T0 + 120_000) }))])?.payload.generation, 2, "the same place twice is one place");
});
test("in a round: the incident follows KONG's repair and opens no second one; without it, it says that a person has to look", async () => {
  const run = async (withError: boolean) => {
    const rows = new Map<string, string>(); let now = T0; const store = { read: async (key: string) => rows.get(key) ?? null, transact: async (key: string, change: (raw: string | null) => Promise<string>) => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; } };
    const bridge = createKongRepairBridge({ owner: "o", store, now: () => now, createHandoff: async () => { throw Error("no issues here"); }, readProof: async () => { throw Error("unused"); }, readPaidState: async () => "unavailable" });
    if (withError) { const payload = error(); await bridge.receive({ schemaVersion: "1", eventType: "software_repair_request", eventId: randomUUID(), correlationId: "task:1", taskId: "task", issuedAt: iso(now), expiresAt: iso(now + 300_000), nonce: randomUUID(), idempotencyKey: repairKey(payload), payload }); }
    const deps: KongTechDeps = { owner: "o", store, now: () => now, env: { KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_TEAM_REPAIRS_ENABLED: "true" }, bridge: async () => bridge,
      watch: async () => ({ at: now, skipped: [], sha: "a".repeat(40), checks: KONG_TECH_TARGETS.map(target => ({ target: target.id, ok: target.id !== "venues", ms: target.baseMs, bytes: target.baseBytes || 1000, code: target.id === "venues" ? "HTTP_500" : null })) }) };
    for (let index = 0; index < 3; index++) { await runKongTechTeam(deps); now += HALF; }
    return { entries: (await bridge.view()).entries, incident: parseKongTechState(rows.get(kongTechNamespace("o"))!).incidents[0] };
  };
  const known = await run(true); assert.equal(known.entries.length, 1); assert.equal(known.incident.repair!.key, known.entries[0].key); assert.equal(known.incident.repair!.state, "queued");
  const blind = await run(false); assert.equal(blind.entries.length, 1); assert.ok(blind.entries[0].payload.sourceTaskId.startsWith("vigilante:")); assert.deepEqual(blind.entries[0].payload.evidence!.locations, []);
  assert.match(kongTechRepairText("blocked_insufficient_evidence"), /lo tiene que ver una persona/);
});
test("repaired and checked, but failing again: it says that it came back, never that it is fixed", async () => {
  const at = (minutes: number) => iso(T0 + minutes * 60_000), entry = { status: "verified", verifiedAt: at(10) }; assert.equal(kongCameBack({ open: true, lastSeenAt: at(20) }, entry), true); assert.equal(kongCameBack({ open: true, lastSeenAt: at(5) }, entry), false, "checked after the last failure"); assert.equal(kongCameBack({ open: false, lastSeenAt: at(20) }, entry), false); assert.equal(kongCameBack({ open: true, lastSeenAt: at(20) }, { status: "queued" }), false); assert.equal(kongCameBack({ open: true, lastSeenAt: at(20) }, { status: "verified" }), true);
  const rows = new Map<string, string>(); let now = T0, broken = true; const store = { read: async (key: string) => rows.get(key) ?? null, transact: async (key: string, change: (raw: string | null) => Promise<string>) => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; } }, payload = error(), known = { ...card(payload), status: "verified", receivedAt: iso(T0), verifiedAt: at(35), prNumber: 7 };
  const deps = { owner: "o", store, now: () => now, env: { KONG_TECH_TEAM_ENABLED: "true" }, bridge: async () => ({ view: async () => ({ entries: [known] }), receive: async () => { throw Error("unused"); } }), watch: async () => ({ at: now, skipped: [], sha: "a".repeat(40), checks: KONG_TECH_TARGETS.map(target => ({ target: target.id, ok: target.id !== "venues" || !broken, ms: target.baseMs, bytes: target.baseBytes || 1000, code: target.id === "venues" && broken ? "HTTP_500" : null })) }) } as unknown as KongTechDeps;
  const state = async () => { await runKongTechTeam(deps); now += HALF; return parseKongTechState(rows.get(kongTechNamespace("o"))!); }; await state(); assert.equal((await state()).incidents[0].repair!.state, "verified", "the check came after this failure"); const again = await state(); assert.equal(again.incidents[0].repair!.state, "came_back"); assert.match(again.reports.at(-1)!.text, /volvió a fallar: lo tiene que ver una persona/); assert.doesNotMatch(again.reports.at(-1)!.text, /Reparación: arreglada y comprobada/);
  // And when it recovers by itself, that repair is not given the credit.
  broken = false; await state(); const closed = await state(); assert.equal(closed.incidents[0].open, false); assert.equal(closed.incidents[0].episodes[0].learning.proven, false);
});
