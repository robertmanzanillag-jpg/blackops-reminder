// Asks each door once, like any visitor: GET, no session, no credentials. Bodies are read in memory to judge them and
// dropped; nothing from them is stored, logged or sent.
import { createHash } from "node:crypto";
import { judgeKongDoor, KONG_FILE_DOORS, parseKongPrivateDoors, type KongDoor, type KongDoorResult } from "@shared/kong-watch-security";
import { KONG_TECH_ORIGIN } from "./kong-tech-watch";

const TIMEOUT_MS = 8_000, PAUSE_MS = 1_000, PASS_MS = 60_000, READ_BYTES = 64 * 1024;
async function head(response: Response): Promise<{ body: string; cut: boolean }> {
  const reader = response.body?.getReader(); if (!reader) return { body: "", cut: false };
  const decoder = new TextDecoder(); let text = "", bytes = 0;
  while (bytes < READ_BYTES) { const part = await reader.read(); if (part.done) return { body: text, cut: false }; bytes += part.value.length; text += decoder.decode(part.value, { stream: true }); }
  await reader.cancel().catch(() => undefined); return { body: text, cut: true };
}
/** The private list comes only from the environment and is never printed. Without it those doors are "no medido". */
export function configuredKongDoors(env: Readonly<Record<string, string | undefined>>): { doors: KongDoor[]; privateList: boolean } {
  const own = parseKongPrivateDoors(env.KONG_WATCH_PRIVATE_DOORS, path => createHash("sha256").update(path).digest("hex").slice(0, 6));
  return { doors: [...KONG_FILE_DOORS, ...(own ?? [])], privateList: !!own };
}
export async function probeKongDoors(doors: readonly KongDoor[], options: { fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; timeoutMs?: number } = {}): Promise<KongDoorResult[]> {
  const request = options.fetch ?? fetch, now = options.now ?? Date.now, sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms))), started = now(), out: KongDoorResult[] = [];
  const ask = async (door: KongDoor): Promise<KongDoorResult> => {
    try {
      const response = await request(KONG_TECH_ORIGIN + door.path, { method: "GET", redirect: "manual", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS), headers: { Accept: "application/json, */*" } });
      return { id: door.id, status: response.status, verdict: judgeKongDoor(door, { status: response.status, type: response.headers.get("content-type") || "", location: response.headers.get("location"), challenged: !!response.headers.get("cf-mitigated"), ...await head(response) }) };
    } catch { return { id: door.id, status: null, verdict: "no medida" }; }
  };
  for (const door of doors) {
    if (now() - started > PASS_MS) { out.push({ id: door.id, status: null, verdict: "no medida" }); continue; }
    if (out.length) await sleep(PAUSE_MS);
    let result = await ask(door);
    // An alarm this serious is looked at twice before it is raised.
    if (result.verdict === "abierta") { await sleep(PAUSE_MS); result = await ask(door); }
    out.push(result);
  }
  return out;
}
