// Durable storage for the Social Hub on Replit (its filesystem is wiped on every redeploy).
// Keeps an in-memory copy for sync reads and writes through to Postgres (table social_hub_kv).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";

type Backend = {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  /** Creates the key only if nobody did. Null: it is ours. Otherwise what the first one wrote. */
  claim(key: string, value: string): Promise<string | null>;
  /** Writes only if the row still holds `expected` (null: no row yet). False: another copy of the server changed it. */
  swap(key: string, expected: string | null, value: string): Promise<boolean>;
};
/** What the row held when we read it, what we want, and what another copy left there. */
type Merge = (base: string | null, ours: string, theirs: string) => string;

const memory = new Map<string, string | null>();
/** Keys that several copies of the server write: what the row held the last time we saw it, and how to join two changes. */
const base = new Map<string, string | null>();
const merges = new Map<string, Merge>();
/** How many times each key was set here, to know whether a reading is older than a change of ours. */
const changes = new Map<string, number>();
const SWAP_TRIES = 50;
let backend: Backend | null = null;
let chain: Promise<unknown> = Promise.resolve();
let backendKind: "postgres" | "file" | "custom" | "none" = "none";
let lastWriteError: { key: string; message: string; at: string } | null = null;
let lastWriteOkAt: string | null = null;

async function postgresBackend(): Promise<Backend> {
  const [{ db }, { sql }] = await Promise.all([import("../db"), import("drizzle-orm")]);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS social_hub_kv (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`);
  return {
    async read(key) {
      const r: any = await db.execute(sql`SELECT value FROM social_hub_kv WHERE key = ${key}`);
      return r.rows?.[0]?.value ?? null;
    },
    async write(key, value) {
      await db.execute(sql`INSERT INTO social_hub_kv (key, value, updated_at) VALUES (${key}, ${value}, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
    },
    // The row is its own version: no new column. Comparing its md5 avoids sending the old value back.
    async swap(key, expected, value) {
      const r: any = expected === null
        ? await db.execute(sql`INSERT INTO social_hub_kv (key, value, updated_at) VALUES (${key}, ${value}, now()) ON CONFLICT (key) DO NOTHING RETURNING key`)
        : await db.execute(sql`UPDATE social_hub_kv SET value = ${value}, updated_at = now() WHERE key = ${key} AND md5(value) = ${createHash("md5").update(expected).digest("hex")} RETURNING key`);
      return Boolean(r.rows?.length);
    },
    async claim(key, value) {
      const won: any = await db.execute(sql`INSERT INTO social_hub_kv (key, value, updated_at) VALUES (${key}, ${value}, now()) ON CONFLICT (key) DO NOTHING RETURNING key`);
      if (won.rows?.length) return null;
      const r: any = await db.execute(sql`SELECT value FROM social_hub_kv WHERE key = ${key}`);
      return r.rows?.[0]?.value ?? "";
    },
  };
}

/** Local/test fallback: one file per key under SOCIAL_HUB_DATA_DIR (default data/social-hub). */
function fileBackend(dir = process.env.SOCIAL_HUB_DATA_DIR ?? "data/social-hub"): Backend {
  const path = (k: string) => `${dir}/${k}`;
  return {
    async read(k) { return existsSync(path(k)) ? readFileSync(path(k), "utf8") : null; },
    async write(k, v) {
      mkdirSync(dirname(path(k)), { recursive: true });
      writeFileSync(`${path(k)}.tmp`, v, { mode: 0o600 });
      renameSync(`${path(k)}.tmp`, path(k));
    },
    // Good for one process (local use). Several copies need Postgres.
    async swap(k, expected, v) {
      if ((existsSync(path(k)) ? readFileSync(path(k), "utf8") : null) !== expected) return false;
      await this.write(k, v);
      return true;
    },
    async claim(k, v) {
      mkdirSync(dirname(path(k)), { recursive: true });
      try { writeFileSync(path(k), v, { mode: 0o600, flag: "wx" }); return null; }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; return readFileSync(path(k), "utf8"); }
    },
  };
}

/** Call once at startup, before routes serve or the scheduler runs. Uses Postgres when DATABASE_URL is set. */
export async function hydrateSocialHub(keys: string[] = ["state", "tokens"], useBackend?: Backend): Promise<void> {
  const usePg = !useBackend && Boolean(process.env.DATABASE_URL) && process.env.SOCIAL_HUB_STORAGE !== "file";
  backend = useBackend ?? (usePg ? await postgresBackend() : fileBackend());
  backendKind = useBackend ? "custom" : usePg ? "postgres" : "file";
  for (const k of keys) { const value = await backend.read(k); memory.set(k, value); base.set(k, value); }
}

export function kvGet(key: string): string | null {
  if (!memory.has(key)) throw new Error("Social Hub todavía no cargó su almacenamiento (hydrateSocialHub).");
  return memory.get(key) ?? null;
}

/** From now on this key is saved without losing what another copy of the server wrote. */
export function kvMergeWith(key: string, merge: Merge): void {
  merges.set(key, merge);
}

/** Saves what memory holds now. If another copy got there first, joins both changes and tries again. */
async function save(b: Backend, key: string, value: string): Promise<void> {
  const merge = merges.get(key);
  if (!merge) return b.write(key, value);
  for (let i = 0; i < SWAP_TRIES; i++) {
    const ours = memory.get(key), seen = base.get(key) ?? null;
    if (ours == null || ours === seen) return; // an earlier write already took it
    if (await b.swap(key, seen, ours)) { base.set(key, ours); return; }
    const theirs = await b.read(key);
    if (theirs === null) { base.set(key, null); continue; }
    const joined = merge(seen, ours, theirs), current = memory.get(key)!;
    base.set(key, theirs);
    // Something may have changed here while we were reading: that change goes on top.
    memory.set(key, current === ours ? joined : merge(ours, current, joined));
    if (i > 2) await new Promise((r) => setTimeout(r, Math.random() * 20 * Math.min(i, 10)));
  }
  throw new Error("otra copia del servidor no deja de cambiar la cola");
}

/** Updates memory now; persists in order. Await kvFlush() when the caller must be sure it is durable. */
export function kvSet(key: string, value: string): void {
  memory.set(key, value);
  changes.set(key, (changes.get(key) ?? 0) + 1);
  const b = backend;
  if (!b) throw new Error("Social Hub sin almacenamiento (hydrateSocialHub).");
  chain = chain
    .then(() => save(b, key, value))
    .then(() => { lastWriteOkAt = new Date().toISOString(); lastWriteError = null; })
    .catch((e) => {
      lastWriteError = { key, message: String(e?.message ?? e).slice(0, 300), at: new Date().toISOString() };
      console.error("[social-hub persist]", lastWriteError.message);
    });
}

export function kvFlush(): Promise<unknown> {
  return chain;
}

/** Waits for pending writes and throws if the last one failed, so callers never confirm an unsaved change. */
export async function kvFlushOrThrow(): Promise<void> {
  await chain;
  if (lastWriteError) throw new Error(`No se pudo guardar en la base de datos (${lastWriteError.key}): ${lastWriteError.message}`);
}

/** Everything of ours is saved. One failed write is tried again here, so that it cannot stop the queue for ever. */
async function saved(): Promise<void> {
  await chain;
  if (lastWriteError && memory.get(lastWriteError.key) != null) kvSet(lastWriteError.key, memory.get(lastWriteError.key)!);
  await kvFlushOrThrow();
}

/**
 * Reads a key again: another copy of the server may have changed it. Never over a change of ours that is not saved yet:
 * then it saves and reads once more. If it ends without an error, memory holds what was stored a moment ago.
 */
export async function kvRefresh(key: string): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const mine = changes.get(key);
    await saved();
    if (!backend) return;
    const value = await backend.read(key);
    if (changes.get(key) === mine) { memory.set(key, value); base.set(key, value); return; }
  }
  throw new Error("no se pudo volver a leer lo guardado: no deja de cambiar");
}

/** One winner among every copy of the server. What we had pending is saved first. */
export async function kvClaim(key: string, value: string): Promise<string | null> {
  await saved();
  if (!backend) throw new Error("Social Hub sin almacenamiento (hydrateSocialHub).");
  return backend.claim(key, value);
}

/** Reads a claim without taking it. */
export async function kvPeek(key: string): Promise<string | null> {
  return backend ? backend.read(key) : null;
}

/** Writes the outcome of a claim. It is not kept in memory. */
export async function kvSettle(key: string, value: string): Promise<void> {
  await backend?.write(key, value);
}

export function kvStatus() {
  return { backend: backendKind, keys: Array.from(memory.entries()).map(([k, v]) => ({ key: k, bytes: v ? v.length : 0 })), lastWriteOkAt, lastWriteError };
}

export function memoryBackend(seed: Record<string, string> = {}): Backend {
  const m = new Map(Object.entries(seed));
  return { async read(k) { return m.get(k) ?? null; }, async write(k, v) { m.set(k, v); }, async claim(k, v) { if (m.has(k)) return m.get(k)!; m.set(k, v); return null; },
    async swap(k, expected, v) { if ((m.get(k) ?? null) !== expected) return false; m.set(k, v); return true; } };
}
