// Watcher of KONG's public site: one light GET per fixed address, with pauses. No AI, no login, no
// personal data, no load testing. It only reports codes, times and sizes; bodies are never kept.
import { KONG_TECH_TARGETS, type KongTechCheck, type KongTechPass } from "@shared/kong-tech-team";

export const KONG_TECH_ORIGIN = "https://kongnightlife.com";
const TIMEOUT_MS = 15_000, PAUSE_MS = 1_500, PASS_MS = 150_000, MAX_BYTES = 5 * 1024 * 1024, SILENT_LIMIT = 4;
const APP_JS = /<script\b[^>]*\bsrc="(\/_expo\/static\/js\/web\/[A-Za-z0-9_.-]+\.js(?:\?v=[A-Za-z0-9]{1,64})?)"/g;
const MAX_PIECES = 12, MAIN_PIECE_MIN_BYTES = 100_000;
/** The app comes in one or more pieces; every one is needed or the screen stays blank. Null without a main one. */
export function kongAppScripts(html: string): string[] | null {
  const found = [...new Set([...html.matchAll(APP_JS)].map(match => match[1]))];
  return found.length <= MAX_PIECES && found.some(isMainPiece) ? found : null;
}
const isMainPiece = (path: string) => /\/(?:index|entry)-[^/]*$/.test(path);
export class CheckError extends Error { constructor(readonly code: string) { super(code); } }
const bad = (code: string): never => { throw new CheckError(code); };

export async function readBody(response: Response): Promise<{ text: string; bytes: number }> {
  const reader = response.body?.getReader(); if (!reader) return bad("EMPTY");
  const decoder = new TextDecoder(); let text = "", bytes = 0;
  while (true) {
    const part = await reader.read(); if (part.done) break;
    bytes += part.value.length; if (bytes > MAX_BYTES) { await reader.cancel().catch(() => undefined); return bad("TOO_LARGE"); }
    text += decoder.decode(part.value, { stream: true });
  }
  return { text: text + decoder.decode(), bytes };
}
const json = (text: string): unknown => { try { return JSON.parse(text); } catch { return bad("NOT_JSON"); } };
/** 200 is not enough: a broken server can answer 200 with the empty page shell. */
export function checkKongData(id: string, text: string, now = Date.now()): { sha: string | null; bootAt: string | null } | null {
  const data = json(text);
  if (id === "ready") {
    if (!data || typeof data !== "object" || Array.isArray(data)) return bad("BAD_SHAPE");
    const { status, sourceSha, uptimeSeconds } = data as { status?: unknown; sourceSha?: unknown; uptimeSeconds?: unknown };
    if (status !== "ready") return bad("NOT_READY");
    return { sha: typeof sourceSha === "string" && /^[a-f0-9]{40}$/.test(sourceSha) ? sourceSha : null,
      bootAt: typeof uptimeSeconds === "number" && uptimeSeconds >= 0 && uptimeSeconds < 1e9 ? new Date(now - uptimeSeconds * 1000).toISOString() : null };
  }
  if (!Array.isArray(data)) return bad("BAD_SHAPE");
  if (!data.length) return bad("EMPTY");
  if (!data.every(row => row && typeof row === "object" && ["string", "number"].includes(typeof (row as { id?: unknown }).id))) return bad("BAD_SHAPE");
  if (["venues", "restaurants"].includes(id) && !data.every(row => typeof (row as { name?: unknown }).name === "string")) return bad("BAD_SHAPE");
  return null;
}

/** One light question between rounds: is KONG ready, and which version and start is it? */
export async function readKongReady(options: { fetch?: typeof fetch; now?: () => number } = {}): Promise<{ ready: boolean; answered: boolean; sha: string | null; bootAt: string | null }> {
  let answered = false;
  try {
    const response = await (options.fetch ?? fetch)(`${KONG_TECH_ORIGIN}/api/ready`, { method: "GET", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: "application/json" } });
    answered = true; const { text } = await readBody(response); if (response.status !== 200) return { ready: false, answered, sha: null, bootAt: null };
    return { ready: true, answered, ...checkKongData("ready", text, (options.now ?? Date.now)())! };
  } catch { return { ready: false, answered, sha: null, bootAt: null }; }
}

export async function runKongTechWatch(options: { fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; timeoutMs?: number } = {}): Promise<KongTechPass> {
  const request = options.fetch ?? fetch, now = options.now ?? Date.now, sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const started = now(), checks: KongTechCheck[] = [], skipped: string[] = [];
  let sha: string | null = null, bootAt: string | null = null, js: string[] | null = null, homeRead = false, silent = 0;
  for (const target of KONG_TECH_TARGETS) {
    // KONG not answering at all: stop asking. The rest is "not measured", never "failed".
    if (silent >= SILENT_LIMIT || now() - started > PASS_MS || (target.id === "js" && !homeRead)) { skipped.push(target.id); continue; }
    if (checks.length) await sleep(PAUSE_MS);
    const at = now(), controller = new AbortController(), timer = setTimeout(() => controller.abort(), options.timeoutMs ?? TIMEOUT_MS);
    let bytes = 0, code: string | null = null, response: Response | undefined;
    try {
      if (target.id === "js" && !js) bad("JS_MISSING");
      for (const path of target.id === "js" ? js! : [target.path]) {
      // The app weighs megabytes: ask for the first bytes only and drop the rest; the server states the full size.
      response = await request(KONG_TECH_ORIGIN + path, { method: "GET", redirect: "manual", cache: "no-store", signal: controller.signal,
        headers: { Accept: "*/*", ...(target.id === "js" ? { Range: "bytes=0-1023", "Accept-Encoding": "identity" } : {}) } });
      silent = 0;
      if (response.status < 200 || response.status > 299) bad(`HTTP_${response.status}`);
      const type = response.headers.get("content-type") || "";
      if (target.id === "js") {
        const total = Number(/\/(\d+)$/.exec(response.headers.get("content-range") || "")?.[1] || response.headers.get("content-length") || 0);
        if (!/javascript/.test(type) || total < (isMainPiece(path) ? MAIN_PIECE_MIN_BYTES : 1)) bad("JS_MISSING");
        bytes += total;
        await response.body?.cancel().catch(() => undefined);
      } else {
        const body = await readBody(response); bytes = body.bytes;
        if (target.path.startsWith("/api/")) { const value = checkKongData(target.id, body.text, now()); if (target.id === "ready") { sha = value?.sha ?? null; bootAt = value?.bootAt ?? null; } }
        else {
          const found = kongAppScripts(body.text);
          if (target.id === "home") { homeRead = true; js = found; }
          if (!/text\/html/.test(type) || !/id="root"/.test(body.text) || (!found && target.id !== "home")) bad("SHELL_BROKEN");
        }
      }
      }
    } catch (error) {
      code = error instanceof CheckError ? error.code : controller.signal.aborted ? "TIMEOUT" : "CONNECTION";
      if (code === "TIMEOUT" || code === "CONNECTION") silent++;
    } finally {
      clearTimeout(timer);
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => undefined);
    }
    checks.push({ target: target.id, ok: code === null, ms: Math.max(0, now() - at), bytes, code });
  }
  return { at: started, checks, skipped, sha, bootAt };
}
