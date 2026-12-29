import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { registerSoftwareFactoryAgentsRoutes } from "../server/software-factory-agents-routes";
import { createSignedLocalAuthCookieValue } from "../server/user-context";

test("owner agents board exposes only the safe operator preflight status", async t => {
  const saved = { ...process.env };
  Object.assign(process.env, { NODE_ENV: "test", DEFAULT_USER_ID: "factory-owner", SESSION_SECRET: "fixture-session-secret", ALLOW_DEV_USER_FALLBACK: "true" });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  const app = express();
  registerSoftwareFactoryAgentsRoutes(app, {
    store: {
      status: async () => ({ configured: true, paused: false, month: "2026-12", limitCents: 1000, fixedCents: 0, spentCents: 0, reservedCents: 0 }),
      list: async () => [],
      projects: async () => [],
    } as any,
    readCouncil: async () => ({ company: { orders: [] } }),
    readConfig: async () => undefined,
    readCooldownRaw: async () => null,
    now: () => new Date("2026-12-14T00:00:00.000Z"),
    readOperatorStatus: () => ({ state: "blocked", code: "ISOLATED_IMAGE_UNAVAILABLE", checkedAt: "2026-12-14T00:00:00.000Z" }),
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  process.env.PUBLIC_APP_URL = base;
  const read = (owner: string) => fetch(`${base}/api/software-factory/agents`, {
    headers: { cookie: `blackops.uid=${createSignedLocalAuthCookieValue(owner)}` },
  });
  assert.equal((await read("other")).status, 403);
  const response = await read("factory-owner");
  assert.equal(response.status, 200);
  const view = await response.json() as any;
  assert.deepEqual(view.operator, { state: "blocked", code: "ISOLATED_IMAGE_UNAVAILABLE", checkedAt: "2026-12-14T00:00:00.000Z" });
  assert.doesNotMatch(JSON.stringify(view.operator), /factory-owner|credential|token/i);
});
