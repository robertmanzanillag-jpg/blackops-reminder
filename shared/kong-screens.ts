// "Pantallas de KONG": what a visitor's phone really shows on the public site. Pure rules, no network.
//
// Durable shape, for the watcher (same council store as "kong-tech-team-v1", its own row):
//   namespace  kongScreensNamespace(owner)  → JSON.stringify(["kong-screens-v1", owner])
//   value      { version: 1, runs: KongScreensRun[] }   oldest first, at most KONG_SCREENS_BOUNDS.runs
//   run        { at (ISO), ms, results: [{ screen, device, state, codes, contentMs, overflowPx, pageErrors,
//                failedRequests, blockedSends, attempts }] }
//   state      "ok" | "warning" (it works, with a defect) | "failed" (after a second try) | "not_measured"
// Read it with parseKongScreensState(await store.read(kongScreensNamespace(owner))) and
// openKongScreenProblems(state). Only fixed codes and counts: never text, addresses or ids from a page.
import { z } from "zod";

export const KONG_SCREENS_BOUNDS = { runs: 24, codes: 8 } as const;
/** An older last run means "no medido", never "sigue igual". The schedule is every 3 hours. */
export const KONG_SCREENS_STALE_MS = 7 * 60 * 60_000;
export const KONG_SCREENS_DEVICES = ["iphone", "android"] as const;
export const KONG_SCREEN_IDS = ["home", "events", "event", "tickets", "map", "venues", "venue", "restaurants", "b2b", "login"] as const;
export const KONG_SCREEN_FAILURES = ["NO_RESPONSE", "HTTP_ERROR", "NOT_READY", "CRASHED", "BLANK", "SPINNER", "ERROR_TEXT", "WRONG_SCREEN", "LEFT_KONG", "CONTENT_MISSING", "BUTTON_MISSING",
  "TICKET_PRICE_MISSING", "TICKET_BUTTON_MISSING", "CHECKOUT_NOT_OPEN"] as const;
export const KONG_SCREEN_WARNINGS = ["PAGE_ERROR", "REQUEST_FAILED", "REQUEST_NOT_FOUND", "OVERFLOW", "SLOW", "PARTIAL_ERROR_TEXT"] as const;
export const KONG_SCREEN_GAPS = ["NO_EVENT_FOUND", "NO_VENUE_FOUND", "NO_KONG_TICKETS", "NOT_OPEN_TO_VISITORS", "ADDRESS_NOT_BUILT", "SITE_DOWN", "TIME_LIMIT", "HUMAN_CHECK"] as const;
export type KongScreenCode = (typeof KONG_SCREEN_FAILURES)[number] | (typeof KONG_SCREEN_WARNINGS)[number] | (typeof KONG_SCREEN_GAPS)[number];

const count = (max: number) => z.number().int().min(0).max(max);
export const kongScreenResultSchema = z.object({
  screen: z.enum(KONG_SCREEN_IDS), device: z.enum(KONG_SCREENS_DEVICES), state: z.enum(["ok", "warning", "failed", "not_measured"]),
  codes: z.array(z.enum([...KONG_SCREEN_FAILURES, ...KONG_SCREEN_WARNINGS, ...KONG_SCREEN_GAPS])).max(KONG_SCREENS_BOUNDS.codes),
  contentMs: count(120_000).nullable(), overflowPx: count(100_000), pageErrors: count(999), failedRequests: count(999), blockedSends: count(999), attempts: count(2),
}).strict().refine(row => row.state === kongScreenState(row.codes), "state must follow from codes");
export const kongScreensRunSchema = z.object({ at: z.string().datetime(), ms: count(3_600_000), results: z.array(kongScreenResultSchema).min(1).max(KONG_SCREEN_IDS.length * KONG_SCREENS_DEVICES.length) }).strict()
  .refine(run => new Set(run.results.map(row => `${row.screen}:${row.device}`)).size === run.results.length, "one result per screen and device");
export const kongScreensStateSchema = z.object({ version: z.literal(1), runs: z.array(kongScreensRunSchema).max(KONG_SCREENS_BOUNDS.runs) }).strict();
export type KongScreenResult = z.infer<typeof kongScreenResultSchema>;
export type KongScreensRun = z.infer<typeof kongScreensRunSchema>;
export type KongScreensState = z.infer<typeof kongScreensStateSchema>;

export const kongScreensNamespace = (owner: string) => JSON.stringify(["kong-screens-v1", owner]);
export const parseKongScreensState = (raw: string | null): KongScreensState => raw === null ? { version: 1, runs: [] } : kongScreensStateSchema.parse(JSON.parse(raw));

export function kongScreenState(codes: readonly KongScreenCode[]): "ok" | "warning" | "failed" | "not_measured" {
  const has = (list: readonly string[]) => codes.some(code => list.includes(code));
  return has(KONG_SCREEN_GAPS) ? "not_measured" : has(KONG_SCREEN_FAILURES) ? "failed" : codes.length ? "warning" : "ok";
}

/** Adds one run. A repeated or older run never replaces a newer one. */
export function addKongScreensRun(state: KongScreensState, run: KongScreensRun): KongScreensState {
  const last = state.runs.at(-1);
  if (last && Date.parse(run.at) <= Date.parse(last.at)) return state;
  return { version: 1, runs: [...state.runs, run].slice(-KONG_SCREENS_BOUNDS.runs) };
}

/** Screens that failed in the last run, and how many measured runs in a row. "Not measured" neither counts nor closes a failure. */
export function openKongScreenProblems(state: KongScreensState): Array<{ screen: KongScreenResult["screen"]; device: KongScreenResult["device"]; codes: KongScreenCode[]; since: string; runs: number }> {
  const open = [];
  for (const screen of KONG_SCREEN_IDS) for (const device of KONG_SCREENS_DEVICES) {
    let since = "", runs = 0, codes: KongScreenCode[] = [];
    for (const run of [...state.runs].reverse()) {
      const row = run.results.find(item => item.screen === screen && item.device === device);
      if (!row || row.state === "not_measured") continue;
      if (row.state !== "failed") break;
      if (!runs) codes = row.codes;
      since = run.at; runs++;
    }
    if (runs) open.push({ screen, device, codes, since, runs });
  }
  return open;
}

/** Addresses that KONG advertises but its app does not have yet (last run). Tell the owner once per screen; it is not a failure. */
export const kongScreenKnownGaps = (state: KongScreensState): Array<KongScreenResult["screen"]> =>
  [...new Set((state.runs.at(-1)?.results ?? []).filter(row => row.codes.includes("ADDRESS_NOT_BUILT")).map(row => row.screen))];

export type KongScreenSeen = {
  status: number | null; crashed: boolean; path: string; text: string; ready: boolean; spinner: boolean; missingButtons: number; contentMs: number | null; overflowPx: number;
  pageErrors: number; failedRequests: number; notFoundRequests: number; paths: readonly string[]; leftKong: boolean; elsewhere?: "NOT_OPEN_TO_VISITORS" | "ADDRESS_NOT_BUILT";
};
const ERROR_TEXT = /could not be opened|something went wrong|failed to load|unable to load|(?:couldn['’]t|could not) (?:load|open)|application error|page not found|cannot get \//i;
const NOT_READY = /KONG is not ready|"status":"not_ready"/i;
const HUMAN_CHECK = /verify you are human|checking your browser|just a moment\.\.\./i;
export const KONG_SCREEN_SLOW_MS = 10_000;

/** From what the phone saw to fixed codes. 200 is not enough, and neither is "there is some text". */
export function judgeKongScreen(seen: KongScreenSeen): KongScreenCode[] {
  if (seen.crashed) return ["CRASHED"];
  if (seen.leftKong) return ["LEFT_KONG"];
  if (seen.status === null) return ["NO_RESPONSE"];
  if (NOT_READY.test(seen.text)) return ["NOT_READY"];
  if (seen.status >= 400) return ["HTTP_ERROR"];
  if (!seen.ready && HUMAN_CHECK.test(seen.text)) return ["HUMAN_CHECK"];
  const codes: KongScreenCode[] = [], arrived = seen.paths.some(path => seen.path === path || (path.endsWith("/") && path !== "/" && seen.path.startsWith(path)));
  // KONG answers an unknown address with its home. Showing another screen is not showing this one.
  if (!arrived) codes.push(seen.elsewhere ?? "WRONG_SCREEN");
  else if (!seen.ready) codes.push(ERROR_TEXT.test(seen.text) ? "ERROR_TEXT" : seen.spinner ? "SPINNER" : seen.text.trim().length < 20 ? "BLANK" : "CONTENT_MISSING");
  else {
    if (seen.missingButtons) codes.push("BUTTON_MISSING");
    if (ERROR_TEXT.test(seen.text)) codes.push("PARTIAL_ERROR_TEXT");
    if ((seen.contentMs ?? 0) > KONG_SCREEN_SLOW_MS) codes.push("SLOW");
  }
  if (seen.pageErrors) codes.push("PAGE_ERROR");
  if (seen.failedRequests) codes.push("REQUEST_FAILED");
  if (seen.notFoundRequests) codes.push("REQUEST_NOT_FOUND");
  if (seen.overflowPx > 2) codes.push("OVERFLOW");
  return codes;
}
