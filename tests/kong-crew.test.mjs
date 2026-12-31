import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { chromium } from "playwright";
import { buildKongCrew, kongCrewExtras, readKongReportTests } from "../shared/kong-crew.ts";
import { kongPublishLines } from "../shared/kong-publish-report.ts";
import { kongTechView } from "../shared/kong-tech-team.ts";
import { kongWatchView } from "../shared/kong-watch-view.ts";
import { registerKongTechTeamRoutes } from "../server/kong-tech-team-routes.ts";
import { kongCrewFixture } from "./fixtures/kong-crew.ts";

const NOW = Date.parse("2026-12-31T04:00:00Z"), HOUR = 3_600_000;
const input = (kind, now = NOW, made = NOW) => { const { state, watch, signals } = kongCrewFixture(kind, made); return { view: kongTechView(state, now), watch: kongWatchView(watch, now), signals }; };
const states = crew => Object.fromEntries(crew.posts.map(post => [post.id, post.state]));

test("a post works only with a recent real result; nobody measured = sin datos", () => {
  const good = buildKongCrew(input("good"), NOW);
  assert.equal(good.kong.state, "up"); assert.deepEqual(good.failing, []); assert.equal(good.ready.tests, "ok"); assert.equal(good.report.today, true);
  assert.deepEqual(states(good), { vigilante: "trabajando", pantallas: "trabajando", ciudades: "trabajando", dinero: "trabajando", probador: "sin datos", reparador: "trabajando", pruebas: "trabajando", revisor: "trabajando", mensajero: "trabajando" });
  // Four days later nothing is recent: nobody works and KONG is not said to be up.
  const old = buildKongCrew(input("good", NOW + 96 * HOUR), NOW + 96 * HOUR);
  assert.equal(old.kong.state, "unknown"); assert.ok(old.posts.every(post => post.state === "parado" || post.state === "sin datos"), JSON.stringify(states(old))); assert.equal(old.report.today, false); assert.equal(old.ready.tests, null);
  // The answer was kept on the phone while the time passed.
  assert.equal(buildKongCrew(input("good"), NOW + 3 * HOUR).kong.state, "unknown"); assert.equal(buildKongCrew(input("good"), NOW + 96 * HOUR).posts.filter(post => post.state === "trabajando").length, 0);
});

test("a serious failure paints red who looks after it and never says that KONG is down for a list", () => {
  const crew = buildKongCrew(input("bad"), NOW);
  assert.equal(crew.kong.state, "up"); assert.equal(states(crew).ciudades, "problema"); assert.equal(states(crew).vigilante, "trabajando"); assert.equal(states(crew).reparador, "parado"); assert.equal(states(crew).dinero, "sin datos");
  assert.match(crew.posts.find(post => post.id === "reparador").next, /en pausa/); assert.equal(crew.ready.tests, "waiting"); assert.equal(crew.failing[0].post, "ciudades");
  const own = input("good"), alert = (id, severity) => ({ id, severity, text: "Algo.", since: new Date(NOW).toISOString(), seenAt: new Date(NOW).toISOString(), confirmed: true, note: null });
  own.watch.alerts = [alert("interno:errores", "media"), alert("senal:pago-doble", "alta"), alert("desconocida:x", "critica")];
  const mixed = buildKongCrew(own, NOW); assert.deepEqual(mixed.failing.map(row => [row.severity, row.post]), [["critica", "vigilante"], ["alta", "dinero"], ["media", "vigilante"]]);
  assert.equal(states(mixed).dinero, "problema"); own.watch.alerts = [alert("interno:errores", "media")]; assert.equal(states(buildKongCrew(own, NOW)).vigilante, "trabajando", "a minor one is listed, not red");
});

test("KONG is down, in doubt or unknown exactly as the last round saw it", () => {
  const seen = change => { const own = input("good"); change(own.view); return buildKongCrew(own, NOW).kong.state; };
  const row = (cause, confirmed = true) => ({ cause, severity: "critica", priority: 1, text: "x", since: "", seen: "", confirmed, repair: "x", prNumber: null });
  assert.equal(seen(view => { view.open = [row("site:caido")]; }), "down"); assert.equal(seen(view => { view.open = [row("home:contenido")]; }), "down");
  assert.equal(seen(view => { view.targets[1].ok = false; }), "doubt"); assert.equal(seen(view => { view.targets[0].ok = null; }), "unknown");
  assert.equal(seen(view => { view.notMeasured.push(`${view.targets[0].label} (no se pudo comprobar en la última revisión)`); }), "unknown", "an old answer does not count for this round");
});

test("missing or strange blocks are tolerated", () => {
  for (const [watch, signals] of [[null, undefined], ["unreadable", "unreadable"], [undefined, { rows: "x" }], [null, { checkedAt: "never", rows: [null, { id: 1 }] }], [null, { checkedAt: new Date(NOW).toISOString(), rows: [{ id: "money", label: "Dinero", text: "no medido" }] }]]) {
    const { view } = input("good"); delete view.crew; const crew = buildKongCrew({ view: { ...view, org: undefined, ready: null, flow: null, report: null }, watch, signals }, NOW);
    for (const id of ["pantallas", "dinero", "probador", "pruebas", "mensajero", "reparador"]) assert.equal(states(crew)[id], "sin datos", id);
    assert.equal(crew.ready, null); assert.equal(crew.report, null);
  }
});

test("the tests are read from the report as it is really written", () => {
  const at = new Date(NOW).toISOString(), release = { checkedAt: at, sha: "a".repeat(40), publishedAt: at, measured: true, reason: null, missing: [{ pr: 7, mergedAt: at, security: false, before: false, proof: "falta" }], inside: [], more: 0, direct: 0 };
  const lines = (result, together = "success") => kongPublishLines({ release, failed: false, now: NOW, checks: result && new Map([[7, { title: "Algo", result }]]), approvals: [], together }).join("\n");
  assert.equal(readKongReportTests(lines("ok")), "ok"); assert.equal(readKongReportTests(lines("failed")), "failed"); assert.equal(readKongReportTests(lines("ok", "failure")), "failed"); assert.equal(readKongReportTests(lines("pending")), "waiting");
  assert.equal(readKongReportTests(lines(null)), null, "by day nobody looked at the tests"); assert.equal(readKongReportTests("KONG · Informe del 3"), null);
  const message = (state, minute) => ({ key: "k", group: "g", kind: "diario", state, claim: "c", at: new Date(NOW + minute * 60_000).toISOString() });
  assert.equal(kongCrewExtras({ reports: [], messages: [message("sent", 1), message("sending", 2)] }).message.state, "sent"); assert.equal(kongCrewExtras({ reports: [], messages: [message("sent", 1), message("unknown", 2)] }).message.state, "failed");
});

test("on a phone: stage, cards, list without 3D, pause and detail; it only reads", { timeout: 240_000 }, async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "kong-crew-")); t.after(() => rm(temp, { recursive: true, force: true }));
  await build({ stdin: { contents: `
      import { createRoot } from 'react-dom/client';
      import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
      import Page from './client/src/pages/kong-crew';
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><Page /></QueryClientProvider>);`, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, splitting: true, format: "esm", platform: "browser", outdir: temp, entryNames: "page", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
  let kind = "bad", broken = false; const methods = [], now = Date.now(), made = () => kongCrewFixture(kind, now), app = express();
  app.use((req, _res, next) => { methods.push(req.method); next(); });
  app.get("/", (_req, res) => res.type("html").send('<html lang="es"><style>.relative{position:relative;height:480px}.absolute{position:absolute}</style><body><div id="root"></div><script type="module" src="/page.js"></script></body></html>'));
  registerKongTechTeamRoutes(app, { read: async () => { if (broken) throw Error("database"); return JSON.stringify(made().state); }, watch: async () => JSON.stringify(made().watch), owner: () => true, enabled: () => true, watchEnabled: () => true });
  app.use(express.static(temp));
  const server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve)); t.after(() => server.close()); const url = `http://127.0.0.1:${server.address().port}/`;
  const open = async (args, options = {}) => { const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined, args }); t.after(() => browser.close()); const page = await browser.newPage({ viewport: { width: 390, height: 844 }, ...options }), errors = []; page.on("pageerror", error => errors.push(error.message)); await page.goto(url); return { browser, page, errors }; };

  // Without WebGL the same nine posts are a list, and the keyboard is enough.
  const flat = await open(["--disable-gpu", "--disable-3d-apis"]); await flat.page.getByTestId("kong-crew-list").waitFor();
  assert.equal(await flat.page.getByTestId("kong-crew-list").getByRole("button").count(), 9); assert.equal(await flat.page.getByTestId("kong-now").getAttribute("data-state"), "up");
  await flat.page.getByRole("button", { name: /^Ciudades/ }).focus(); await flat.page.keyboard.press("Enter"); const card = flat.page.getByRole("dialog", { name: "Ciudades" }); await card.waitFor();
  assert.match(await card.innerText(), /Con problema[\s\S]*Qué hace[\s\S]*Último resultado, hace 1\d min[\s\S]*error 500[\s\S]*Próximo paso/);
  await flat.page.keyboard.press("Escape"); await card.waitFor({ state: "detached" }); assert.match(await flat.page.evaluate(() => document.activeElement?.textContent ?? ""), /Ciudades/, "the focus goes back");
  assert.equal(await flat.page.getByTestId("kong-tech-team").count(), 0); await flat.page.getByText("Ver detalle").click(); await flat.page.getByTestId("kong-tech-team").waitFor();
  broken = true; await flat.page.reload(); await flat.page.getByRole("alert").waitFor(); assert.match(await flat.page.getByRole("alert").innerText(), /No sé cómo está KONG/); assert.equal(await flat.page.getByTestId("kong-now").count(), 0); broken = false;
  assert.deepEqual(flat.errors, []); await flat.browser.close();

  // With 3D and reduced motion: drawn once, still, with the same nine buttons.
  const deep = await open(["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"], { reducedMotion: "reduce" }); const robot = deep.page.getByTestId("kong-robot-ciudades"); await robot.waitFor({ timeout: 60_000 });
  assert.equal(await deep.page.getByTestId("kong-crew-stage").getByRole("button").count(), 9); assert.equal(await robot.getAttribute("data-state"), "problema"); assert.equal(await deep.page.getByText("Pausar movimiento").count(), 0);
  const place = () => robot.evaluate(node => node.style.transform), before = await place(); assert.match(before, /px/); await deep.page.waitForTimeout(700); assert.equal(await place(), before, "reduced motion = still");
  await robot.focus(); await deep.page.keyboard.press("Enter"); await deep.page.getByRole("dialog", { name: "Ciudades" }).waitFor(); await deep.page.keyboard.press("Escape");
  await deep.page.emulateMedia({ reducedMotion: "no-preference" }); await deep.page.waitForFunction(old => document.querySelector('[data-testid="kong-robot-ciudades"]').style.transform !== old, before, { timeout: 30_000 });
  await deep.page.getByText("Pausar movimiento").click(); await deep.page.waitForTimeout(300); const held = await place(); await deep.page.waitForTimeout(700); assert.equal(await place(), held, "paused = still");
  await deep.page.getByText("Ver como lista").click(); await deep.page.getByTestId("kong-crew-list").waitFor(); assert.equal(await deep.page.locator("canvas").count(), 0);
  assert.deepEqual(deep.errors, []); assert.ok(methods.every(method => method === "GET"));
});
