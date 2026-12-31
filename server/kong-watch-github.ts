// GET-only reader of the private KONG repository for the second watch. Built only when KONG_TECH_WATCH_V2 is on.
import { isSecurityChange, isUndo, type KongChangeFiles, type KongPending, type KongPull } from "@shared/kong-watch-release";
import { KONG_API_CHECK_CONTEXT } from "@shared/kong-api-check";
import type { KongCheckRun } from "@shared/kong-publish-report";
import { KONG_REPAIR_REPOSITORY } from "./kong-repair-bridge";

export type KongMark = { context: string; state: string; creator: string | null; at: string };
export const readKongMarks = (rows: unknown): KongMark[] => { if (!Array.isArray(rows)) throw Error("GITHUB_READ_INVALID"); return rows.map(row => ({ context: String(row?.context), state: String(row?.state), creator: typeof row?.creator?.login === "string" ? row.creator.login : null, at: String(row?.created_at) })); };
export interface KongWatchGithub {
  /** What `to` (a branch or a commit) has after `running`. */
  pending(running: string, to: string): Promise<KongPending>;
  pull(number: number): Promise<KongPull>;
  /** Name and tests of a merged pull request, for the nightly report. */
  checks?(number: number): Promise<{ title: string; head: string; base: string; mergeSha: string | null; /** null = GitHub says this access has no permission to read them. */ runs: KongCheckRun[] | null; total: number; statuses: Array<{ state: string }> | null; statusTotal: number }>;
  /** Marks of a commit with who wrote them, newest first. */
  marks?(sha: string): Promise<KongMark[]>;
  /** The files that differ between `parent` and `merged`, with their content id in the four commits. */
  files(commits: { parent: string; merged: string; running: string; head: string }): Promise<KongChangeFiles>;
}
const SHA = /^[a-f0-9]{40}$/, PAGES = 5, MAX_FILES = 300, MAX_FOLDERS = 120;
type Folder = ReadonlyMap<string, { sha: string; folder: boolean }>;
type Commit = { sha: string; parents: Array<{ sha: string }>; commit: { message: string } };
const pullNumber = (message: string) => { const first = message.split("\n")[0].trim(), found = /^Merge pull request #(\d{1,9}) from /.exec(first)?.[1] ?? /\(#(\d{1,9})\)$/.exec(first)?.[1]; return found ? Number(found) : null; };
/** What the change is called, without its number. */
const titleOf = (message: string) => { const lines = message.split("\n").map(line => line.trim()).filter(Boolean); return ((/^Merge pull request #/.test(lines[0] || "") ? lines[1] : lines[0]) || "").replace(/\s*\(#\d{1,9}\)$/, ""); };
export function createKongWatchGithub(token: string, request: typeof fetch = fetch): KongWatchGithub {
  const get = async (path: string) => {
    const response = await request(`https://api.github.com/repos/${KONG_REPAIR_REPOSITORY}/${path}`, { method: "GET", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } });
    // 403 is also how GitHub answers "too many requests"; that one is an ordinary failed read.
    if (response.status === 403 && response.headers.get("x-ratelimit-remaining") !== "0" && !response.headers.has("retry-after") && /not accessible by/i.test(await response.text().catch(() => ""))) throw Error("GITHUB_PERMISSION_MISSING");
    if (!response.ok) throw Error("GITHUB_READ_FAILED");
    return response.json();
  };
  const allowed = (path: string) => get(path).catch(error => { if ((error as Error).message === "GITHUB_PERMISSION_MISSING") return null; throw error; });
  // KONG has too many files for one list. Folders are read one by one, only where something changed, and a folder that is
  // the same in two commits has the same id, so it is read once.
  const folders = new Map<string, Promise<Folder>>();
  const folder = (sha: string) => {
    let found = folders.get(sha);
    if (!found) folders.set(sha, found = get(`git/trees/${sha}`).then(tree => {
      if (tree?.truncated !== false || !Array.isArray(tree.tree)) throw Error("GITHUB_READ_INVALID");
      return new Map(tree.tree.map((row: { path: string; sha: string; type: string }) => [row.path, { sha: row.sha, folder: row.type === "tree" }]));
    }));
    return found;
  };
  return {
    async pending(running, to) {
      const headSha = SHA.test(to) ? to : (await get(`git/ref/heads/${to.split("/").map(encodeURIComponent).join("/")}`))?.object?.sha;
      if (typeof headSha !== "string" || !SHA.test(headSha)) throw Error("GITHUB_READ_INVALID");
      const commits = new Map<string, Commit>(); let status = "identical", ahead = 0;
      if (headSha !== running) for (let page = 1; page <= PAGES; page++) {
        const diff = await get(`compare/${running}...${headSha}?per_page=100&page=${page}`), rows: Commit[] = Array.isArray(diff?.commits) ? diff.commits : [];
        if (!["ahead", "behind", "identical", "diverged"].includes(diff?.status)) throw Error("GITHUB_READ_INVALID");
        status = diff.status; ahead = Number(diff.ahead_by) || 0; for (const row of rows) commits.set(row.sha, row);
        if (rows.length < 100 || commits.size >= ahead) break;
      }
      const total = commits.size, undone = new Set<string>();
      const titles = [...commits.values()].map(row => ({ sha: row.sha, title: titleOf(row.commit.message) })).filter(row => row.title.length >= 8 && !isUndo(row.title));
      for (const row of commits.values()) if (isUndo(row.commit.message)) {
        // Its own number is what it is called, not what it undoes.
        const own = String(pullNumber(row.commit.message));
        for (const other of titles) if (other.sha !== row.sha && row.commit.message.includes(other.title)) undone.add(other.sha);
        for (const match of row.commit.message.matchAll(/#(\d{1,9})|revert-(\d{1,9})-|\b([a-f0-9]{40})\b/gi)) { const id = match[1] || match[2] || match[3].toLowerCase(); if (id !== own && id !== row.sha) undone.add(id); }
      }
      // Only the steps of the branch itself: a pull request merged into another branch on the way is not one of them.
      const changes: KongPending["changes"] = []; let direct = 0;
      for (let row = commits.get(headSha); row; row = commits.get(row.parents[0]?.sha)) {
        const pr = pullNumber(row.commit.message), parent = row.parents[0]?.sha;
        if (pr && parent) changes.push({ pr, sha: row.sha, parent, reverted: undone.has(String(pr)) || undone.has(row.sha) }); else direct++;
        commits.delete(row.sha);
      }
      return { related: status !== "diverged", complete: total === ahead, headSha, changes, direct };
    },
    async pull(number) {
      const pull = await get(`pulls/${number}`), labels = Array.isArray(pull?.labels) ? pull.labels.map((label: { name?: unknown }) => String(label?.name ?? "")) : [];
      if (pull?.number !== number || typeof pull.title !== "string" || typeof pull.base?.ref !== "string") throw Error("GITHUB_READ_INVALID");
      // The title itself goes no further than this line.
      return { base: pull.base.ref, mergedAt: typeof pull.merged_at === "string" ? pull.merged_at : null, security: isSecurityChange(pull.title, labels) };
    },
    async checks(number) {
      const pull = await get(`pulls/${number}`), head = pull?.head?.sha;
      if (pull?.number !== number || typeof pull.title !== "string" || typeof pull.base?.ref !== "string" || !SHA.test(head)) throw Error("GITHUB_READ_INVALID");
      // The mark of our own cloud check is judged apart (shared/kong-api-check.ts).
      const cloud = (row: { context?: unknown }) => row.context === KONG_API_CHECK_CONTEXT;
      const found = await allowed(`commits/${head}/check-runs?filter=latest&per_page=100`);
      const status = await allowed(`commits/${head}/status?per_page=100`);
      if (status && (!Array.isArray(status.statuses) || !Number.isSafeInteger(status.total_count) || status.sha !== head)) throw Error("GITHUB_READ_INVALID");
      if (found && (!Array.isArray(found.check_runs) || !Number.isSafeInteger(found.total_count) || found.check_runs.some((run: { head_sha?: unknown }) => run.head_sha !== head))) throw Error("GITHUB_READ_INVALID");
      return { title: pull.title, head, base: pull.base.ref, mergeSha: pull.merged_at && SHA.test(pull.merge_commit_sha) ? pull.merge_commit_sha : null, statusTotal: (status?.total_count ?? 0) - (status?.statuses.filter(cloud).length ?? 0), statuses: !status ? null : status.statuses.filter((row: { context?: unknown }) => !cloud(row)).map((row: { state?: unknown }) => ({ state: String(row.state) })), total: found?.total_count ?? 0, runs: !found ? null : found.check_runs.map((run: KongCheckRun) => ({ name: String(run.name), status: String(run.status), conclusion: run.conclusion ?? null })) };
    },
    marks: async sha => readKongMarks(await get(`commits/${sha}/statuses?per_page=100`)),
    async files({ parent, merged, running, head }) {
      const out = { parent: new Map<string, string>(), merged: new Map<string, string>(), running: new Map<string, string>(), head: new Map<string, string>() }, empty: Folder = new Map(); let read = 0;
      const walk = async (prefix: string, ids: Array<string | null>) => {
        if (++read > MAX_FOLDERS) throw Error("GITHUB_CHANGE_TOO_LARGE");
        const levels = await Promise.all(ids.map(id => id ? folder(id) : empty)), [before, after] = levels;
        for (const name of new Set([...before.keys(), ...after.keys()])) {
          if (before.get(name)?.sha === after.get(name)?.sha) continue;
          const path = `${prefix}${name}`, rows = levels.map(level => level.get(name));
          if (rows.some(row => row?.folder)) await walk(`${path}/`, rows.map(row => row?.folder ? row.sha : null));
          [out.parent, out.merged, out.running, out.head].forEach((map, index) => { const row = rows[index]; if (row && !row.folder) map.set(path, row.sha); });
          if (new Set([...out.parent.keys(), ...out.merged.keys()]).size > MAX_FILES) throw Error("GITHUB_CHANGE_TOO_LARGE");
        }
      };
      await walk("", [parent, merged, running, head]);
      return out;
    },
  };
}
