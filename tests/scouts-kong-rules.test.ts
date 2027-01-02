import { forbiddenScoutWords, scoutWordsProblem, scoutWordsToConfirm } from "../shared/scouts-kong-words";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { canonicalScoutUrl, detectScoutLanguage, mentionsMinors, redactScoutText, sameScoutAsk, saysKongIsMine, SCOUT_OWNERSHIP, SCOUT_STATES, scoutDay, scoutDraftProblem, scoutHour, scoutMoveAllowed, scoutSimilarity, scoutStyleExample, scoutTeam, scoutThreadKey } from "../shared/scouts-kong";
import { scoutDayStart } from "../server/scouts-kong";
import { learnFromScouts, planScoutDay, scoutArmScore, scoutLessonLines, scoutStyle, type ScoutOutcome, type ScoutTried } from "../server/scouts-kong-learning";
import { SCOUT_DAY_LIMIT_MICRO_USD, scoutBudget } from "../server/scouts-kong-money";
import { logsAnswerBody } from "../server/request-log-policy";
import { checkPartnerPage, robotsAllow, SCOUT_ARMS, SCOUT_SOURCES, scoutSiteBlocked, type ScoutArm } from "../server/scouts-kong-sources";

const DAY = 86_400_000, NOW = Date.parse("2027-01-15T15:00:00Z");
test("one step forward or discarded; nothing else", () => {
  const legal = SCOUT_STATES.flatMap(from => SCOUT_STATES.filter(to => scoutMoveAllowed(from, to)).map(to => `${from}>${to}`));
  assert.deepEqual(legal.sort(), ["encontrado>aprobado", "aprobado>enviado", "enviado>respondio", "respondio>entro_kong", "encontrado>descartado", "aprobado>descartado", "enviado>descartado", "respondio>descartado", "entro_kong>descartado"].sort());
});
test("the same page and the same conversation, however the link is written", () => {
  assert.equal(canonicalScoutUrl("http://www.Example.com/forum/thread/123-x/page-4/?utm_source=a#post-9"), "https://example.com/forum/thread/123-x");
  const key = (url: string) => scoutThreadKey(canonicalScoutUrl(url)!);
  assert.equal(key("https://old.reddit.com/r/a/comments/abc12/title/?x=1"), key("https://www.reddit.com/r/a/comments/abc12/other/def34/"));
  assert.equal(key("https://m.facebook.com/groups/1/posts/123456789/?ref=x"), key("https://www.facebook.com/groups/1/permalink/123456789/"));
  assert.equal(key("https://example.com/forum/thread/123-x/page-4"), key("https://example.com/forum/thread/123-other"));
  assert.equal(key("https://youtu.be/abcdefghijk?lc=Ugx1.9"), key("https://www.youtube.com/watch?v=abcdefghijk&t=33&lc=Ugx1"));
  assert.notEqual(key("https://youtube.com/watch?v=abcdefghijk&lc=Ugx1"), key("https://youtube.com/watch?v=abcdefghijk&lc=Ugx2"));
  for (const bad of ["javascript:alert(1)", "https://user:pw@example.com/", "http://127.0.0.1/", "http://localhost/", "nota"]) assert.equal(canonicalScoutUrl(bad), null, bad);
  assert.ok(sameScoutAsk("Somos ocho amigas y vamos a Miami en marzo", "somos ocho amigas y vamos a miami en marzo!!"));
});
test("phones, mails, links, user names and ages are not kept; dates and sizes are", () => {
  const text = redactScoutText("Ana 34 años, +1 (305) 555-0123, ana@example.com, @ana.x, https://x.y/z <b> somos 8 del 2027-03-12 al 14/03/2027");
  assert.doesNotMatch(text, /555|example|@|https|34|<b>/); assert.match(text, /somos 8 del 2027-03-12 al 14\/03\/2027/);
});
test("anything about minors is left out", () => {
  for (const text of ["mi hija cumple 15 años", "a trip for 16 year olds", "sweet sixteen in Miami", "high school friends", "viagem com crianças", "under 21 allowed?"]) assert.ok(mentionsMinors(text), text);
  for (const text of ["somos 8 amigas de 30 años", "bachelorette for 12 girls", "cumpleaños 40"]) assert.ok(!mentionsMinors(text), text);
});
test("a draft says whose KONG is and invents nothing", () => {
  const facts = ["KONG enseña eventos y locales de Miami", "Se puede reservar mesa"], ask = "Somos 8 amigas en marzo y buscamos dónde salir", problem = (text: string) => scoutDraftProblem(text, { facts, ask });
  assert.equal(problem("Para 8 amigas en marzo miren primero la zona donde duermen y reserven mesa con tiempo; en KONG pueden ver los eventos de cada noche."), null);
  assert.equal(problem("Para 8 amigas en marzo la mesa les sale en 200 dólares y en KONG pueden ver los eventos de cada noche sin problema."), "PRECIO_INVENTADO");
  assert.equal(problem("Para 8 amigas en marzo la mesa les sale en 8 dólares y en KONG pueden ver los eventos de cada noche sin problema."), "PRECIO_INVENTADO", "a number of the question is not a price");
  assert.equal(problem("Con 8 amigas en marzo entran gratis si van temprano, y en KONG pueden ver los eventos que hay cada noche."), "PROMESA_INVENTADA");
  assert.equal(problem("Con 8 amigas en marzo yo iría a la terraza de Casablanca, y en KONG pueden ver los eventos que hay cada noche."), "NOMBRE_INVENTADO");
  assert.equal(problem("Con 8 amigas en marzo lleguen antes de las 23 y en KONG pueden ver los eventos que hay cada noche en la ciudad."), "CIFRA_INVENTADA");
  assert.equal(problem("Con 8 amigas en marzo miren example.com y en KONG pueden ver los eventos que hay cada noche en la ciudad."), "ENLACE_AJENO");
  for (const text of Object.values(SCOUT_OWNERSHIP)) assert.ok(saysKongIsMine(text), text);
  for (const text of ["yo hice KONG", "KONG la hice yo", "mi app KONG te ayuda", "yo creé KONG", "KONG, que yo la hice, sirve", "Soy el dueño de KONG", "I built KONG", "eu criei o KONG"]) assert.ok(saysKongIsMine(text), text);
  for (const text of ["KONG es una app buenísima", "I love KONG", "Me encanta KONG, la uso siempre"]) assert.ok(!saysKongIsMine(text), text);
  assert.ok(scoutSimilarity("Para ocho personas en marzo reserven mesa pronto y cenen cerca", "Para doce personas en abril reserven mesa pronto y cenen cerca") > 0.35);
  assert.deepEqual([detectScoutLanguage("Hola, somos un grupo y vamos en marzo"), detectScoutLanguage("we are going with the girls"), detectScoutLanguage("vou com minha amiga em abril, onde vocês vão?")], ["es", "en", "pt"]);
});
test("the screen and the server read one and the same list of ways to say it is his", () => {
  const screen = readFileSync("client/src/components/scouts-kong/scouts-kong-data.ts", "utf8"); assert.match(screen, /export \{[^}]*\bsaysKongIsMine\b[^}]*\} from "@shared\/scouts-kong-words"/); assert.doesNotMatch(screen, /OWNS/); assert.match(readFileSync("shared/scouts-kong.ts", "utf8"), /export \{ saysKongIsMine \} from "\.\/scouts-kong-words"/); assert.doesNotMatch(readFileSync("shared/scouts-kong-words.ts", "utf8"), /import |node:/, "it must load in a browser");
});
test("the day is Miami's, also at new year and when the clock changes", () => {
  assert.equal(scoutDay(Date.parse("2027-01-01T04:59:00Z")), "2026-12-31"); assert.equal(scoutDay(Date.parse("2027-01-01T05:00:00Z")), "2027-01-01"); assert.equal(scoutHour(Date.parse("2027-01-01T05:30:00Z")), 0);
  for (const at of ["2027-01-01T05:00:00Z", "2027-03-14T20:00:00Z", "2027-11-07T20:00:00Z"]) { const start = scoutDayStart(Date.parse(at)); assert.equal(scoutHour(start), 0); assert.notEqual(scoutDay(start - 1), scoutDay(start)); }
});

// ---- the budget ----
const month = (perDay: number, now = NOW, own = 0, extra: object = {}) => { const open = Date.parse("2027-01-01T00:10:00Z"), rows = []; for (let day = 0; open + day * DAY < now; day++) rows.push({ createdAt: new Date(open + day * DAY + 3_600_000).toISOString(), consumer: "office", kind: "office", status: "settled" as const, reservedMicroUsd: perDay * 1e6, actualMicroUsd: perDay * 1e6 });
  if (own) rows.push({ createdAt: new Date(now - 1000).toISOString(), consumer: "office", kind: "scouts", status: "settled" as const, reservedMicroUsd: own, actualMicroUsd: own });
  return { now, ownTodayMicroUsd: own, monthLeftMicroUsd: 150e6, snapshot: { ledgerId: "x", grantMicroUsd: 150e6, observedAt: new Date(open).toISOString(), expiresAt: "2027-02-01T00:00:00.000Z", rows }, ...extra }; };
test("budget: a cheap month gives the 2 USD, a tight one less, an expensive one nothing, and it says why", () => {
  const cheap = scoutBudget(month(1)), normal = scoutBudget(month(3)), tight = scoutBudget(month(4.65)), dear = scoutBudget(month(6));
  assert.equal(cheap.allowedMicroUsd, SCOUT_DAY_LIMIT_MICRO_USD); assert.equal(normal.allowedMicroUsd, SCOUT_DAY_LIMIT_MICRO_USD);
  assert.ok(tight.allowedMicroUsd > 0 && tight.allowedMicroUsd < SCOUT_DAY_LIMIT_MICRO_USD, String(tight.allowedMicroUsd)); assert.equal(dear.allowedMicroUsd, 0);
  assert.match(cheap.why, /tope completo.*gastan 1\.00/); assert.match(tight.why, /menos del tope/); assert.match(dear.why, /nada de sobra/);
});
test("budget: what was already spent today counts, a rise of the office counts at once, and what cannot be read is no money", () => {
  assert.ok(scoutBudget(month(3, NOW, 1_500_000)).allowedMicroUsd <= SCOUT_DAY_LIMIT_MICRO_USD);
  const rise = month(2); for (const row of rise.snapshot.rows.slice(-4, -1)) { row.actualMicroUsd = 12e6; row.reservedMicroUsd = 12e6; } assert.equal(scoutBudget(rise).allowedMicroUsd, 0);
  assert.equal(scoutBudget({ ...month(1), snapshot: null }).allowedMicroUsd, 0); assert.equal(scoutBudget({ ...month(1), monthLeftMicroUsd: null }).allowedMicroUsd, 0); assert.equal(scoutBudget({ ...month(1), monthLeftMicroUsd: 20e6 }).allowedMicroUsd, 0, "OpenAI's own month is nearly over");
  const unknown = month(1); unknown.snapshot.rows[0] = { ...unknown.snapshot.rows[0], status: "unknown" as never }; assert.equal(scoutBudget(unknown).allowedMicroUsd, 0);
  assert.equal(scoutBudget({ ...month(1), now: Date.parse("2027-02-01T01:00:00Z") }).allowedMicroUsd, 0, "last month's credit");
});
test("budget: on the first days it does not guess; it uses last month's pace, or leaves most of the month alone", () => {
  const first = month(0, Date.parse("2027-01-01T15:00:00Z")), blind = scoutBudget(first); assert.ok(blind.allowedMicroUsd <= SCOUT_DAY_LIMIT_MICRO_USD); assert.match(blind.why, /aún no hay tres días/);
  const days = [31, 30, 29, 28].map(day => ({ day: `2026-12-${day}`, allowanceMicroUsd: 5e6, spentMicroUsd: 9e6, over: true }));
  assert.equal(scoutBudget({ ...first, history: [{ days }] }).allowedMicroUsd, 0);
  assert.equal(scoutBudget({ ...first, history: [{ days }], ownByUtcDay: Object.fromEntries(days.map(row => [row.day, 7e6])) }).allowedMicroUsd, SCOUT_DAY_LIMIT_MICRO_USD, "its own spending of then is not the office's pace");
});
test("budget over a whole month: never past the cap, and the office always gets its pace and KONG's repairs their room", () => {
  for (const pace of [0.5, 2, 3, 4, 4.5, 5, 7]) { let own = 0, office = 0; const rows: any[] = [];
    for (let day = 0; day < 31; day++) { const now = Date.parse("2027-01-01T15:00:00Z") + day * DAY, base = month(0, now); base.snapshot.rows = [...rows]; const today = Math.min(scoutBudget({ ...base, monthLeftMicroUsd: 150e6 - own - office }).allowedMicroUsd, SCOUT_DAY_LIMIT_MICRO_USD); own += today; const wants = Math.min(pace * 1e6, 150e6 - own - office); assert.ok(wants >= pace * 1e6 || pace * 31 > 140, `pace ${pace} day ${day}`); office += wants;
      for (const [kind, cost] of [["scouts", today], ["office", wants]] as const) rows.push({ createdAt: new Date(now).toISOString(), consumer: "office", kind, status: "settled", reservedMicroUsd: cost, actualMicroUsd: cost }); }
    assert.ok(own + office <= 150e6, `pace ${pace}`); }
});

// ---- where it looks ----
test("what is on today, and what may never be", () => {
  assert.deepEqual(SCOUT_SOURCES.map(source => [source.id, source.off({})]), [["bluesky", "falta conectar tu cuenta de Bluesky (gratis)"], ["youtube", "falta la llave gratis de YouTube"], ["aliados", "apagada: pediste personas que quieren salir, no compañías"]]);
  assert.equal(SCOUT_SOURCES[1].off({ SCOUTS_YOUTUBE_API_KEY: "x" }), null, "giving the key is switching it on"); assert.equal(SCOUT_SOURCES[1].off({ SCOUTS_YOUTUBE_API_KEY: "x", SCOUTS_YOUTUBE_ENABLED: "false" }), "apagada por ti"); assert.equal(SCOUT_SOURCES[0].off({ SCOUTS_BLUESKY_HANDLE: "x", SCOUTS_BLUESKY_APP_PASSWORD: "y" }), null); assert.ok(SCOUT_SOURCES.every(source => source.steps.length <= 2));
  for (const host of ["www.reddit.com", "m.facebook.com", "x.com", "www.tripadvisor.es", "losviajeros.com", "boards.cruisecritic.com", "fodors.com", "weddingwire.com", "mochileiros.com"]) assert.ok(scoutSiteBlocked(host), host);
});
test("robots.txt: the longest rule decides; our name first, then everybody", () => {
  assert.ok(robotsAllow("", "/")); assert.ok(!robotsAllow("User-agent: *\nDisallow: /", "/")); assert.ok(robotsAllow("User-agent: *\nDisallow: /privado\n", "/foro")); assert.ok(!robotsAllow("User-agent: GPTBot\nUser-agent: *\nDisallow: /", "/foro"));
  assert.ok(robotsAllow("User-agent: *\nDisallow: /\nAllow: /foro", "/foro/1")); assert.ok(!robotsAllow("User-agent: blackopsscout\nDisallow: /\nUser-agent: *\nAllow: /", "/"));
});
test("robots.txt: wildcards and the end sign, and a hostile file is read at once", () => {
  const no = (rule: string, path: string) => !robotsAllow(`User-agent: *\nDisallow: ${rule}`, path); assert.ok(no("/*.pdf$", "/a/b.pdf")); assert.ok(!no("/*.pdf$", "/a/b.pdfx")); assert.ok(no("/a*c*e", "/abcde/f")); assert.ok(!no("/a*c*e", "/aec")); assert.ok(no("/fin$", "/fin")); assert.ok(!no("/fin$", "/final")); assert.ok(no("*", "/x")); assert.ok(no("/x*", "/x")); assert.ok(!no("/ab*b$", "/ab")); assert.ok(no("/?q=", "/?q=1"));
  const start = Date.now(); robotsAllow(`User-agent: *\n${`Disallow: /${"*a".repeat(900)}b\n`.repeat(200)}`, `/${"a".repeat(1400)}`); assert.ok(Date.now() - start < 1500, `${Date.now() - start} ms`);
});
test("a page that sends to a path that robots.txt forbids is not opened there; addresses that hide another are refused", async () => {
  const opened: string[] = [], web = { resolve: async () => ["93.184.216.34"], fetch: (async (url: any) => { opened.push(String(url)); return String(url).endsWith("robots.txt") ? new Response("User-agent: *\nDisallow: /privado") : String(url).endsWith("/privado") ? new Response("negocio", { headers: { "content-type": "text/html" } }) : new Response(null, { status: 302, headers: { location: "/privado" } }); }) as typeof fetch }; assert.equal(await checkPartnerPage(web, "https://a.example.com", "negocio"), "sin_comprobar"); assert.ok(!opened.some(url => url.endsWith("/privado")));
  for (const address of ["2002:7f00:1::", "2001::1", "2001:0:4136:e378::1", "2001:0000:4136:e378::1", "2001:db8::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1"]) { let asked = 0; await checkPartnerPage({ resolve: async () => ["93.184.216.34", address], fetch: (async () => { asked++; return new Response("negocio"); }) as typeof fetch }, "https://a.example.com", "negocio"); assert.equal(asked, 0, address); } let asked = 0; await checkPartnerPage({ resolve: async () => ["2001:4860:4860::8888"], fetch: (async () => { asked++; return new Response("x"); }) as typeof fetch }, "https://a.example.com", "x"); assert.ok(asked > 0, "an ordinary address is not refused");
});
test("the log of requests never writes the answers of the scouts, in any case of letters", () => {
  for (const path of ["/api/scouts", "/api/scouts/leads", "/API/Scouts/leads", "/api/SCOUTS/summary", "//api/scouts/leads"]) assert.equal(logsAnswerBody(path), false, path); for (const path of ["/api/scoutsx", "/api/kong-round", "/api/office"]) assert.equal(logsAnswerBody(path), true, path);
  const server = readFileSync("server/index.ts", "utf8"); assert.match(server, /if \(capturedJsonResponse && logsAnswerBody\(path\)\)/); assert.equal(server.match(/formatJsonForLog\(captured/g)?.length, 1);
});
test("«free» on his list means it in every language and without accents; nothing else is caught", () => {
  const list = [{ never: ["free"], say: { en: "invited entry", es: "entrada con invitación" } }], words = (text: string) => forbiddenScoutWords(text, list).map(item => item.word);
  for (const text of ["Free entry", "entrada GRATIS", "entrada grátis", "é de graça", "entrem sem pagar", "entrée gratuite", "on entre gratuitement", "entran sin pagar", "la lista no tiene costo: sin costo", "entry at no cost", "entrer sans payer"]) assert.ok(words(text).length, text); for (const text of ["freestyle night", "invited entry", "gratitud", "una mesa pagada", "entrada con invitación"]) assert.deepEqual(words(text), [], text); assert.deepEqual(words("come for free"), ["free"], "told once"); assert.deepEqual(forbiddenScoutWords("sin pagar", [{ never: ["otra"], say: { en: "", es: "" } }]), [], "only if it is on his list");
});
test("in his own text an ordinary «free» needs no extra tap; about getting in, it does", () => {
  const list = [{ never: ["free"], say: { en: "invited entry", es: "" } }], asks = (text: string) => scoutWordsToConfirm(text, list).length > 0;
  for (const text of ["Feel free to ask me", "feel free to message me", "a hassle-free night", "if you have free time", "are you free on Saturday?", "if you're free this weekend", "you are free to choose", "I'm free tonight", "a stress-free trip"]) assert.ok(!asks(text), text);
  for (const text of ["free entry", "Feel free to ask, entry is free", "free to enter before midnight", "get in free", "ladies free", "you get in free on Fridays", "free guest list", "You're free before midnight", "Everyone is free before 1am", "Your group is free on Saturday", "ladies are free on Fridays", "a cover-free night", "you are free to come in", "if you're free before midnight", "entrada libre", "ingresso gratuito", "ingressi gratuiti", "ingresso omaggio", "entrada gratis", "entran sin pagar"]) assert.ok(asks(text), text); assert.ok(forbiddenScoutWords("feel free to ask", list).length, "the machine has no exceptions");
});
test("a business page is checked without entering networks, going round a block or following it to another site", async () => {
  const seen: string[] = [], page = (robots: [number, string], home: () => Response, address = "93.184.216.34") => ({ resolve: async () => [address], fetch: (async (url: any) => { seen.push(String(url)); return String(url).endsWith("robots.txt") ? new Response(robots[1], { status: robots[0] }) : home(); }) as typeof fetch });
  const html = (text: string, status = 200) => () => new Response(text, { status, headers: { "content-type": "text/html" } });
  assert.equal(await checkPartnerPage(page([404, ""], html("<h1>Ejemplo Yates</h1>")), "https://ejemplo.example.com", "Ejemplo Yates"), "viva");
  assert.equal(await checkPartnerPage(page([200, "User-agent: *\nDisallow: /"], html("Ejemplo")), "https://ejemplo.example.com", "Ejemplo"), "sin_comprobar"); assert.ok(seen.at(-1)!.endsWith("robots.txt"), "the page itself is not opened");
  assert.equal(await checkPartnerPage(page([404, ""], html("x", 404)), "https://ejemplo.example.com", "Ejemplo"), "no_abre"); assert.equal(await checkPartnerPage(page([404, ""], html("This domain is for sale ejemplo")), "https://ejemplo.example.com", "Ejemplo"), "no_abre");
  assert.equal(await checkPartnerPage(page([404, ""], html("x", 403)), "https://ejemplo.example.com", "Ejemplo"), "sin_comprobar");
  const before = seen.length; for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "::1", "fd00::1"]) assert.notEqual(await checkPartnerPage(page([404, ""], html("Ejemplo"), address), "https://ejemplo.example.com", "Ejemplo"), "viva"); assert.equal(seen.length, before, "nothing was asked inside a network");
  assert.notEqual(await checkPartnerPage(page([404, ""], () => new Response(null, { status: 302, headers: { location: "https://www.facebook.com/ejemplo" } })), "https://ejemplo.example.com", "Ejemplo"), "viva");
});
test("only one file can send, only the owner's door asks for it, and the round does not know it", () => {
  const files = readdirSync("server").filter(name => name.startsWith("scouts-kong")), read = (name: string) => readFileSync(`server/${name}`, "utf8");
  assert.deepEqual(files.filter(name => /scouts-kong-send"/.test(read(name))), ["scouts-kong-routes.ts", "scouts-kong-visit.ts"]);
  // The clock only lets out what he already tapped. It cannot tap, approve or write to anybody new.
  assert.doesNotMatch(read("scouts-kong-visit.ts"), /sendScoutLead|scoutOutcome|changeState|INSERT/); assert.match(read("scouts-kong-visit.ts"), /releaseScoutSends/);
  assert.deepEqual(files.filter(name => /createRecord|youtube\/v3\/comments\?|api\.resend/.test(read(name))), ["scouts-kong-send.ts"]);
  assert.equal(read("scouts-kong-routes.ts").match(/sendScoutLead\(/g)?.length, 1); assert.doesNotMatch(read("kong-round-routes.ts"), /scouts-kong-send/);
  const all = files.map(read).join("\n") + readFileSync("shared/scouts-kong.ts", "utf8"); assert.doesNotMatch(all, /dangerouslySkip|sk-[a-z0-9]{10}/i);
});
test("the team tells only what is stored", () => {
  const now = NOW, base = { drafts: 0, draftsWhy: null, message: null, now }; assert.deepEqual(scoutTeam({ ...base, run: null }).map(post => post.state), ["sin datos", "sin datos", "sin datos"]);
  const run = { day_miami: "2027-01-15", started_at: new Date(now - 3_600_000).toISOString(), finished_at: null, state: "corriendo", sources: [{ source: "aliados", state: "blocked" as const, reason: "x", found: null }] };
  assert.equal(scoutTeam({ ...base, run })[0].state, "problema"); assert.equal(scoutTeam({ ...base, run: { ...run, started_at: new Date(now - 3 * DAY).toISOString() } })[0].state, "parado");
});

// ---- learning ----
const arms: ScoutArm[] = Array.from({ length: 20 }, (_, index) => ({ id: `t|${index}`, source: index < 10 ? "youtube" : "bluesky", query: `${index}`, traits: { fuente: index < 10 ? "youtube" : "bluesky", frase: `frase ${index}` } }));
const outcomes = (arm: number, states: ScoutOutcome["state"][], at = NOW - DAY): ScoutOutcome[] => states.map(state => ({ traits: arms[arm].traits, state, reason: null, at })), plan = (rows: ScoutOutcome[], tried = new Map<string, ScoutTried>(), day = "2027-01-15", now = NOW) => planScoutDay({ arms, learning: learnFromScouts(rows, now), tried, day, now });
test("learning: one lucky lead does not take over; five good cases do", () => {
  const dull = Array.from({ length: 6 }, (_, arm) => outcomes(arm, ["aprobado", "aprobado", "aprobado", "descartado", "descartado"])).flat(), lucky = learnFromScouts([...dull, ...outcomes(9, ["entro_kong"])], NOW);
  assert.equal(lucky.lessons.get("frase|frase 9")!.enough, false); assert.equal(scoutArmScore(arms[9], lucky), null, "nothing is concluded from one"); assert.notEqual(plan([...dull, ...outcomes(9, ["entro_kong"])])[0], "t|9");
  assert.equal(plan([...dull, ...outcomes(9, ["entro_kong", "entro_kong", "respondio", "respondio", "respondio"])])[0], "t|9");
});
test("learning: what goes bad loses its place, old results weigh less, and a dry place rests", () => {
  const good = outcomes(3, ["respondio", "respondio", "respondio", "respondio", "respondio"], NOW - 60 * DAY), others = [1, 2, 4].flatMap(arm => outcomes(arm, ["aprobado", "aprobado", "aprobado", "aprobado", "descartado"]));
  assert.equal(plan([...good, ...others])[0], "t|3"); const bad = [...good, ...others, ...outcomes(3, ["descartado", "descartado", "descartado", "descartado", "descartado", "descartado"])];
  assert.ok(!plan(bad).slice(0, 2).includes("t|3")); assert.ok(learnFromScouts(bad, NOW).lessons.get("frase|frase 3")!.score! < learnFromScouts(others, NOW).mean);
  assert.ok(!plan([...good, ...others], new Map([["t|3", { tries: 4, found: 0, dry: 2, last: NOW - DAY }]])).includes("t|3")); assert.ok(plan([...good, ...others], new Map(arms.map(arm => [arm.id, { tries: 4, found: arm.id === "t|3" ? 0 : 8, dry: arm.id === "t|3" ? 2 : 0, last: NOW - (arm.id === "t|3" ? 8 : 1) * DAY }]))).includes("t|3"), "and gets another look after a week");
});
test("learning: exploration never reaches zero and is near a fifth when there is enough to choose from", () => {
  const all = arms.slice(0, 14).flatMap((_, arm) => outcomes(arm, arm < 12 ? ["respondio", "respondio", "respondio", "respondio", "entro_kong"] : ["descartado", "descartado", "descartado", "descartado", "descartado"]));
  for (let day = 1; day <= 28; day++) { const order = plan(all, new Map(), `2027-02-${String(day).padStart(2, "0")}`), fresh = order.filter(id => Number(id.slice(2)) >= 12).length; assert.ok(fresh >= Math.floor(order.length / 5), `${fresh} of ${order.length}`); assert.ok(fresh / order.length <= 0.35); assert.ok(order.slice(0, 5).some(id => Number(id.slice(2)) >= 12), "also on a short day"); }
});
test("learning can only put in order what is on: no source, budget or approval is in its hands", () => {
  const rows = [...outcomes(12, ["entro_kong", "entro_kong", "entro_kong", "entro_kong", "entro_kong"])], allowed = arms.slice(0, 10), order = planScoutDay({ arms: allowed, learning: learnFromScouts(rows, NOW), tried: new Map(), day: "2027-01-15", now: NOW });
  assert.ok(order.every(id => allowed.some(arm => arm.id === id))); assert.ok(planScoutDay({ arms: [...SCOUT_ARMS], learning: learnFromScouts(rows, NOW), tried: new Map(), day: "2027-01-15", now: NOW }).length <= 40);
  const code = readFileSync("server/scouts-kong-learning.ts", "utf8"); assert.doesNotMatch(code, /money|budget|scout_sends|scout_settings|scout_source_proposals|rules_state|UPDATE scout_leads|scouts-kong-send/);
});
test("what was learned is told with numbers, or that nothing was", () => {
  assert.match(scoutLessonLines(learnFromScouts([], NOW), new Map(), null)[0], /no aprendí nada.*0 leads decididos/); const rows = [...outcomes(1, ["respondio", "respondio", "respondio", "respondio", "respondio"]), ...outcomes(2, ["descartado", "descartado", "descartado", "descartado", "descartado"])], lines = scoutLessonLines(learnFromScouts(rows, NOW), new Map(), null);
  assert.ok(lines.length <= 3 && lines.some(line => /Sube .*frase 1.*con 5 casos/.test(line)), lines.join("\n"));
  const style = scoutStyle([1, 2, 3].map(() => ({ before: "x".repeat(200), after: "Hola! Con Marta Pérez y su grupo vayan pronto, llámenme al 305 555 0123 o a yo@example.com." })), ["KONG enseña eventos"]); assert.match(style.note!, /más corto \(3 correcciones\)/); assert.doesNotMatch(style.examples.join(), /Marta|Pérez|555|example/); assert.equal(scoutStyleExample("Hola Marta", []).includes("Marta"), false);
});
test("SIMULATION, not real results: two weeks of invented days, learning against a random plan of the same size", () => {
  // 40 places whose real quality nobody knows; most are poor. Each place gives a few leads a day, and each ends as its quality says.
  const random = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; let wins = 0, learned = 0, blind = 0, firstWeek = 0, secondWeek = 0; const SEEDS = 40, UNITS = 12;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const world = random(seed * 7919), places: ScoutArm[] = Array.from({ length: 40 }, (_, index) => ({ id: `s|${index}`, source: "youtube", query: "", traits: { fuente: "youtube", frase: `lugar ${index}` } })), quality = places.map(() => world() ** 3 * 0.8), score = (rows: ScoutOutcome[]) => rows.reduce((sum, row) => sum + ({ entro_kong: 1, respondio: 0.6, aprobado: 0.3 } as Record<string, number>)[row.state] || sum, 0);
    const live = (choose: (rows: ScoutOutcome[], tried: Map<string, ScoutTried>, day: number) => string[], luck: () => number) => { const rows: ScoutOutcome[] = [], tried = new Map<string, ScoutTried>(), perDay: number[] = [];
      for (let day = 0; day < 14; day++) { const now = NOW + day * DAY; let points = 0; for (const id of choose(rows, tried, day)) { const index = Number(id.slice(2)), past = tried.get(id); for (let lead = 0; lead < 3; lead++) { const roll = luck(), state = roll < quality[index] * 0.2 ? "entro_kong" : roll < quality[index] * 0.6 ? "respondio" : roll < quality[index] ? "aprobado" : "descartado"; points += state === "entro_kong" ? 1 : state === "respondio" ? 0.6 : state === "aprobado" ? 0.3 : 0; rows.push({ traits: places[index].traits, state, reason: null, at: now }); } tried.set(id, { tries: (past?.tries ?? 0) + 1, found: (past?.found ?? 0) + 3, dry: 0, last: now }); } perDay.push(points); } return perDay; };
    const sum = (list: number[]) => list.reduce((total, value) => total + value, 0), mine = live((rows, tried, day) => planScoutDay({ arms: places, learning: learnFromScouts(rows, NOW + day * DAY), tried, day: `d${day}`, now: NOW + day * DAY }).slice(0, UNITS), random(seed)), luck = random(seed + 1000), other = live(() => [...places].map(place => [luck(), place.id] as const).sort((a, b) => a[0] - b[0]).slice(0, UNITS).map(row => row[1]), random(seed + 5000));
    learned += sum(mine); blind += sum(other); firstWeek += sum(mine.slice(0, 7)); secondWeek += sum(mine.slice(7)); if (sum(mine) > sum(other)) wins++; void score;
  }
  console.log(`SIMULATION: learning ${(learned / SEEDS).toFixed(1)} points in 14 days, random ${(blind / SEEDS).toFixed(1)} (${Math.round((learned / blind - 1) * 100)} % more); better in ${wins} of ${SEEDS} invented worlds; second week against first ${Math.round((secondWeek / firstWeek - 1) * 100)} %`);
  assert.ok(learned > blind * 1.15); assert.ok(wins >= SEEDS * 0.75); assert.ok(secondWeek > firstWeek);
});

test("the owner's words: whole words, any case or accent, never what is only quoted from the other person's post", () => {
  const rules = [{ never: ["free", "gratis"], say: { en: "invited entry", es: "entrada con invitación" } }, { never: ["lista vip", "año"], say: { en: "", es: "" } }], post = "Looking for FREE entry for 8 girls", found = (text: string, own = post) => forbiddenScoutWords(text, rules, own).map(row => row.word);
  for (const text of ["It is free.", "FREE!", "Entrada Gratis", "gra\u200btis", "free-entry", "¿gratis?", "**free**", "Frée"]) assert.equal(found(text).length, 1, text);
  for (const text of ["We love freestyle nights", "a freeway", "freedom", "gratissimo", "entrada con invitación", "el ano", ""]) assert.deepEqual(found(text), [], text);
  assert.deepEqual(found("Mi LISTA   VIP de este ano, este año"), ["lista vip", "año"]);
  assert.deepEqual(found("You asked for “free entry”: yes"), []); assert.deepEqual(found("> looking for free entry\nYes"), []); assert.deepEqual(found("You asked for “free entry” and it is free"), ["free"]); assert.deepEqual(found("It is “free”", "Looking for a plan"), ["free"], "quotes of his own do not hide it");
  assert.equal(forbiddenScoutWords("free", []).length, 0); assert.equal(scoutWordsProblem(rules), null); assert.match(scoutWordsProblem([{ never: ["free"], say: { en: "free entry", es: "" } }])!, /lleva «free»/); assert.ok(scoutWordsProblem([{ never: ["--"], say: { en: "", es: "" } }])); assert.doesNotThrow(() => forbiddenScoutWords("a", [{ never: ["(x", "a+"], say: { en: "", es: "" } }]));
});
