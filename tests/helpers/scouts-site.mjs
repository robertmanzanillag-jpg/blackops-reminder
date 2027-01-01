import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { build } from "esbuild";
import express from "express";
import { chromium } from "playwright";
import { fakeScouts } from "../fixtures/scouts-kong-server.mjs";

/** The real app and its real styles, with a server that follows the agreement. */
export async function site(t) {
  const out = await mkdtemp(path.join(os.tmpdir(), "scouts-kong-")); t.after(() => rm(out, { recursive: true, force: true }));
  const root = process.cwd(), css = await compile(await readFile("client/src/index.css", "utf8"), { base: path.resolve("client/src"), onDependency() {} });
  await writeFile(path.join(out, "site.css"), css.build(new Scanner({ sources: [{ base: path.resolve("client/src"), pattern: "**/*.{ts,tsx}", negated: false }] }).scan()));
  await build({ stdin: { contents: "import { createRoot } from 'react-dom/client'; import App from './client/src/App'; createRoot(document.getElementById('root')).render(<App />);", resolveDir: root, loader: "tsx" }, alias: { "@assets": path.join(root, "attached_assets") },
    bundle: true, splitting: true, format: "esm", platform: "browser", outdir: out, entryNames: "page", jsx: "automatic", logLevel: "error", loader: { ".png": "dataurl", ".jpg": "dataurl", ".svg": "dataurl", ".webp": "dataurl", ".mp3": "dataurl" }, define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false", "import.meta.env.PROD": "true" } });
  const app = express(), holder = { fake: fakeScouts() };
  app.get("/api/auth/me", (_req, res) => res.json({ authenticated: true, sessionBacked: true, user: { id: "u", username: "dueño" } })); app.get("/api/workspace/me", (_req, res) => res.json({ role: "owner", canManagePartners: true, blackRoomScope: null }));
  app.use((req, res, next) => { if (!req.path.startsWith("/api/scouts")) return next(); const own = express(); holder.fake.register(own, express); own(req, res, next); });
  app.use("/api", (_req, res) => res.status(503).json({ message: "no" })); app.use(express.static(out));
  app.use((_req, res) => res.type("html").send('<!doctype html><html lang="es" class="dark"><meta name="viewport" content="width=device-width,initial-scale=1"><title>x</title><link rel="stylesheet" href="/site.css"><body><div id="root"></div><script type="module" src="/page.js"></script></body></html>'));
  const server = app.listen(0, "127.0.0.1"); await new Promise(done => server.once("listening", done)); t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] }); t.after(() => browser.close());
  const url = `http://127.0.0.1:${server.address().port}/agents-office/scouts`;
  const open = async (width, { query = "", ...options } = {}) => {
    const context = await browser.newContext({ viewport: { width, height: 844 }, reducedMotion: "reduce", ...options }); await context.route(/foro\.example/, route => route.fulfill({ contentType: "text/html", body: "conversación" }));
    const page = await context.newPage(), errors = []; page.on("pageerror", error => errors.push(error.message)); await page.goto(url + query); await page.getByRole("heading", { level: 1, name: "Scouts KONG" }).waitFor(); return { page, context, errors };
  };
  return { holder, open, url };
}
export const toast = page => page.getByTestId("scouts-toasts").getByRole("listitem"), back = page => page.getByTestId("scouts-attention"), SEND = { name: "Enviar", exact: true }, QUEUE = { name: "Enviar (sale en la próxima tanda)", exact: true };
export const mailed = fake => { for (const own of fake.leads) own.send = { ...own.send, mode: "correo", label: "Enviar", footer: "Calle Inventada 1. Responde BAJA y no te escribo más." }; };
/** The card leaves before the server answers: what the server holds is waited for, not read at once. */
export const becomes = async (read, wanted, why) => { for (let n = 0; n < 200 && read() !== wanted; n++) await new Promise(done => setTimeout(done, 50)); assert.equal(read(), wanted, why); };
export const lead = page => page.getByTestId("scout-lead"), rest = page => page.waitForTimeout(550), sent = (fake, end, method = "POST") => fake.log.filter(row => row.method === method && row.path.endsWith(end));
