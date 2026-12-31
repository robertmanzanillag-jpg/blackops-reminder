import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { chromium } from "playwright";
import { applyKongTechPass, emptyKongTechState, KONG_TECH_TARGETS } from "../shared/kong-tech-team.ts";
import { applyKongWatchSignals, emptyKongWatchState } from "../shared/kong-watch-alerts.ts";
import { nextKongSignals } from "../shared/kong-watch-signals.ts";
import { registerKongTechTeamRoutes } from "../server/kong-tech-team-routes.ts";

test("the factory shows the KONG team from the real route, hides it before the first round and never acts", async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "kong-tech-panel-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  await build({
    stdin: { contents: `
      import { createRoot } from 'react-dom/client';
      import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
      import { KongTechTeamSection } from './client/src/components/kong-tech-team-section';
      createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient()}><KongTechTeamSection /></QueryClientProvider>);
    `, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, platform: "browser", outfile: path.join(temp, "panel.js"), jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
  });
  const now = Date.now(), pass = (at, venues) => ({ at, sha: "a".repeat(40), skipped: [], checks: KONG_TECH_TARGETS.map(target => ({ target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null, ...(target.id === "venues" ? venues : {}) })) });
  let state = applyKongTechPass(emptyKongTechState(), pass(now - 31 * 60_000, { ok: false, code: "HTTP_500" }));
  state = applyKongTechPass(state, pass(now - 60_000, { ok: false, code: "HTTP_500" }));
  let raw = null, isOwner = true, enabled = false, broken = false, reads = 0, watching = false, second = null, telling = false, signals = null; const methods = [], app = express();
  app.use((req, _res, next) => { methods.push(req.method); next(); });
  app.get("/", (_req, res) => res.type("html").send('<html lang="es"><body><div id="root"></div><script src="/panel.js"></script></body></html>'));
  app.get("/panel.js", async (_req, res) => res.type("js").send(await readFile(path.join(temp, "panel.js"))));
  registerKongTechTeamRoutes(app, { read: async () => { reads++; if (broken) throw Error("database"); return raw; }, owner: () => isOwner, enabled: () => enabled, watch: async () => second, watchEnabled: () => watching, signals: async () => { if (signals === "broken") throw Error("database"); return signals; }, signalsEnabled: () => telling });
  const server = app.listen(0, "127.0.0.1"); await new Promise(resolve => server.once("listening", resolve)); t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/`;
  isOwner = false; assert.equal((await fetch(`${url}api/kong-tech-team`)).status, 403); isOwner = true;

  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } }), errors = []; page.on("pageerror", error => errors.push(error.message));
  // Off: a broken database is not even read, nothing is shown and nobody polls.
  broken = true; const off = await browser.newPage(); await off.clock.install(); await off.goto(url); await off.waitForTimeout(500);
  const idle = methods.length; await off.clock.runFor(200_000); await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(methods.length, idle); assert.equal(reads, 0); assert.equal(await off.getByRole("alert").count(), 0); await off.close();
  enabled = true; await page.goto(url, { waitUntil: "networkidle" }); assert.equal(await page.getByRole("alert").count(), 1, "on and unreadable is said");
  broken = false; await page.reload({ waitUntil: "networkidle" });
  assert.equal(await page.getByTestId("kong-tech-team").count(), 0, "never ran = nothing on screen");

  raw = JSON.stringify(state); await page.reload({ waitUntil: "networkidle" });
  const section = page.getByTestId("kong-tech-team"); await section.waitFor();
  assert.equal(await page.locator('[data-testid^="kong-team-"]').count(), 8);
  assert.equal(await page.getByTestId("kong-team-vigilancia").getAttribute("data-state"), "trabajando");
  assert.equal(await page.getByTestId("kong-team-confianza").getAttribute("data-state"), "no medido");
  const text = await section.innerText();
  assert.match(text, /Lista de locales: respondió con error 500/); assert.match(text, /sin enviar a reparación/); assert.match(text, /No medido/);
  assert.doesNotMatch(text, /cumple/i);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "fits a phone");
  if (process.env.KONG_TECH_SCREENSHOT) await page.screenshot({ path: process.env.KONG_TECH_SCREENSHOT, fullPage: true });
  assert.equal(await page.getByTestId("kong-watch-v2").count(), 0, "second watch off");
  watching = true; second = "{}"; await page.reload({ waitUntil: "networkidle" }); assert.match(await section.innerText(), /No se pudo leer la segunda vigilancia/);
  const watchState = emptyKongWatchState(), at = new Date(now).toISOString(); Object.assign(watchState, { at, alerts: applyKongWatchSignals([], [{ id: "seguridad:ab12cd", verdict: "bad", confirm: 1, severity: "critica", text: "Seguridad: cosas uno se abre sin iniciar sesión." }], now),
    security: { day: "2026-12-30", privateList: false, results: [["env", "archivo de claves"], ["ab12cd", "cosas uno"]].map(([id, label]) => ({ id, label, verdict: id === "ab12cd" ? "abierta" : "cerrada", status: 200, at })) }, release: { checkedAt: at, sha: "a".repeat(40), publishedAt: at, measured: true, reason: null, missing: [{ pr: 11, mergedAt: at, security: true, before: true, proof: "falta" }], inside: [], more: 0, direct: 2 }, screens: { at, rows: [{ screen: "home", device: "iphone", state: "failed", codes: ["BLANK"] }, { screen: "map", device: "android", state: "ok", codes: [] }] } });
  second = JSON.stringify(watchState); await page.reload({ waitUntil: "networkidle" }); const inner = await page.getByTestId("kong-watch-v2").innerText();
  assert.match(inner, /cosas uno se abre sin iniciar sesión/); assert.match(inner, /1 de 2 puertas cerradas/); assert.match(inner, /Direcciones privadas: no medido/); assert.match(inner, /#11: seguridad, ya estaba fusionado y no se publicó/); assert.match(inner, /No medido: KONG no está enviando/); assert.match(inner, /falla · portada · iPhone: sale en blanco/); assert.match(inner, /2 sin número de cambio/);
  assert.equal(await page.getByTestId("kong-signals").count(), 0, "signals off"); telling = true; signals = "broken"; await page.reload({ waitUntil: "networkidle" }); assert.match(await section.innerText(), /No se pudieron leer las señales de KONG/);
  signals = null; await page.reload({ waitUntil: "networkidle" }); assert.match(await page.getByTestId("kong-signals").innerText(), /KONG todavía no envía estos datos/);
  signals = JSON.stringify(nextKongSignals(null, { version: 1, generatedAt: at, money: { windowHours: 24, paidWithoutTicket: 2 } }, now)); await page.reload({ waitUntil: "networkidle" }); assert.match(await page.getByTestId("kong-signals").innerText(), /cobrados sin entrada 2; compras iguales seguidas no medido[\s\S]*Lector de WhatsApp: no medido/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "still fits a phone");
  assert.equal(await section.getByRole("button").count(), 0); assert.ok(methods.every(method => method === "GET")); assert.deepEqual(errors, []);
});
