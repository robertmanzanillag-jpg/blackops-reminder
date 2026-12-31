// The exact commit as one file. It is fetched here, so the sandbox gets KONG's code without any GitHub access.
import { execFile } from "node:child_process";
import { mkdtemp, openAsBlob } from "node:fs";
import { rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile), folder = promisify(mkdtemp);
/** Largest file the platform takes. */
export const KONG_SOURCE_MAX_BYTES = 500_000_000;
/** Gives `use` a tar with one commit and no address, name of a branch, history or credential. */
export async function withKongSource<T>(url: string, token: string | null, sha: string, use: (source: Blob) => Promise<T>): Promise<T> {
  const root = await folder(join(tmpdir(), "kong-source-")), repo = join(root, "git"), file = join(root, "source.tar");
  // The token travels in the environment of this one process: not in its arguments, not in a file.
  const env = { PATH: process.env.PATH, HOME: root, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", ...Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(?:https?_proxy|no_proxy|ssl_cert_file|git_ssl_cainfo)$/i.test(name))) };
  const secret = token ? { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` } : {};
  const git = async (args: string[], extra = {}) => { try { return (await run("git", args, { env: { ...env, ...extra } as NodeJS.ProcessEnv, timeout: 240_000, maxBuffer: 1 << 20 })).stdout.trim(); } catch { throw Error("KONG_CHECK_SOURCE_UNREADABLE"); } };
  try {
    await git(["init", "-q", "--bare", repo]); await git(["-C", repo, "fetch", "-q", "--depth", "1", "--no-tags", url, sha], secret); await git(["-C", repo, "update-ref", "--no-deref", "HEAD", sha]);
    if (await git(["-C", repo, "rev-parse", "HEAD"]) !== sha) throw Error("KONG_CHECK_SOURCE_UNREADABLE");
    await rm(join(repo, "FETCH_HEAD"), { force: true }); await rm(join(repo, "hooks"), { recursive: true, force: true });
    try { await run("tar", ["-cf", file, "-C", repo, "."], { timeout: 120_000 }); } catch { throw Error("KONG_CHECK_SOURCE_UNREADABLE"); }
    if ((await stat(file)).size > KONG_SOURCE_MAX_BYTES) throw Error("KONG_CHECK_SOURCE_TOO_LARGE");
    return await use(await openAsBlob(file));
  } finally { await rm(root, { recursive: true, force: true }); }
}
