// Black Room "Sets para clips" Drive folder, exposed to the cloud clip worker through the agent API.
// Every call re-checks that the file sits directly in the configured folder, so the token can't reach other Drive files.
import type { Response } from "express";
import { getDriveClient } from "../google-drive";
import { getSystemUserId } from "../user-context";

export const DEFAULT_SETS_FOLDER_ID = "1O8IqLFcD5RKRuOlH9CSXOx839mdXcIaM";
export const setsFolderId = () => (process.env.BLACKROOM_SETS_DRIVE_FOLDER_ID || DEFAULT_SETS_FOLDER_ID).trim();
const ID = /^[A-Za-z0-9_-]{10,128}$/;

export interface SetVideo {
  id: string; name: string; size: number | null; createdTime: string | null; agentUploaded?: boolean; youtubeVideoId?: string | null;
  /** "mac-bridge" = downloaded by Robert's Mac bridge and waiting for the cloud clips run (not an orphan). */
  source?: string | null; youtubePublishedAt?: string | null;
}

/** appProperties mark for working copies the clip agent uploaded itself. Only these are trashed automatically. */
export const AGENT_UPLOAD_PROP = "blackroomAgentUpload";
export const isAgentUpload = (f: any): boolean => f?.appProperties?.[AGENT_UPLOAD_PROP] === "1";
/** appProperties key naming who uploaded an agent copy; only "mac-bridge" is used today. */
export const SOURCE_PROP = "blackroomSource";
export const MAC_BRIDGE_SOURCE = "mac-bridge";

const SHORTCUT_MIME = "application/vnd.google-apps.shortcut";
const READ_SCOPES = ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/drive.readonly"];
export const DRIVE_SCOPE_REAUTH_HINT = "El token de Drive solo tiene drive.file (ve solo archivos creados por la app). Re-autoriza en /api/google-drive/auth con la cuenta dueña de la carpeta (y actualiza GOOGLE_DRIVE_REFRESH_TOKEN en Replit Secrets si lo usas; quita GOOGLE_DRIVE_SCOPES si fija drive.file).";

/** True when the granted scopes can see files the app did not create. Unknown scopes (null) = assume ok. */
export function hasDriveReadScope(scopes: string[] | null): boolean {
  return scopes === null || scopes.some((s) => READ_SCOPES.includes(s));
}

export class DriveScopeInsufficientError extends Error {
  constructor(public scopes: string[]) { super(`Scope de Drive insuficiente: ${scopes.join(" ") || "(vacío)"}`); }
}

/** Best-effort read of the scopes on the current access token; null if they can't be read. */
async function grantedScopes(d: any): Promise<string[] | null> {
  try {
    const auth = d?.context?._options?.auth;
    if (!auth?.getAccessToken || !auth?.getTokenInfo) return null;
    const { token } = await auth.getAccessToken();
    if (!token) return null;
    const info = await auth.getTokenInfo(token);
    return Array.isArray(info?.scopes) ? info.scopes : null;
  } catch { return null; }
}

/** Maps a Drive list entry to a set video: direct videos, or shortcuts whose target is a video. */
export function toSetVideo(f: any): SetVideo | null {
  const isVideo = String(f?.mimeType || "").startsWith("video/");
  const sc = f?.mimeType === SHORTCUT_MIME ? f.shortcutDetails : null;
  if (!isVideo && !(sc?.targetId && String(sc.targetMimeType || "").startsWith("video/"))) return null;
  const base: SetVideo = { id: sc ? sc.targetId : f.id, name: f.name, size: f.size ? Number(f.size) : null, createdTime: f.createdTime ?? null };
  // A shortcut never counts as an agent upload: its target was put there by a person.
  if (sc || !isAgentUpload(f)) return base;
  const out: SetVideo = { ...base, agentUploaded: true, youtubeVideoId: String(f.appProperties?.youtubeVideoId || "") || null };
  if (f.appProperties?.[SOURCE_PROP]) out.source = String(f.appProperties[SOURCE_PROP]);
  if (f.appProperties?.youtubePublishedAt) out.youtubePublishedAt = String(f.appProperties.youtubePublishedAt);
  return out;
}

async function drive() { return getDriveClient(getSystemUserId()); }

export async function listSetVideos(): Promise<SetVideo[]> {
  const d: any = await drive();
  const out: SetVideo[] = [];
  let pageToken: string | undefined;
  do {
    const r = await d.files.list({
      q: `'${setsFolderId()}' in parents and trashed = false and (mimeType contains 'video/' or mimeType = '${SHORTCUT_MIME}')`,
      fields: "nextPageToken, files(id, name, size, createdTime, mimeType, appProperties, shortcutDetails(targetId, targetMimeType))", pageSize: 200, pageToken,
      supportsAllDrives: true, includeItemsFromAllDrives: true,
    });
    for (const f of r.data.files ?? []) { const v = toSetVideo(f); if (v && !out.some((o) => o.id === v.id)) out.push(v); }
    pageToken = r.data.nextPageToken || undefined;
  } while (pageToken);
  if (!out.length) {
    const scopes = await grantedScopes(d);
    if (!hasDriveReadScope(scopes)) throw new DriveScopeInsufficientError(scopes!);
  }
  return out;
}

async function assertInFolder(d: any, id: string) {
  if (!ID.test(id)) throw new Error("ID de Drive inválido.");
  const m = await d.files.get({ fileId: id, fields: "id, name, size, mimeType, parents, trashed, appProperties", supportsAllDrives: true });
  if (!String(m.data.mimeType || "").startsWith("video/")) throw new Error("El archivo no está en la carpeta de sets.");
  if (!(m.data.parents ?? []).includes(setsFolderId())) {
    // A shortcut in the folder may point at a video stored elsewhere.
    const sc = await d.files.list({ q: `'${setsFolderId()}' in parents and trashed = false and mimeType = '${SHORTCUT_MIME}'`,
      fields: "files(shortcutDetails(targetId))", pageSize: 200, supportsAllDrives: true, includeItemsFromAllDrives: true });
    if (!(sc.data.files ?? []).some((f: any) => f?.shortcutDetails?.targetId === id)) throw new Error("El archivo no está en la carpeta de sets.");
  }
  return m.data;
}

/** Parses a single "bytes=a-b" / "bytes=a-" / "bytes=-n" range. null = serve whole file; "invalid" = 416. */
export function parseByteRange(header: string | undefined, size: number | null): { start: number; end: number } | null | "invalid" {
  if (!header || !size) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number, end: number;
  if (m[1] === "") { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) return "invalid";
  return { start, end };
}

let accountCache: { email: string; at: number } | null = null;
/** Google account behind the Drive refresh token (diagnostic: the folder must be visible to it). */
export async function driveAccountEmail(): Promise<string> {
  if (accountCache && Date.now() - accountCache.at < 600_000) return accountCache.email;
  try {
    const d: any = await drive();
    const r = await d.about.get({ fields: "user(emailAddress)" });
    accountCache = { email: String(r.data?.user?.emailAddress || "unknown"), at: Date.now() };
  } catch { accountCache = { email: "unknown", at: Date.now() }; }
  return accountCache.email;
}

/** Streams the set (never buffered). Honors HTTP Range so ffmpeg can seek a 9 GB set without downloading it whole. */
export async function streamSetVideo(id: string, res: Response, rangeHeader?: string): Promise<void> {
  const d: any = await drive();
  const meta = await assertInFolder(d, id);
  const size = meta.size ? Number(meta.size) : null;
  const range = parseByteRange(rangeHeader, size);
  res.setHeader("Accept-Ranges", "bytes");
  if (range === "invalid") { res.status(416).setHeader("Content-Range", `bytes */${size}`); res.end(); return; }
  let r: any;
  try {
    // acknowledgeAbuse: Drive refuses alt=media (403 cannotDownloadAbusiveFile) on files too big to virus-scan unless acknowledged.
    r = await d.files.get({ fileId: id, alt: "media", acknowledgeAbuse: true, supportsAllDrives: true },
      { responseType: "stream", ...(range ? { headers: { Range: `bytes=${range.start}-${range.end}` } } : {}) });
  } catch (e) { throw await withStreamErrorBody(e); }
  res.setHeader("Content-Type", meta.mimeType || "video/mp4");
  if (range) {
    res.status(206);
    res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
    res.setHeader("Content-Length", String(range.end - range.start + 1));
  } else if (size) res.setHeader("Content-Length", String(size));
  await new Promise<void>((resolve, reject) => { r.data.on("error", reject); res.on("close", resolve); r.data.pipe(res); });
}

/** With responseType "stream" the Google error body is an unread stream; read it so classifyDriveSetsError sees the reason. */
export async function withStreamErrorBody(e: any): Promise<any> {
  const body = e?.response?.data;
  if (!body || typeof body.on !== "function") return e;
  try {
    const chunks: Buffer[] = [];
    for await (const c of body) { chunks.push(Buffer.from(c)); if (chunks.length > 64) break; }
    const text = Buffer.concat(chunks).toString("utf8").slice(0, 4000);
    try { e.response.data = JSON.parse(text); } catch { e.response.data = { error: { message: text } }; }
  } catch { e.response.data = undefined; }
  return e;
}

/** Direct googleapis.com media URL (Range-capable) for a set; acknowledgeAbuse needed for >100 MB unscanned files. */
export function driveMediaUrl(id: string): string {
  if (!ID.test(id)) throw new Error("ID de Drive inválido.");
  return `https://www.googleapis.com/drive/v3/files/${id}?alt=media&acknowledgeAbuse=true&supportsAllDrives=true`;
}

export interface DirectSetAccess { id: string; url: string; accessToken: string; expiresAt: string | null; size: number | null }

/**
 * Short-lived (<=1 h) Google access token + media URL so the runner's ffmpeg reads the set straight from Drive
 * instead of proxying gigabytes through the autoscale web process. Only issued for files in the sets folder; never logged.
 */
export async function directSetAccess(id: string): Promise<DirectSetAccess> {
  const d: any = await drive();
  const meta = await assertInFolder(d, id);
  const auth = d?.context?._options?.auth;
  if (!auth?.getAccessToken) throw new Error("Drive not configured: sin cliente OAuth para token directo.");
  const { token } = await auth.getAccessToken();
  if (!token) throw new Error("Drive not connected: no se obtuvo access token.");
  const exp = Number(auth?.credentials?.expiry_date) || 0;
  return { id, url: driveMediaUrl(id), accessToken: token, expiresAt: exp ? new Date(exp).toISOString() : null, size: meta.size ? Number(meta.size) : null };
}

export class NotAgentUploadError extends Error {
  constructor() { super("El archivo no lo subió el agente (sin marca blackroomAgentUpload); no se manda a la papelera."); }
}

/**
 * Moves the set to Drive trash (recoverable for 30 days). With agentOnly, refuses any file the clip agent
 * did not upload itself, so Robert's manually uploaded masters can't be trashed by the automatic cleanup.
 */
export async function trashSetVideo(id: string, opts: { agentOnly?: boolean } = {}): Promise<{ id: string; trashed: true }> {
  const d: any = await drive();
  const meta = await assertInFolder(d, id);
  if (opts.agentOnly && (!isAgentUpload(meta) || !(meta.parents ?? []).includes(setsFolderId()))) throw new NotAgentUploadError();
  await d.files.update({ fileId: id, requestBody: { trashed: true }, supportsAllDrives: true });
  return { id, trashed: true };
}

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
export const UPLOAD_MAX_BYTES = 20 * 2 ** 30;
/** Drive metadata for an agent working copy: lives in the sets folder and carries the agent mark + source video id. */
export function agentUploadMetadata(name: string, youtubeVideoId: string, extra: { source?: string; publishedAt?: string } = {}) {
  if (!YT_ID.test(youtubeVideoId)) throw new Error("ID de YouTube inválido.");
  const clean = String(name || "").replace(/[\\/\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150) || `set-${youtubeVideoId}`;
  const appProperties: Record<string, string> = { [AGENT_UPLOAD_PROP]: "1", youtubeVideoId };
  if (extra.source === MAC_BRIDGE_SOURCE) appProperties[SOURCE_PROP] = MAC_BRIDGE_SOURCE;
  const pub = String(extra.publishedAt || "");
  if (pub && Number.isFinite(Date.parse(pub))) appProperties.youtubePublishedAt = new Date(pub).toISOString();
  return { name: /\.mp4$/i.test(clean) ? clean : `${clean}.mp4`, parents: [setsFolderId()], mimeType: "video/mp4", appProperties };
}

export interface UploadSession { uploadUrl: string; name: string; folderId: string }
/**
 * Opens a Drive resumable upload session for a set the agent downloaded from Black Room's own YouTube channel.
 * The runner PUTs the bytes straight to the returned googleapis.com session URL (no gigabytes through Replit,
 * no Google token leaves the server). The session can only create this one file in the sets folder.
 */
export async function createSetUploadSession(input: { name: string; size: number; youtubeVideoId: string; source?: string; publishedAt?: string }, fetchImpl: typeof fetch = fetch): Promise<UploadSession> {
  const size = Number(input.size);
  if (!Number.isFinite(size) || size <= 0 || size > UPLOAD_MAX_BYTES) throw new Error("Tamaño de set inválido.");
  const metadata = agentUploadMetadata(input.name, String(input.youtubeVideoId || ""), { source: input.source, publishedAt: input.publishedAt });
  const d: any = await drive();
  const auth = d?.context?._options?.auth;
  if (!auth?.getAccessToken) throw new Error("Drive not configured: sin cliente OAuth para subir.");
  const { token } = await auth.getAccessToken();
  if (!token) throw new Error("Drive not connected: no se obtuvo access token.");
  const r = await fetchImpl("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,size", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8", "x-upload-content-type": "video/mp4", "x-upload-content-length": String(size) },
    body: JSON.stringify(metadata),
  });
  const uploadUrl = r.headers.get("location") || "";
  if (!r.ok || !/^https:\/\/www\.googleapis\.com\/upload\/drive\//.test(uploadUrl)) {
    const text = await r.text().catch(() => "");
    let data: any; try { data = JSON.parse(text); } catch { data = { error: { message: text.slice(0, 300) } }; }
    throw Object.assign(new Error(`Drive no abrió la sesión de subida (HTTP ${r.status}).`), { status: r.status, response: { status: r.status, data } });
  }
  return { uploadUrl, name: metadata.name, folderId: setsFolderId() };
}

export interface DriveSetsError { status: number; code: string; error: string; hint: string; upstream?: string }

/**
 * Turns Google/auth failures into an actionable error instead of a bare 502 "Bad Request".
 * A token-endpoint 400 (invalid_grant / invalid_client) surfaces from googleapis as just "Bad Request".
 */
export function classifyDriveSetsError(e: any): DriveSetsError {
  const msg = String(e?.message || "Drive error");
  const data = e?.response?.data;
  const upstreamCode = typeof data?.error === "string" ? data.error : data?.error?.status || data?.error?.errors?.[0]?.reason || "";
  const upstreamDesc = data?.error_description || data?.error?.message || "";
  const upstream = [upstreamCode, upstreamDesc].filter(Boolean).join(": ") || undefined;
  const status = Number(e?.status || e?.code || e?.response?.status) || 0;
  const url = String(e?.config?.url || e?.response?.config?.url || "");
  const text = `${msg} ${upstream || ""}`;
  const auth = "Reconecta Google Drive en /api/google-drive/auth, o renueva GOOGLE_DRIVE_REFRESH_TOKEN (Replit Secrets) con el mismo GOOGLE_CLIENT_ID/SECRET; si la app OAuth está en modo Testing el token caduca a los 7 días.";
  const reason = String(data?.error?.errors?.[0]?.reason || data?.error?.details?.[0]?.reason || "");
  if (e instanceof DriveScopeInsufficientError || /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(`${reason} ${text}`)) {
    return { status: 403, code: "drive_scope_insufficient", error: msg, hint: DRIVE_SCOPE_REAUTH_HINT, upstream };
  }
  if (/DEFAULT_USER_ID/.test(msg)) return { status: 500, code: "drive_system_user_missing", error: msg, hint: "Define DEFAULT_USER_ID en Replit Secrets.", upstream };
  if (/not configured|not connected|connector/i.test(msg)) return { status: 503, code: "drive_not_connected", error: msg, hint: auth, upstream };
  if (/invalid_grant|invalid_client|unauthorized_client|expired or revoked/i.test(text) || /oauth2|token/i.test(url) || status === 401) {
    return { status: 503, code: "drive_auth_failed", error: "Google rechazó las credenciales de Drive.", hint: auth, upstream: upstream || msg };
  }
  if (status === 403) return { status: 503, code: "drive_permission_denied", error: msg, hint: "La cuenta conectada no tiene acceso a la carpeta de sets; compártela con esa cuenta.", upstream };
  if (status === 404 || /File not found/i.test(text)) return { status: 503, code: "drive_folder_not_found", error: msg, hint: "BLACKROOM_SETS_DRIVE_FOLDER_ID debe ser el ID al final de la URL de la carpeta (drive.google.com/drive/folders/<ID>).", upstream };
  if (status === 400 || /Bad Request|Invalid Value/i.test(text)) return { status: 502, code: "drive_bad_request", error: msg, hint: `Drive devolvió 400. Si upstream está vacío suele ser el refresh del token (ver drive_auth_failed): ${auth} Revisa también BLACKROOM_SETS_DRIVE_FOLDER_ID.`, upstream };
  if (e instanceof NotAgentUploadError) return { status: 409, code: "drive_not_agent_upload", error: msg, hint: "Solo se mandan a la papelera las copias que subió el agente. Para los sets subidos a mano usa BLACKROOM_CLOUD_TRASH_PROCESSED=true.", upstream };
  if (/inválido|no está en la carpeta/i.test(msg)) return { status: 400, code: "drive_set_invalid", error: msg, hint: "Usa un ID listado por /social-hub-agent/drive/sets.", upstream };
  return { status: 502, code: "drive_error", error: msg, hint: "Error de Google Drive.", upstream };
}
