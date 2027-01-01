import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Pool } from "pg";

const exec = promisify(execFile), bin = process.env.FACTORY_TEST_POSTGRES_BIN || "/opt/homebrew/opt/postgresql@16/bin", PORT = 55449, COPIES = 4, EACH = 10;
// A throwaway database; the copies get its address and nothing else from this environment.
test("four copies of the server queue, publish and save at once: no post or account is lost and none goes out twice", { timeout: 180_000 }, async (t) => {
  try { await access(path.join(bin, "initdb")); } catch (error) { if (process.env.FACTORY_TEST_POSTGRES_BIN) throw error; t.skip("PostgreSQL tools not installed (set FACTORY_TEST_POSTGRES_BIN)."); return; }
  if (process.getuid?.() === 0) { assert.ok(!process.env.FACTORY_TEST_POSTGRES_BIN, "PostgreSQL CI must run as a non-root user"); t.skip("initdb refuses to run as root."); return; }
  const root = await mkdtemp(path.join(os.tmpdir(), "shpg-")), data = path.join(root, "data"), log = path.join(root, "sent"), env = { PATH: `${bin}:/usr/bin:/bin`, LANG: "C", LC_ALL: "C" };
  let started = false, pool: Pool | undefined;
  try {
    await exec(path.join(bin, "initdb"), ["-D", data, "-U", "fixture", "--auth=trust", "--no-locale", "--encoding=UTF8"], { env, timeout: 30_000 });
    await exec(path.join(bin, "pg_ctl"), ["-D", data, "-l", path.join(root, "pg.log"), "-o", `-F -h 127.0.0.1 -k '${root}' -p ${PORT}`, "-w", "start"], { env, timeout: 30_000 }); started = true;
    const url = `postgres://fixture@127.0.0.1:${PORT}/postgres`; pool = new Pool({ connectionString: url, max: 2 });
    // The table exists before they start, as in production.
    await pool.query("CREATE TABLE social_hub_kv (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())");
    const copy = path.join(import.meta.dirname, "helpers/social-hub-copy.ts"), childEnv = { ...env, DATABASE_URL: url, HOME: root, TMPDIR: root, SOCIAL_HUB_TOKEN_KEY: "k".repeat(32) };
    const run = (...args: string[]) => exec(process.execPath, ["--import", "tsx", copy, ...args], { env: childEnv, cwd: path.join(import.meta.dirname, ".."), timeout: 120_000 });
    await run("seed"); const at = String(Date.now() + 8_000);
    await Promise.all(Array.from({ length: COPIES }, (_, i) => run(String(i), at, String(EACH), log)));
    assert.deepEqual(JSON.parse((await run("list")).stdout), ["kept", ...Array.from({ length: COPIES * EACH }, (_, i) => `${Math.floor(i / EACH)}-${i % EACH}`)].sort(), "every connected account is there, and only the ones removed are gone");
    const { posts } = JSON.parse((await pool.query("SELECT value FROM social_hub_kv WHERE key = 'state'")).rows[0].value) as { posts: any[] };
    const sent = (await readFile(log, "utf8")).trim().split("\n"), due = posts.filter((p) => p.caption.startsWith("due"));
    assert.equal(new Set(posts.map((p) => p.caption)).size, COPIES * EACH * 2, "every queued post is there"); assert.equal(posts.length, COPIES * EACH * 2);
    assert.equal(sent.length, COPIES * EACH); assert.equal(new Set(sent).size, sent.length, "each one went out once");
    assert.ok(posts.filter((p) => p.caption.startsWith("later")).every((p) => p.status === "scheduled"));
    const unsure = due.filter((p) => p.results[0].unconfirmed); assert.ok(unsure.length > 0 && unsure.every((p) => p.status === "failed" && p.results[0].attempts === 1));
    assert.equal(due.filter((p) => p.status === "published").length + unsure.length, due.length, JSON.stringify(due.map((p) => p.status)));
  } finally {
    await pool?.end().catch(() => undefined);
    if (started) await exec(path.join(bin, "pg_ctl"), ["-D", data, "-m", "immediate", "-w", "stop"], { env }).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
