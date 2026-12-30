// Opens KONG's public pages as a visitor would, on an iPhone and an Android screen, one at a time.
//   node --import tsx script/kong-screens.ts --out run.json --shots dir      looks (no secrets needed)
//   node --import tsx script/kong-screens.ts --store run.json                saves a finished run
// It cannot change anything in KONG: the browser itself drops every request that is not a read, every
// live connection and every tracker, so nothing is signed in, submitted, reserved, paid or counted as a visit.
// The log is public: it prints fixed codes and counts only.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import net, { type Socket } from "node:net";
import path from "node:path";
import { chromium, devices, type Browser, type BrowserContext, type Page } from "playwright";
import { addKongScreensRun, judgeKongScreen, kongScreensNamespace, kongScreensRunSchema, kongScreensStateSchema, kongScreenState, parseKongScreensState, KONG_SCREEN_IDS, KONG_SCREENS_DEVICES,
  type KongScreenCode, type KongScreenResult, type KongScreensRun } from "../shared/kong-screens";

export const KONG_ORIGIN = "https://kongnightlife.com";
const PHONES = { iphone: devices["iPhone 13"], android: devices["Pixel 7"] } as const;
type ScreenId = KongScreenResult["screen"]; type DeviceId = KongScreenResult["device"];
type Target = { path: string; ends?: string[]; ready: string[]; minText: number; buttons: string[]; elsewhere?: "NOT_OPEN_TO_VISITORS" | "ADDRESS_NOT_BUILT"; mapbox?: boolean; says?: string };
const HOME: Omit<Target, "path" | "ends"> = { ready: ["[data-testid=home-card-tickets]"], minText: 600, buttons: ["[data-testid=home-city-picker-trigger]", "[data-testid=header-profile-button]", "[data-testid=tab-map]"] };
const TABS = ["[data-testid=tab-home]", "[data-testid=tab-map]"];
// `ready` = the element that only exists once real data arrived. `buttons` = must be inside the first screen.
export const KONG_SCREEN_TARGETS: Record<Exclude<ScreenId, "event" | "tickets" | "venue">, Target> = {
  home: { ...HOME, path: "/", ends: ["/", "/events"] },
  events: { ...HOME, path: "/events" },
  map: { path: "/map", ready: ["canvas"], minText: 100, buttons: TABS, mapbox: true },
  // Known gap: robots.txt and the sitemap offer this address, but the published app opens the home instead. Once KONG
  // publishes it, this screen is measured by itself; then remove `elsewhere` so that losing it again is a failure.
  venues: { path: "/venues", ready: ["[data-testid^=chip-venues-loc-]"], minText: 300, says: "spots found", buttons: ["[placeholder^='Search']"], elsewhere: "ADDRESS_NOT_BUILT" },
  restaurants: { path: "/restaurants", ready: ["[data-testid^=restaurant-card-]"], minText: 300, buttons: ["[placeholder^='Search']", ...TABS] },
  // Switched off for visitors on purpose while B2B is not public: then it is "not measured", not a failure.
  b2b: { path: "/b2b", ready: ["[role=button]", "button"], minText: 40, buttons: [], elsewhere: "NOT_OPEN_TO_VISITORS" },
  login: { path: "/login", ready: ["[data-testid=button-send-phone-code]"], minText: 60, buttons: ["[data-testid=button-login-mode-phone]", "[data-testid=button-login-mode-email]", "[data-testid=button-send-phone-code]", "[data-testid=button-google-signin]"] },
};
// The event page is served with a sample event inside: only the real title (or a real ticket) proves that it loaded.
const eventTarget = (id: string, title: string): Target => ({ path: `/event/${id}`, ready: [".tickets-section"], minText: 200, buttons: ["[aria-label=Share]", "[aria-label=Back]"], says: title });
const ticketsTarget = (id: string): Target => ({ ...eventTarget(id, ""), ready: [".tickets-section [data-inclusive-tier-id]"] });
const venueTarget = (id: string): Target => ({ path: `/venue/${id}`, ready: ["[data-testid=button-share-venue]"], minText: 150, buttons: ["[data-testid=button-share-venue]", ...TABS] });

const TRACKERS = /(^|\.)(facebook\.(com|net)|google-analytics\.com|googletagmanager\.com|doubleclick\.net|tiktok\.com|clarity\.ms|hotjar\.com|segment\.(io|com)|events\.mapbox\.com)$/;
const PRIVACY_CHOICE = /^(reject all|reject|decline|decline all|only necessary|necessary only|use necessary cookies only|rechazar todo|rechazar|solo necesarias)$/i;
const UUID = /^[a-f0-9-]{36}$/i;
const plain = (value: string) => value.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export type ScreensOptions = { origin?: string; shots?: string; only?: ScreenId[]; phones?: DeviceId[]; ticketEvent?: string; contentMs?: number; settleMs?: number; pauseMs?: number; retryMs?: number; restartMs?: number; totalMs?: number; browser?: Browser };

/** Only KONG itself, or a test copy on this same machine. */
export function screensOrigin(value = KONG_ORIGIN): string {
  const url = new URL(value);
  if (url.origin !== KONG_ORIGIN && !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) throw Error("ORIGIN_NOT_ALLOWED");
  return url.origin;
}

type Look = { codes: KongScreenCode[]; contentMs: number | null; overflowPx: number; pageErrors: number; failedRequests: number; blockedSends: number; shot: Buffer | null };

/** Engine switches: the filters below cannot see what these send, so the browser runs without them. */
export const KONG_SCREENS_BROWSER_ARGS = ["--disable-blink-features=SharedWorker,WebSocketStream,FetchLaterAPI", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"];
const WORKER_MARK = "kong-screens-worker";
const WORKER_OFFLINE = "for (const name of ['WebSocket','WebSocketStream','WebTransport','EventSource','Worker']) { try { Object.defineProperty(self, name, { value: undefined }); } catch {} };";
type Guard = { page: Page | null; mapbox: boolean; blocked: number; leftKong: boolean; away: Set<string>; line: PhoneLine };

/** The phone's only way out. Cutting it drops every open connection, so whatever a page tries while it closes has nowhere to go. */
type PhoneLine = { url: string; open(): void; cut(): void; close(): Promise<void> };
async function phoneLine(upstream?: string): Promise<PhoneLine> {
  let live = false; const sockets = new Set<Socket>(), next = upstream ? new URL(upstream) : null;
  const keep = (socket: Socket) => { sockets.add(socket); socket.on("error", () => socket.destroy()); socket.once("close", () => sockets.delete(socket)); return socket; };
  const server = http.createServer((request, response) => {
    // Plain http is only ever a test copy on this machine.
    if (!live || !URL.canParse(request.url!)) { request.destroy(); return; }
    const out = http.request(request.url!, { method: request.method, headers: request.headers, agent: false }, answer => { response.writeHead(answer.statusCode!, answer.headers); answer.pipe(response); });
    out.on("socket", keep); out.on("error", () => response.destroy()); request.pipe(out);
  });
  server.on("connection", keep);
  server.on("connect", (request, client: Socket, head) => {
    if (!live) { client.destroy(); return; }
    const [, host, port] = /^\[?([^\]]+?)\]?:(\d+)$/.exec(request.url || "") ?? []; if (!host) { client.destroy(); return; }
    const out = keep(net.connect(next ? Number(next.port || 80) : Number(port), next ? next.hostname : host));
    out.once("close", () => client.destroy()); client.once("close", () => out.destroy());
    out.once("connect", () => {
      if (next) out.write(`CONNECT ${request.url} HTTP/1.1\r\nHost: ${request.url}\r\n${next.username ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(next.username)}:${decodeURIComponent(next.password)}`).toString("base64")}\r\n` : ""}\r\n`);
      else client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      out.write(head); out.pipe(client); client.pipe(out);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const cut = () => { live = false; for (const socket of sockets) socket.destroy(); };
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, open: () => { live = true; }, cut, close: () => { cut(); return new Promise(resolve => server.close(() => resolve())); } };
}

/** One filter for everything the phone does: the page, its frames and workers, and any tab that it tries to open. */
async function guardContext(context: BrowserContext, origin: string, line: PhoneLine): Promise<Guard> {
  const guard: Guard = { page: null, mapbox: false, blocked: 0, leftKong: false, away: new Set(), line };
  await context.exposeBinding("__kongScreensBlocked", () => { guard.blocked++; });
  // As text: a compiled function would carry a helper that does not exist inside the page.
  // Workers lose live connections too: the filter for those works only in pages.
  await context.addInitScript(`(() => {
    // A tab that has just been opened cannot report yet, so it counts through the page that opened it.
    const count = () => { for (const from of [window.opener, window]) try { void from.__kongScreensBlocked(); return; } catch {} };
    Object.defineProperty(window, "SharedWorker", { configurable: false, get() { count(); return undefined; } });
    for (const name of ["WebSocketStream", "fetchLater"]) Object.defineProperty(window, name, { configurable: false, get() { count(); return undefined; } });
    // "Accepted", so that the page does not try again by another way.
    Object.defineProperty(Navigator.prototype, "sendBeacon", { configurable: false, writable: false, value() { count(); return true; } });
    // An empty new tab can be used by its opener before any filter is inside it: none is ever handed over.
    Object.defineProperty(window, "open", { configurable: false, writable: false, value() { count(); return null; } });
    const RealWorker = window.Worker, off = ${JSON.stringify(WORKER_OFFLINE)};
    if (RealWorker) window.Worker = new Proxy(RealWorker, { construct(target, [url, options]) {
      const full = new URL(url, document.baseURI);
      // A worker from a page's own address keeps that address: the filter below adds the same lines to its file.
      if (/^http/.test(full.protocol)) { full.searchParams.set("${WORKER_MARK}", "1"); return new target(full.href, options); }
      const load = JSON.stringify(full.href), start = options?.type === "module" ? "await import(" + load + ");" : "importScripts(" + load + ");";
      return new target(URL.createObjectURL(new Blob([off + start], { type: "text/javascript" })), options);
    } });
  })();`);
  await context.routeWebSocket(/.*/, () => { guard.blocked++; });
  await context.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()), block = () => route.abort("blockedbyclient");
    // The first request of a new tab has no frame yet; asking for it throws.
    let owner: Page | null = null, main = false; try { const frame = request.frame(); owner = frame.page(); main = frame === owner.mainFrame(); } catch { /* a new tab */ }
    if (!owner || owner !== guard.page) { guard.blocked++; return block(); }
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) { guard.blocked++; return block(); }
    // Never leave KONG: a ticket or ride link must not open another company's page.
    if (request.isNavigationRequest() && main && url.origin !== origin) { guard.leftKong = true; guard.away.add(url.href); return block(); }
    if (TRACKERS.test(url.hostname) || (!guard.mapbox && /(^|\.)mapbox\.com$/.test(url.hostname))) return block();
    if (url.searchParams.has(WORKER_MARK)) {
      url.searchParams.delete(WORKER_MARK);
      const file = await route.fetch({ url: url.href, maxRedirects: 0 }).catch(() => null); if (!file) return block();
      return route.fulfill({ response: file, body: WORKER_OFFLINE + await file.text() });
    }
    return route.continue();
  });
  context.on("page", page => { if (guard.page && page !== guard.page) { guard.blocked++; void page.close().catch(() => undefined); } });
  return guard;
}

/** The filter above sees only the first address of a redirect. This one sees every step before it is requested. */
async function stayOnKong(page: Page, origin: string, guard: Guard) {
  const session = await page.context().newCDPSession(page), { frameTree } = await session.send("Page.getFrameTree");
  session.on("Fetch.requestPaused", ({ requestId, frameId, request }) => {
    const away = frameId === frameTree.frame.id && new URL(request.url).origin !== origin; if (away) { guard.leftKong = true; guard.away.add(request.url); }
    void (away ? session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }) : session.send("Fetch.continueRequest", { requestId })).catch(() => undefined);
  });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document" }] });
}

async function look(context: BrowserContext, guard: Guard, origin: string, target: Target, tickets: boolean, options: ScreensOptions): Promise<Look> {
  Object.assign(guard, { page: null, mapbox: Boolean(target.mapbox), blocked: 0, leftKong: false, away: new Set() });
  guard.line.open();
  const page = await context.newPage(), width = page.viewportSize()!.width; guard.page = page;
  await stayOnKong(page, origin, guard);
  let pageErrors = 0, failedRequests = 0, notFoundRequests = 0, crashed = false, contentMs: number | null = null, shot: Buffer | null = null, extra: KongScreenCode[] = [];
  const own = (url: string) => URL.canParse(url) && new URL(url).origin === origin;
  page.on("dialog", dialog => void dialog.dismiss().catch(() => undefined));
  page.on("crash", () => { crashed = true; });
  page.on("pageerror", () => { pageErrors++; });
  page.on("response", response => {
    if (!own(response.url()) || response.request().isNavigationRequest()) return;
    // 401/403 is the normal answer to "who is signed in?" for a visitor.
    if (response.status() === 404) notFoundRequests++; else if (response.status() >= 400 && ![401, 403].includes(response.status())) failedRequests++;
  });
  page.on("requestfailed", request => { if (own(request.url()) && request.method() === "GET" && !/ERR_ABORTED|BLOCKED_BY_CLIENT/i.test(request.failure()?.errorText || "")) failedRequests++; });
  try {
    const started = Date.now();
    const response = await page.goto(origin + target.path, { waitUntil: "commit", timeout: 25_000 }).catch(() => null);
    let text = "", ready = false, spinner = false;
    const limit = started + (options.contentMs ?? 20_000);
    while (response && !crashed) {
      const frames = await Promise.all(page.frames().map(frame => frame.evaluate(selectors => ({
        text: document.body?.innerText || "", found: selectors.some(selector => [...document.querySelectorAll(selector)].some(node => node.getClientRects().length > 0)),
        spinner: [...document.querySelectorAll("[role=progressbar],[aria-busy=true]")].some(node => node.getClientRects().length > 0) || /^\s*(loading|cargando)[.…]*\s*$/im.test(document.body?.innerText || ""),
      }), target.ready).catch(() => null)));
      text = frames.map(frame => frame?.text || "").join("\n"); spinner = Boolean(frames[0]?.spinner);
      ready = frames.some(frame => frame?.found) && text.replace(/\s+/g, " ").length >= target.minText && (!target.says || plain(text).includes(plain(target.says)));
      if (ready) { contentMs = Date.now() - started; break; }
      if (response.status() >= 400 || Date.now() > limit) break;
      await sleep(250);
    }
    if (ready) {
      const choice = page.getByRole("button", { name: PRIVACY_CHOICE }).first();
      if (await choice.isVisible().catch(() => false)) await choice.click({ timeout: 2_000 }).catch(() => undefined);
      await sleep(options.settleMs ?? 2_500); // late errors, late layout
    }
    // No named function in here: the TypeScript runner would add a helper that does not exist inside the page.
    const measure = () => page.evaluate(({ buttons, width }) => ({
      overflowPx: Math.max(0, Math.round(Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth || 0, document.getElementById("root")?.scrollWidth || 0) - width)),
      missing: buttons.filter(selector => ![...document.querySelectorAll(selector)].some(node => {
        const box = node.getBoundingClientRect();
        return box.width > 8 && box.height > 8 && box.left < width && box.right > 0 && box.top < window.innerHeight && box.bottom > 0 && getComputedStyle(node).visibility !== "hidden";
      })).length,
    }), { buttons: target.buttons, width });
    let measured = { overflowPx: 0, missing: 0 };
    // Twice because the page may be moving on; a page that cannot be examined is never reported as fine.
    if (response && !crashed) measured = await measure().catch(() => sleep(1_000).then(measure)).catch(() => { crashed = true; return measured; });
    if (tickets && ready) { extra = await openTicketOptions(page); await sleep(500); }
    // The page may move on by itself (KONG sends "/" to its home): judge where the visitor ended up.
    const ended = URL.canParse(page.url()) ? new URL(page.url()).pathname.replace(/(.)\/$/, "$1") : "";
    const codes = [...judgeKongScreen({ status: response?.status() ?? null, crashed, path: ended, text, ready, spinner, missingButtons: measured.missing, contentMs, overflowPx: measured.overflowPx,
      pageErrors, failedRequests, notFoundRequests, paths: target.ends ?? [target.path], leftKong: guard.leftKong || (Boolean(response) && !own(page.url())), elsewhere: target.elsewhere }), ...extra];
    if (kongScreenState(codes) === "failed" && !crashed) shot = await page.screenshot({ timeout: 8_000 }).catch(() => null);
    await leave(page, guard);
    return { codes, contentMs, overflowPx: Math.min(100_000, measured.overflowPx), pageErrors: Math.min(999, pageErrors), failedRequests: Math.min(999, failedRequests + notFoundRequests), blockedSends: Math.min(999, guard.blocked + guard.away.size), shot };
  } finally { await leave(page, guard); }
}

/** Pages like to send something when they are closed. First the line is cut, then the page is left for an empty one, and only then closed. */
async function leave(page: Page, guard: Guard) {
  guard.line.cut(); if (page.isClosed()) return;
  await page.goto("about:blank", { timeout: 5_000 }).catch(() => undefined);
  await page.close().catch(() => undefined);
  await sleep(300); // the line stays cut until the next page starts
}

/** Price → buy button → ticket sheet, and stop. The next button asks to sign in and then creates a payment in Stripe. */
async function openTicketOptions(page: Page): Promise<KongScreenCode[]> {
  // The bar at the bottom ("Tickets $25.50"); links to another company's ticket page are never pressed.
  const buy = page.locator("a.primary[href='#tickets']").first(), sheet = page.locator("#tickets"), codes: KongScreenCode[] = [];
  if (!await buy.isVisible().catch(() => false)) return ["TICKET_BUTTON_MISSING"];
  if (!/\$\s?\d/.test(await buy.innerText().catch(() => ""))) codes.push("TICKET_PRICE_MISSING");
  await buy.click({ timeout: 5_000 }).catch(() => undefined);
  const opened = await sheet.waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false);
  if (!opened || !await sheet.locator(".ticket-option[data-ticket-tier-id]").first().isVisible().catch(() => false) || !await sheet.locator(".form > a.button").first().isVisible().catch(() => false)) codes.push("CHECKOUT_NOT_OPEN");
  return codes;
}

/** One real event and venue from KONG's own public list, plus an event whose tickets KONG itself sells. */
async function findExamples(context: BrowserContext, origin: string, ticketEvent?: string) {
  const read = async (url: string): Promise<any> => { const response = await context.request.get(origin + url, { timeout: 20_000 }).catch(() => null); return response?.ok() ? response.json().catch(() => null) : null; };
  const list = await read("/api/events?market=miami&limit=40"), rows: any[] = Array.isArray(list) ? list.filter(row => UUID.test(row?.id)) : [];
  let tickets: string | null = null;
  const candidates = ticketEvent && UUID.test(ticketEvent) ? [ticketEvent] : rows.filter(row => !row.ticketUrl).sort((a, b) => Number(Boolean(b.organizerId)) - Number(Boolean(a.organizerId))).slice(0, 4).map(row => row.id as string);
  for (const id of candidates) {
    const data = await read(`/api/events/${id}/ticket-tiers`);
    if (Array.isArray(data?.ticketTiers) && data.ticketTiers.some((tier: any) => tier && tier.isActive !== false && !tier.soldOut && Number(tier.price) > 0)) { tickets = id; break; }
    await sleep(500);
  }
  const event = rows.find(row => row.venueId && plain(String(row.title || "")).length > 3);
  return { event: event ? { id: event.id as string, title: String(event.title) } : undefined, venue: rows.find(row => UUID.test(row.venueId))?.venueId as string | undefined, tickets };
}

export async function runKongScreens(options: ScreensOptions = {}): Promise<KongScreensRun> {
  const origin = screensOrigin(options.origin), started = Date.now(), results: KongScreenResult[] = [];
  const upstream = origin === KONG_ORIGIN ? process.env.HTTPS_PROXY : undefined;
  const browser = options.browser ?? await chromium.launch({ args: KONG_SCREENS_BROWSER_ARGS });
  let down = 0, waitedForRestart = false, examples: Awaited<ReturnType<typeof findExamples>> | undefined;
  try {
    for (const device of options.phones ?? KONG_SCREENS_DEVICES) {
      // A clean phone with no account, no saved permissions and no location.
      const line = await phoneLine(upstream);
      const context = await browser.newContext({ proxy: { server: line.url, bypass: "<-loopback>" }, ...PHONES[device], serviceWorkers: "block", acceptDownloads: false, permissions: [], locale: "en-US", timezoneId: "America/New_York" });
      const guard = await guardContext(context, origin, line);
      try {
        for (const screen of (options.only ?? KONG_SCREEN_IDS)) {
          const skip = (code: KongScreenCode) => results.push({ screen, device, state: "not_measured", codes: [code], contentMs: null, overflowPx: 0, pageErrors: 0, failedRequests: 0, blockedSends: 0, attempts: 0 });
          if (Date.now() - started > (options.totalMs ?? 12 * 60_000)) { skip("TIME_LIMIT"); continue; }
          if (down >= 2) { skip("SITE_DOWN"); continue; }
          if (!examples?.event && ["event", "tickets", "venue"].includes(screen)) { line.open(); examples = await findExamples(context, origin, options.ticketEvent); line.cut(); }
          if (screen === "event" && !examples?.event) { skip("NO_EVENT_FOUND"); continue; }
          if (screen === "venue" && !examples?.venue) { skip("NO_VENUE_FOUND"); continue; }
          if (screen === "tickets" && !examples?.tickets) { skip("NO_KONG_TICKETS"); continue; }
          const target = screen === "event" ? eventTarget(examples!.event!.id, examples!.event!.title) : screen === "tickets" ? ticketsTarget(examples!.tickets!) : screen === "venue" ? venueTarget(examples!.venue!) : KONG_SCREEN_TARGETS[screen];
          if (results.length) await sleep(options.pauseMs ?? 2_000);
          let seen: Look = await look(context, guard, origin, target, screen === "tickets", options), attempts = 1;
          if (["failed", "warning"].includes(kongScreenState(seen.codes))) {
            // A publish restarts KONG for about a minute: wait once for it before calling anything broken.
            const restart: boolean = seen.codes.includes("NOT_READY") && !waitedForRestart; waitedForRestart ||= restart;
            await sleep(restart ? options.restartMs ?? 75_000 : options.retryMs ?? 5_000);
            seen = await look(context, guard, origin, target, screen === "tickets", options); attempts = 2;
          }
          down = seen.codes.some(code => code === "NO_RESPONSE" || code === "NOT_READY") ? down + 1 : 0;
          results.push({ screen, device, state: kongScreenState(seen.codes), codes: seen.codes, contentMs: seen.contentMs, overflowPx: seen.overflowPx, pageErrors: seen.pageErrors, failedRequests: seen.failedRequests, blockedSends: seen.blockedSends, attempts });
          if (options.shots && seen.shot) { await mkdir(options.shots, { recursive: true }); await writeFile(path.join(options.shots, `${screen}-${device}.png`), seen.shot); }
        }
      } finally { line.cut(); await context.close().catch(() => undefined); await line.close(); }
    }
  } finally { if (!options.browser) await browser.close().catch(() => undefined); }
  return kongScreensRunSchema.parse({ at: new Date(started).toISOString(), ms: Date.now() - started, results });
}

/** Same store and owner as "Equipo técnico de KONG", in a row of its own. An unreadable row is never overwritten. */
export async function storeKongScreens(run: KongScreensRun, owner: string, store: { transact(owner: string, change: (raw: string | null) => Promise<string>): Promise<string> }) {
  const valid = kongScreensRunSchema.parse(run);
  await store.transact(kongScreensNamespace(owner), async raw => JSON.stringify(kongScreensStateSchema.parse(addKongScreensRun(parseKongScreensState(raw), valid))));
}

async function main() {
  const value = (name: string) => { const index = process.argv.indexOf(name); return index < 0 ? undefined : process.argv[index + 1]; };
  const saved = value("--store");
  if (saved) {
    const run = kongScreensRunSchema.parse(JSON.parse(await readFile(saved, "utf8")));
    const [{ getCouncilStore }, { getSystemUserId }] = await Promise.all([import("../server/agent-council-store"), import("../server/user-context")]);
    if (!process.env.DATABASE_URL || !process.env.DEFAULT_USER_ID) throw Error("STORE_NOT_CONFIGURED");
    await storeKongScreens(run, getSystemUserId(), await getCouncilStore());
    console.log(JSON.stringify({ stored: true, results: run.results.length })); return;
  }
  const list = <T extends string>(name: string, allowed: readonly T[]) => { const items = value(name)?.split(",") as T[] | undefined; if (items?.some(item => !allowed.includes(item))) throw Error("UNKNOWN_OPTION"); return items; };
  const run = await runKongScreens({ shots: value("--shots"), only: list("--only", KONG_SCREEN_IDS), phones: list("--phones", KONG_SCREENS_DEVICES), ticketEvent: process.env.KONG_SCREENS_TICKET_EVENT?.trim() });
  if (value("--out")) await writeFile(value("--out")!, JSON.stringify(run));
  console.log(JSON.stringify(run));
}
if (process.argv[1] && path.basename(process.argv[1]) === "kong-screens.ts") main().then(() => process.exit(0), error => {
  // Never the message: it could carry an address or a page's text into a public log.
  console.error(JSON.stringify({ state: "error", code: /^[A-Z_]{3,40}$/.test(String((error as Error)?.message)) ? (error as Error).message : "SCREENS_FAILED" })); process.exit(1);
});
