import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { addKongScreensRun, judgeKongScreen, KONG_SCREENS_BOUNDS, kongScreensRunSchema, kongScreensStateSchema, kongScreenKnownGaps, openKongScreenProblems, parseKongScreensState, type KongScreenResult, type KongScreensRun } from "../shared/kong-screens";
import { KONG_SCREENS_BROWSER_ARGS, runKongScreens, screensOrigin, storeKongScreens, type ScreensOptions } from "../script/kong-screens";

const row = (change: Partial<KongScreenResult> = {}): KongScreenResult => ({ screen: "home", device: "iphone", state: "ok", codes: [], contentMs: 900, overflowPx: 0, pageErrors: 0, failedRequests: 0, blockedSends: 1, attempts: 1, ...change });
const run = (hour: number, ...results: KongScreenResult[]): KongScreensRun => ({ at: new Date(Date.UTC(2026, 11, 30, hour)).toISOString(), ms: 1000, results });

test("stored shape is bounded, strict and never goes back in time", async () => {
  let state = parseKongScreensState(null);
  for (let hour = 0; hour < 40; hour++) state = addKongScreensRun(state, run(hour, row()));
  assert.equal(state.runs.length, KONG_SCREENS_BOUNDS.runs);
  assert.equal(addKongScreensRun(state, run(3, row())), state);
  kongScreensStateSchema.parse(state);
  assert.throws(() => kongScreensRunSchema.parse(run(1, { ...row(), text: "page text" } as never)));
  assert.throws(() => kongScreensRunSchema.parse(run(1, row({ state: "ok", codes: ["BLANK"] }))), "state cannot contradict its codes");
  assert.throws(() => kongScreensRunSchema.parse(run(1, row(), row())));
  const rows = new Map<string, string>([["other", "{}"]]);
  const store = { async transact(owner: string, change: (raw: string | null) => Promise<string>) { const next = await change(rows.get(owner) ?? null); rows.set(owner, next); return next; } };
  await storeKongScreens(run(1, row()), "o", store);
  assert.deepEqual([...rows.keys()], ["other", '["kong-screens-v1","o"]']);
  rows.set('["kong-screens-v1","o"]', '{"version":9}');
  await assert.rejects(storeKongScreens(run(2, row()), "o", store));
  assert.equal(rows.get('["kong-screens-v1","o"]'), '{"version":9}', "an unreadable row is left alone");
});

test("a failure stays open through an unmeasured run and closes only with a good one", () => {
  const failed = row({ state: "failed", codes: ["BLANK"] }), gap = row({ state: "not_measured", codes: ["SITE_DOWN"], attempts: 0 });
  assert.deepEqual(openKongScreenProblems({ version: 1, runs: [run(1, row()), run(4, failed), run(7, failed), run(10, gap)] }), [{ screen: "home", device: "iphone", codes: ["BLANK"], since: run(4, failed).at, runs: 2 }]);
  assert.deepEqual(openKongScreenProblems({ version: 1, runs: [run(1, failed), run(4, row())] }), []);
});

test("codes: what the visitor saw decides, not the 200", () => {
  const seen = { status: 200, crashed: false, path: "/map", text: "x".repeat(300), ready: true, spinner: false, missingButtons: 0, contentMs: 900, overflowPx: 0, pageErrors: 0, failedRequests: 0, notFoundRequests: 0, paths: ["/map"], leftKong: false };
  assert.deepEqual(judgeKongScreen(seen), []);
  assert.deepEqual(judgeKongScreen({ ...seen, path: "/events" }), ["WRONG_SCREEN"]);
  assert.deepEqual(judgeKongScreen({ ...seen, path: "/events", elsewhere: "NOT_OPEN_TO_VISITORS" }), ["NOT_OPEN_TO_VISITORS"]);
  assert.deepEqual(judgeKongScreen({ ...seen, ready: false, text: "This screen could not be opened." }), ["ERROR_TEXT"]);
  assert.deepEqual(judgeKongScreen({ ...seen, status: 503, ready: false, text: '{"status":"not_ready","phase":"database-maintenance"}' }), ["NOT_READY"]);
  assert.deepEqual(judgeKongScreen({ ...seen, status: null }), ["NO_RESPONSE"]);
});

test("a known gap is told apart from failures", () => {
  const gap = row({ screen: "venues", state: "not_measured", codes: ["ADDRESS_NOT_BUILT"] }), state = { version: 1 as const, runs: [run(1, gap), run(4, gap, { ...gap, device: "android" })] };
  assert.deepEqual(openKongScreenProblems(state), []); assert.deepEqual(kongScreenKnownGaps(state), ["venues"]); assert.deepEqual(kongScreenKnownGaps({ version: 1, runs: [run(1, gap), run(4, row())] }), []);
});

test("only KONG or this machine can be opened", () => {
  assert.equal(screensOrigin(), "https://kongnightlife.com");
  assert.equal(screensOrigin("http://127.0.0.1:9/x"), "http://127.0.0.1:9");
  for (const bad of ["https://kongnightlife.com.evil.test", "http://kongnightlife.com", "https://example.com"]) assert.throws(() => screensOrigin(bad));
});

test("workflow: off by default, no secret beside the browser, no failure text in the log", () => {
  const text = readFileSync(new URL("../.github/workflows/kong-screens.yml", import.meta.url), "utf8");
  assert.match(text, /cron: '23 \*\/3 \* \* \*'/); assert.match(text, /vars\.KONG_SCREENS_ENABLED == 'true'/); assert.match(text, /^permissions: \{\}/m);
  for (const [, action] of text.matchAll(/uses: (\S+)/g)) assert.match(action, /@[a-f0-9]{40}$/, action);
  const steps = text.split(/\n      - /), secret = steps.filter(step => /secrets\./.test(step));
  assert.equal(secret.length, 1); assert.match(secret[0], /--store/); assert.doesNotMatch(secret[0], /--shots/);
});

const EVENT = "11111111-1111-4111-8111-111111111111", VENUE = "22222222-2222-4222-8222-222222222222", filler = `<p>${"Real words. ".repeat(80)}</p>`;
const doc = (body: string, script = "") => `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><body>${body}<script>${script}</script>`;
const home = `<button data-testid=home-city-picker-trigger>Miami</button><button data-testid=header-profile-button>Me</button><button data-testid=tab-map>Map</button><div data-testid=home-card-tickets>From $20</div>${filler}`;
// Same structure as KONG's event page: price and button in the bottom bar, options inside the sheet.
const event = (button = '<a class=primary href="#tickets">Tickets $25.50</a>') => `<button aria-label=Share>S</button><button aria-label=Back>B</button>${button}<h1 id=t>Sample event</h1><section class=tickets-section><a class=line href="#tickets">General <span data-inclusive-tier-id=t1>Total</span></a></section>${filler}
  <style>#tickets{display:none}#tickets:target{display:block}</style><div id=tickets><div class=form><a class=ticket-option data-ticket-tier-id=t1 href="#tickets">General</a><a class=button href="#stripe-payment">Continue</a></div></div>`;

test("a real browser against a small copy", { skip: !existsSync(chromium.executablePath()) && "no Chromium here", timeout: 500_000 }, async t => {
  let pages: Record<string, (request: IncomingMessage, response: ServerResponse) => void | string> = {}; const received: string[] = [], hits = new Map<string, number>();
  const server = createServer((request, response) => {
    const url = request.url!.split("?")[0]; received.push(`${request.method} ${url}`); hits.set(url, (hits.get(url) || 0) + 1);
    const answer = pages[url]?.(request, response); if (response.writableEnded) return;
    if (answer === undefined) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { "content-type": answer.startsWith("{") || answer.startsWith("[") ? "application/json" : "text/html" }); response.end(answer);
  });
  server.on("upgrade", (request, socket) => { received.push(`UPGRADE ${request.url}`); socket.destroy(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser: Browser = await chromium.launch({ args: KONG_SCREENS_BROWSER_ARGS }), origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const see = async (screen: KongScreenResult["screen"], more: ScreensOptions = {}) => { received.length = 0; hits.clear(); return (await runKongScreens({ origin, browser, only: [screen], phones: ["iphone"], contentMs: 1500, settleMs: 300, pauseMs: 0, retryMs: 0, restartMs: 0, ...more })).results[0]; };
  const lists = { "/api/events": () => JSON.stringify([{ id: EVENT, title: "DOM DOLLA — Good Fortune", venueId: VENUE }]), "/api/marketplace/quote": () => "{}" };
  try {
    await t.test("good home: nothing but reads ever reaches the server", async () => {
      pages = { "/": () => doc(home, "fetch('/api/analytics/visit',{method:'POST',body:'x'}).catch(()=>{});navigator.sendBeacon('/api/beacon','x');new WebSocket('ws://'+location.host+'/ws')"), "/events": () => doc(home) };
      const result = await see("home");
      assert.deepEqual([result.state, result.codes, result.attempts], ["ok", [], 1]); assert.ok(result.blockedSends >= 1);
      assert.ok(received.every(line => line.startsWith("GET ")), received.join());
    });
    await t.test("blank, spinner, error text, wrong screen", async () => {
      const shots = mkdtempSync(path.join(tmpdir(), "screens-"));
      for (const [body, code] of [["", "BLANK"], ["<div role=progressbar style='width:20px;height:20px'></div>", "SPINNER"], ["This screen could not be opened. Please try again.", "ERROR_TEXT"]]) {
        pages = { "/events": () => doc(body) }; const result = await see("events", { shots });
        assert.deepEqual([result.state, result.codes, result.attempts], ["failed", [code], 2]);
      }
      assert.deepEqual(readdirSync(shots), ["events-iphone.png"]);
      pages = { "/map": () => doc(home, "history.replaceState(null,'','/events')") }; assert.deepEqual((await see("map")).codes, ["WRONG_SCREEN"]);
      pages = { "/venues": () => doc(home, "history.replaceState(null,'','/events')") }; const gap = await see("venues");
      assert.deepEqual([gap.state, gap.codes, gap.attempts], ["not_measured", ["ADDRESS_NOT_BUILT"], 1], "a known gap is not a failure");
      pages = { "/venues": () => doc("This screen could not be opened.") }; assert.deepEqual((await see("venues")).codes, ["ERROR_TEXT"], "a broken screen still is");
    });
    const quiet = async (name: string, script: string, more: typeof pages = {}) => t.test(name, async () => {
      pages = { "/events": () => doc(home, script), "/blank": () => doc("<p>new tab</p>", "fetch('/api/popup',{method:'POST',body:'x'}).catch(()=>{});navigator.sendBeacon('/api/beacon','x')"), ...more };
      const result = await see("events", { settleMs: 1500 }); await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal(result.state, "ok"); assert.ok(result.blockedSends >= 1, "the attempt is counted"); assert.deepEqual(received.filter(line => !line.startsWith("GET ") || /blank|leak/.test(line)), []);
    });
    const worker = (body: string) => ({ "/worker.js": (_request: IncomingMessage, response: ServerResponse) => { response.writeHead(200, { "content-type": "text/javascript" }); response.end(body); } });
    await quiet("a new tab sends nothing", "window.open('/blank')");
    await quiet("a new tab without opener sends nothing", "const a=document.createElement('a');a.href='/blank';a.target='_blank';a.rel='noopener';document.body.append(a);a.click()");
    await quiet("a form sent into a new tab sends nothing", "const f=document.createElement('form');f.method='post';f.action='/leak';f.target='_blank';document.body.append(f);f.submit()");
    await quiet("a SharedWorker sends nothing", "try{new SharedWorker('/worker.js')}catch{}", worker("fetch('/api/shared',{method:'POST',body:'x'}).catch(()=>{});navigator.sendBeacon?.('/api/b','x')"));
    await quiet("a SharedWorker taken from a new frame sends nothing", "const f=document.createElement('iframe');document.body.append(f);try{new f.contentWindow.SharedWorker('/worker.js')}catch{};try{new SharedWorker('/worker.js')}catch{}", worker("fetch('/api/shared',{method:'POST',body:'x'}).catch(()=>{})"));
    await quiet("a normal worker sends nothing, not even over a live connection", "new Worker('/worker.js')", worker("fetch('/api/worker',{method:'POST',body:'x'}).catch(()=>{});try{new WebSocket('ws://'+location.host+'/leak')}catch{}"));
    await quiet("fetchLater sends nothing", "try{fetchLater('/api/later',{method:'POST',body:'x',activateAfter:0})}catch{}");
    await quiet("WebSocketStream sends nothing", "try{new WebSocketStream('ws://'+location.host+'/leak')}catch{}");
    await quiet("an empty new tab sends nothing", "const w=window.open('about:blank');try{w.navigator.sendBeacon('/api/beacon','x')}catch{};try{w.fetch('/api/x',{method:'POST'})}catch{}");
    await quiet("an empty tab opened by a link sends nothing", "window.go=w=>{try{w.navigator.sendBeacon('/api/beacon','x')}catch{}};const a=document.createElement('a');a.target='t';a.rel='opener';a.href=\"javascript:opener.go(window)\";document.body.append(a);a.click()");
    await quiet("a new empty frame used at once sends nothing", "const f=document.createElement('iframe');document.body.append(f);const w=f.contentWindow;w.navigator.sendBeacon('/api/beacon','x');try{w.fetchLater('/api/later',{method:'POST',activateAfter:0})}catch{};try{new w.WebSocketStream('ws://'+location.host+'/leak')}catch{}");
    await quiet("a link ping sends nothing", "const a=document.createElement('a');a.href='#x';a.ping='/api/ping';document.body.append(a);a.click()");
    const RUNS = 12;
    await t.test(`closing the page sends nothing, ${RUNS} runs each`, async () => {
      const way = { beacon: "navigator.sendBeacon('/leak','x')", post: "fetch('/leak',{method:'POST',body:'x',keepalive:true}).catch(()=>{})", plain: "fetch('/leak',{method:'POST',body:'x'}).catch(()=>{})", sync: "try{const x=new XMLHttpRequest();x.open('POST','/leak',false);x.send('x')}catch{}",
        frame: "const f=document.createElement('iframe');document.body.append(f);f.contentWindow.navigator.sendBeacon('/leak','x');f.contentWindow.fetch('/leak',{method:'POST',keepalive:true}).catch(()=>{})", later: "try{fetchLater('/leak',{method:'POST',body:'x'})}catch{}", get: "fetch('/leak?get',{keepalive:true}).catch(()=>{})" };
      const leaks: string[] = [];
      for (const [name, send] of Object.entries(way)) {
        pages = { "/events": () => doc(home, `const go=()=>{${send}};for(const e of ['pagehide','unload','beforeunload'])addEventListener(e,go);document.addEventListener('visibilitychange',go);${name === "later" ? "go()" : ""}`) };
        for (let i = 0; i < RUNS; i++) { const result = await see("events", { settleMs: 50 }); await new Promise(resolve => setTimeout(resolve, 150)); assert.equal(result.state, "ok"); leaks.push(...received.filter(line => /leak/.test(line)).map(line => `${name}: ${line}`)); }
      }
      assert.deepEqual(leaks, []);
    });
    await t.test("ending on another host is not KONG, even with the same path", async () => {
      const other: string[] = []; const elsewhere = createServer((request, response) => { other.push(request.url!); response.writeHead(200, { "content-type": "text/html" }); response.end(doc(home)); });
      await new Promise<void>(resolve => elsewhere.listen(0, "127.0.0.1", resolve)); const away = `http://127.0.0.1:${(elsewhere.address() as { port: number }).port}`;
      const go = (to: string) => (_request: IncomingMessage, response: ServerResponse) => { response.writeHead(302, { location: to }); response.end(); };
      try {
        pages = { "/events": go(`${away}/events`) }; const left = await see("events"); assert.deepEqual(left.codes, ["LEFT_KONG"]); assert.equal(left.blockedSends, 1, "the blocked redirect is counted once");
        pages = { "/events": go("/hop"), "/hop": go(`${away}/events`) }; assert.deepEqual((await see("events")).codes, ["LEFT_KONG"]);
        pages = { "/events": () => doc(home, "setTimeout(()=>{location.href='/hop'},600)"), "/hop": go(`${away}/events`) }; assert.ok((await see("events", { settleMs: 1500 })).codes.includes("LEFT_KONG"));
        pages = { "/": go("/events"), "/events": () => doc(home) }; assert.deepEqual((await see("home")).codes, [], "a redirect inside KONG is fine");
        assert.deepEqual(other, [], "the other host is never contacted");
      } finally { elsewhere.closeAllConnections(); elsewhere.close(); }
    });
    await t.test("fails once, works the second time: not a failure", async () => {
      pages = { "/events": (_request, response) => { if (hits.get("/events") === 1) { response.writeHead(503); response.end("KONG is not ready"); } return doc(home); } };
      const result = await see("events"); assert.deepEqual([result.state, result.attempts], ["ok", 2]);
    });
    await t.test("overflow, uncaught error, failed request, button out of reach", async () => {
      pages = { "/api/x": (_request, response) => { response.writeHead(500); response.end(); }, "/events": () => doc(home.replace("<button data-testid=tab-map", "<button style='position:absolute;top:9000px' data-testid=tab-map") + "<div style='width:900px;height:5px'></div>", "fetch('/api/x');setTimeout(()=>{throw Error('x')},50)") };
      const result = await see("events"); assert.deepEqual([...result.codes].sort(), ["BUTTON_MISSING", "OVERFLOW", "PAGE_ERROR", "REQUEST_FAILED"]); assert.ok(result.overflowPx > 400);
    });
    await t.test("the sample event inside the page does not count as the real one", async () => {
      pages = { ...lists, [`/event/${EVENT}`]: () => doc(event()) }; assert.deepEqual((await see("event")).codes, ["CONTENT_MISSING"]);
      pages = { ...lists, [`/event/${EVENT}`]: () => doc(event(), "t.textContent='Dom Dolla - GOOD FORTUNE'") }; assert.deepEqual((await see("event")).codes, []);
    });
    await t.test("tickets: opens the options and goes no further", async () => {
      const tiers = { [`/api/events/${EVENT}/ticket-tiers`]: () => JSON.stringify({ ticketTiers: [{ id: "t1", price: 25, isActive: true }] }) };
      pages = { ...lists, ...tiers, [`/event/${EVENT}`]: () => doc(event(), "addEventListener('hashchange',()=>fetch(location.hash==='#stripe-payment'?'/api/paid':'/api/marketplace/quote',{method:'POST'}).catch(()=>{}))") };
      const result = await see("tickets"); assert.deepEqual([result.state, result.codes], ["ok", []]); assert.equal(result.blockedSends, 1, "only the price calculation was attempted");
      assert.ok(received.every(line => line.startsWith("GET ")));
      for (const [button, code] of [['<a class=primary href="https://example.com/">View Tickets</a>', "TICKET_BUTTON_MISSING"], ['<a class=primary href="#tickets">Tickets</a>', "TICKET_PRICE_MISSING"], ['<a class=primary href="#tickets" onclick="return false">Tickets $25.50</a>', "CHECKOUT_NOT_OPEN"]] as const) {
        pages[`/event/${EVENT}`] = () => doc(event(button)); assert.deepEqual((await see("tickets")).codes, [code]);
      }
      pages = { ...lists, [`/api/events/${EVENT}/ticket-tiers`]: () => '{"ticketTiers":[]}' }; assert.deepEqual((await see("tickets")).codes, ["NO_KONG_TICKETS"]);
    });
  } finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
