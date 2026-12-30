// Asks each door once, like any visitor: GET, no session, no credentials. Bodies are read in memory to judge them and
// dropped; nothing from them is stored, logged or sent.
import { judgeKongDoor, KONG_DOORS, type KongDoorResult } from "@shared/kong-watch-security";
import { KONG_TECH_ORIGIN } from "./kong-tech-watch";

const TIMEOUT_MS = 8_000, PAUSE_MS = 1_000, PASS_MS = 60_000, READ_BYTES = 64 * 1024;
async function head(response: Response): Promise<string> {
  const reader = response.body?.getReader(); if (!reader) return "";
  const decoder = new TextDecoder(); let text = "", bytes = 0;
  while (bytes < READ_BYTES) { const part = await reader.read(); if (part.done) return text; bytes += part.value.length; text += decoder.decode(part.value, { stream: true }); }
  await reader.cancel().catch(() => undefined); return text;
}
export async function probeKongDoors(ids: readonly string[], options: { fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; timeoutMs?: number } = {}): Promise<KongDoorResult[]> {
  const request = options.fetch ?? fetch, now = options.now ?? Date.now, sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms))), started = now(), out: KongDoorResult[] = [];
  const ask = async (door: typeof KONG_DOORS[number]): Promise<KongDoorResult> => {
    try {
      const response = await request(KONG_TECH_ORIGIN + door.path, { method: "GET", redirect: "manual", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS), headers: { Accept: "application/json, */*" } });
      return { id: door.id, status: response.status, verdict: judgeKongDoor(door, response.status, response.headers.get("content-type") || "", await head(response)) };
    } catch { return { id: door.id, status: null, verdict: "no medida" }; }
  };
  for (const door of KONG_DOORS.filter(item => ids.includes(item.id))) {
    if (now() - started > PASS_MS) { out.push({ id: door.id, status: null, verdict: "no medida" }); continue; }
    if (out.length) await sleep(PAUSE_MS);
    let result = await ask(door);
    // An alarm this serious is looked at twice before it is raised.
    if (result.verdict === "abierta") { await sleep(PAUSE_MS); result = await ask(door); }
    out.push(result);
  }
  return out;
}
