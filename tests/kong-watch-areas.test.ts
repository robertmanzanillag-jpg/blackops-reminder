import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyKongAreas, joinKongReport, kongAreasView, KONG_CITIES, kongAreasNotices, kongAreasReport, kongPeakHour, nextKongCities, nextKongImages, parseKongAreasState, readKongEvents, type KongAreaRead, type KongAreasState } from "../shared/kong-watch-areas";
import { kongAreasNamespace, kongWatchAreas, publicImageUrl, runKongAreas } from "../server/kong-watch-areas";
import { buildKongCrew } from "../shared/kong-crew";
import { kongTechHealthSchema } from "../shared/kong-watch-health";
import { kongWatchReport, kongWatchView } from "../shared/kong-watch-view";
import { kongSignalsView, nextKongSignals } from "../shared/kong-watch-signals";
import { kongCrewFixture } from "./fixtures/kong-crew";
import { emptyKongWatchState } from "../shared/kong-watch-alerts";
import { registerKongTechTeamRoutes } from "../server/kong-tech-team-routes";
import { emptyKongTechState, KONG_TECH_TARGETS, kongTechView, parseKongTechState } from "../shared/kong-tech-team";
import { kongTechNamespace, runKongTechTeam, type KongTechDeps } from "../server/kong-tech-team";

// A Wednesday morning in Miami: no peak.
const T0 = Date.parse("2026-12-30T15:00:00Z"), MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, iso = (at: number) => new Date(at).toISOString(), hash = (value: string) => value.slice(-12);
const event = (id: string, over: object = {}) => ({ id, title: `Night ${id}`, startDate: iso(T0 + DAY), endDate: iso(T0 + DAY + 6 * HOUR), startDatePrecision: "instant", coverImage: `https://cdn.example.com/${id}.jpg`, images: [], venueImage: null, venueName: "Club", venueAddress: "1 St", latitude: "25.80", longitude: "-80.20", minPrice: "20.00", maxPrice: null, priceCurrency: "USD", isFreeVerified: false, ...over });
const memory = () => { const rows = new Map<string, string>(); return { rows, read: async (key: string) => rows.get(key) ?? null, transact: async (key: string, change: (raw: string | null) => Promise<string>) => { const next = await change(rows.get(key) ?? null); rows.set(key, next); return next; } }; };
const quality = (over: object) => Object.entries(readKongEvents([event("a", over)], "miami", T0)).filter(([, n]) => n).map(([kind]) => kind);

test("content: each fault is seen, and what is right in KONG today is not one", () => {
  assert.deepEqual(quality({}), []);
  assert.deepEqual(quality({ startDate: iso(T0 - 3 * DAY), endDate: iso(T0 + DAY) }), [], "a week pass that is still going"); assert.deepEqual(quality({ startDate: iso(T0 - 11 * HOUR), endDate: null }), [], "no end: last night's can still be on");
  assert.deepEqual(quality({ startDate: iso(T0 - 9 * HOUR), endDate: iso(T0 - 2 * HOUR) }), ["over"]); assert.deepEqual(quality({ startDate: iso(T0 - 14 * HOUR), endDate: null }), ["over"]); assert.deepEqual(quality({ startDate: iso(T0 - 30 * HOUR), endDate: null, startDatePrecision: "date" }), []); assert.deepEqual(quality({ startDate: iso(T0 - 40 * HOUR), endDate: null, startDatePrecision: "date" }), ["over"]);
  assert.deepEqual(quality({ coverImage: null, venueImage: "/assets/assets/images/empty-events.f72.png" }), ["noImage"]); assert.deepEqual(quality({ coverImage: null, venueImage: "/uploads/venues/x.webp" }), []); assert.deepEqual(quality({ coverImage: "/api/image-proxy?url=https%3A%2F%2Fx.example%2Fa.webp" }), []);
  assert.deepEqual(quality({ startDate: null }), ["noDate"]); assert.deepEqual(quality({ venueName: " ", venueAddress: null }), ["noPlace"]);
  assert.deepEqual(quality({ latitude: "-34.6", longitude: "-58.4" }), ["elsewhere"]); assert.deepEqual(quality({ latitude: "26.12", longitude: "-80.14" }), [], "Fort Lauderdale is Miami for KONG"); for (const none of [{ latitude: null }, { latitude: "0", longitude: "0" }, { latitude: "x" }]) assert.deepEqual(quality(none), []);
  assert.deepEqual(quality({ minPrice: "0.00" }), ["price"]); assert.deepEqual(quality({ minPrice: "0", isFreeVerified: true }), []); assert.deepEqual(quality({ minPrice: null }), []); assert.deepEqual(quality({ maxPrice: "99999" }), ["price"]); assert.deepEqual(quality({ minPrice: "50", maxPrice: "20" }), ["price"]); assert.deepEqual(quality({ minPrice: "-1" }), ["price"]);
  assert.deepEqual(quality({ minPrice: "100000", maxPrice: "150000", priceCurrency: "ARS" }), [], "pesos"); assert.deepEqual(quality({ minPrice: "100000", priceCurrency: "XXX" }), []);
  const twice = readKongEvents([event("a"), event("b", { title: " NIGHT  a" }), event("c", { title: "Night a", startDate: iso(T0 + 2 * DAY), endDate: null })], "miami", T0); assert.equal(twice.repeated, 1, "the same party another day is another event");
});

const NOWHERE = { latitude: null, longitude: null };
const reads = (city: string, over: Partial<Record<string, { code?: string; count?: number }>> = {}, rows: object[] = [event("a", NOWHERE), event("b", NOWHERE)]): KongAreaRead[] => (["events", "venues", "restaurants", "tables"] as const).map(list => {
  const own = over[list], count = own?.code ? 0 : own?.count ?? 10; return { city, list, code: own?.code ?? null, count, ...(list === "events" && !own?.code ? { events: { quality: readKongEvents(count ? rows as any : [], city, T0), ids: (count ? rows : []).map((row: any) => ({ id: row.id, start: Date.parse(row.startDate) })) } } : {}) };
});
const go = (steps: Array<[number, KongAreaRead[]]>, state: KongAreasState = parseKongAreasState(null)) => steps.reduce((now, [at, rows]) => applyKongAreas(now, { now: T0 + at, reads: rows, images: [], hash }), state), open = (state: KongAreasState) => state.alerts.filter(row => row.open).map(row => row.id);
const DEAD = { events: { code: "HTTP_502" }, venues: { code: "HTTP_502" }, restaurants: { code: "TIMEOUT" }, tables: { code: "HTTP_502" } }, NONE = { events: { count: 0 }, venues: { count: 0 }, restaurants: { count: 0 }, tables: { count: 0 } };

test("two bad readings before anything is told; empty counts only where there was something", () => {
  assert.deepEqual(open(go([[0, reads("paris", NONE)], [30 * MIN, reads("paris", NONE)]])), [], "never had anything");
  const one = go([[0, reads("paris")], [30 * MIN, reads("paris", { venues: { count: 0 } })]]); assert.deepEqual(open(one), []); const two = go([[60 * MIN, reads("paris", { venues: { count: 0 } })]], one); assert.deepEqual(open(two), ["venues:paris"]);
  assert.match(kongAreasReport(two, T0 + HOUR).join("\n"), /París, locales: la lista llegó vacía \(antes 10\)/); assert.deepEqual(kongAreasNotices(two, []), [], "one list waits for the night");
  assert.deepEqual(open(go([[4 * HOUR, reads("paris")]], two)), ["venues:paris"], "one good reading is not the end"); assert.deepEqual(open(go([[4 * HOUR, reads("paris")], [4.5 * HOUR, reads("paris")]], two)), []);
  assert.deepEqual(open(go([[0, reads("paris", DEAD)], [5 * HOUR, reads("paris", DEAD)]])), [], "hours apart is not in a row");
});
test("urgent only for a whole city, once, and several at once in one message", () => {
  const state = go([[0, reads("paris")], [30 * MIN, [...reads("paris", DEAD), ...reads("dubai", DEAD)]], [60 * MIN, [...reads("paris", DEAD), ...reads("dubai", NONE)]]]); assert.deepEqual(open(state), ["ciudad:paris"], "one alert, not five; an unmeasured city is not down");
  const first = kongAreasNotices(state, []); assert.equal(first.length, 1); assert.match(first[0].text, /una ciudad sin servicio\n- París: no sale nada/); const said = [{ key: first[0].key, group: first[0].group, state: "sent" }]; assert.deepEqual(kongAreasNotices(state, said), []);
  const both = go([[90 * MIN, [...reads("paris", DEAD), ...reads("dubai", DEAD)]], [120 * MIN, [...reads("paris", DEAD), ...reads("dubai", DEAD)]]], state), next = kongAreasNotices(both, said); assert.equal(next.length, 1); assert.match(next[0].text, /2 ciudades sin servicio/);
  const part = go([[0, reads("paris").slice(0, 1).map(row => ({ ...row, code: "TIMEOUT" }))], [30 * MIN, reads("paris").slice(0, 1).map(row => ({ ...row, code: "TIMEOUT" }))]]); assert.deepEqual(open(part), ["events:paris"], "the rest was not read, so the city is not called down");
  assert.equal(parseKongAreasState(JSON.stringify(both)).cities.paris.had.events, 10, "what it had is not forgotten while it is down");
});
test("a list without new events for five days; a full page that only moves up is not news", () => {
  const rows = (from: number, n: number) => Array.from({ length: n }, (_, index) => event(`e${from + index}`, { startDate: iso(T0 + (from + index) * DAY), endDate: null, ...NOWHERE })), daily = (list: (day: number) => object[], days = 7) => go(Array.from({ length: days * 2 }, (_, index) => [index * 12 * HOUR + (index % 2 ? -11.5 * HOUR : 0), reads("boston", {}, list(Math.floor(index / 2)))]));
  assert.deepEqual(open(daily(day => rows(10 + day, 20 - day))), ["parada:boston"]); assert.deepEqual(open(daily(day => rows(10, 6 + day))), []); assert.deepEqual(open(daily(day => rows(10 + day, 40))), ["parada:boston"], "the page is full"); assert.deepEqual(open(daily(() => rows(10, 3))), [], "too few to say");
  assert.match(kongAreasReport(daily(() => rows(10, 9)), T0 + 6.1 * DAY).join("\n"), /Días sin eventos nuevos: Boston \d\. Puede estar parada/);
});
test("all the cities take their turn, one with a doubt is asked again at once and never keeps the rest waiting", () => {
  let state = parseKongAreasState(null); const seen = new Set<string>(); for (let index = 0; index < 6; index++) { const turn = nextKongCities(state); assert.equal(turn.length, 4); turn.forEach(city => seen.add(city)); state = go([[index * 30 * MIN, turn.flatMap(city => reads(city))]], state); } assert.equal(seen.size, KONG_CITIES.length);
  const doubt = nextKongCities(state)[0]; state = go([[3 * HOUR, reads(doubt, { venues: { code: "HTTP_500" } })]], state); assert.equal(nextKongCities(state)[0], doubt);
  let wrong = parseKongAreasState(null); const all = new Set<string>(); for (let index = 0; index < 20; index++) { const turn = nextKongCities(wrong); turn.forEach(city => all.add(city)); wrong = go([[index * 30 * MIN, turn.flatMap(city => reads(city, {}, [event("a", { minPrice: "0", ...NOWHERE })]))]], wrong); } assert.equal(all.size, KONG_CITIES.length, "even when every city has a fault");
  assert.ok(wrong.alerts.filter(row => row.open && row.kind === "price").length > 12);
});
test("images: a second look before it is told, one refused to machines is not broken, and a good one closes it", () => {
  const url = "https://cdn.example.com/a.jpg", look = (state: KongAreasState, at: number, code: "BROKEN" | "OK" | "UNKNOWN" | "HEAVY") => applyKongAreas(state, { now: T0 + at, reads: reads("miami"), images: [{ url, city: "miami", code, until: T0 + 9 * DAY }], hash });
  let state = look(parseKongAreasState(null), 0, "BROKEN"); assert.match(kongAreasReport(state, T0).join("\n"), /Fotos: 1 miradas hoy; ninguna falla/); assert.deepEqual(nextKongImages(state, [], T0 + 30 * MIN), [{ url, city: "miami", until: T0 + 9 * DAY }]); state = look(state, 30 * MIN, "BROKEN"); assert.match(kongAreasReport(state, T0 + 30 * MIN).join("\n"), /1 no cargan/);
  assert.deepEqual(nextKongImages(state, [], T0 + HOUR), [], "told: once a day is enough"); assert.equal(look(state, DAY, "OK").images.length, 0); assert.equal(look(look(parseKongAreasState(null), 0, "BROKEN"), 30 * MIN, "UNKNOWN").images.length, 0);
  assert.deepEqual(nextKongImages(state, [{ url, city: "miami", hash: hash(url), until: T0 + DAY }, ...["b", "c", "d"].map(id => ({ url: `https://x.example.com/${id}`, city: "miami", hash: id, until: T0 + DAY })), { url: "https://x.example.com/p", city: "paris", hash: "p", until: T0 + DAY }], T0 + HOUR).map(row => row.city), ["miami", "paris", "miami"]);
});
test("peak: Thursday to Sunday nights in Miami, and there two readings must be close", () => {
  for (const [at, peak] of [["2027-01-01T01:00:00Z", true], ["2027-01-01T08:59:00Z", true], ["2027-01-01T09:00:00Z", false], ["2027-01-01T00:59:00Z", false], ["2026-12-31T02:00:00Z", false], ["2026-12-31T08:00:00Z", false], ["2027-01-04T08:00:00Z", true], ["2027-01-05T02:00:00Z", false], ["2027-07-02T00:30:00Z", true]] as const) assert.equal(kongPeakHour(Date.parse(at)), peak, at);
  const friday = Date.parse("2027-01-02T02:00:00Z") - T0; assert.deepEqual(open(go([[friday, reads("paris", DEAD)], [friday + 15 * MIN, reads("paris", DEAD)]])), ["ciudad:paris"]); assert.deepEqual(open(go([[friday, reads("paris", DEAD)], [friday + 60 * MIN, reads("paris", DEAD)]])), []);
});
test("the night's text is never too long and an old day is 'no medido'", () => {
  const bad = event("a", { title: "SECRET TITLE", minPrice: "0", coverImage: null, venueName: null, venueAddress: null, latitude: "1", longitude: "1" }), rows = KONG_CITIES.flatMap(([city]) => reads(city, { venues: { code: "HTTP_500" }, tables: { code: "HTTP_500" } }, [bad, { ...bad, id: "b" }])), state = go([[0, rows], [30 * MIN, rows]]), text = kongAreasReport(state, T0 + HOUR).join("\n");
  assert.ok(text.length <= 800); assert.match(text, /^Ciudades: 24 de 24/); assert.doesNotMatch(text, /SECRET/); assert.doesNotMatch(JSON.stringify(state), /SECRET/); assert.deepEqual(kongAreasReport(state, T0 + 2 * DAY), ["Todas las ciudades: no medido."]); assert.deepEqual(kongAreasReport(null, T0), ["Todas las ciudades: no medido."]);
});

test("only ordinary public addresses are asked for an image", () => {
  assert.equal(publicImageUrl("/api/image-proxy?url=x"), "https://kongnightlife.com/api/image-proxy?url=x");
  for (const url of ["http://a.example.com/x", "https://127.0.0.1/x", "https://2130706433/x", "https://0x7f.1/x", "https://[::1]/x", "https://localhost/x", "https://a.internal/x", "https://metadata.google.internal/", "https://a.example.com:8443/x", "https://u:p@a.example.com/x", "https://a.local./x", "file:///etc/passwd", "data:image/png,x", ""]) assert.equal(publicImageUrl(url), null, url);
});
type Answer = (path: string, url: URL) => Response | Promise<Response>;
function site(answer: Answer) {
  let now = T0; const asked: Array<{ url: string; init: RequestInit }> = [], pauses: number[] = [], store = memory();
  const deps = { owner: "o", store, now: () => now, sleep: async (ms: number) => { pauses.push(ms); now += ms; }, fetch: (async (url: string, init: RequestInit) => { asked.push({ url: String(url), init }); now += 300; const parsed = new URL(String(url)); return answer(parsed.pathname, parsed); }) as unknown as typeof fetch };
  return { deps, asked, pauses, store, run: () => runKongAreas(deps), later: (ms: number) => { now += ms; }, set: (at: number) => { now = at; } };
}
const lists: Answer = path => path === "/api/events" ? Response.json([event("a", NOWHERE), event("b", NOWHERE)]) : path.startsWith("/api/") ? Response.json([{ id: 1, name: "x" }, { id: 2, name: "y" }, { id: 3, name: "z" }]) : new Response("jpg", { headers: { "content-type": "image/jpeg" } });
test("a round: four cities, a few images, always GET, one at a time with a pause and without cookies", async () => {
  const w = site(lists), state = await w.run(); assert.equal(w.asked.length, 4 * 4 + 2); assert.ok(w.asked.every(row => row.init.method === "GET" && !row.init.body && row.init.credentials === "omit" && !("Authorization" in (row.init.headers as object)))); assert.ok(w.pauses.length === w.asked.length - 1 && w.pauses.every(ms => ms === 1500));
  assert.equal(Object.keys(state.cities).length, 4); assert.equal(state.lookedImages, 2); assert.ok(w.store.rows.has(kongAreasNamespace("o"))); w.later(30 * MIN); await w.run(); assert.equal(new Set(w.asked.filter(row => row.url.includes("market=")).map(row => /market=([a-z-]+)/.exec(row.url)![1])).size, 8);
});
test("images: broken, heavy, a page instead of a picture, redirected and refused", async () => {
  const code = async (answer: () => Response) => { const w = site((path, url) => url.hostname === "cdn.example.com" ? answer() : lists(path, url)); return (await w.run()).images[0]?.code ?? "none"; }, image = { "content-type": "image/jpeg" };
  assert.equal(await code(() => new Response("", { status: 404 })), "BROKEN"); assert.equal(await code(() => new Response("<html>", { headers: { "content-type": "text/html" } })), "BROKEN"); assert.equal(await code(() => new Response("", { headers: image })), "BROKEN"); assert.equal(await code(() => new Response("x", { headers: { ...image, "content-length": "9000000" } })), "HEAVY"); assert.equal(await code(() => new Response(new Uint8Array(4_000_000), { headers: image })), "HEAVY");
  assert.equal(await code(() => new Response("", { status: 403 })), "none"); assert.equal(await code(() => new Response("jpg", { headers: image })), "none");
  const w = site((path, url) => url.hostname === "cdn.example.com" ? new Response("", { status: 302, headers: { location: "https://169.254.169.254/latest" } }) : lists(path, url)); await w.run(); assert.ok(!w.asked.some(row => row.url.includes("169.254")));
});
test("KONG not answering stops the round; time runs out the same way; nothing read leaves everything as it was", async () => {
  const w = site(async () => { throw Error("down"); }); await w.run(); assert.equal(w.asked.length, 4);
  const slow = site((path, url) => { slow.later(20_000); return lists(path, url); }); await slow.run(); assert.ok(slow.asked.length <= 5, String(slow.asked.length));
});
test("on a peak night a city where nothing answers is asked again before it counts", async () => {
  let down = true, times = 0; const w = site((path, url) => { if (url.searchParams.get("market") === "miami" && down) { if (path === "/api/events" && ++times === 2) down = false; else return new Response("", { status: 502 }); } return lists(path, url); });
  w.set(Date.parse("2027-01-02T02:00:00Z")); const state = await w.run(); assert.equal(times, 2); assert.ok(!state.alerts.some(row => row.id === "ciudad:miami" && row.bad)); assert.ok(w.pauses.includes(15_000));
  const quiet = site((path, url) => url.searchParams.get("market") === "miami" ? new Response("", { status: 502 }) : lists(path, url)); assert.equal((await quiet.run()).alerts.find(row => row.id === "ciudad:miami")!.bad, 1); assert.ok(!quiet.pauses.includes(15_000));
});

function team(env: object, over: Partial<KongTechDeps> = {}, ok = true) {
  let now = T0, rounds = 0; const store = memory(), sent: string[] = [], deps: KongTechDeps = { owner: "o", store, now: () => now, env: { KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_TEAM_MESSAGES_ENABLED: "true", KONG_TECH_WATCH_V2: "true", ...env }, watch: async () => ({ at: now, checks: KONG_TECH_TARGETS.map(target => ({ target: target.id, ok, ms: target.baseMs, bytes: target.baseBytes || 1000, code: ok ? null : "HTTP_500" })), skipped: [], sha: "a".repeat(40), bootAt: iso(T0 - DAY) }),
    deliver: async text => { sent.push(text); return true; }, readAreas: async () => { rounds++; return go([[now - T0 - 30 * MIN, reads("paris", DEAD)], [now - T0, reads("paris", DEAD)]]); }, ...over };
  return { sent, run: () => runKongTechTeam(deps), later: (ms: number) => { now += ms; }, set: (at: number) => { now = at; }, rounds: () => rounds, text: () => parseKongTechState(store.rows.get(kongTechNamespace("o"))!).reports.at(-1)!.text };
}
test("off by default and without the second watch: nothing is read, said or timed differently", async () => {
  assert.equal(kongWatchAreas({ KONG_WATCH_AREAS: "true" }), false); assert.equal(kongWatchAreas({ KONG_TECH_WATCH_V2: "true" }), false);
  const f = team({}); await f.run(); assert.equal(f.rounds(), 0); assert.doesNotMatch(f.text(), /ciudades: no|Ciudades:/); assert.equal(f.sent.length, 0); f.set(Date.parse("2027-01-02T02:00:00Z")); await f.run(); f.later(15 * MIN); assert.equal((await f.run()).state, "not_due");
});
test("on: a city down is one urgent message, the night has its lines, and peak nights use every visit", async () => {
  const f = team({ KONG_WATCH_AREAS: "true" }); assert.equal((await f.run() as { areas?: string }).areas, "ran"); assert.equal(f.sent.length, 1); assert.match(f.sent[0], /una ciudad sin servicio/); assert.match(f.text(), /Ciudades: 1 de 24 revisadas hoy/); f.later(30 * MIN); await f.run(); assert.equal(f.sent.length, 1);
  f.later(15 * MIN); assert.equal((await f.run()).state, "not_due"); f.set(Date.parse("2027-01-02T02:00:00Z")); await f.run(); f.later(14.5 * MIN); assert.equal((await f.run()).state, "ran");
});
test("on: with KONG itself down the cities are not asked, and a failure here stops nothing", async () => {
  const f = team({ KONG_WATCH_AREAS: "true" }, {}, false); await f.run(); assert.equal(f.rounds(), 0); const broken = team({ KONG_WATCH_AREAS: "true" }, { readAreas: async () => { throw Error("x"); } }); assert.equal((await broken.run()).state, "ran"); assert.match(broken.text(), /ciudades falló/); assert.ok(broken.text().length <= 3800);
});
test("the panel names only what nobody measured: payments and cities leave the list when they really were", async () => {
  const block = JSON.parse(readFileSync(new URL("./fixtures/kong-signals.json", import.meta.url), "utf8")).complete.signals, signals = (change: object = {}) => JSON.stringify(nextKongSignals(null, { ...block, generatedAt: iso(T0 - MIN), money: { ...block.money, ...change } }, T0)), cities = JSON.stringify(go([[0, reads("paris")]]));
  const say = async (money: string | null, areas: string | null) => { let handler: any, out: any; registerKongTechTeamRoutes({ get: (_: string, run: any) => { handler = run; } } as any, { read: async () => JSON.stringify({ ...emptyKongTechState(), lastCheckAt: iso(T0), lastPassAt: iso(T0) }), owner: () => true, enabled: () => true, watchEnabled: () => false, signalsEnabled: () => money !== null, signals: async () => money, areasEnabled: () => areas !== null, areas: async () => areas, now: () => T0 }); await handler({}, { set() {}, status() { return this; }, json(body: any) { out = body; } }); return out.view.notMeasured.find((text: string) => /inicio de sesión/i.test(text)); };
  assert.equal(await say(null, null), "Pagos, inicio de sesión y ciudades distintas de Miami"); assert.equal(await say(signals(), cities), "Inicio de sesión"); assert.equal(await say(null, cities), "Pagos e inicio de sesión"); assert.equal(await say(signals(), null), "Inicio de sesión y ciudades distintas de Miami");
  assert.equal(await say(signals({ paidTwice: null }), cities), "Parte de los pagos e inicio de sesión"); assert.equal(await say("{", "{"), "Pagos, inicio de sesión y ciudades distintas de Miami", "on but not read");
});
test("a full night never loses an alert about money, and says how many are left out", () => {
  const row = (id: string, severity: "critica" | "alta" | "media", size = 180) => ({ id, severity, text: `${id} ${"x".repeat(size)}`, open: true, bad: 2, ok: 0, firstBadAt: iso(T0), openedAt: iso(T0), closedAt: null, seenAt: iso(T0), episode: 1 }), lines = (alerts: object[]) => kongWatchReport({ ...emptyKongWatchState(), at: iso(T0), alerts } as never, T0, false).lines;
  const others = Array.from({ length: 9 }, (_, index) => row(`interno:${index}`, "alta")), money = ["senal:pago-pendiente", "senal:devoluciones", "senal:pago-doble", "senal:avisos-pago"].map(id => row(id, "media")), text = lines([...others, ...money]), shown = joinKongReport(text, [], 1700);
  for (const { id } of money) assert.match(shown, new RegExp(`^- ${id} `, "m")); const count = text.filter(line => /^- (?:interno|senal):/.test(line)).length; assert.ok(text.includes(`- y ${13 - count} más`), text.join("\n")); assert.ok(text.join("\n").length <= 1700); assert.ok(text.at(-1)!.endsWith(".") || /más$/.test(text.at(-1)!), "whole lines");
  // Few, but too long for the room: the same.
  const long = lines([...Array.from({ length: 5 }, (_, index) => row(`interno:${index}`, "critica", 400)), money[0]]); assert.match(joinKongReport(long, [], 1700), /senal:pago-pendiente/); assert.ok(long.some(line => /^- y \d más$/.test(line)));
  const calm = lines([others[0], money[0]]); assert.ok(!calm.some(line => /más$/.test(line))); assert.equal(calm.filter(line => line.startsWith("- ")).length, 2);
});
test("with the signals on too, the night tells the cities in one line, and off nothing changes", async () => {
  const own = ["Avisos de hoy:", "Errores internos: no medido.", "Dinero, 24 horas: no medido.", "Lectura de ciudades: 2 de 24 con la mayoría de sus fuentes mal; 1 con alguna."];
  assert.equal(joinKongReport(own, [], 1700), own.join("\n")); const text = joinKongReport(own, ["Ciudades: 6 de 24 revisadas hoy.", "- París, locales: la lista llegó vacía (antes 9)."], 1700);
  assert.equal(text.split("\n").filter(line => /ciudades/i.test(line)).length, 1); assert.match(text, /^Ciudades: 6 de 24 revisadas hoy\. Sus fuentes, según KONG: 2 de 24 con la mayoría/m); assert.match(text, /París/);
  assert.equal(joinKongReport(["Dinero, lectores, envíos y app por dentro: no medido."], ["Todas las ciudades: no medido."], 1700), "Dinero, lectores, envíos, app por dentro, ciudades y fotos: no medido.");
  // The second watch keeps every word; the cities take only what is left, in whole lines.
  const watch = ["a".repeat(60), "b".repeat(60)]; assert.equal(joinKongReport(watch, ["Ciudades: x."], 1700, 100), watch.join("\n")); assert.equal(joinKongReport(watch, ["Ciudades: x.", "- y".repeat(20)], 1700, 140), `${watch.join("\n")}\nCiudades: x.`); assert.equal(joinKongReport(own, ["Ciudades: x."], 1700, 50), own.join("\n"), "its own line of the cities stays when ours does not fit");
  const kong = JSON.parse(readFileSync(new URL("./fixtures/kong-signals.json", import.meta.url), "utf8")), block = kong.complete.signals; const now = T0;
  const both = team({ KONG_WATCH_AREAS: "true", KONG_WATCH_SIGNALS: "true" }, { readOps: async () => ({ bugs: null, techHealth: null, signals: { ...block, generatedAt: iso(now - MIN) } }) }); await both.run(); const night = both.text(); assert.equal(night.split("\n").filter(line => /^(?:Lectura de )?ciudades:/i.test(line)).length, 1, night); assert.match(night, /Sus fuentes, según KONG: /); assert.match(night, /Dinero, 24 horas/); assert.equal(both.sent.filter(text => /ciudad sin servicio/.test(text)).length, 1);
  const off = team({}, { readOps: async () => ({ bugs: null, techHealth: null, signals: block }) }); await off.run(); assert.doesNotMatch(off.text(), /Dinero|Ciudades:|fuentes/);
});
test("the phone: Ciudades tells the 24 cities, a fault of a city paints it, and Dinero tells the signals", async () => {
  const now = Date.parse("2026-12-31T04:00:00Z"), at = (minutes: number) => now - minutes * MIN, { state, watch, signals } = kongCrewFixture("good", now), photo = event("a", { ...NOWHERE, coverImage: null });
  const rounds = (over: object = {}, rows: object[] = [event("a", NOWHERE)]) => [45, 15].reduce((own, minutes) => applyKongAreas(own, { now: at(minutes), reads: reads("paris", over, rows), images: [], hash }), applyKongAreas(parseKongAreasState(null), { now: at(75), reads: [...reads("paris"), ...reads("dubai")], images: [], hash }));
  const crew = (areas: unknown, given: unknown = signals, moment = now) => buildKongCrew({ view: kongTechView(state, moment)!, watch: kongWatchView(watch, moment), signals: given, areas: areas as never }, moment), post = (own: ReturnType<typeof crew>, id: string) => own.posts.find(row => row.id === id)!;
  const good = post(crew(kongAreasView(rounds(), now)), "ciudades"); assert.equal(good.state, "trabajando"); assert.match(good.result, /^Leyó 2 de 24 ciudades en las últimas 24 horas\. Las listas de Miami: 5 de 5/); assert.match(good.next, /ciudades que faltan/);
  const minor = crew(kongAreasView(rounds({}, [photo]), now)); assert.equal(post(minor, "ciudades").state, "trabajando"); assert.deepEqual(minor.failing.map(row => [row.text, row.severity, row.post]), [["Eventos sin foto: París 1.", "media", "ciudades"]]);
  const down = crew(kongAreasView(rounds(DEAD), now)); assert.equal(post(down, "ciudades").state, "problema"); assert.match(post(down, "ciudades").result, /París: no sale nada/); assert.equal(down.kong.state, "up", "one city is not KONG");
  assert.match(post(crew("unreadable"), "ciudades").result, /Las demás ciudades: sin medir ahora/); const old = post(crew(kongAreasView(rounds(), now + 5 * HOUR), signals, now + 5 * HOUR), "ciudades"); assert.doesNotMatch(old.result, /Leyó/); assert.notEqual(old.resultAt, null);
  assert.deepEqual(post(crew(undefined), "ciudades"), post(crew(null), "ciudades"), "off = as today"); assert.doesNotMatch(post(crew(undefined), "ciudades").result, /ciudades/);
  const kong = JSON.parse(readFileSync(new URL("./fixtures/kong-signals.json", import.meta.url), "utf8")), full = kong.complete.signals, own = nextKongSignals(null, { ...full, generatedAt: iso(at(10)) }, now), money = post(crew(undefined, kongSignalsView(own, now)), "dinero"); assert.equal(money.state, "trabajando"); assert.match(money.result, /Dinero, 24 horas: cobrados sin entrada \d/); assert.match(money.result, /Lector de WhatsApp: /);
});
test("the panel answers with the cities only when they are on, and says when their row cannot be read", async () => {
  const ask = async (on: boolean, raw: string) => { let handler: any, out: any; registerKongTechTeamRoutes({ get: (_: string, run: any) => { handler = run; } } as any, { read: async () => null, owner: () => true, enabled: () => true, watchEnabled: () => false, signalsEnabled: () => false, areasEnabled: () => on, areas: async () => raw, now: () => T0 }); await handler({}, { set() {}, status() { return this; }, json(body: any) { out = body; } }); return out; };
  const raw = JSON.stringify(go([[0, reads("paris")]])); assert.equal("areas" in await ask(false, raw), false); assert.deepEqual([(await ask(true, raw)).areas.cities, (await ask(true, raw)).areas.total], [1, 24]); assert.equal((await ask(true, "{")).areas, "unreadable");
});
test("an event whose end is not after its start is still on during its night", () => {
  for (const end of [T0 - 3 * HOUR, T0 - 9 * HOUR]) assert.deepEqual(quality({ startDate: iso(T0 - 3 * HOUR), endDate: iso(end) }), []); assert.deepEqual(quality({ startDate: iso(T0 - 14 * HOUR), endDate: iso(T0 - 14 * HOUR) }), ["over"]);
});
/** Thirty nights, read every three hours and again in the next round, with the report of each night at 22:00 in Miami. */
function month(rows: (day: number) => KongAreaRead[]) {
  let state = parseKongAreasState(null); const told: number[] = [], urgent: string[] = [], said: Array<{ key: string; group: string; state: string }> = [];
  for (let day = 0; day < 30; day++) for (let hour = 0; hour < 24; hour += 3) { const at = T0 + day * DAY + hour * HOUR;
    for (const minutes of [0, 30]) { state = applyKongAreas(state, { now: at + minutes * MIN, reads: rows(day + hour / 24), images: [], hash }); for (const row of kongAreasNotices(state, said)) { urgent.push(row.text); said.push({ key: row.key, group: row.group, state: "sent" }); } }
    if (hour === 12 && /llegó vacía|no sale nada/.test(kongAreasReport(state, at + HOUR * 0.5).join())) told.push(day); }
  return { told, urgent, state };
}
test("a list that ends with its season is told one night and then empty is normal; if it comes back and goes, once more", () => {
  const tables = month(day => reads("cannes", day < 2 ? {} : { tables: { count: 0 } })); assert.equal(tables.told.length, 1, JSON.stringify(tables.told)); assert.deepEqual(open(tables.state), []); assert.equal(tables.urgent.length, 0);
  assert.equal(month(day => reads("cannes", day < 2 || (day > 10 && day < 14) ? {} : { tables: { count: 0 } })).told.length, 2);
  const failing = month(day => reads("cannes", day < 2 ? {} : { tables: { code: "HTTP_500" } })); assert.ok(failing.told.length === 0 && open(failing.state).includes("tables:cannes"), "one that fails is not empty: it stays open"); assert.match(kongAreasReport(failing.state, Date.parse(failing.state.at!)).join(), /error 500/);
  // In the evening after the report has gone, it waits for the next one.
  const late = Date.parse("2026-12-31T03:30:00Z") - T0, night = go([[late - HOUR, reads("cannes")], [late, reads("cannes", { tables: { count: 0 } })], [late + 30 * MIN, reads("cannes", { tables: { count: 0 } })]]); assert.doesNotMatch(kongAreasReport(night, T0 + late + 30 * MIN).join(), /vacía/); assert.match(kongAreasReport(go([[late + 12 * HOUR, reads("cannes", { tables: { count: 0 } })]], night), T0 + late + 12 * HOUR).join(), /vacía/);
});
test("urgent needs the places too: a small city that only had events and tables is never an emergency when they end", () => {
  const small = (gone: boolean) => reads("cannes", { venues: { count: 0 }, restaurants: { count: 0 }, ...(gone ? { events: { count: 0 }, tables: { count: 0 } } : {}) }), end = month(day => small(day >= 2)); assert.deepEqual(end.urgent, []); assert.equal(end.told.length, 1);
  const all = month(day => reads("paris", day < 2 ? {} : NONE)); assert.equal(all.urgent.length, 1); assert.equal(all.told.length, 1); assert.deepEqual(open(go([[0, small(false)], [30 * MIN, reads("cannes", DEAD)], [60 * MIN, reads("cannes", DEAD)]])), ["ciudad:cannes"], "every list failing still is one");
});
test("a broken photo is forgotten when its event is over, also while it is looked at every day", () => {
  const url = "https://cdn.example.com/a.jpg", until = T0 + 2 * DAY, look = (state: KongAreasState, at: number) => applyKongAreas(state, { now: T0 + at, reads: reads("miami"), images: nextKongImages(state, at === 0 ? [{ url, city: "miami", hash: hash(url), until }] : [], T0 + at).map(row => ({ ...row, code: "BROKEN" as const })), hash });
  let state = [0, 30 * MIN, DAY].reduce(look, parseKongAreasState(null)); assert.match(kongAreasReport(state, T0 + DAY).join(), /1 no cargan/); assert.doesNotMatch(kongAreasReport(state, until + 1).join(), /no cargan/); for (let day = 2.1; day < 30; day++) state = look(state, day * DAY); assert.deepEqual(state.images, []);
  assert.deepEqual(nextKongImages(parseKongAreasState(null), [{ url, city: "miami", hash: "x", until: T0 - 1 }], T0), []);
});
test("two rounds at the same moment are one reading", () => {
  for (const later of [0, 1000, 4 * MIN, -MIN]) { const state = go([[0, reads("paris")], [30 * MIN, reads("paris", DEAD)], [30 * MIN + later, reads("paris", DEAD)]]); assert.deepEqual(open(state), [], String(later)); assert.deepEqual(kongAreasNotices(state, []), []); }
  const url = "https://x.example.com/a", image = { url, city: "paris", code: "BROKEN" as const, until: T0 + DAY }, twice = [0, 1000].reduce((state, at) => applyKongAreas(state, { now: T0 + at, reads: reads("paris"), images: [image], hash }), parseKongAreasState(null)); assert.equal(twice.images[0].bad, 1);
});
test("urgent messages go out before the cities are read, and a long round leaves the cities for the next one", async () => {
  const order: string[] = [], store = memory(); let now = T0, takes = 40_000; const sick = () => kongTechHealthSchema.parse({ generatedAt: iso(now), status: "ok", lastHour: { measured: true, minutesMeasured: 60, requests: 1000, errors5xx: 0, errorRatePct: 0, p95Ms: 400 }, topRoutes: [], alerts: [], restartsLastHour: 12, dbWaitingMax: 0 });
  const run = () => runKongTechTeam({ owner: "o", store, now: () => now, env: { KONG_TECH_TEAM_ENABLED: "true", KONG_TECH_TEAM_MESSAGES_ENABLED: "true", KONG_TECH_WATCH_V2: "true", KONG_WATCH_AREAS: "true" }, readOps: async () => ({ bugs: null, techHealth: sick() }), deliver: async text => { order.push(text.split("\n")[1]); return true; },
    watch: async () => { const at = now; now += takes; return { at, checks: KONG_TECH_TARGETS.map(target => ({ target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null })), skipped: [], sha: "a".repeat(40), bootAt: iso(T0 - DAY) }; },
    readAreas: async until => { order.push(`cities, ${Math.round((until - now) / 1000)} s left`); return go([[now - T0 - 30 * MIN, reads("paris", DEAD)], [now - T0, reads("paris", DEAD)]]); } }) as Promise<{ areas?: string }>;
  await run(); order.length = 0; await store.transact(kongTechNamespace("o"), async raw => JSON.stringify({ ...JSON.parse(raw!), messages: [] })); now = T0 + 30 * MIN; assert.equal((await run()).areas, "ran"); assert.equal(order.length, 3, order.join(" | ")); assert.match(order[0], /arrancó 12 veces/); assert.equal(order[1], "cities, 110 s left"); assert.match(order[2], /París: no sale nada/);
  now = T0 + 60 * MIN; takes = 150_000; order.length = 0; assert.equal((await run()).areas, "not_measured"); assert.ok(!order.some(row => /cities/.test(row)));
  const w = site(lists); await runKongAreas({ ...w.deps, until: T0 + 5000 }); assert.ok(w.asked.length <= 4, String(w.asked.length));
});
