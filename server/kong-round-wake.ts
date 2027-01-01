// GitHub's job measures with its messages off, and the office is woken by KONG. So when KONG itself is down nobody would wake
// the office and the outage would be seen and never told. After its own round the job makes the same small signed call that KONG
// makes: the office sends what is stored, and does the round if this job could not. No new secret, and nothing about KONG in it.
import { KONG_ROUND_PATH, KONG_WAKE_HEADER, kongWakeKey, signedCall } from "./kong-round-routes";

type Env = Readonly<Record<string, string | undefined>>;
/** Never throws. Only fixed words come out: the log is public. */
export async function wakeKongOffice(env: Env, request: typeof fetch = fetch, now: () => number = Date.now): Promise<string> {
  const secret = kongWakeKey(env.KONG_OFFICE_READ_TOKEN); let url: URL | null = null;
  try { url = new URL(KONG_ROUND_PATH, env.KONG_ROUND_OFFICE_URL?.trim() || ""); } catch { /* not set = off */ }
  // Whoever sends the messages itself needs nobody else.
  if (env.GITHUB_ACTIONS !== "true" || env.KONG_TECH_TEAM_ENABLED !== "true" || env.KONG_TECH_TEAM_MESSAGES_ENABLED === "true" || !secret || url?.protocol !== "https:" || url.username || url.password) return "off";
  const { body, signature } = signedCall("kong_round_wake", secret, now());
  try {
    const response = await request(url.href, { method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000), headers: { "Content-Type": "application/json", [KONG_WAKE_HEADER]: signature }, body });
    await response.body?.cancel().catch(() => undefined); return response.ok ? "awake" : `http_${response.status}`;
  } catch { return "no_answer"; }
}
