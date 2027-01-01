import { execFile } from "node:child_process";
import { access, chmod, chown, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import pg from "pg";

const exec = promisify(execFile), BINS = [process.env.FACTORY_TEST_POSTGRES_BIN, "/opt/homebrew/opt/postgresql@16/bin", "/usr/lib/postgresql/16/bin"].filter((item): item is string => !!item);
/** A real PostgreSQL of its own, only on a local socket, deleted at the end. Null = its programs are not installed. */
export async function scoutsPostgres() {
  let bin: string | null = null; for (const item of BINS) if (!bin) try { await access(path.join(item, "initdb")); bin = item; } catch { /* next */ }
  if (!bin) return null;
  const root = await mkdtemp(path.join(os.tmpdir(), "scouts-pg-")), data = path.join(root, "data"), env = { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: "C", LC_ALL: "C" };
  // PostgreSQL refuses to run as root.
  const root0 = process.getuid?.() === 0, ids = root0 ? (await exec("id", ["-u", "postgres"])).stdout.trim() : "", run = (program: string, args: string[]) => root0 ? exec("runuser", ["-u", "postgres", "--", path.join(bin!, program), ...args], { env, timeout: 60_000 }) : exec(path.join(bin!, program), args, { env, timeout: 60_000 });
  if (root0) { await chmod(root, 0o755); await chown(root, Number(ids), -1); }
  await run("initdb", ["-D", data, "-U", "fixture", "--auth=trust", "--no-locale", "--encoding=UTF8"]);
  const port = 50_000 + Math.floor(Math.random() * 9000); await run("pg_ctl", ["-D", data, "-l", path.join(root, "log"), "-o", `-F -h '' -k '${root}' -p ${port} -c shared_buffers=32MB`, "-w", "start"]);
  const pools: pg.Pool[] = [], pool = (max = 6) => { const made = new pg.Pool({ host: root, port, user: "fixture", database: "postgres", max }); pools.push(made); return made; };
  return { host: root, port, pool, async close() { await Promise.all(pools.map(item => item.end().catch(() => undefined))); await run("pg_ctl", ["-D", data, "-m", "immediate", "stop"]).catch(() => undefined); await rm(root, { recursive: true, force: true }); } };
}
