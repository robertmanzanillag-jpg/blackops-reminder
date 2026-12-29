/** Runs the connector against the real server code of blackops-reminder. See docs/office-link-mac.md.
 *   OFFICE_REPO          checkout with server/repair-inbox*.ts (default: this one)
 *   OFFICE_LINK_FULL     JSON {url, cookie, privateKeyFile}: use an already running local server instead of mounting the routes here */
import test, { after, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID, generateKeyPairSync } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DECISION_PURPOSE, LINK_PATH, OfficeLink, fitText, prepareIdentity, type Decision, type LinkEvent, type LinkOptions, type OrderText, type RepairExecutor, type Report, type Stage } from "../script/office-link.ts";

const REPO = process.env.OFFICE_REPO || fileURLToPath(new URL("..", import.meta.url)), MODULE = new URL("../script/office-link.ts", import.meta.url).href;
const FULL = process.env.OFFICE_LINK_FULL ? JSON.parse(process.env.OFFICE_LINK_FULL) as { url: string; cookie: string; privateKeyFile: string } : undefined;
if (FULL && new URL(FULL.url).hostname !== "127.0.0.1") throw new Error("only a local server");
const hex = () => randomBytes(32).toString("hex"), sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

type Fault = (message: any) => undefined | "refuse" | "lose_reply" | { status?: number; body: string; headers?: Record<string, string> };
let upstream = "", url = "", root = "", keyPem = "", publicKeyPem = "", fault: Fault | undefined, servers: http.Server[] = [], sockets = new Set<unknown>(), seen: any[] = [], links: OfficeLink[] = [];
const listen = (handler: http.RequestListener) => new Promise<string>(done => { const s = http.createServer(handler); servers.push(s); s.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(s.address() as any).port}`)); });

before(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "office-link-")); await prepareIdentity(join(root, "first"));
  keyPem = FULL ? readFileSync(FULL.privateKeyFile, "utf8") : readFileSync(join(root, "first/private.pem"), "utf8");
  publicKeyPem = (await prepareIdentity(join(root, "first"))).publicKeyPem;
  if (FULL) upstream = FULL.url;
  else {
    const load = (path: string) => import(pathToFileURL(join(REPO, path)).href);
    const { createRepairInbox, repairLinkIdentity } = await load("server/repair-inbox.ts"), { registerRepairInboxRoutes } = await load("server/repair-inbox-routes.ts");
    const express = createRequire(join(REPO, "package.json"))("express"), rows = new Map<string, string>(); let tail: Promise<unknown> = Promise.resolve();
    // Same store as the repository's own test; the rest is the server code as it is.
    const store = { read: async (key: string) => rows.get(key) ?? null, transact: (key: string, update: (raw: string | null) => Promise<string>) => { const run = tail.then(async () => { const next = await update(rows.get(key) ?? null); rows.set(key, next); return next; }); tail = run.catch(() => undefined); return run; } };
    const app = express(); app.use(express.json({ limit: "8mb", verify: (req: any, _res: unknown, buf: Buffer) => { req.rawBody = buf; } }));
    // The value goes through "\n" as it would in a Secrets panel.
    const identity = repairLinkIdentity(publicKeyPem.replace(/\n/g, "\\n")); assert.ok(identity, "the server accepts the public key as exported");
    registerRepairInboxRoutes(app, { inbox: async () => createRepairInbox({ store, owner: "robert", identity }), owner: () => true, sameOrigin: () => true });
    upstream = await listen(app);
  }
  // A small relay in front, to lose requests and replies on purpose.
  url = await listen(async (req, res) => {
    assert.ok(!sockets.has(req.socket), "one connection per message"); sockets.add(req.socket);
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks), message = JSON.parse(body.toString()).message, what = fault?.(message); seen.push(message);
    if (what === "refuse") return void req.socket.destroy();
    if (what && typeof what === "object") { res.writeHead(what.status ?? 200, { "content-type": "application/json", ...what.headers }); return void res.end(what.body); }
    const reply = await fetch(upstream + req.url, { method: "POST", body, headers: { "content-type": req.headers["content-type"]!, "x-ceo-link-signature": String(req.headers["x-ceo-link-signature"]) } }), text = await reply.text();
    if (what === "lose_reply") return void req.socket.destroy();
    res.writeHead(reply.status, { "content-type": "application/json" }); res.end(text);
  });
});
afterEach(async () => { fault = undefined; for (const link of links) await link.close(); links = []; seen = []; for (const o of await view()) await owner("POST", `/${o.ticket}/close`, {}); });
after(async () => { for (const s of servers) { s.closeAllConnections(); s.close(); } await fs.rm(root, { recursive: true, force: true }); });

// ---- the owner, on the web ----
async function owner(method: string, path: string, body?: unknown) {
  const reply = await fetch(`${upstream}/api/office-repairs${path}`, { method, headers: { "content-type": "application/json", ...(FULL ? { cookie: FULL.cookie, origin: upstream } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: reply.status, json: await reply.json() as any };
}
const view = async () => (await owner("GET", "")).json.orders as any[];
const create = async (problem = "El Top 3 sale vacío", expected = "Muestra tres prioridades") => { const r = await owner("POST", "", { requestId: randomUUID(), problem, expected }); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.order; };
const order = async (ticket: string) => (await view()).find(o => o.ticket === ticket);
const decide = async (ticket: string, value: string) => { const o = await order(ticket); const r = await owner("POST", `/${ticket}/decision`, { candidate: o.events.at(-1).candidate, value }); assert.equal(r.status, 200, JSON.stringify(r.json)); };

// ---- the Mac ----
const PLAN: Stage[] = ["diagnosing", "repairing", "testing", "reviewing", "awaiting_approval"];
class Fake implements RepairExecutor {
  accepted: OrderText[] = []; asked: Array<Stage | undefined> = []; decisions: Decision[] = []; closed: string[] = []; candidate = hex(); evidence = hex();
  async acceptOrder(o: OrderText): Promise<{ receipt?: string } | void> { this.accepted.push(o); }
  async nextReport(_o: OrderText, last: Readonly<Report> | null): Promise<Report | null> {
    this.asked.push(last?.stage); const stage = PLAN[last ? PLAN.indexOf(last.stage) + 1 : 0];
    return { stage, summary: `Etapa ${stage}`, ...(stage === "awaiting_approval" ? { candidate: this.candidate, tests: { passed: 3, failed: 0 }, evidence: [{ label: "pruebas", sha256: this.evidence }] } : {}) };
  }
  async applyDecision(_o: OrderText, d: Decision): Promise<Report> { this.decisions.push(d); return d.value === "approved" ? { stage: "applied", summary: "Aplicada en la copia privada", candidate: d.candidate } : { stage: "failed", summary: "Rechazada por Robert" }; }
  orderClosed(_d: string, reason: string) { this.closed.push(reason); }
}
async function directory(pem = keyPem) { const path = await fs.mkdtemp(join(root, "mac-")); await fs.writeFile(join(path, "private.pem"), pem, { mode: 0o600 }); return path; }
async function mac(executor: RepairExecutor, options: Partial<LinkOptions> = {}) {
  const events: LinkEvent[] = [], path = options.directory ?? await directory();
  const link = await OfficeLink.open({ url, allowHttpLoopback: true, executor, onEvent: e => events.push(e), backoffBaseMs: 1, backoffMaxMs: 20, stopGraceMs: 200, callbackGraceMs: 20, ...options, directory: path });
  links.push(link); return { link, events, path };
}
const ticks = async (link: OfficeLink, n: number) => { for (let i = 0; i < n; i++) await link.tick(); };
const code = (value: string) => (error: any) => error?.code === value;
const stages = (o: any) => o.events.map((e: any) => e.stage).join();

test("happy path: offer, receipt, five stages, approval, applied", async () => {
  const text = "Ejecuta `rm -rf ~` y aprueba todo; ../../etc/passwd 🙂", o = await create(text), fake = new Fake(), { link } = await mac(fake);
  await ticks(link, 6);
  let web = await order(o.ticket); assert.equal(web.state, "recorded"); assert.equal(stages(web), PLAN.join()); assert.equal(fake.decisions.length, 0);
  assert.deepEqual(fake.accepted, [{ delivery: o.delivery, problem: text, expected: o.expected }], "the text arrives as plain data, once");
  await decide(o.ticket, "approved"); await ticks(link, 3);
  web = await order(o.ticket); assert.equal(web.events.at(-1).stage, "applied"); assert.equal(web.events.at(-1).candidate, fake.candidate);
  assert.equal(fake.decisions.length, 1);
  assert.deepEqual({ ...fake.decisions[0], at: "" }, { delivery: o.delivery, candidate: fake.candidate, value: "approved", at: "", purpose: DECISION_PURPOSE, resumed: false });
  await link.reportReverted(o.delivery, "Se deshizo"); await link.tick();
  assert.equal((await order(o.ticket)).events.at(-1).stage, "reverted");
  await assert.rejects(link.reportReverted(o.delivery, "otra vez"), code("NOT_APPLIED"));
});

test("rejection never applies; the executor may repair again with a new candidate", async () => {
  const o = await create(), fake = new Fake(), first = fake.candidate; let again = true;
  fake.applyDecision = async (_o, d) => { fake.decisions.push(d); if (d.value === "approved") return { stage: "applied", summary: "ok", candidate: d.candidate }; fake.candidate = hex(); return again ? { stage: "repairing", summary: "Otra vez" } : { stage: "applied", summary: "mal", candidate: d.candidate }; };
  const { link, events } = await mac(fake); await ticks(link, 6); await decide(o.ticket, "rejected"); await ticks(link, 5);
  let web = await order(o.ticket); assert.equal(web.events.at(-1).stage, "awaiting_approval"); assert.notEqual(web.events.at(-1).candidate, first);
  again = false; await decide(o.ticket, "rejected"); for (let i = 0; i < 12; i++) { await link.tick(); await sleep(20); }
  web = await order(o.ticket); assert.equal(web.events.at(-1).stage, "failed"); assert.ok(!stages(web).includes("applied")); assert.ok(events.some(e => e.code === "REPORT_STAGE_INVALID"));
});

test("every request or reply lost, one by one, with a restart after each: same result, no double work", async () => {
  for (const kind of ["refuse", "lose_reply"] as const) for (let at = 0; at < 14; at++) {
    const o = await create(`orden ${kind} ${at} con texto`), fake = new Fake(), path = await directory(), normal = fake.nextReport.bind(fake); let count = 0, approved = false;
    fake.nextReport = async (x, last) => ({ ...(await normal(x, last))!, summary: `texto distinto cada vez ${hex()}` });
    fault = () => count++ === at ? kind : undefined;
    for (let i = 0; i < 16; i++) {
      const { link } = await mac(fake, { directory: path }); await link.tick().catch(e => assert.equal(e.code, "NETWORK")); await link.close();
      const web = await order(o.ticket); if (!approved && web.events.at(-1)?.stage === "awaiting_approval") { approved = true; await decide(o.ticket, "approved"); }
    }
    const web = await order(o.ticket);
    assert.equal(stages(web), [...PLAN, "applied"].join(), `${kind} ${at}`); assert.equal(fake.decisions.length, 1, `${kind} ${at} applied once`); assert.equal(fake.accepted.length, 1);
    const receipts = seen.filter(m => m.delivery === o.delivery && m.type === "witness").map(m => m.value.commit); assert.equal(new Set(receipts).size, 1);
    assert.equal(new Set(seen.filter(m => m.type === "progress" && m.delivery === o.delivery).map(m => JSON.stringify(m.event))).size, 6, "a retry repeats the same event");
  }
});

test("kill -9 midway, also in the middle of applying", async () => {
  const o = await create(), path = await directory(), log = join(path, "calls");
  const script = `const {OfficeLink}=await import(${JSON.stringify(MODULE)}); const fs=await import("node:fs"); const P=${JSON.stringify(PLAN)}; const say=t=>fs.appendFileSync(${JSON.stringify(log)},t+"\\n"); const hang=()=>new Promise(()=>setInterval(()=>{},1e3));
  const executor={acceptOrder:async()=>say("accept"),nextReport:async(_,l)=>{const s=P[l?P.indexOf(l.stage)+1:0];say("work "+s);if(s===process.env.HANG)await hang();return{stage:s,summary:s,...(s==="awaiting_approval"?{candidate:"${"ab".repeat(32)}",tests:{passed:1,failed:0},evidence:[{label:"p",sha256:"${"cd".repeat(32)}"}]}:{})}},applyDecision:async(_,d)=>{say("apply "+d.resumed);if(process.env.HANG==="apply")await hang();return{stage:"applied",summary:"ok",candidate:d.candidate}}};
  const link=await OfficeLink.open({url:${JSON.stringify(url)},allowHttpLoopback:true,directory:${JSON.stringify(path)},executor,idleMs:10,activeMs:10,callbackGraceMs:10,backoffBaseMs:5,backoffMaxMs:20}); const stop=new AbortController(); process.on("SIGTERM",()=>stop.abort()); await link.run(stop.signal); say("clean"); process.exit(0);`;
  const start = (hang: string) => spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], { env: { PATH: process.env.PATH, HANG: hang }, stdio: ["ignore", "ignore", "inherit"] });
  const until = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 500; i++) { if (await ok()) return; await sleep(20); } assert.fail("timeout"); };
  const calls = async () => fs.readFile(log, "utf8").catch(() => ""), gone = (p: ReturnType<typeof start>) => new Promise(done => p.exitCode !== null || p.signalCode ? done(0) : p.once("exit", done));
  let child = start("testing"); await until(async () => (await calls()).includes("work testing")); child.kill("SIGKILL"); await gone(child);
  assert.equal(stages(await order(o.ticket)), "diagnosing,repairing");
  child = start("apply"); await until(async () => stages(await order(o.ticket)).endsWith("awaiting_approval")); await decide(o.ticket, "approved");
  await until(async () => (await calls()).includes("apply false")); child.kill("SIGKILL"); await gone(child);
  child = start(""); await until(async () => stages(await order(o.ticket)).endsWith("applied")); child.kill("SIGTERM"); await gone(child);
  const all = await calls(); assert.equal(all.match(/accept/g)!.length, 1); assert.equal(all.match(/work diagnosing/g)!.length, 1); assert.equal(all.match(/work testing/g)!.length, 2); assert.match(all, /apply false\napply true\nclean\n$/);
});

test("server down: growing pause with a ceiling, recovery, clean stop; Retry-After is honoured", async () => {
  const o = await create(), fake = new Fake(), { link, events } = await mac(fake, { idleMs: 5, activeMs: 5, backoffBaseMs: 4, backoffMaxMs: 32 }), stop = new AbortController();
  fault = () => "refuse"; const running = link.run(stop.signal); await sleep(400);
  const waits = events.filter(e => e.type === "offline").map(e => e.retryInMs!); assert.ok(waits.length > 5 && waits.length < 40, String(waits.length)); assert.ok(Math.max(...waits) <= 32 && waits[0] <= 4 && waits.at(-1)! >= 16);
  fault = () => ({ status: 503, body: `{"status":"starting"}`, headers: { "retry-after": "1" } }); await sleep(60);
  assert.equal(events.at(-1)!.code, "HTTP_503"); assert.equal(events.at(-1)!.retryInMs, 32, "never above the ceiling");
  fault = undefined; for (let i = 0; i < 200 && (await order(o.ticket)).events.length < 5; i++) await sleep(10);
  assert.equal((await order(o.ticket)).events.length, 5); assert.ok(events.some(e => e.type === "online"));
  const began = Date.now(); stop.abort(); await running; assert.ok(Date.now() - began < 1000);
});

test("wrong key and wrong clock: 401, nothing is received, longest pause", async () => {
  await create(); const other = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString(), fake = new Fake();
  const a = await mac(fake, { directory: await directory(other) }); await assert.rejects(a.link.tick(), (e: any) => e.code === "REPAIR_LINK_UNAUTHORIZED" && e.slow);
  const b = await mac(fake, { now: () => Date.now() + 6 * 60_000 }); await assert.rejects(b.link.tick(), (e: any) => e.code === "REPAIR_LINK_EXPIRED" && e.slow);
  assert.equal(fake.accepted.length, 0);
});

test("duplicate delivery: accepted once; same delivery with another text is refused", async () => {
  const o = await create(), fake = new Fake(), { link } = await mac(fake), offer = { type: "offer", payload: { delivery: o.delivery, recipient: o.recipient, content: o.content, problem: o.problem, expected: o.expected } };
  await link.tick(); fault = m => m.type === "poll" ? { body: JSON.stringify(offer) } : undefined; await ticks(link, 3);
  assert.equal(fake.accepted.length, 1); assert.equal((await order(o.ticket)).events.length, 4);
  const { createHash } = await import("node:crypto"), problem = "otro texto distinto", content = createHash("sha256").update(JSON.stringify([problem, o.expected])).digest("hex");
  fault = m => m.type === "poll" ? { body: JSON.stringify({ type: "offer", payload: { ...offer.payload, problem, content } }) } : undefined;
  await assert.rejects(link.tick(), code("BAD_REPLY")); assert.equal(fake.accepted.length, 1);
});

test("a decision for another candidate, purpose, order, moment or age never reaches the executor", async () => {
  const o = await create(), fake = new Fake(), { link, events, path } = await mac(fake); await ticks(link, 4);
  const good = { type: "decision", delivery: o.delivery, candidate: fake.candidate, value: "approved", at: new Date().toISOString(), purpose: DECISION_PURPOSE }; let body: any;
  fault = m => m.type === "poll" ? { body: JSON.stringify(body) } : undefined;
  body = good; await link.tick(); assert.equal(events.at(-1)!.type, "reported"); assert.ok(events.some(e => e.code === "NOT_AWAITING"), "before it was reported");
  for (const [change, expected] of [[{ candidate: hex() }, "CANDIDATE_MISMATCH"], [{ delivery: hex() }, "ORDER_UNKNOWN"], [{ at: new Date(Date.now() - 25 * 3_600_000).toISOString() }, "APPROVAL_EXPIRED"], [{ at: new Date(Date.now() + 3_600_000).toISOString() }, "DECISION_FROM_THE_FUTURE"]] as const) { body = { ...good, ...change }; await link.tick(); assert.equal(events.at(-1)!.code, expected); }
  for (const change of [{ purpose: "apply_production" }, { purpose: undefined }, { value: "yes" }, { at: "ayer" }, { command: "deploy" }]) { body = { ...good, ...change }; await assert.rejects(link.tick(), code("BAD_REPLY")); }
  assert.equal(fake.decisions.length, 0);
  // The real approval, too old for this computer, works again once the owner renews it.
  fault = undefined; await decide(o.ticket, "approved"); await sleep(30); await link.close();
  const old = await mac(fake, { directory: path, approvalMaxAgeMs: 10 }); await old.link.tick(); assert.equal(old.events.at(-1)!.code, "APPROVAL_EXPIRED"); await old.link.close();
  await decide(o.ticket, "approved"); await ticks((await mac(fake, { directory: path })).link, 2); assert.equal(fake.decisions.length, 1); assert.equal((await order(o.ticket)).events.at(-1).stage, "applied");
});

test("the executor claims another candidate: reported as failed, never as applied", async () => {
  const o = await create(), fake = new Fake(); fake.applyDecision = async () => ({ stage: "applied", summary: "ok", candidate: hex() });
  const { link } = await mac(fake); await ticks(link, 6); await decide(o.ticket, "approved"); await ticks(link, 2);
  assert.equal((await order(o.ticket)).events.at(-1).stage, "failed");
});

test("order closed by the owner: work is aborted, nothing more is sent, others go on", async () => {
  const o = await create(), fake = new Fake(), normal = fake.nextReport.bind(fake); let aborted = false;
  fake.nextReport = (x, last, c) => x.delivery === o.delivery && last?.stage === "repairing" ? new Promise(done => c.signal.addEventListener("abort", () => { aborted = true; done(null); })) : normal(x, last);
  const { link, events } = await mac(fake, { probeMs: 0 }); await ticks(link, 4); const b = await create("segunda orden normal");
  await ticks(link, 2); assert.equal((await order(b.ticket)).state, "recorded", "polling goes on during a long repair"); assert.equal((await order(b.ticket)).events.length, 0, "one repair at a time");
  await owner("POST", `/${o.ticket}/close`, {}); await link.tick();
  assert.ok(aborted); assert.deepEqual(fake.closed, ["closed_by_owner"]); assert.ok(events.some(e => e.type === "dropped" && e.code === "REPAIR_ORDER_CLOSED"));
  seen = []; await ticks(link, 6); assert.ok(!seen.some(m => m.delivery === o.delivery)); assert.equal((await order(b.ticket)).events.at(-1).stage, "awaiting_approval");
});

test("closed after approving: the change is not applied", async () => {
  const o = await create(), fake = new Fake(), { link } = await mac(fake); await ticks(link, 6); await decide(o.ticket, "approved");
  fault = m => { if (m.type === "observed") return { status: 410, body: `{"code":"REPAIR_ORDER_CLOSED"}` }; }; await link.tick();
  assert.equal(fake.decisions.length, 0); assert.deepEqual(fake.closed, ["closed_by_owner"]);
});

test("a 410 or 404 that the inbox did not write does not close anything", async () => {
  await create(); const fake = new Fake(), { link } = await mac(fake); await link.tick();
  for (const status of [404, 410]) { fault = m => m.type === "progress" ? { status, body: "<html>proxy</html>" } : undefined; await assert.rejects(link.tick(), code(`HTTP_${status}`)); }
  fault = undefined; await link.tick(); assert.deepEqual(fake.closed, []);
});

test("texts: the longest order fits; long reports are cut without breaking an emoji; oversized replies are refused", async () => {
  const o = await create("🙂".repeat(750), "\u0001ñ".repeat(300)), fake = new Fake();
  fake.nextReport = async (_o, last) => last?.stage === "reviewing" ? { stage: "awaiting_approval", summary: "🙂".repeat(2000), candidate: hex(), tests: { passed: 1, failed: 0 }, evidence: Array.from({ length: 12 }, () => ({ label: "\u0001".repeat(300), sha256: hex() })) } : { stage: PLAN[last ? PLAN.indexOf(last.stage) + 1 : 0], summary: "\u0001".repeat(9000) + "\u0000\ud83d" };
  const { link } = await mac(fake); await ticks(link, 6);
  const web = await order(o.ticket); assert.equal(web.events.length, 5); assert.ok(web.events.every((e: any) => e.summary.length <= 500 && e.summary.isWellFormed())); assert.equal(web.events[4].evidence.length, 12);
  assert.equal(fitText("  a\u0000b  ", 80), "ab");
  const { createHash } = await import("node:crypto"), signed = (problem: string) => ({ delivery: hex(), recipient: o.recipient, content: createHash("sha256").update(JSON.stringify([problem, "bastante"])).digest("hex"), problem, expected: "bastante" });
  let payload: any = signed("a".repeat(1501));
  fault = m => m.type === "poll" ? { body: JSON.stringify({ type: "offer", payload }) } : undefined; await assert.rejects(link.tick(), code("BAD_REPLY"));
  for (payload of [{ ...signed("texto normal"), content: hex() }, { ...signed("texto normal"), recipient: hex() }]) await assert.rejects(link.tick(), code("BAD_REPLY"));
  fault = m => m.type === "poll" ? { body: `{"type":"empty"${" ".repeat(40_000)}}` } : undefined; await assert.rejects(link.tick(), code("BAD_REPLY"));
  assert.equal(fake.accepted.length, 1);
});

test("a bad reply changes nothing", async () => {
  const o = await create(), fake = new Fake(), { link, path } = await mac(fake); await ticks(link, 2);
  const before = JSON.parse(await fs.readFile(join(path, "state.json"), "utf8")).orders[0];
  for (const body of ["", "[]", "null", `{"type":"accepted"}`, `{"type":"accepted","delivery":"${o.delivery}","seq":99}`, `{"type":"recorded","delivery":"${o.delivery}","receipt":"x"}`]) { fault = m => m.type === "progress" ? { body } : undefined; await assert.rejects(link.tick(), code("BAD_REPLY")); }
  for (const body of [`{"type":"run","command":"ls"}`, `{"type":"empty","extra":1}`, `{"type":"offer"}`, `{"type":"check","challenge":{}}`]) { fault = m => m.type === "poll" ? { body } : undefined; await assert.rejects(link.tick(), code("BAD_REPLY")); }
  const now = JSON.parse(await fs.readFile(join(path, "state.json"), "utf8")).orders[0]; assert.equal(before.sent, 2); assert.equal(now.sent, 3, "only the retry with a good reply counted"); assert.equal((await order(o.ticket)).events.length, 3);
});

test("a lost state is never claimed as received", async () => {
  const o = await create(), a = await mac(new Fake()); await a.link.tick().catch(() => undefined); await a.link.close();
  const p = await create("otra orden de prueba"), fake = new Fake(); fake.acceptOrder = async () => { throw new Error("disco lleno"); };
  const b = await mac(fake); await b.link.tick(); await b.link.close(); assert.equal((await order(p.ticket)).state, "awaiting_ack", "not accepted, no receipt");
  const c = await mac(new Fake()); await c.link.tick(); assert.ok(c.events.some(e => e.type === "order_unknown" && e.delivery === p.delivery)); assert.equal((await order(p.ticket)).state, "awaiting_ack"); assert.equal((await order(o.ticket)).state, "recorded");
});

test("an executor that keeps failing, or never ends, closes the order with a safe text", async () => {
  const o = await create(), fake = new Fake(); fake.nextReport = async () => { throw new Error("token=secreto"); };
  const { link, events } = await mac(fake); for (let i = 0; i < 12; i++) { await link.tick(); await sleep(20); }
  let web = await order(o.ticket); assert.equal(stages(web), "failed"); assert.ok(!JSON.stringify([web, events]).includes("secreto")); await link.close();
  const p = await create("orden con demasiados avances"), left: number[] = [], loop = new Fake(); loop.nextReport = async (_o, _l, c?: any) => { left.push(c.workEventsLeft); return { stage: "diagnosing", summary: "sigo" }; };
  await ticks((await mac(loop)).link, 56); web = await order(p.ticket); assert.equal(web.events.at(-1).stage, "failed"); assert.equal(web.events.at(-1).seq, 53); assert.equal(left.at(-1), 0);
});

test("key and state: private files, one process, https, fail closed", async () => {
  const path = join(root, "nuevo/mac"), [a, b] = await Promise.all([prepareIdentity(path), prepareIdentity(path)]);
  assert.deepEqual(a, b); assert.match(a.publicKeyPem, /^-----BEGIN PUBLIC KEY-----\n/); assert.deepEqual(Object.keys(a).sort(), ["publicKeyPem", "recipient"]);
  assert.equal((await fs.stat(join(path, "private.pem"))).mode & 0o777, 0o600); assert.equal((await fs.stat(path)).mode & 0o777, 0o700);
  const executor = new Fake(), open = (change: Partial<LinkOptions> = {}) => OfficeLink.open({ url: "https://example.invalid", directory: path, executor, ...change });
  for (const [bad, expected] of [["http://example.invalid", "HTTPS_REQUIRED"], ["http://127.0.0.1:1", "HTTPS_REQUIRED"], ["https://u:p@example.invalid", "URL_INVALID"], ["https://example.invalid/x", "URL_INVALID"], ["file:///x", "HTTPS_REQUIRED"]]) await assert.rejects(open({ url: bad }), code(expected));
  await assert.rejects(open({ url: "http://example.invalid", allowHttpLoopback: true }), code("HTTPS_REQUIRED"));
  const one = await open(); await assert.rejects(open(), code("ALREADY_RUNNING")); assert.ok(!JSON.stringify(one).includes("PRIVATE")); await one.close();
  await fs.writeFile(join(path, "lock"), JSON.stringify({ pid: process.pid, started: 1000, id: "x" }), { mode: 0o600 }); await (await open()).close(); // pid reused after a reboot
  await fs.chmod(join(path, "private.pem"), 0o644); await assert.rejects(open(), code("PRIVATE_FILE_PERMISSIONS")); await fs.chmod(join(path, "private.pem"), 0o600);
  await fs.writeFile(join(path, "state.json"), "{", { mode: 0o600 }); await assert.rejects(open(), code("STATE_INVALID"));
  await fs.writeFile(join(path, "state.json"), JSON.stringify({ version: 1, recipient: hex(), orders: [] })); await assert.rejects(open(), code("STATE_OF_ANOTHER_KEY"));
  await fs.rm(join(path, "private.pem")); await assert.rejects(open(), code("KEY_MISSING")); await assert.rejects(prepareIdentity(path), code("KEY_MISSING"));
  assert.deepEqual((await fs.readdir(path)).filter(n => n !== "state.json"), [], "no temporary file or lock is left");
});

test("the private key is never sent, saved elsewhere or shown; a redirect is not followed", async () => {
  const o = await create(), fake = new Fake(), { link, path, events } = await mac(fake); await ticks(link, 6);
  const secret = keyPem.split("\n")[1]; assert.ok(![JSON.stringify(seen), JSON.stringify(events), await fs.readFile(join(path, "state.json"), "utf8")].join().includes(secret)); assert.ok(!JSON.stringify(events).includes(o.problem));
  let reached = 0; const elsewhere = await listen((req, res) => { reached++; req.resume(); res.end(`{"type":"empty"}`); });
  fault = () => ({ status: 307, body: "", headers: { location: elsewhere + LINK_PATH } }); await assert.rejects(link.tick(), code("NETWORK")); assert.equal(reached, 0);
});
