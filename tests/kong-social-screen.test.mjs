import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { chromium } from "playwright";
import { build } from "vite";
import { addDays, byDay, canApprove, dayOf, list, metricLines, miamiInput, miamiToIso, readHashtags, readNumber, stoppedReason } from "../client/src/components/kong-social/kong-social-model.ts";

// Made-up answers only: no network, no account and no real event. KONG_SOCIAL_SHOTS=<folder> keeps pictures of each state.
const shots = process.env.KONG_SOCIAL_SHOTS, HOUR = 3_600_000;
const today = dayOf(Date.now()), monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7)), week = addDays(monday, 7);
const at = (day, hour) => miamiToIso(`${addDays(week, day)}T${String(hour).padStart(2, "0")}:00`);
let count = 0;
const piece = (id, change = {}) => ({ id, weekOf: week, slotAt: at(0, 12), networks: ["instagram", "tiktok", "youtube", "facebook"], kind: "flyer_video", eventIds: ["e1"], venue: "Club de prueba", guestlistFor: "ladies",
  caption: "Saturday has a plan.\n\nLADIES GUESTLIST is open: complimentary entry for ladies.\n\nLink in our profile 👉 kongnightlife.com", hashtags: ["#TestEvent", "#TestClub", "#Miami", "#MiamiEvents", "#HouseMusic"],
  media: { url: `/media/${id}.webm`, sha256: id, width: 360, height: 640, seconds: 12 }, youtubeTitle: "Saturday at Test Club", tiktok: { media: null, scheduledAt: null }, state: "waiting_owner", hash: `${id}-${++count}`, ...change });
const photo = (id, change = {}) => piece(id, { kind: "flyer_photo", networks: ["facebook"], youtubeTitle: null, tiktok: undefined, media: { url: `/media/${id}.png`, sha256: id, width: 1080, height: 1350 }, ...change });
const metrics = (views, likes, comments, shares) => ({ views, likes, comments, shares });
const full = () => [
  piece("video-lunes", { tiktok: { media: { url: "/media/video-lunes-tiktok.webm", sha256: "t", width: 360, height: 640, seconds: 12 }, scheduledAt: null }, experiment: { variable: "time", variant: "12:00 p. m. en vez de 6:00 p. m." } }),
  photo("foto-lunes", { slotAt: at(0, 18) }),
  piece("aprobada", { media4k: { url: "/media/aprobada-4k.webm", sha256: "k", width: 2160, height: 3840 }, slotAt: at(1, 12), state: "approved", venue: "Terraza de prueba", guestlistFor: "everyone", approvedHash: "x" }),
  piece("en-tiktok", { slotAt: at(1, 18), state: "queued", tiktok: { media: null, scheduledAt: new Date().toISOString() } }),
  piece("solo-instagram", { slotAt: at(1, 20), state: "approved", networks: ["instagram"], instagram: { scheduledAt: null }, tiktok: undefined, youtubeTitle: null, song: null }),
  piece("solo-tiktok", { song: { dj: "DJ de prueba", title: "Test Song", searchText: "Test Song DJ de prueba" }, media4k: null, slotAt: at(1, 21), state: "approved", networks: ["tiktok"] }),
  piece("detenida", { slotAt: at(2, 12), state: "held", heldReason: "Falta la canción del DJ. La fábrica no usa música que tú no hayas entregado." }),
  piece("sin-archivo", { slotAt: at(2, 18), state: "needs_media", kind: "real_video", media: null, guestlistFor: null, heldReason: "Falta un video tuyo de este local." }),
  piece("fallo", { slotAt: at(3, 12), state: "failed", heldReason: "Facebook no aceptó el video: dura más de 90 segundos." }),
  piece("publicada", { slotAt: new Date(Date.now() - 30 * HOUR).toISOString(), state: "published", tiktok: { media: null, scheduledAt: new Date().toISOString() }, results: { at24h: { instagram: metrics(1240, 88, 0, null), tiktok: metrics(null, null, null, null), youtube: metrics(310, 12, 1, 4) } } }),
  piece("rechazada", { slotAt: at(4, 12), state: "rejected" }),
];
const accounts = [["facebook", "Página de prueba", true], ["instagram", "@prueba", false], ["tiktok", "@prueba", false], ["youtube", "@prueba", true]].map(([network, label, connected]) => ({ network, label, connected }));
const missing = ["Conectar Instagram: entra en Social Hub y pulsa Conectar.", "Subir las canciones de los DJ de esta semana.", "Encender la publicación en el servidor."];

test("hours are Miami's on both sides of the clock change, and a missing number is never a zero", () => {
  for (const local of ["2027-01-05T18:00", "2027-03-14T12:30", "2027-07-05T00:15", "2027-11-07T09:00"]) assert.equal(miamiInput(miamiToIso(local)), local);
  assert.equal(miamiToIso("2027-01-05T18:00"), "2027-01-05T23:00:00.000Z"); assert.equal(miamiToIso("2027-07-05T18:00"), "2027-07-05T22:00:00.000Z"); assert.equal(miamiToIso(""), null);
  assert.equal(readNumber(0), "0"); assert.equal(readNumber(null), "no se pudo comprobar"); assert.equal(readNumber(undefined), "no se pudo comprobar");
  assert.deepEqual(metricLines(["instagram", "tiktok"], { instagram: metrics(1, 0, null, null) }).map(row => row.text), ["1 vista, 0 me gusta. Comentarios y compartidos: no se pudo comprobar", "no se pudo comprobar"]);
  assert.equal(list(["TikTok", "Instagram"]), "TikTok e Instagram"); assert.deepEqual(readHashtags("#a b, #a  ##c"), ["#a", "#b", "#c"]);
});
test("only a whole piece with its hour ahead can get a yes; a stop without a reason says so", () => {
  const now = Date.now();
  assert.equal(canApprove(piece("a"), now), true); assert.equal(canApprove(piece("a", { media: null }), now), false); assert.equal(canApprove(piece("a", { state: "held" }), now), false); assert.equal(canApprove(piece("a", { slotAt: new Date(now - 1).toISOString() }), now), false); assert.equal(canApprove(piece("a", { slotAt: "never" }), now), false);
  assert.equal(stoppedReason(piece("a", { state: "held" })), "La fábrica no dijo el motivo."); assert.equal(stoppedReason(piece("a")), null);
  const days = byDay(week, [piece("late", { slotAt: at(0, 20) }), piece("no", { slotAt: at(0, 9), state: "rejected" }), piece("early"), piece("out", { slotAt: at(9, 9) })]);
  assert.deepEqual(days[0].pieces.map(row => row.id), ["early", "late", "no"]); assert.equal(days.length, 8); assert.equal(days.at(-1).inWeek, false);
});

test("the week on a phone and on a computer, with the real app and a made-up server", { timeout: 600_000 }, async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "kong-social-")); t.after(() => rm(temp, { recursive: true, force: true }));
  await build({ logLevel: "error", build: { outDir: temp, emptyOutDir: true, minify: false, reportCompressedSize: false } });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined }); t.after(() => browser.close());
  // The files are drawn here, in the browser: nothing is downloaded.
  const draw = await browser.newPage(); const made = await draw.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 360, height: 640 }), paint = (w, h, text) => { canvas.width = w; canvas.height = h; const pen = canvas.getContext("2d"); pen.fillStyle = "#000"; pen.fillRect(0, 0, w, h); pen.strokeStyle = "#7c3aed"; pen.lineWidth = w / 60; pen.strokeRect(w * .06, w * .06, w * .88, h - w * .12); pen.fillStyle = "#fff"; pen.textAlign = "center"; pen.font = `300 ${w / 11}px sans-serif`; pen.fillText(text, w / 2, h * .48); pen.fillText("P R U E B A", w / 2, h * .56); };
    const read = blob => new Promise(done => { const reader = new FileReader(); reader.onload = () => done(reader.result.split(",")[1]); reader.readAsDataURL(blob); });
    paint(1080, 1350, "F L Y E R"); const png = await read(await new Promise(done => canvas.toBlob(done)));
    paint(360, 640, "V I D E O"); const parts = [], recorder = new MediaRecorder(canvas.captureStream(10), { mimeType: "video/webm;codecs=vp8" }); recorder.ondataavailable = event => parts.push(event.data);
    const ended = new Promise(done => { recorder.onstop = done; }); recorder.start(); for (let turn = 0; turn < 8; turn++) { paint(360, 640, "V I D E O"); await new Promise(done => setTimeout(done, 80)); } recorder.stop(); await ended;
    return { png, webm: await read(new Blob(parts)) };
  }); await draw.close();

  let items = full(), mode = "ok", hold = null, lacking = missing, broken = new Set(), report = "ok"; const calls = [], app = express(); app.use(express.json());
  app.get("/media/:name", (req, res) => broken.has(req.params.name) ? res.status(404).end() : res.type(req.params.name.endsWith("png") ? "png" : "webm").send(Buffer.from(req.params.name.endsWith("png") ? made.png : made.webm, "base64")));
  app.get("/api/auth/me", (_req, res) => mode === "session" ? res.status(401).json({ error: "x" }) : res.json({ authenticated: true, sessionBacked: true, user: { id: "owner", username: "dueno" } }));
  app.get("/api/workspace/me", (_req, res) => res.json({ role: "owner" }));
  app.use("/api/kong-social", async (req, res, next) => {
    if (req.method === "POST") calls.push({ path: req.path, body: req.body });
    if (hold) await hold;
    if (mode === "session") return res.status(401).json({ error: "Authentication required" }); if (mode === "broken") return res.status(500).json({ error: "secreto interno" }); if (mode === "html") return res.type("html").send("<html></html>"); if (mode === "owner") return res.status(403).json({ error: "no" }); next();
  });
  app.get("/api/kong-social/enabled", (_req, res) => res.json({ enabled: mode !== "off" }));
  app.get("/api/kong-social/week", (req, res) => res.json(mode === "off" ? { enabled: false, weekOf: week, items: [], accounts: [], missing: [] } : { enabled: true, weekOf: req.query.weekOf ?? week, items: (req.query.weekOf ?? week) === week ? items : [], accounts, missing: lacking }));
  const find = req => items.find(row => row.id === req.params.id), swap = row => { items = items.map(old => old.id === row.id ? row : old); return row; };
  app.post("/api/kong-social/approve", (req, res) => { const approved = [], changed = []; req.body.ids.forEach((id, index) => { const row = items.find(item => item.id === id); if (row?.hash !== req.body.hashes[index]) changed.push(id); else { approved.push(id); swap({ ...row, state: "approved", approvedHash: row.hash }); } }); res.json({ items: items.filter(row => req.body.ids.includes(row.id)), approved, changed }); });
  app.post("/api/kong-social/items/:id", (req, res) => { const row = find(req), { hash, ...edit } = req.body; if (row.hash !== hash) return res.status(409).json({ error: "cambió" }); if (/free/i.test(edit.caption)) return res.status(400).json({ error: "El texto no cumple las reglas.", problems: ["Di «complimentary entry», no «free»."] }); res.json({ item: swap({ ...row, ...edit, state: "waiting_owner", approvedHash: undefined, hash: `${row.id}-${++count}`, tiktok: row.tiktok && { ...row.tiktok, scheduledAt: null } }) }); });
  app.post("/api/kong-social/items/:id/reject", (req, res) => { const row = find(req); if (row.hash !== req.body.hash) return res.status(409).json({ error: "cambió" }); res.json({ item: swap({ ...row, state: "rejected" }) }); });
  app.post("/api/kong-social/items/:id/:network(tiktok|instagram)-scheduled", (req, res) => { const row = find(req), { network } = req.params; res.json({ item: swap({ ...row, [network]: { ...row[network], scheduledAt: req.body.scheduled ? new Date().toISOString() : null } }) }); });
  app.get("/api/kong-social/report", (req, res) => report === "broken" ? res.status(500).json({}) : res.json({ day: req.query.day, generatedAt: report === "none" ? null : new Date().toISOString(), published: [{ id: "p", at: new Date().toISOString(), networks: ["instagram", "youtube"], title: "Club de prueba", url: "https://example.com/p" }], results: null, waiting: 0, failures: [{ title: "Terraza de prueba", reason: "el video dura demasiado." }], scouts: { written: 14, replies: null } }));
  app.use("/api", (_req, res) => res.status(404).json({ error: "no" }));
  app.use(express.static(temp, { index: false })); app.use((_req, res) => res.sendFile(path.join(temp, "index.html")));
  const server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve)); t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`, screen = `${url}/agents-office/redes-kong`, errors = [], sent = name => calls.filter(call => call.path.endsWith(name));
  const visit = async (width, height, options = {}) => { const context = await browser.newContext({ viewport: { width, height }, timezoneId: "America/Caracas", locale: "es-VE", hasTouch: width < 500, permissions: ["clipboard-read", "clipboard-write"], ...options }), page = await context.newPage(); page.on("pageerror", error => errors.push(error.message)); await page.goto(screen); return page; };
  const shot = async (page, name, fullPage = false) => { if (shots) { await page.waitForTimeout(250); await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage }); } };
  const wide = async (page, name) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `${name}: nothing goes past the side`);
  const openDays = async page => { await page.getByTestId("kong-social-day").first().waitFor(); while (await page.locator('[data-testid="kong-social-day"][aria-expanded="false"]').count()) await page.locator('[data-testid="kong-social-day"][aria-expanded="false"]').first().click(); };
  const card = (page, id) => page.getByTestId(`piece-${id}`), notice = page => page.getByTestId("kong-social-notice");

  await t.test("loading, empty, off, errors and session ended", async () => {
    for (const [width, height] of [[390, 844], [1440, 900]]) {
      let free; hold = new Promise(resolve => { free = resolve; }); const page = await visit(width, height); await page.getByTestId("kong-social-loading").waitFor(); await shot(page, `${width}-cargando`); hold = null; free(); await card(page, "video-lunes").waitFor();
      items = []; await page.reload(); await page.getByTestId("kong-social-empty").waitFor(); assert.equal(await page.getByTestId("approve-week").count(), 0); await page.getByText("14", { exact: false }).first().waitFor(); await shot(page, `${width}-vacia`, true); await wide(page, "empty");
      items = full();
      for (const [kind, words, name] of [["broken", /No se pudo leer la semana/, "error"], ["html", /todavía no está conectada/, "sin-servidor"], ["owner", /Solo el dueño/, "no-dueno"]]) { mode = kind; await page.reload(); const box = page.getByTestId("kong-social-error"); await box.waitFor(); assert.match(await box.innerText(), words); assert.doesNotMatch(await page.locator("body").innerText(), /secreto/); await shot(page, `${width}-${name}`); }
      mode = "broken"; await page.reload(); await page.getByTestId("kong-social-error").waitFor(); mode = "ok"; await page.getByRole("button", { name: "Volver a leer" }).first().click(); await card(page, "video-lunes").waitFor();
      mode = "off"; await page.reload(); await page.getByTestId("kong-social-off").waitFor(); await shot(page, `${width}-apagada`); mode = "ok";
      await page.reload(); await card(page, "foto-lunes").getByRole("button", { name: /^Aprobar/ }).scrollIntoViewIfNeeded(); await page.waitForFunction(() => !document.querySelector('[data-testid="piece-foto-lunes"] button[aria-label^="Aprobar"]').disabled);
      mode = "session"; await card(page, "foto-lunes").getByRole("button", { name: /^Aprobar/ }).click(); await notice(page).getByText("Tu sesión terminó").waitFor(); assert.equal(await card(page, "foto-lunes").getAttribute("data-state"), "waiting_owner"); await shot(page, `${width}-sesion-terminada`);
      await notice(page).getByRole("button", { name: "Entrar otra vez" }).click(); await page.locator('input[type="password"]').waitFor(); mode = "ok"; items = full(); await page.context().close();
    }
  });

  await t.test("the whole week: pieces, reasons, results, report, keyboard and names", async () => {
    for (const [width, height] of [[390, 844], [1440, 900]]) {
      const page = await visit(width, height); await card(page, "video-lunes").waitFor(); await page.getByTestId("kong-social-report").getByText("14", { exact: false }).waitFor(); await wide(page, `${width}`); await shot(page, `${width}-semana`); assert.equal(await card(page, "detenida").count(), 0, "a day with nothing for him is closed"); await shot(page, `${width}-semana-cerrada`, true); await openDays(page);
      assert.match(await card(page, "video-lunes").innerText(), /12:00 p\.\s?m\.[\s\S]*Instagram \(Reel\)[\s\S]*TikTok \(lo programas tú\)[\s\S]*LADIES GUESTLIST[\s\S]*complimentary entry[\s\S]*#TestEvent/); assert.match(await card(page, "detenida").innerText(), /No sale todavía: Falta la canción del DJ/);
      const done = await card(page, "publicada").innerText(); assert.match(done, /Instagram: 1[.,]240 vistas, 88 me gusta, 0 comentarios\. Compartidos: no se pudo comprobar/); assert.match(done, /TikTok: no se pudo comprobar/); assert.match(done, /Facebook: no se pudo comprobar/); assert.match(done, /A los 7 días\s+Se mide el/);
      const text = await page.getByTestId("kong-social-report").innerText(); assert.match(text, /Qué funcionó\s+No se pudo comprobar/); assert.match(text, /escribió: 14\.\s+Personas que respondieron: no se pudo comprobar/); assert.match(text, /0 piezas/);
      assert.equal(await page.getByTestId("kong-social-missing").getByRole("listitem").count(), 3);
      for (let down = 0; down < 12; down++) { await page.mouse.wheel(0, 900); await page.waitForTimeout(80); } await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(400); await shot(page, `${width}-semana-completa`, true);
      // Every control has a name, a visible focus and, on the phone, room for a finger.
      const poor = await page.evaluate(small => [...document.querySelectorAll('[data-testid="kong-social"] :is(a,button,input)')].filter(node => node.offsetParent && (!(node.getAttribute("aria-label") || node.textContent.trim()) || (small && node.tagName === "BUTTON" && node.getBoundingClientRect().height < 43))).map(node => node.outerHTML.slice(0, 160)), width < 500); assert.deepEqual(poor, []);
      const names = await page.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")).filter(name => /^(Aprobar|Editar|Rechazar) /.test(name ?? ""))); assert.equal(new Set(names).size, names.length, "two buttons never sound the same");
      // Only the keyboard: open, look, close, and the focus comes back.
      const view = card(page, "foto-lunes").getByRole("button", { name: /Ver en grande/ }); await view.focus(); await page.keyboard.press("Enter"); await page.getByRole("dialog").waitFor(); await shot(page, `${width}-foto-grande`); await page.keyboard.press("Escape"); await page.getByRole("dialog").waitFor({ state: "detached" }); assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ""), /Ver en grande/);
      await page.getByRole("navigation", { name: "Días de la semana" }).getByRole("link").nth(1).focus(); await page.keyboard.press("Enter"); assert.match(await page.evaluate(() => document.activeElement?.id ?? ""), new RegExp(addDays(week, 1)));
      await card(page, "video-lunes").getByRole("button", { name: /Reproducir/ }).first().click(); await page.waitForFunction(() => { const video = document.querySelector('[role="dialog"] video'); return video && video.controls && video.readyState >= 2; }); await shot(page, `${width}-video`); await page.keyboard.press("Escape"); await card(page, "aprobada").getByRole("button", { name: /sale en 4K/ }).click(); await page.getByRole("dialog", { name: /en 4K/ }).waitFor(); await page.keyboard.press("Escape");
      await card(page, "solo-tiktok").getByRole("button", { name: /^Editar/ }).click(); await page.getByRole("dialog").getByText("TikTok. Es una pieza aparte, que programas tú.").waitFor(); await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Semana siguiente" }).click(); await page.getByTestId("kong-social-empty").waitFor(); await page.context().close();
    }
  });

  await t.test("approve, edit and reject one: double tap, changed piece, file that does not open", async () => {
    for (const [width, height] of [[390, 844], [1440, 900]]) {
      items = full(); calls.length = 0; const page = await visit(width, height); await openDays(page); const yes = card(page, "foto-lunes").getByRole("button", { name: /^Aprobar/ }); await yes.scrollIntoViewIfNeeded(); await page.waitForFunction(() => !document.querySelector('[data-testid="piece-foto-lunes"] button[aria-label^="Aprobar"]').disabled);
      const hash = items.find(row => row.id === "foto-lunes").hash, place = await yes.boundingBox(); await page.mouse.dblclick(place.x + 20, place.y + 20); await page.mouse.click(place.x + 20, place.y + 20); await notice(page).getByText(/^Aprobada\. Sale el .* en Facebook\.$/).waitFor(); await page.mouse.click(place.x + 20, place.y + 20);
      assert.deepEqual(calls, [{ path: "/approve", body: { ids: ["foto-lunes"], hashes: [hash] } }]); assert.equal(await page.getByRole("dialog").count(), 0); await shot(page, `${width}-aprobada`);
      // An edit says first that it takes the yes away, and then it does.
      await card(page, "foto-lunes").getByRole("button", { name: /^Editar/ }).click(); const form = page.getByRole("dialog", { name: /^Editar/ }); assert.match(await form.getByTestId("edit-voids").innerText(), /la aprobación se anula/); assert.ok(await form.getByRole("button", { name: /^Guardar/ }).isDisabled());
      await form.getByLabel("Texto").fill("Free entry tonight"); await shot(page, `${width}-editar`); await form.getByRole("button", { name: "Guardar y anular la aprobación" }).click(); await form.getByText("Di «complimentary entry», no «free».").waitFor(); await shot(page, `${width}-editar-regla`);
      await form.getByLabel("Texto").fill("A new first line."); await page.keyboard.press("Escape"); await form.getByText("Tienes cambios sin guardar.").waitFor(); await form.getByRole("button", { name: "Seguir editando" }).click();
      mode = "session"; await form.getByRole("button", { name: /^Guardar/ }).click(); await form.getByText(/Tu sesión terminó/).waitFor(); assert.equal(await form.getByLabel("Texto").inputValue(), "A new first line."); mode = "ok";
      await form.getByLabel("Día y hora, en Miami").fill(`${addDays(week, 0)}T20:30`); await form.getByRole("button", { name: /^Guardar/ }).dblclick(); await notice(page).getByText(/La aprobación se anuló/).waitFor(); const saved = calls.filter(call => call.path === "/items/foto-lunes").at(-1).body; assert.equal(saved.hash, hash); assert.equal(saved.slotAt, miamiToIso(`${week}T20:30`)); assert.deepEqual(saved.networks, ["facebook"]);
      assert.equal(sent("/items/foto-lunes").length, 3, "rule, session and one good one"); assert.equal(await card(page, "foto-lunes").getAttribute("data-state"), "waiting_owner"); assert.match(await card(page, "foto-lunes").innerText(), /8:30 p\.\s?m\.[\s\S]*A new first line/);
      // It changed on the server after he saw it: the yes does not count until he looks again.
      await page.waitForFunction(() => !document.querySelector('[data-testid="piece-foto-lunes"] button[aria-label^="Aprobar"]').disabled); items = items.map(row => row.id === "foto-lunes" ? { ...row, caption: "Changed by the factory.", hash: "other" } : row); await yes.click(); await notice(page).getByText(/No se aprobó ninguna\. 1 cambió/).waitFor(); await card(page, "foto-lunes").getByText("Changed by the factory.").waitFor();
      assert.ok(await yes.isDisabled()); await shot(page, `${width}-cambio`); assert.match(await page.getByTestId("kong-social-approve-bar").innerText(), /^1 pieza/); await card(page, "foto-lunes").getByRole("button", { name: "Ya vi el cambio" }).click(); await yes.click(); await notice(page).getByText(/^Aprobada/).waitFor(); assert.equal(sent("/approve").at(-1).body.hashes[0], "other");
      // Reject asks first.
      await card(page, "foto-lunes").getByRole("button", { name: /^Rechazar/ }).click(); await page.getByRole("dialog", { name: "¿Rechazar esta pieza?" }).waitFor(); await shot(page, `${width}-rechazar`); assert.equal(sent("/reject").length, 0); await page.getByRole("button", { name: "Sí, rechazar" }).dblclick(); await notice(page).getByText(/^Rechazada/).waitFor(); assert.equal(sent("/reject").length, 1); assert.equal(await card(page, "foto-lunes").getAttribute("data-state"), "rejected");
      // No picture, no yes.
      items = full(); broken.add("foto-lunes.png"); await page.reload(); await card(page, "foto-lunes").scrollIntoViewIfNeeded(); await card(page, "foto-lunes").getByText(/todavía no se puede aprobar/).waitFor(); assert.ok(await yes.isDisabled()); await shot(page, `${width}-archivo-no-abre`);
      await page.getByTestId("approve-week").click(); await page.getByTestId("approve-lost").waitFor(); assert.equal(await page.getByTestId("approve-week-yes").innerText(), "Sí, aprobar 1 pieza"); await page.keyboard.press("Escape"); broken.clear(); await card(page, "foto-lunes").getByRole("button", { name: "Cargar otra vez" }).click(); await page.waitForFunction(() => !document.querySelector('[data-testid="piece-foto-lunes"] button[aria-label^="Aprobar"]').disabled);
      // The answer got lost: it does not say yes nor no.
      await page.route("**/api/kong-social/approve", route => route.abort()); await yes.click(); await notice(page).getByText(/no sé si quedó aprobada/).waitFor(); await page.context().close();
    }
  });

  await t.test("the whole week at once, with many pieces; the list for TikTok", async () => {
    for (const [width, height] of [[390, 844], [1440, 900]]) {
      const tag = `#${"MuyLargo".repeat(8)}`; items = [...Array.from({ length: 42 }, (_, index) => (index % 3 ? piece : photo)(`m${index}`, { slotAt: at(index % 7, 9 + Math.floor(index / 7) * 2), venue: index === 4 ? "Un local con un nombre muy largo para probar el ancho de la pantalla" : "Club de prueba", ...index === 4 ? { hashtags: [tag, "#Miami"] } : {} })), piece("tarde", { slotAt: new Date(Date.now() - HOUR).toISOString() })]; calls.length = 0;
      const page = await visit(width, height), before = items.slice(0, 42); await page.getByTestId("approve-week").waitFor(); await wide(page, "many"); assert.match(await page.getByTestId("kong-social-approve-bar").innerText(), /^42 piezas: 42 a Facebook, 28 a Instagram, 28 a TikTok, 28 a YouTube/);
      await page.getByTestId("approve-week").click(); const sheet = page.getByRole("dialog", { name: /^¿Aprobar 42 piezas de la semana del/ }); await sheet.waitFor(); await page.getByTestId("approve-week-yes").getByText("Sí, aprobar 42 piezas").waitFor({ timeout: 30_000 }); await shot(page, `${width}-aprobar-semana`); await page.waitForFunction(() => !document.querySelector("video"), null, { timeout: 30_000 }); assert.match(await sheet.innerText(), /TikTok @prueba: 28, las programas tú[\s\S]*menos las que programas tú[\s\S]*Instagram: sin conectar[\s\S]*1 pieza no entra porque su hora ya pasó/);
      items = items.map(row => row.id === "m3" ? { ...row, caption: "Changed meanwhile.", hash: "new" } : row); await page.getByTestId("approve-week-yes").dblclick(); await notice(page).getByText(/^41 piezas aprobadas[\s\S]*1 cambió desde que la viste/).waitFor();
      assert.equal(sent("/approve").length, 1); const body = sent("/approve")[0].body; assert.deepEqual(Object.fromEntries(body.ids.map((id, index) => [id, body.hashes[index]])), Object.fromEntries(before.map(row => [row.id, row.hash]))); assert.equal(await card(page, "m3").getAttribute("data-state"), "waiting_owner"); assert.equal(await page.getByTestId("kong-social-approve-bar").count(), 0);
      const box = page.getByTestId("kong-social-by-hand"); assert.match(await box.innerText(), /Para programar a mano \(28\)/); assert.equal(await box.getByRole("listitem").count(), 3); await box.getByRole("button", { name: "Ver las 28" }).click(); assert.equal(await box.getByRole("listitem").count(), 28); await box.getByRole("button", { name: "Ver menos" }).click(); await box.scrollIntoViewIfNeeded(); await page.evaluate(() => document.getElementById("a-mano").scrollIntoView()); await shot(page, `${width}-tiktok-muchas`);
      items = full(); calls.length = 0; await page.reload(); await box.waitFor(); assert.match(await box.innerText(), /\(3\)/); const row = page.getByTestId("hand-tiktok-aprobada"); await box.scrollIntoViewIfNeeded(); await wide(page, "tiktok");
      const [file] = await Promise.all([page.waitForEvent("download"), row.getByRole("link", { name: /^Descargar el video/ }).click()]); assert.match(file.suggestedFilename(), /^kong-tiktok-.*aprobada/);
      await row.getByRole("button", { name: /^Copiar texto/ }).click(); await row.getByRole("button", { name: /^Copiar texto/ }).getByText("Texto copiado").waitFor(); assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${items[2].caption}\n\n${items[2].hashtags.join(" ")}`);
      const mark = row.getByRole("button", { name: /^Ya lo programé/ }), spot = await mark.boundingBox(); await page.mouse.dblclick(spot.x + 15, spot.y + 15); await row.getByText("Programado", { exact: true }).waitFor(); await page.mouse.click(spot.x + 15, spot.y + 15); await page.waitForTimeout(200); assert.deepEqual(sent("/tiktok-scheduled").map(call => [call.path, call.body.scheduled]), [["/items/aprobada/tiktok-scheduled", true]]); await shot(page, `${width}-tiktok`);
      await row.getByRole("button", { name: /^Deshacer/ }).click(); await mark.waitFor(); assert.equal(await row.getByTestId("hand-song").count(), 0, "no music needed, no word about it");
      const tune = page.getByTestId("hand-tiktok-solo-tiktok"); assert.match(await tune.innerText(), /Canción: Test Song, de DJ de prueba/); await tune.getByRole("button", { name: /^Copiar nombre de la canción/ }).click(); await tune.getByRole("button").getByText("Canción copiada").waitFor(); assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Test Song DJ de prueba"); await tune.scrollIntoViewIfNeeded(); await shot(page, `${width}-canciones`);
      const reel = page.getByTestId("hand-instagram-solo-instagram"); await reel.getByText("Falta la canción").waitFor(); assert.equal(await reel.getByRole("button", { name: /canción/ }).count(), 0); await reel.getByRole("button", { name: /^Ya lo programé/ }).click(); await notice(page).getByText("Marcada como programada en Instagram.").waitFor(); assert.equal(calls.at(-1).path, "/items/solo-instagram/instagram-scheduled"); await openDays(page); assert.match(await card(page, "solo-instagram").innerText(), /Instagram \(Reel\) \(lo programas tú\)[\s\S]*Instagram: ya la programaste/); await page.context().close();
    }
  });

  await t.test("one post for several networks: one card, one yes with every hash, and a change for all or for one", async () => {
    const trio = () => { const same = { slotAt: at(2, 17), eventIds: ["e9"], tiktok: undefined, youtubeTitle: null }; return [piece("v", { ...same, networks: ["facebook", "youtube"], youtubeTitle: "Sample title" }), piece("i", { ...same, networks: ["instagram"], instagram: { scheduledAt: null }, song: { dj: "DJ de prueba", title: "Test Song", searchText: "x" }, media: { url: "/media/v.webm", sha256: "v", width: 360, height: 640, seconds: 12 } }), piece("t", { ...same, networks: ["tiktok"], tiktok: { media: null, scheduledAt: null }, song: { dj: "DJ de prueba", title: "Test Song", searchText: "x" } }), photo("p", { ...same, networks: ["facebook"] })]; };
    for (const [width, height] of [[390, 844], [1440, 900]]) {
      items = trio(); calls.length = 0; const page = await visit(width, height), post = card(page, "v"), ready = () => page.waitForFunction(() => { const button = document.querySelector('[data-testid="piece-v"] button[aria-label^="Aprobar"]'); return button && !button.disabled; }); await post.waitFor(); assert.equal(await page.locator("[data-pieces]").count(), 2, "the post and the photo"); assert.equal(await post.getAttribute("data-pieces"), "v i t"); assert.equal(await post.locator("video, img").count(), 2, "one file, and TikTok's own"); assert.match(await page.getByTestId("kong-social-summary").innerText(), /^2 esperan tu sí/); assert.match(await page.getByTestId("kong-social-approve-bar").innerText(), /^2 piezas: 2 a Facebook, 1 a Instagram, 1 a TikTok, 1 a YouTube/);
      const names = await page.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")).filter(Boolean)); assert.equal(new Set(names).size, names.length); await ready(); await post.scrollIntoViewIfNeeded(); await shot(page, `${width}-grupo`); const sentHashes = items.slice(0, 3).map(row => row.hash);
      await post.getByRole("button", { name: /^Aprobar/ }).dblclick(); await notice(page).getByText(/^Aprobada\. Sale el .* en Facebook y YouTube\. En Instagram y TikTok la programas tú\.$/).waitFor(); assert.deepEqual(calls, [{ path: "/approve", body: { ids: ["v", "i", "t"], hashes: sentHashes } }]);
      // Only in TikTok: the others keep their yes, and the card says it.
      await post.getByRole("button", { name: /^Editar/ }).click(); const form = page.getByRole("dialog", { name: /^Editar/ }); await form.getByLabel("Solo TikTok").check(); await form.getByLabel("Texto").fill("Only for TikTok."); await shot(page, `${width}-grupo-editar`); await form.getByRole("button", { name: /^Guardar/ }).click(); await notice(page).getByText(/se anuló/).waitFor(); assert.deepEqual(sent("/items/t").length + sent("/items/v").length + sent("/items/i").length, 1); assert.deepEqual(items.slice(0, 3).map(row => row.state), ["approved", "approved", "waiting_owner"]); const text = await post.innerText(); assert.match(text, /En Facebook, YouTube e Instagram:[\s\S]*En TikTok:\s+Only for TikTok\./); assert.match(text, /TikTok[\s\S]*Espera tu sí[\s\S]*Saturday/); await shot(page, `${width}-grupo-distinto`);
      await ready(); await post.getByRole("button", { name: /^Aprobar/ }).click(); await notice(page).getByText(/^Aprobada\. Queda en la lista para que la programes en TikTok\.$/).waitFor(); assert.deepEqual(calls.at(-1).body.ids, ["t"]);
      // The hour for all: each network keeps its own text and its own title. The second one fails first, and only the rest is sent again.
      await post.getByRole("button", { name: /^Editar/ }).click(); await form.getByText(/cada red tiene su propio texto/).waitFor(); await form.getByLabel("Día y hora, en Miami").fill(`${addDays(week, 2)}T19:00`); let once = true; await page.route("**/api/kong-social/items/i", route => once ? (once = false, route.fulfill({ status: 400, json: { error: "A esa hora ya sale otra en Instagram." } })) : route.continue()); calls.length = 0;
      await form.getByRole("button", { name: /^Guardar/ }).click(); await form.getByText(/Ya se guardó en Facebook y YouTube\. En Instagram no: A esa hora ya sale otra/).waitFor(); await shot(page, `${width}-grupo-a-medias`); await form.getByRole("button", { name: /^Guardar/ }).click(); await notice(page).getByText(/se anuló/).waitFor(); assert.deepEqual(calls.map(call => call.path), ["/items/v", "/items/i", "/items/t"]); assert.deepEqual(calls.map(call => call.body.caption === "Only for TikTok."), [false, false, true]); assert.deepEqual(calls.map(call => call.body.youtubeTitle), ["Sample title", null, null]); assert.ok(calls.every(call => call.body.slotAt === miamiToIso(`${addDays(week, 2)}T19:00`))); assert.equal(await post.getAttribute("data-pieces"), "v i t", "it is still one post");
      // A no in one network leaves the rest.
      await post.getByRole("button", { name: /^Rechazar/ }).click(); await page.getByRole("dialog").getByLabel("Solo Instagram").check(); await shot(page, `${width}-grupo-rechazar`); await page.getByRole("button", { name: "Sí, rechazar" }).click(); await notice(page).getByText("Rechazada en Instagram. En las otras sigue igual.").waitFor(); assert.deepEqual(items.slice(0, 3).map(row => row.state), ["waiting_owner", "rejected", "waiting_owner"]); assert.equal(await post.getAttribute("data-pieces"), "v t");
      // Closing and opening a day, by keyboard.
      const day = page.getByTestId("kong-social-day").first(); await day.focus(); await page.keyboard.press("Enter"); assert.equal(await page.locator("[data-pieces]").count(), 0); await page.keyboard.press("Enter"); await post.waitFor(); await page.context().close();
    }
  });

  await t.test("a light phone looks the same, and the office menu leads here", async () => {
    items = full(); const light = await visit(390, 844, { colorScheme: "light" }); await card(light, "video-lunes").waitFor(); assert.equal(await light.getByTestId("kong-social").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(0, 0, 0)"); await light.context().close();
    for (const [width, height] of [[390, 844], [1440, 900]]) { const page = await visit(width, height); await page.goto(`${url}/agents-office`); const link = page.getByTestId("open-kong-social"); await link.waitFor({ timeout: 60_000 }); const box = await link.boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= width, "the link is inside the screen"); await shot(page, `${width}-menu-oficina`); await link.click(); await page.getByTestId("kong-social").waitFor(); await page.context().close(); }
    // Off in this server: no button that leads to an empty page.
    mode = "off"; const quiet = await visit(1440, 900), told = quiet.waitForResponse(/kong-social\/enabled/); await quiet.goto(`${url}/agents-office`); await told; await quiet.getByTestId("open-kong-crew").waitFor({ timeout: 60_000 }); await quiet.waitForTimeout(300); assert.equal(await quiet.getByTestId("open-kong-social").count(), 0); await quiet.context().close();
  });
  assert.deepEqual(errors.filter(text => !/WebGL/i.test(text)), []);
});
