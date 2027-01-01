// "Conectar cuenta" — OAuth for every Social Hub network. Tokens are encrypted at rest.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { META_DIALOG, META_GRAPH } from "./meta";
import { kvFlush, kvGet, kvMergeWith, kvRefresh, kvSet } from "./persist";
import type { SocialNetwork } from "@shared/social-hub";
import { youtubeErrorCode, type FetchLike, type SocialAccountCredential, type SocialCredentialStore } from "./providers";

interface OAuthApp {
  authUrl: string;
  tokenUrl: string;
  scopes: string[];
  clientIdEnv: string;
  clientSecretEnv: string;
  scopeSep?: string;
  pkce?: boolean;
  extraAuth?: Record<string, string>;
  clientKeyName?: string; // TikTok uses client_key
  basicAuth?: boolean; // Reddit, X
  /** Reuse an existing app's credentials when the SH_* pair is not set. */
  fallbackIdEnv?: string | string[];
  fallbackSecretEnv?: string | string[];
  /** Own callback path (YouTube): its tokens never share the generic/Drive flow. */
  callbackPath?: string;
}

const firstEnv = (names: Array<string | undefined>) => {
  for (const n of names) { const v = n ? process.env[n]?.trim() : undefined; if (v) return v; }
  return undefined;
};
const appId = (a: OAuthApp) => firstEnv([a.clientIdEnv, ...([] as string[]).concat(a.fallbackIdEnv ?? [])]);
const appSecret = (a: OAuthApp) => firstEnv([a.clientSecretEnv, ...([] as string[]).concat(a.fallbackSecretEnv ?? [])]);
export const YOUTUBE_CALLBACK_PATH = "/api/social-hub/youtube/oauth/callback";

/** App credentials come from env: SH_<APP>_CLIENT_ID / SH_<APP>_CLIENT_SECRET. */
export const OAUTH_APPS: Record<SocialNetwork, OAuthApp> = {
  facebook: { authUrl: META_DIALOG, tokenUrl: `${META_GRAPH}/oauth/access_token`, scopes: ["pages_show_list", "pages_manage_posts", "pages_read_engagement", "read_insights", "instagram_basic", "instagram_content_publish", "instagram_manage_insights", "business_management"], clientIdEnv: "SH_META_CLIENT_ID", clientSecretEnv: "SH_META_CLIENT_SECRET", scopeSep: "," },
  instagram: { authUrl: META_DIALOG, tokenUrl: `${META_GRAPH}/oauth/access_token`, scopes: ["pages_show_list", "instagram_basic", "instagram_content_publish", "instagram_manage_insights", "business_management"], clientIdEnv: "SH_META_CLIENT_ID", clientSecretEnv: "SH_META_CLIENT_SECRET", scopeSep: "," },
  threads: { authUrl: "https://threads.net/oauth/authorize", tokenUrl: "https://graph.threads.net/oauth/access_token", scopes: ["threads_basic", "threads_content_publish", "threads_manage_insights"], clientIdEnv: "SH_THREADS_CLIENT_ID", clientSecretEnv: "SH_THREADS_CLIENT_SECRET", scopeSep: "," },
  tiktok: { authUrl: "https://www.tiktok.com/v2/auth/authorize/", tokenUrl: "https://open.tiktokapis.com/v2/oauth/token/", scopes: ["user.info.basic", "user.info.profile", "video.publish", "video.upload", "video.list"], clientIdEnv: "SH_TIKTOK_CLIENT_KEY", clientSecretEnv: "SH_TIKTOK_CLIENT_SECRET", scopeSep: ",", clientKeyName: "client_key", pkce: true, fallbackIdEnv: "TIKTOK_CLIENT_KEY", fallbackSecretEnv: "TIKTOK_CLIENT_SECRET" },
  youtube: { authUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", scopes: ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"], clientIdEnv: "SH_GOOGLE_CLIENT_ID", clientSecretEnv: "SH_GOOGLE_CLIENT_SECRET", extraAuth: { access_type: "offline", prompt: "consent", include_granted_scopes: "false" }, fallbackIdEnv: ["GOOGLE_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_ID"], fallbackSecretEnv: ["GOOGLE_CLIENT_SECRET", "GOOGLE_OAUTH_CLIENT_SECRET"], callbackPath: YOUTUBE_CALLBACK_PATH },
  x: { authUrl: "https://x.com/i/oauth2/authorize", tokenUrl: "https://api.x.com/2/oauth2/token", scopes: ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"], clientIdEnv: "SH_X_CLIENT_ID", clientSecretEnv: "SH_X_CLIENT_SECRET", pkce: true, basicAuth: true },
  linkedin: { authUrl: "https://www.linkedin.com/oauth/v2/authorization", tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken", scopes: ["w_organization_social", "r_organization_social", "rw_organization_admin", "w_member_social"], clientIdEnv: "SH_LINKEDIN_CLIENT_ID", clientSecretEnv: "SH_LINKEDIN_CLIENT_SECRET" },
  reddit: { authUrl: "https://www.reddit.com/api/v1/authorize", tokenUrl: "https://www.reddit.com/api/v1/access_token", scopes: ["identity", "submit", "read"], clientIdEnv: "SH_REDDIT_CLIENT_ID", clientSecretEnv: "SH_REDDIT_CLIENT_SECRET", basicAuth: true, extraAuth: { duration: "permanent" } },
};

export interface StoredToken {
  network: SocialNetwork;
  accountId: string;
  label: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  connectedAt: string;
}

// ---- encrypted file store (key: SOCIAL_HUB_TOKEN_KEY, any long random string) ----
function key(): Buffer {
  const secret = process.env.SOCIAL_HUB_TOKEN_KEY;
  if (!secret || secret.length < 16) throw new Error("Falta SOCIAL_HUB_TOKEN_KEY (16+ caracteres) para guardar tokens.");
  return createHash("sha256").update(secret).digest();
}
function seal(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}
function unseal(sealed: string): string {
  const [iv, tag, enc] = sealed.split(".").map((s) => Buffer.from(s, "base64"));
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

let tokenReadError: string | null = null;
export function tokenStoreStatus() { return { readError: tokenReadError }; }

export function loadTokens(): StoredToken[] {
  const raw = kvGet("tokens");
  if (!raw) { tokenReadError = null; return []; }
  try { const list = JSON.parse(unseal(raw)); tokenReadError = null; return list; }
  catch { tokenReadError = "Hay cuentas guardadas pero no se pueden descifrar: SOCIAL_HUB_TOKEN_KEY cambió."; return []; }
}
function saveTokens(list: StoredToken[]) {
  kvSet("tokens", seal(JSON.stringify(list)));
}
const same = (a: { network: string; accountId: string }) => `${a.network}:${a.accountId}`;
/**
 * Joins the accounts of two copies of the server, one by one. An account that only one of them connected, renewed or
 * removed stays that way. If both touched it, the newest connection wins, then the token that lasts longer, and a removal
 * wins over a renewal. If it cannot be read it is not written, so nothing is lost.
 */
kvMergeWith("tokens", (baseRaw, oursRaw, theirsRaw) => {
  const read = (raw: string | null) => new Map<string, StoredToken>(raw ? (JSON.parse(unseal(raw)) as StoredToken[]).map((t) => [same(t), t]) : []);
  const base = read(baseRaw), ours = read(oursRaw), theirs = read(theirsRaw), text = (t?: StoredToken) => JSON.stringify(t), out: StoredToken[] = [];
  const newer = (a: StoredToken, b: StoredToken) => a.connectedAt !== b.connectedAt ? (a.connectedAt > b.connectedAt ? a : b) : (a.expiresAt ?? "") >= (b.expiresAt ?? "") ? a : b;
  for (const k of Array.from(new Set([...Array.from(theirs.keys()), ...Array.from(ours.keys())]))) {
    const b = base.get(k), o = ours.get(k), t = theirs.get(k);
    if (o && t) out.push(text(o) === text(b) ? t : text(t) === text(b) ? o : newer(o, t));
    else { const left = (o ?? t)!; if (!b || left.connectedAt > b.connectedAt) out.push(left); }
  }
  return seal(JSON.stringify(out));
});
export function upsertTokens(rows: StoredToken[]) {
  const known = loadTokens();
  if (tokenReadError) throw new Error(tokenReadError + " No sobrescribo para no perderlas.");
  const list = known.filter((t) => !rows.some((r) => r.network === t.network && r.accountId === t.accountId));
  saveTokens([...list, ...rows]);
}
export function removeToken(network: SocialNetwork, accountId: string) {
  const list = loadTokens();
  if (tokenReadError) throw new Error(tokenReadError + " No sobrescribo para no perderlas.");
  saveTokens(list.filter((t) => !(t.network === network && t.accountId === accountId)));
}

// ---- auth flow ----
const pending = new Map<string, { network: SocialNetwork; verifier?: string; createdAt: number; redirectUri: string }>();

/** Public origin for OAuth redirects: SOCIAL_HUB_PUBLIC_URL, else PUBLIC_APP_URL (YouTube also accepts the request origin). */
function publicOrigin(network: SocialNetwork, requestOrigin?: string): string | undefined {
  const raw = firstEnv(["SOCIAL_HUB_PUBLIC_URL", ...(network === "youtube" ? ["PUBLIC_APP_URL"] : [])]) ?? (network === "youtube" ? requestOrigin : undefined);
  if (!raw) return undefined;
  return (raw.startsWith("http") ? raw : `https://${raw}`).replace(/\/$/, "");
}
export function oauthRedirectUri(network: SocialNetwork, requestOrigin?: string): string | undefined {
  const origin = publicOrigin(network, requestOrigin);
  return origin ? `${origin}${OAUTH_APPS[network].callbackPath ?? "/api/social-hub/oauth/callback"}` : undefined;
}

/** Env names still missing for the "Conectar" button (empty = ready). */
export function oauthMissing(network: SocialNetwork): string[] {
  const app = OAUTH_APPS[network];
  const out: string[] = [];
  if (!appId(app)) out.push(network === "youtube" ? "GOOGLE_CLIENT_ID" : app.clientIdEnv);
  if (!appSecret(app)) out.push(network === "youtube" ? "GOOGLE_CLIENT_SECRET" : app.clientSecretEnv);
  if (network !== "youtube" && !process.env.SOCIAL_HUB_PUBLIC_URL) out.push("SOCIAL_HUB_PUBLIC_URL");
  return out;
}
export function oauthConfigured(network: SocialNetwork): boolean {
  return oauthMissing(network).length === 0;
}

export function buildAuthUrl(network: SocialNetwork, requestOrigin?: string): string {
  const app = OAUTH_APPS[network];
  const redirect = oauthRedirectUri(network, requestOrigin);
  if (!oauthConfigured(network) || !redirect) throw new Error(`Falta configurar: ${[...oauthMissing(network), ...(redirect ? [] : ["SOCIAL_HUB_PUBLIC_URL"])].join(", ")}.`);
  for (const [k, v] of Array.from(pending)) if (Date.now() - v.createdAt > 15 * 60_000) pending.delete(k);
  const state = randomBytes(16).toString("hex");
  const params = new URLSearchParams({
    [app.clientKeyName ?? "client_id"]: appId(app)!,
    redirect_uri: redirect,
    response_type: "code",
    scope: app.scopes.join(app.scopeSep ?? " "),
    state,
    ...(app.extraAuth ?? {}),
  });
  let verifier: string | undefined;
  if (app.pkce) {
    verifier = randomBytes(32).toString("base64url");
    params.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
    params.set("code_challenge_method", "S256");
  }
  pending.set(state, { network, verifier, createdAt: Date.now(), redirectUri: redirect });
  return `${app.authUrl}?${params}`;
}

async function exchange(network: SocialNetwork, body: Record<string, string>, f: FetchLike): Promise<any> {
  const app = OAUTH_APPS[network];
  const id = appId(app)!;
  const secret = appSecret(app)!;
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "blackops-social-hub/1.0" };
  const params: Record<string, string> = { ...body };
  if (app.basicAuth) headers.Authorization = `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
  else Object.assign(params, { [app.clientKeyName ?? "client_id"]: id, client_secret: secret });
  if (app.basicAuth && network === "x") params.client_id = id;
  const res = await f(app.tokenUrl, { method: "POST", headers, body: new URLSearchParams(params) });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(`${network}: no se pudo obtener el token (${json.error_description ?? json.error?.message ?? json.error ?? res.status})`);
  return json;
}

const expiry = (seconds?: number) => (seconds ? new Date(Date.now() + seconds * 1000).toISOString() : undefined);

/** Finishes the login and returns every account it unlocked (a Meta login can unlock several pages + IG). */
export async function completeOAuth(state: string, code: string, f: FetchLike = fetch, expectNetwork?: SocialNetwork): Promise<StoredToken[]> {
  const p = pending.get(state);
  if (!p || (expectNetwork && p.network !== expectNetwork)) throw new Error("La sesión de conexión expiró. Vuelve a darle a Conectar.");
  pending.delete(state);
  const tok = await exchange(p.network, { grant_type: "authorization_code", code, redirect_uri: p.redirectUri, ...(p.verifier ? { code_verifier: p.verifier } : {}) }, f);
  const now = new Date().toISOString();
  const base = { connectedAt: now, refreshToken: tok.refresh_token, expiresAt: expiry(tok.expires_in) };
  const auth = { Authorization: `Bearer ${tok.access_token}` };
  const rows: StoredToken[] = [];

  if (p.network === "facebook" || p.network === "instagram") {
    // Long-lived user token → page tokens (never expire) → linked IG accounts.
    const app = OAUTH_APPS.facebook;
    const ll: any = await (await f(`${META_GRAPH}/oauth/access_token?grant_type=fb_exchange_token&client_id=${process.env[app.clientIdEnv]}&client_secret=${process.env[app.clientSecretEnv]}&fb_exchange_token=${tok.access_token}`)).json();
    const userToken = ll.access_token ?? tok.access_token;
    const pages: any = await (await f(`${META_GRAPH}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&limit=100&access_token=${userToken}`)).json();
    for (const pg of pages.data ?? []) {
      rows.push({ network: "facebook", accountId: pg.id, label: pg.name, accessToken: pg.access_token, connectedAt: now });
      const ig = pg.instagram_business_account;
      if (ig) rows.push({ network: "instagram", accountId: ig.id, label: `@${ig.username}`, accessToken: pg.access_token, connectedAt: now });
    }
  } else if (p.network === "threads") {
    const app = OAUTH_APPS.threads;
    const ll: any = await (await f(`https://graph.threads.net/access_token?grant_type=th_exchange_token&client_secret=${process.env[app.clientSecretEnv]}&access_token=${tok.access_token}`)).json();
    const token = ll.access_token ?? tok.access_token;
    const me: any = await (await f(`https://graph.threads.net/v1.0/me?fields=id,username&access_token=${token}`)).json();
    rows.push({ network: "threads", accountId: me.id, label: `@${me.username}`, accessToken: token, connectedAt: now, expiresAt: expiry(ll.expires_in) });
  } else if (p.network === "tiktok") {
    // username needs user.info.profile; fall back to display_name (user.info.basic) if TikTok refuses it.
    const info = async (fields: string) => (await (await f(`https://open.tiktokapis.com/v2/user/info/?fields=${fields}`, { headers: auth })).json())?.data?.user ?? {};
    let u: any = await info("open_id,username,display_name");
    if (!u.open_id && !u.display_name) u = await info("open_id,display_name");
    const openId = u.open_id ?? tok.open_id;
    const label = u.username ? `@${u.username}` : u.display_name || `TikTok ${String(openId).slice(0, 8)}`;
    rows.push({ network: "tiktok", accountId: openId, label, accessToken: tok.access_token, ...base });
  } else if (p.network === "youtube") {
    // One stored row (own refresh token) per channel, never shared with the Drive token.
    if (!tok.refresh_token) throw new Error("youtube: Google no devolvió refresh token. Quita el acceso de la app en myaccount.google.com/permissions y vuelve a conectar.");
    const res = await f("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: auth });
    const me: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`youtube: no pude leer el canal (${youtubeErrorCode(me) ?? res.status}: ${me?.error?.message ?? ""})`.trim());
    for (const ch of me.items ?? []) rows.push({ network: "youtube", accountId: ch.id, label: youtubeChannelLabel(ch.snippet), accessToken: tok.access_token, ...base });
  } else if (p.network === "x") {
    const me: any = await (await f("https://api.x.com/2/users/me", { headers: auth })).json();
    rows.push({ network: "x", accountId: me.data?.id, label: `@${me.data?.username}`, accessToken: tok.access_token, ...base });
  } else if (p.network === "linkedin") {
    const orgs: any = await (await f("https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR", { headers: { ...auth, "LinkedIn-Version": "202410", "X-Restli-Protocol-Version": "2.0.0" } })).json();
    for (const o of orgs.elements ?? []) rows.push({ network: "linkedin", accountId: o.organization, label: o.organization, accessToken: tok.access_token, ...base });
  } else if (p.network === "reddit") {
    const me: any = await (await f("https://oauth.reddit.com/api/v1/me", { headers: { ...auth, "User-Agent": "blackops-social-hub/1.0" } })).json();
    rows.push({ network: "reddit", accountId: me.name, label: `u/${me.name}`, accessToken: tok.access_token, ...base });
  }
  if (!rows.length) throw new Error(`${p.network}: el login funcionó pero no encontré cuentas que administres.`);
  upsertTokens(rows);
  return rows;
}

const usable = (t: StoredToken) => !t.expiresAt || !t.refreshToken || Date.parse(t.expiresAt) - Date.now() > 5 * 60_000;
/** The account as it is now, here or in another copy of the server. Undefined: the owner removed it. */
async function latest(t: StoredToken): Promise<StoredToken | undefined> {
  await kvRefresh("tokens").catch(() => undefined);
  const list = loadTokens();
  return tokenReadError ? t : list.find((x) => same(x) === same(t));
}
/** Null: the account was removed meanwhile. A renewal never brings it back. */
async function refreshIfNeeded(known: StoredToken, f: FetchLike): Promise<StoredToken | null> {
  if (usable(known)) return known;
  // Some networks accept a renewal token only once: look first whether another copy already used it.
  const t = await latest(known);
  if (!t) return null;
  if (usable(t)) return t;
  let tok: Awaited<ReturnType<typeof exchange>>;
  try { tok = await exchange(t.network, { grant_type: "refresh_token", refresh_token: t.refreshToken! }, f); }
  catch (e) {
    await new Promise((r) => setTimeout(r, 500)); // the other copy may be saving it right now
    const other = await latest(t);
    if (!other) return null;
    if (other.accessToken !== t.accessToken && usable(other)) return other;
    throw e;
  }
  // The owner may have removed or connected the account again while the network answered: that wins.
  const now = await latest(t);
  if (!now) return null;
  if (now.accessToken !== t.accessToken && usable(now)) return now;
  const fresh = { ...now, accessToken: tok.access_token, refreshToken: tok.refresh_token ?? t.refreshToken, expiresAt: expiry(tok.expires_in) };
  upsertTokens([fresh]);
  await kvFlush(); // the old renewal token may be worthless now: the new one is saved before it is used
  const left = loadTokens().find((x) => same(x) === same(t)); // saving may have brought in a removal from another copy
  return tokenReadError ? fresh : left ?? null;
}

/** OAuth tokens first; falls back to env tokens. TikTok/IG imported handles also match by label. */
export function oauthCredentialStore(fallback: SocialCredentialStore, f: FetchLike = fetch): SocialCredentialStore {
  return {
    async refresh() {
      await kvRefresh("tokens");
      loadTokens();
      if (tokenReadError) throw new Error(tokenReadError);
    },
    async get(network, accountId): Promise<SocialAccountCredential | null> {
      const find = () => { try { return loadTokens().find((x) => x.network === network && (x.accountId === accountId || x.label.replace(/^[@u/]+/, "") === accountId.replace(/^@/, ""))); } catch { return undefined; } };
      let t = find();
      if (!t) { await kvRefresh("tokens").catch(() => undefined); t = find(); } // connected a moment ago in another copy
      if (t) {
        const fresh = await refreshIfNeeded(t, f);
        if (!fresh) return null;
        return { network, accountId: fresh.accountId, accessToken: fresh.accessToken };
      }
      return fallback.get(network, accountId);
    },
  };
}

/** "Black Room Radio (@blackroomradio)" — title plus handle when YouTube has one. */
export function youtubeChannelLabel(snippet: any): string {
  const title = String(snippet?.title ?? "").trim();
  const raw = String(snippet?.customUrl ?? "").trim();
  const handle = raw ? (raw.startsWith("@") ? raw : `@${raw}`) : "";
  return title && handle ? `${title} (${handle})` : title || handle || "YouTube";
}
