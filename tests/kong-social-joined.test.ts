// "Redes KONG" whole: the real screen in a browser, the real engine, real PostgreSQL and the real queue of the Social Hub.
// KONG, the files and the networks are invented: nothing goes out. KONG_SOCIAL_COPY=<folder with events.json and deals.json>
// uses a saved copy of KONG's agenda, KONG_SOCIAL_NAMES=<file> the owner's list of songs, KONG_SOCIAL_SHOTS=<folder> keeps pictures.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import express from "express";
import { chromium, type Page } from "playwright";
import { build } from "vite";
import { kongGroupKey } from "../shared/kong-social";
import { visitKongSocial } from "../server/kong-social";
import type { KongRow } from "../server/kong-social-plan";
import { kongRenderer, type KongRenderer } from "../server/kong-social-render";
import { registerKongSocialRoutes } from "../server/kong-social-routes";
import { serveMedia } from "../server/social-hub/media";
import { KONG_DEALS_URL } from "../server/kong-social-source";
import { kongPostgres } from "./helpers/kong-social-postgres";
import { DAY, kongWorld, T0 } from "./helpers/kong-social-world";

const exec = promisify(execFile), { KONG_SOCIAL_COPY: copy, KONG_SOCIAL_NAMES: list, KONG_SOCIAL_SHOTS: shots } = process.env;
test("the week from KONG's agenda to the report, on the phone and on the computer", { timeout: 900_000 }, async t => {
  const db = await kongPostgres(); if (!db) return t.skip("PostgreSQL tools not installed."); try { await exec("ffmpeg", ["-version"]); } catch { await db.close(); return t.skip("ffmpeg not installed."); }
  const temp = mkdtempSync(path.join(os.tmpdir(), "kong-joined-")), log = path.join(temp, "sent.log"), site = path.join(temp, "site"), photo = path.join(temp, "photo.jpg"), video = path.join(temp, "video.mp4"), song = path.join(temp, "song.mp3");
  const start = copy ? Date.now() : T0, world = await kongWorld({ url: db.url, owner: "dueno", log, now: start, songs: false, render: null });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined });
  t.after(async () => { await browser.close(); await world.close(); await (await import("../server/db")).db.$client.end().catch(() => undefined); await db.close(); rmSync(temp, { recursive: true, force: true }); });
  await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=0x160a28:s=1080x1350", "-vf", "drawbox=90:90:900:1170:0x7c3aed:12", "-frames:v", "1", photo]); await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1080x1920:r=10:d=3.5", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", video]); await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=440:d=4", song]);
  const fake: KongRenderer = async input => { const from = input.kind === "flyer_photo" ? photo : video, out = path.join(mkdtempSync(path.join(temp, "piece-")), path.basename(from)); copyFileSync(from, out); return { path: out, sha256: createHash("sha256").update(readFileSync(out)).digest("hex"), width: 1080, height: input.kind === "flyer_photo" ? 1350 : 1920, ...(input.kind === "flyer_photo" ? {} : { seconds: 3.5 }) }; };
  world.deps.render = fake;
  if (copy) { const events = JSON.parse(readFileSync(path.join(copy, "events.json"), "utf8")), deals = JSON.parse(readFileSync(path.join(copy, "deals.json"), "utf8")); world.deps.request = (async (input: unknown) => { const url = String(input); if (url === KONG_DEALS_URL) return Response.json(deals); const from = Number(new URL(url).searchParams.get("offset") ?? 0); return Response.json(events.slice(from, from + 40)); }) as typeof fetch; }
  const visit = async (times = 1) => { for (let turn = 0; turn < times; turn++) { const done = await visitKongSocial(world.deps); assert.equal(done.failed, undefined, JSON.stringify(done)); } }, sent = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  const rows = () => world.store.between(world.now() - 20 * DAY, world.now() + 20 * DAY), one = async (id: string) => (await rows()).find(row => row.id === id)!;
  await visit(2); const planned = await rows(); assert.ok(planned.length > 10); assert.ok(planned.every(row => row.state !== "needs_media"), "every piece has its file");

  await build({ logLevel: "error", build: { outDir: site, emptyOutDir: true, minify: false, reportCompressedSize: false } });
  let user: string | null = "dueno"; const app = express(); app.use(express.json());
  app.get("/api/auth/me", (_req, res) => user ? res.json({ authenticated: true, sessionBacked: true, user: { id: user, username: user } }) : res.status(401).json({ error: "x" })); app.get("/api/workspace/me", (_req, res) => res.json({ role: "owner" }));
  registerKongSocialRoutes(app, { env: world.env as NodeJS.ProcessEnv, deps: async () => world.deps, user: () => user, owner: () => "dueno" });
  app.get("/social-hub-media/:id", async (req, res) => { const row = await world.deps.media.get(req.params.id); if (!row) return res.status(404).end(); const out = serveMedia(row, req.headers.range); return res.status(out.status).set(out.headers).end(out.body); });
  app.use("/api", (_req, res) => res.status(404).json({ error: "no" })); app.use(express.static(site, { index: false })); app.use((_req, res) => res.sendFile(path.join(site, "index.html")));
  const server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve)); t.after(() => server.close()); const home = `http://127.0.0.1:${(server.address() as { port: number }).port}`, errors: string[] = [];
  const open = async (width: number, height: number) => { const context = await browser.newContext({ viewport: { width, height }, locale: "es-VE", timezoneId: "America/Caracas", hasTouch: width < 500, permissions: ["clipboard-read", "clipboard-write"] }), page = await context.newPage(); page.on("pageerror", error => errors.push(error.message)); await page.clock.setFixedTime(world.now()); await page.goto(`${home}/agents-office/redes-kong`); await page.getByTestId("kong-social-days").waitFor(); return page; };
  const again = async (page: Page) => { await page.clock.setFixedTime(world.now()); await page.reload(); await page.getByTestId("kong-social-days").waitFor(); for (const day of await page.locator('[data-testid="kong-social-day"][aria-expanded="false"]').all().then(rows => rows.reverse())) await day.click(); }, shot = async (page: Page, name: string, fullPage = false) => { if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: path.join(shots, `junto-${name}.png`), fullPage }); } };
  const card = (page: Page, id: string) => page.locator(`[data-pieces~="${id}"]`), notice = (page: Page) => page.getByTestId("kong-social-notice"), ready = (page: Page, id: string) => page.waitForFunction(key => { const button = document.querySelector<HTMLButtonElement>(`[data-pieces~="${key}"] button[aria-label^="Aprobar"]`); return button && !button.disabled; }, id);

  // His list of songs goes in by the engine's door, as he would send it.
  const names = list ? JSON.parse(readFileSync(list, "utf8")) : { songs: [{ dj: planned.find(row => row.networks.includes("tiktok"))!.events[0].artists[0], song: "Tema Inventado", search_text: "Tema Inventado DJ" }] };
  const loaded = await fetch(`${home}/api/kong-social/song-names`, { method: "POST", headers: { "Content-Type": "application/json", Origin: home }, body: JSON.stringify(names) }); assert.equal(loaded.status, 200, await loaded.clone().text()); assert.equal((await fetch(`${home}/api/kong-social/song-names`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://example.com" }, body: JSON.stringify(names) })).status, 403); await visit();
  let week: KongRow[] = [], page = await open(390, 844); const shown = await page.evaluate(() => [...document.querySelectorAll("[data-pieces]")].flatMap(node => node.getAttribute("data-pieces")!.split(" ")));
  week = (await rows()).filter(row => shown.includes(row.id)); t.diagnostic(`planned ${planned.length}, in the week that is shown ${shown.length}`); assert.equal(week.length, shown.length); const posts = new Set(week.map(kongGroupKey)).size; assert.equal(await page.locator("[data-pieces]").count(), posts, "one card for each post"); assert.ok(posts < week.length); t.diagnostic(`cards ${posts}`);

  await t.test("the whole week: he sees every piece of the engine and approves them at once", async () => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0); await shot(page, "390-semana"); const wide = await open(1440, 900); await shot(wide, "1440-semana"); await wide.context().close();
    const waiting = week.filter(row => row.state === "waiting_owner" && Date.parse(row.slotAt) > world.now()); await page.getByTestId("approve-week").click(); const yes = page.getByTestId("approve-week-yes"); await yes.getByText(`Sí, aprobar ${new Set(waiting.map(kongGroupKey)).size} pieza`).waitFor({ timeout: 60_000 }); await shot(page, "390-aprobar"); await yes.click(); await notice(page).getByText(/aprobadas\. Cada una sale a su hora/).waitFor({ timeout: 60_000 });
    for (const row of waiting) { const now = await one(row.id); assert.equal(now.state, now.byHand ? "approved" : "queued", row.id); } const posts = world.hub.list({ brand: "kong", status: "scheduled" }); assert.ok(posts.length); assert.ok(posts.every(post => post.targets.every(target => target.network !== "tiktok"))); assert.deepEqual(sent(), [], "approving sends nothing");
    await page.evaluate(() => window.scrollTo(0, 0)); await shot(page, "390-semana-aprobada", true);
  });
  const queued = (await Promise.all(week.map(row => one(row.id)))).filter(row => row.state === "queued" && row.networks.includes("youtube")).sort((a, b) => b.slotAt.localeCompare(a.slotAt))[0];
  await t.test("an edit takes it out of the queue and asks for a new yes; the rules answer in words", async () => {
    await card(page, queued.id).getByRole("button", { name: /^Editar/ }).click(); const form = page.getByRole("dialog"); await form.getByTestId("edit-voids").waitFor(); await form.getByLabel("Texto").fill(queued.caption.replace(/^[^\n]+/, "Free entry tonight")); await form.getByRole("button", { name: /^Guardar/ }).click(); await form.getByTestId("edit-problem").getByText(/complimentary/i).first().waitFor(); await shot(page, "390-regla");
    await form.getByLabel("Texto").fill(queued.caption.replace(/^[^\n]+/, line => `${line} Save the date.`)); await form.getByRole("button", { name: /^Guardar/ }).click(); await notice(page).getByText(/La aprobación se anuló/).waitFor(); const now = await one(queued.id); assert.equal(now.state, "waiting_owner"); assert.ok(!world.hub.list({ brand: "kong", status: "scheduled" }).some(post => post.caption.includes(queued.caption) && post.publishAt === queued.slotAt));
    await ready(page, queued.id); await card(page, queued.id).getByRole("button", { name: /^Aprobar/ }).click(); await notice(page).getByText(/^Aprobada\. Sale el/).waitFor(); assert.equal((await one(queued.id)).state, "queued");
  });
  await t.test("a no takes it out for good", async () => {
    await card(page, queued.id).getByRole("button", { name: /^Rechazar/ }).click(); await page.getByRole("button", { name: "Sí, rechazar" }).click(); await notice(page).getByText(/^Rechazada/).waitFor(); assert.equal((await one(queued.id)).state, "rejected"); assert.ok(!world.hub.list({ brand: "kong", status: "scheduled" }).some(post => post.caption.includes("Save the date.")));
  });
  await t.test("what he posts by hand, with the song to look for", async () => {
    const hand = (await Promise.all(week.map(row => one(row.id)))).filter(row => row.byHand === "pending").sort((a, b) => a.slotAt.localeCompare(b.slotAt)), box = page.getByTestId("kong-social-by-hand"); assert.match(await box.innerText(), new RegExp(`Para programar a mano \\(${hand.length}\\)`)); if (hand.length > 3) await box.getByRole("button", { name: /^Ver las/ }).click(); const known = hand.filter(row => row.song); t.diagnostic(`by hand ${hand.length}, with a known song ${known.length}`); assert.ok(known.length);
    const network = known[0].networks[0], row = page.getByTestId(`hand-${network}-${known[0].id}`); await row.getByText(known[0].song!.title, { exact: true }).waitFor(); await row.getByRole("button", { name: /^Copiar nombre/ }).click(); await row.getByRole("button").getByText("Canción copiada").waitFor(); assert.equal(await page.evaluate(() => navigator.clipboard.readText()), known[0].song!.searchText); await row.scrollIntoViewIfNeeded(); await shot(page, "390-a-mano");
    for (const item of [known[0], hand.find(other => other.networks[0] !== network)!]) { await page.getByTestId(`hand-${item.networks[0]}-${item.id}`).getByRole("button", { name: /^Ya lo programé/ }).click(); await notice(page).getByText(/^Marcada como programada/).waitFor(); await page.getByTestId(`hand-${item.networks[0]}-${item.id}`).getByText("Programado", { exact: true }).waitFor(); assert.deepEqual([(await one(item.id)).state, (await one(item.id)).byHand], ["queued", "scheduled"]); }
  });
  await t.test("his videos: nothing is used until he has watched it", async () => {
    await page.getByRole("button", { name: /^Mis videos/ }).click(); const sheet = page.getByRole("dialog", { name: "Mis videos" }); assert.ok(await sheet.getByRole("button", { name: "Elegir el video" }).isDisabled()); await shot(page, "390-mis-videos-vacio"); await sheet.getByLabel("¿De qué local es?").selectOption("Club Space Miami");
    const upload = async (file: string) => { const [chooser] = await Promise.all([page.waitForEvent("filechooser"), sheet.getByRole("button", { name: "Elegir el video" }).click()]); await chooser.setFiles(file); }; writeFileSync(path.join(temp, "no.mp4"), ""); await upload(path.join(temp, "no.mp4")); await sheet.getByRole("alert").getByText(/vacío/).waitFor();
    await upload(video); await sheet.getByText("Subido. Ahora míralo").waitFor(); const [clip] = await world.store.everyClip(); assert.equal(clip.state, "pending"); assert.equal((await world.store.clips()).length, 0); const good = sheet.getByRole("button", { name: "Se puede usar" }); assert.ok(await good.isDisabled()); await shot(page, "390-mis-videos");
    await sheet.locator("video").evaluate((node: HTMLVideoElement) => { node.muted = true; return node.play(); }); await page.waitForFunction(() => [...document.querySelectorAll("button")].some(node => node.textContent === "Se puede usar" && !node.disabled), null, { timeout: 30_000 }); await good.click(); await sheet.getByText(/^Listo\. Entra/).waitFor(); assert.equal((await world.store.clips()).length, 1); await shot(page, "390-mis-videos-listo");
    await sheet.getByRole("button", { name: /^Club Space Miami/ }).click(); await sheet.getByRole("button", { name: "No usar" }).click(); await sheet.getByText(/^No se usa\. Las piezas/).waitFor(); assert.equal((await world.store.clips()).length, 0); await page.keyboard.press("Escape"); await sheet.waitFor({ state: "detached" });
  });
  await t.test("the songs: a file for each DJ, from the moment that he says", async () => {
    await page.getByRole("button", { name: /^Canciones de los DJ/ }).click(); const sheet = page.getByRole("dialog", { name: "Canciones de los DJ" }), first = sheet.getByTestId("song-dj").first(); await first.getByRole("button").first().click(); await first.getByLabel("¿Desde qué minuto suena?").fill("abc"); assert.ok(await first.getByRole("button", { name: "Elegir la canción" }).isDisabled()); await first.getByLabel("¿Desde qué minuto suena?").fill("1:05"); await shot(page, "390-canciones");
    const upload = async (file: string) => { const [chooser] = await Promise.all([page.waitForEvent("filechooser"), first.getByRole("button", { name: "Elegir la canción" }).click()]); await chooser.setFiles(file); }; await upload(photo); await first.getByRole("alert").getByText(/no es una canción/).waitFor(); await upload(song); await first.getByText(/^Guardada la canción de/).waitFor(); await first.getByText("Con archivo").waitFor(); const [kept] = await world.store.songs(); assert.equal(kept.startSeconds, 65); await shot(page, "390-canciones-lista"); await page.keyboard.press("Escape");
  });
  await t.test("its hour comes, the fake networks get it once, and the report tells it", async () => {
    const next = (await Promise.all(week.map(row => one(row.id)))).filter(row => row.state === "queued" && !row.byHand).sort((a, b) => a.slotAt.localeCompare(b.slotAt))[0]; world.at(Date.parse(next.slotAt) + 60_000); await world.hub.runDue(); await world.hub.runDue(); await visit(); assert.equal((await one(next.id)).state, "published"); const lines = sent(); assert.ok(lines.length); assert.equal(new Set(lines).size, lines.length, "each one once"); assert.ok(!lines.some(line => line.startsWith("tiktok")));
    await again(page); await card(page, next.id).getByText("Publicada").waitFor(); const report = page.getByTestId("kong-social-report"); await report.getByText(/Personas a las que se escribió: no se pudo comprobar/).waitFor(); assert.match(await report.innerText(), /Publicado\s+\d/); await card(page, next.id).scrollIntoViewIfNeeded(); await shot(page, "390-publicada"); await report.scrollIntoViewIfNeeded(); await shot(page, "390-reporte");
    const wide = await open(1440, 900); await report.waitFor(); await shot(wide, "1440-despues", true); await wide.context().close();
  });
  await t.test("the session ends in the middle: nothing is done and he is told", async () => {
    await page.evaluate(() => window.scrollTo(0, 0)); const before = (await rows()).map(row => [row.id, row.state]), live = (await Promise.all(week.map(row => one(row.id)))).find(row => row.state === "queued" && !row.byHand)!; await card(page, live.id).getByRole("button", { name: /^Rechazar/ }).click(); user = null; await page.getByRole("button", { name: "Sí, rechazar" }).click(); await notice(page).getByText("Tu sesión terminó").waitFor(); assert.deepEqual((await rows()).map(row => [row.id, row.state]), before); await shot(page, "390-sesion"); user = "dueno";
  });
  assert.deepEqual(errors, []); assert.ok(kongRenderer === null || typeof kongRenderer === "function");
});
