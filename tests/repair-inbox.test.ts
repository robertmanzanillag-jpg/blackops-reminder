import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, randomBytes, sign } from "node:crypto";
import { createServer } from "node:http";
import express from "express";
import { createRepairInbox, repairLinkIdentity, repairContent, type RepairLinkMessage } from "../server/repair-inbox";
import { registerRepairInboxRoutes, REPAIR_LINK_PATH } from "../server/repair-inbox-routes";
import { requireAppUser } from "../server/user-context";

const hex = () => randomBytes(32).toString("hex");
function setup() {
  const rows = new Map<string, string>(); let writes = 0, tail: Promise<unknown> = Promise.resolve(), time = Date.parse("2026-12-29T12:00:00Z");
  const store = { read: async (key: string) => rows.get(key) ?? null, transact: (key: string, update: (raw: string | null) => Promise<string>) => {
    const run = tail.then(async () => { const next = await update(rows.get(key) ?? null); if (/\\u0000|\\ud[89a-f]/i.test(next)) throw Error("jsonb"); rows.set(key, next); if (key.includes("inbox")) writes++; return next; }); tail = run.catch(() => undefined); return run; } };
  const keys = generateKeyPairSync("ed25519"), identity = repairLinkIdentity(keys.publicKey.export({ type: "spki", format: "pem" }).toString())!;
  const make = () => createRepairInbox({ store, owner: "robert", identity, now: () => time });
  const seal = (message: RepairLinkMessage, extra: Record<string, unknown> = {}, key = keys.privateKey) => {
    const body = Buffer.from(JSON.stringify({ protocol: "ceo-private-v1", at: new Date(time).toISOString(), nonce: hex(), message, ...extra }));
    return [body, sign(null, body, key).toString("base64")] as const;
  };
  return { store, writes: () => writes, identity, make, seal, mac: (message: RepairLinkMessage) => make().link(...seal(message)), advance: (ms: number) => { time += ms; }, order: () => ({ requestId: randomUUID(), problem: "El Top 3 sale vacío", expected: "Muestra tres prioridades" }) };
}
const code = (value: string) => (error: any) => error?.code === value;
async function receive(s: ReturnType<typeof setup>) {
  const { order } = await s.make().create(s.order());
  await s.mac({ type: "observed", delivery: order.delivery });
  await s.mac({ type: "witness", delivery: order.delivery, value: { delivery: order.delivery, recipient: order.recipient, content: order.content, commit: hex() } });
  return order;
}
const steps = (delivery: string, candidate: string) => (["diagnosing", "repairing", "testing", "reviewing", "awaiting_approval"] as const).map((stage, i) => ({ type: "progress" as const, delivery,
  event: { seq: i + 1, stage, summary: stage, ...(stage === "awaiting_approval" ? { candidate, tests: { passed: 29, failed: 0 }, evidence: [{ label: "pruebas", sha256: hex() }] } : {}) } }));

test("ten simultaneous retries create one order; changed text under the same id is refused", async () => {
  const s = setup(), input = s.order();
  const all = await Promise.all(Array.from({ length: 10 }, () => s.make().create(input)));
  assert.equal(new Set(all.map(r => r.order.ticket)).size, 1);
  assert.equal(all.filter(r => r.created).length, 1);
  await assert.rejects(s.make().create({ ...input, problem: "otro problema distinto" }), code("REPAIR_REQUEST_REUSED"));
  for (const bad of [{ ...input, admin: true }, { ...input, requestId: "x" }, { ...input, problem: "a".repeat(1501) }, { ...input, problem: "  corto  " }, { ...input, expected: "va" }]) await assert.rejects(s.make().create(bad), code("REPAIR_ORDER_INVALID"));
});

test("an observed order is never offered twice; a lost answer repeats only the check", async () => {
  const s = setup(), { order } = await s.make().create(s.order());
  const offer: any = await s.mac({ type: "poll" });
  assert.equal(offer.type, "offer"); assert.equal(offer.payload.content, repairContent(order.problem, order.expected));
  assert.equal((await s.mac({ type: "observed", delivery: order.delivery })).type, "check");
  assert.equal((await s.mac({ type: "poll" })).type, "check");
  const value = { delivery: order.delivery, recipient: order.recipient, content: order.content, commit: hex() };
  assert.equal((await s.mac({ type: "witness", delivery: order.delivery, value: null })).type, "pending");
  await assert.rejects(s.mac({ type: "witness", delivery: order.delivery, value: { ...value, content: hex() } }), code("REPAIR_WITNESS_MISMATCH"));
  const first = await s.mac({ type: "witness", delivery: order.delivery, value });
  assert.deepEqual(await s.mac({ type: "witness", delivery: order.delivery, value }), first);
  await assert.rejects(s.mac({ type: "witness", delivery: order.delivery, value: { ...value, commit: hex() } }), code("REPAIR_RECEIPT_CONFLICT"));
  assert.equal((await s.mac({ type: "poll" })).type, "empty");
  assert.equal((await s.make().view()).orders[0].events.length, 0, "an acknowledgment is not progress");
});

test("an order without its proof takes turns with the next one, and a closed order is never sent", async () => {
  const s = setup(), a = (await s.make().create(s.order())).order, b = (await s.make().create(s.order())).order, c = (await s.make().create(s.order())).order;
  await s.make().close(c.ticket);
  await s.mac({ type: "poll" }); await s.mac({ type: "observed", delivery: a.delivery }); await s.mac({ type: "witness", delivery: a.delivery, value: null });
  const next: any = await s.mac({ type: "poll" }); assert.equal(next.type, "offer"); assert.equal(next.payload.delivery, b.delivery);
  const again: any = await s.mac({ type: "poll" }); assert.equal(again.type, "check"); assert.equal(again.challenge.delivery, a.delivery);
  await s.make().close(b.ticket);
  await assert.rejects(s.mac({ type: "observed", delivery: b.delivery }), code("REPAIR_ORDER_CLOSED"));
  const before = s.writes(); await s.mac({ type: "poll" }); assert.equal(s.writes(), before, "a poll never rewrites the orders");
});

test("nothing is applied without evidence and the owner's approval of that exact candidate; state survives a restart", async () => {
  const s = setup(), order = await receive(s), candidate = hex(), plan = steps(order.delivery, candidate);
  for (const step of plan.slice(0, 4)) await s.mac(step);
  await assert.rejects(s.mac({ ...plan[4], event: { ...plan[4].event, tests: { passed: 28, failed: 1 } } } as any), code("REPAIR_EVIDENCE_REQUIRED"));
  await s.mac(plan[4]); await s.mac(plan[4]);
  const applied = { type: "progress" as const, delivery: order.delivery, event: { seq: 6, stage: "applied" as const, summary: "ok", candidate } };
  await assert.rejects(s.mac(applied), code("REPAIR_APPROVAL_REQUIRED"));
  await assert.rejects(s.make().decide(order.ticket, hex(), "approved"), code("REPAIR_CANDIDATE_CHANGED"));
  await s.make().decide(order.ticket, candidate, "approved");
  const { at, ...decision } = await s.mac({ type: "poll" }) as any;
  assert.deepEqual(decision, { type: "decision", delivery: order.delivery, candidate, value: "approved", purpose: "apply_secondary_development" });
  assert.equal(new Date(at).toISOString(), at);
  s.advance(120_000); await s.make().decide(order.ticket, candidate, "approved");
  assert.ok(Date.parse((await s.mac({ type: "poll" }) as any).at) > Date.parse(at), "approving again renews the date");
  await assert.rejects(s.make().decide(order.ticket, candidate, "rejected"), code("REPAIR_ALREADY_DECIDED"));
  await assert.rejects(s.mac({ ...applied, event: { ...applied.event, candidate: hex() } }), code("REPAIR_APPROVAL_REQUIRED"));
  await s.mac(applied);
  assert.equal((await s.make().view()).orders[0].events.at(-1)!.stage, "applied");
  assert.equal((await s.mac({ type: "poll" })).type, "empty");
});

test("a rejected or reworked candidate loses its approval, and stages cannot be skipped", async () => {
  const s = setup(), order = await receive(s), candidate = hex();
  await assert.rejects(s.mac({ type: "progress", delivery: order.delivery, event: { seq: 1, stage: "applied", summary: "x", candidate } }), code("REPAIR_STAGE_INVALID"));
  for (const step of steps(order.delivery, candidate)) await s.mac(step);
  await s.make().decide(order.ticket, candidate, "approved");
  await s.mac({ type: "progress", delivery: order.delivery, event: { seq: 6, stage: "repairing", summary: "cambio" } });
  assert.equal((await s.make().view()).orders[0].decision, undefined);
  await assert.rejects(s.mac({ type: "progress", delivery: order.delivery, event: { seq: 9, stage: "testing", summary: "x" } }), code("REPAIR_EVENT_OUT_OF_ORDER"));
});

test("the link refuses other keys, tampering, replays, old messages and a missing key", async () => {
  const s = setup(), other = generateKeyPairSync("ed25519").privateKey, inbox = s.make();
  await assert.rejects(inbox.link(...s.seal({ type: "poll" }, {}, other)), code("REPAIR_LINK_UNAUTHORIZED"));
  const [body, signature] = s.seal({ type: "poll" });
  await assert.rejects(inbox.link(Buffer.concat([body, Buffer.from(" ")]), signature), code("REPAIR_LINK_UNAUTHORIZED"));
  await inbox.link(body, signature);
  await assert.rejects(inbox.link(body, signature), code("REPAIR_LINK_REPLAYED"));
  const old = s.seal({ type: "poll" }); s.advance(6 * 60_000);
  await assert.rejects(inbox.link(...old), code("REPAIR_LINK_EXPIRED"));
  await assert.rejects(createRepairInbox({ store: s.store, owner: "robert" }).create(s.order()), code("REPAIR_LINK_NOT_CONFIGURED"));
  assert.equal(repairLinkIdentity("no es una clave"), undefined);
});

test("HTTP: only the owner uses the panel routes and only a signature opens the link", async () => {
  const s = setup(), app = express(); let owner = false;
  app.use(express.json({ verify: (req: any, _res, buf) => { req.rawBody = buf; } }));
  app.use((req, res, next) => owner ? next() : requireAppUser(req, res, next));
  registerRepairInboxRoutes(app, { inbox: async () => s.make(), owner: () => owner, sameOrigin: () => true });
  const server = createServer(app); await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`, headers = { "content-type": "application/json" };
  try {
    assert.equal((await fetch(`${base}/api/office-repairs`)).status, 401);
    assert.equal((await fetch(base + REPAIR_LINK_PATH, { method: "POST", headers, body: "{}" })).status, 401);
    assert.equal((await fetch(`${base}${REPAIR_LINK_PATH}?x=1`, { method: "POST", headers, body: "{}" })).status, 401);
    const [body, signature] = s.seal({ type: "poll" });
    const ok = await fetch(base + REPAIR_LINK_PATH, { method: "POST", headers: { ...headers, "x-ceo-link-signature": signature }, body });
    assert.deepEqual([ok.status, await ok.json()], [200, { type: "empty" }]);
    owner = true;
    assert.equal((await fetch(`${base}/api/office-repairs`, { method: "POST", headers, body: JSON.stringify(s.order()) })).status, 200);
  } finally { server.close(); }
});

test("a long repair can always finish, bad text is refused up front and a private key is not a public key", async () => {
  const s = setup(), order = await receive(s), send = (seq: number, stage: any, extra = {}) => s.mac({ type: "progress", delivery: order.delivery, event: { seq, stage, summary: "paso", ...extra } });
  await send(1, "diagnosing"); for (let i = 2; i <= 50; i++) await send(i, "repairing");
  await send(51, "testing"); await send(52, "reviewing");
  await assert.rejects(send(53, "repairing"), code("REPAIR_EVENTS_EXHAUSTED"));
  const candidate = hex(); await send(53, "awaiting_approval", { candidate, tests: { passed: 3, failed: 0 }, evidence: [{ label: "pruebas", sha256: hex() }] });
  await s.make().decide(order.ticket, candidate, "approved");
  await send(54, "applied", { candidate }); await send(55, "reverted");
  for (const problem of ["texto con nulo \u0000 dentro", "emoji cortado al final \ud83d"]) await assert.rejects(s.make().create({ ...s.order(), problem }), code("REPAIR_ORDER_INVALID"));
  assert.equal((await s.make().create({ ...s.order(), problem: "emoji completo 🎧 va bien" })).created, true);
  assert.equal(repairLinkIdentity(generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString()), undefined);
});
