import { execFile } from "node:child_process";
import { access, chmod, chown, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile), BINS = [process.env.FACTORY_TEST_POSTGRES_BIN, "/opt/homebrew/opt/postgresql@16/bin", "/usr/lib/postgresql/16/bin"].filter((item): item is string => !!item);
/** A real PostgreSQL of its own, only on this machine, deleted at the end. Null = its programs are not installed. */
export async function kongPostgres() {
  let bin: string | null = null; for (const item of BINS) if (!bin) try { await access(path.join(item, "initdb")); bin = item; } catch { /* next */ }
  if (!bin) return null; const root = await mkdtemp(path.join(os.tmpdir(), "kong-social-pg-")), data = path.join(root, "data"), env = { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: "C", LC_ALL: "C" };
  // PostgreSQL refuses to run as root.
  const asRoot = process.getuid?.() === 0, run = (program: string, args: string[]) => asRoot ? exec("runuser", ["-u", "postgres", "--", path.join(bin!, program), ...args], { env, timeout: 90_000 }) : exec(path.join(bin!, program), args, { env, timeout: 90_000 });
  if (asRoot) { await chmod(root, 0o755); await chown(root, Number((await exec("id", ["-u", "postgres"])).stdout.trim()), -1); }
  await run("initdb", ["-D", data, "-U", "fixture", "--auth=trust", "--no-locale", "--encoding=UTF8"]); const port = 50_000 + Math.floor(Math.random() * 9000);
  await run("pg_ctl", ["-D", data, "-l", path.join(root, "log"), "-o", `-F -h 127.0.0.1 -k '${root}' -p ${port} -c shared_buffers=32MB`, "-w", "start"]);
  return { url: `postgres://fixture@127.0.0.1:${port}/postgres`, async close() { await run("pg_ctl", ["-D", data, "-m", "immediate", "stop"]).catch(() => undefined); await rm(root, { recursive: true, force: true }); } };
}
