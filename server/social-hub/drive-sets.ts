// Black Room "Sets para clips" Drive folder, exposed to the cloud clip worker through the agent API.
// Every call re-checks that the file sits directly in the configured folder, so the token can't reach other Drive files.
import type { Response } from "express";
import { getDriveClient } from "../google-drive";
import { getSystemUserId } from "../user-context";

export const DEFAULT_SETS_FOLDER_ID = "1O8IqLFcD5RKRuOlH9CSXOx839mdXcIaM";
export const setsFolderId = () => (process.env.BLACKROOM_SETS_DRIVE_FOLDER_ID || DEFAULT_SETS_FOLDER_ID).trim();
const ID = /^[A-Za-z0-9_-]{10,128}$/;

export interface SetVideo { id: string; name: string; size: number | null; createdTime: string | null }

async function drive() { return getDriveClient(getSystemUserId()); }

export async function listSetVideos(): Promise<SetVideo[]> {
  const d: any = await drive();
  const out: SetVideo[] = [];
  let pageToken: string | undefined;
  do {
    const r = await d.files.list({
      q: `'${setsFolderId()}' in parents and trashed = false and mimeType contains 'video/'`,
      fields: "nextPageToken, files(id, name, size, createdTime)", pageSize: 200, pageToken,
      supportsAllDrives: true, includeItemsFromAllDrives: true,
    });
    for (const f of r.data.files ?? []) out.push({ id: f.id, name: f.name, size: f.size ? Number(f.size) : null, createdTime: f.createdTime ?? null });
    pageToken = r.data.nextPageToken || undefined;
  } while (pageToken);
  return out;
}

async function assertInFolder(d: any, id: string) {
  if (!ID.test(id)) throw new Error("ID de Drive inválido.");
  const m = await d.files.get({ fileId: id, fields: "id, name, size, mimeType, parents, trashed", supportsAllDrives: true });
  if (!(m.data.parents ?? []).includes(setsFolderId()) || !String(m.data.mimeType || "").startsWith("video/")) throw new Error("El archivo no está en la carpeta de sets.");
  return m.data;
}

export async function streamSetVideo(id: string, res: Response): Promise<void> {
  const d: any = await drive();
  const meta = await assertInFolder(d, id);
  const r = await d.files.get({ fileId: id, alt: "media", supportsAllDrives: true }, { responseType: "stream" });
  res.setHeader("Content-Type", meta.mimeType || "video/mp4");
  if (meta.size) res.setHeader("Content-Length", String(meta.size));
  await new Promise<void>((resolve, reject) => { r.data.on("error", reject); res.on("close", resolve); r.data.pipe(res); });
}

/** Moves the set to Drive trash (recoverable for 30 days). */
export async function trashSetVideo(id: string): Promise<{ id: string; trashed: true }> {
  const d: any = await drive();
  await assertInFolder(d, id);
  await d.files.update({ fileId: id, requestBody: { trashed: true }, supportsAllDrives: true });
  return { id, trashed: true };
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
  if (/DEFAULT_USER_ID/.test(msg)) return { status: 500, code: "drive_system_user_missing", error: msg, hint: "Define DEFAULT_USER_ID en Replit Secrets.", upstream };
  if (/not configured|not connected|connector/i.test(msg)) return { status: 503, code: "drive_not_connected", error: msg, hint: auth, upstream };
  if (/invalid_grant|invalid_client|unauthorized_client|expired or revoked/i.test(text) || /oauth2|token/i.test(url) || status === 401) {
    return { status: 503, code: "drive_auth_failed", error: "Google rechazó las credenciales de Drive.", hint: auth, upstream: upstream || msg };
  }
  if (status === 403) return { status: 503, code: "drive_permission_denied", error: msg, hint: "La cuenta conectada no tiene acceso a la carpeta de sets; compártela con esa cuenta.", upstream };
  if (status === 404 || /File not found/i.test(text)) return { status: 503, code: "drive_folder_not_found", error: msg, hint: "BLACKROOM_SETS_DRIVE_FOLDER_ID debe ser el ID al final de la URL de la carpeta (drive.google.com/drive/folders/<ID>).", upstream };
  if (status === 400 || /Bad Request|Invalid Value/i.test(text)) return { status: 502, code: "drive_bad_request", error: msg, hint: `Drive devolvió 400. Si upstream está vacío suele ser el refresh del token (ver drive_auth_failed): ${auth} Revisa también BLACKROOM_SETS_DRIVE_FOLDER_ID.`, upstream };
  if (/inválido|no está en la carpeta/i.test(msg)) return { status: 400, code: "drive_set_invalid", error: msg, hint: "Usa un ID listado por /social-hub-agent/drive/sets.", upstream };
  return { status: 502, code: "drive_error", error: msg, hint: "Error de Google Drive.", upstream };
}
