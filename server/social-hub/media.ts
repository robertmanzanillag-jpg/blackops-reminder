// Uploaded media for Social Hub posts. Stored in Postgres (Replit wipes local files on redeploy)
// and served from an unguessable URL so Meta/TikTok/YouTube can pull it.
// A video can weigh 200 MB and this server has 2 GB for everything: here a file only passes in pieces, in both directions.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Request, Response } from "express";

const MB = 1024 * 1024;
/** Never without a limit: a setting that is not a number, or that is out of range, does not open it. */
export function mediaMaxBytes(setting = process.env.SOCIAL_HUB_MEDIA_MAX_MB): number {
  const mb = Number(setting?.trim() || 200);
  return (Number.isFinite(mb) && mb >= 1 ? Math.min(mb, 300) : 200) * MB;
}
export const MEDIA_MAX_BYTES = mediaMaxBytes();
/** The most that is held in memory of one file. */
export const MEDIA_CHUNK_BYTES = MB;
const ALLOWED = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|quicktime|webm))$/;

export interface MediaHead { id: string; contentType: string; filename: string; bytes: number }
export interface MediaRow { id: string; contentType: string; filename: string; data: Buffer }
export interface MediaStore {
  /** Takes the file as it arrives. If it breaks half way, nothing is kept. Returns how much it weighs. */
  put(row: Omit<MediaHead, "bytes">, data: AsyncIterable<Buffer>): Promise<number>;
  head(id: string): Promise<MediaHead | null>;
  /** `length` bytes from `start`, and nothing else of the file. Null: it is not there any more. */
  slice(id: string, start: number, length: number): Promise<Buffer | null>;
  remove(id: string): Promise<void>;
}

/** In equal pieces, whatever size they arrive in. */
async function* pieces(data: AsyncIterable<Buffer>, size: number): AsyncGenerator<Buffer> {
  let held: Buffer[] = [], bytes = 0;
  for await (const chunk of data) for (let from = 0; from < chunk.length;) {
    const part = chunk.subarray(from, from + size - bytes);
    held.push(part); bytes += part.length; from += part.length;
    if (bytes === size) { yield Buffer.concat(held); held = []; bytes = 0; }
  }
  if (bytes) yield Buffer.concat(held);
}

export function postgresMediaStore(): MediaStore {
  let conn: Promise<{ db: any; sql: any }> | undefined;
  const connect = () => (conn ||= (async () => {
    const [{ db }, { sql }] = await Promise.all([import("../db"), import("drizzle-orm")]);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS social_hub_media (id text PRIMARY KEY, content_type text NOT NULL, filename text NOT NULL, bytes integer NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
    // Where a file waits, piece by piece, until it is whole. The database joins it, not this server.
    await db.execute(sql`CREATE TABLE IF NOT EXISTS social_hub_media_parts (upload uuid NOT NULL, n integer NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (upload, n))`);
    await db.execute(sql`DELETE FROM social_hub_media_parts WHERE created_at < now() - interval '1 day'`);
    return { db, sql };
  })().catch((e) => { conn = undefined; throw e; }));
  return {
    async put(r, data) {
      const { db, sql } = await connect(), upload = randomUUID();
      let n = 0, bytes = 0;
      try {
        for await (const piece of pieces(data, 4 * MEDIA_CHUNK_BYTES)) {
          await db.execute(sql`INSERT INTO social_hub_media_parts (upload, n, data) VALUES (${upload}, ${n++}, ${piece})`);
          bytes += piece.length;
        }
        await db.execute(sql`INSERT INTO social_hub_media (id, content_type, filename, bytes, data) SELECT ${r.id}, ${r.contentType}, ${r.filename}, ${bytes}::integer, coalesce(string_agg(data, ''::bytea ORDER BY n), ''::bytea) FROM social_hub_media_parts WHERE upload = ${upload}`);
      } finally { await db.execute(sql`DELETE FROM social_hub_media_parts WHERE upload = ${upload}`).catch(() => undefined); }
      return bytes;
    },
    async head(id) {
      const { db, sql } = await connect();
      const row = (await db.execute(sql`SELECT id, content_type, filename, octet_length(data) AS bytes FROM social_hub_media WHERE id = ${id}`)).rows?.[0];
      return row ? { id: row.id, contentType: row.content_type, filename: row.filename, bytes: Number(row.bytes) } : null;
    },
    async slice(id, start, length) {
      const { db, sql } = await connect();
      const row = (await db.execute(sql`SELECT substring(data from ${start + 1}::integer for ${length}::integer) AS part FROM social_hub_media WHERE id = ${id}`)).rows?.[0];
      return row ? Buffer.from(row.part) : null;
    },
    async remove(id) {
      const { db, sql } = await connect();
      await db.execute(sql`DELETE FROM social_hub_media WHERE id = ${id}`);
    },
  };
}

export function memoryMediaStore(): MediaStore {
  const m = new Map<string, MediaRow>();
  return {
    async put(r, data) { const all: Buffer[] = []; for await (const part of data) all.push(part); const row = { ...r, data: Buffer.concat(all) }; m.set(r.id, row); return row.data.length; },
    async head(id) { const row = m.get(id); return row ? { id, contentType: row.contentType, filename: row.filename, bytes: row.data.length } : null; },
    async slice(id, start, length) { return m.get(id)?.data.subarray(start, start + length) ?? null; },
    async remove(id) { m.delete(id); },
  };
}

/** The file from one byte to another, in pieces. It fails if it goes away half way: a cut file is never taken for a whole one. */
export async function* readMedia(store: MediaStore, head: Pick<MediaHead, "id" | "bytes">, start = 0, end = head.bytes - 1): AsyncGenerator<Buffer> {
  for (let at = start; at <= end;) {
    const part = await store.slice(head.id, at, Math.min(MEDIA_CHUNK_BYTES, end - at + 1));
    if (!part?.length) throw new Error("SOCIAL_HUB_MEDIA_GONE");
    yield part;
    at += part.length;
  }
}
export async function mediaSha256(store: MediaStore, head: MediaHead): Promise<string> {
  const hash = createHash("sha256");
  for await (const part of readMedia(store, head)) hash.update(part);
  return hash.digest("hex");
}

export class MediaRejected extends Error {}
const tooBig = () => new MediaRejected(`El archivo pasa de ${Math.round(MEDIA_MAX_BYTES / MB)} MB.`);

export async function saveUpload(store: MediaStore, data: Buffer | AsyncIterable<Buffer>, contentType: string, filename: string, maxBytes = MEDIA_MAX_BYTES): Promise<{ id: string; kind: "image" | "video"; bytes: number }> {
  const type = (contentType || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED.test(type)) throw new MediaRejected("Formato no permitido. Usa JPG, PNG, WEBP, GIF, MP4, MOV o WEBM.");
  const ext = type.split("/")[1].replace("quicktime", "mov").replace("jpeg", "jpg");
  const id = `${randomBytes(18).toString("base64url")}.${ext}`;
  const counted = async function* () {
    let bytes = 0;
    for await (const part of Buffer.isBuffer(data) ? [data] : data) {
      bytes += part.length;
      if (bytes > maxBytes) throw tooBig();
      yield part;
    }
    if (!bytes) throw new MediaRejected("El archivo está vacío.");
  };
  const bytes = await store.put({ id, contentType: type, filename: filename.slice(0, 200) || id }, counted());
  return { id, kind: type.startsWith("video/") ? "video" : "image", bytes };
}

/** Refusing it half way must not cut the line: the answer has to get there. */
export const arriving = (req: Request) => req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>;
/** What is left of a refused file is thrown away as it arrives. */
export async function upload<T>(req: Request, work: () => Promise<T>): Promise<T> {
  if (Number(req.headers["content-length"] ?? 0) > MEDIA_MAX_BYTES) { req.resume(); throw tooBig(); }
  try { return await work(); } finally { req.resume(); }
}
let holding = false;
/** For what is still held whole in memory (a song): one at a time, in the whole server. Files that go to the database as they arrive
 * need no turn, and must not have one: the workers that bring them do not try again. */
export async function oneUpload<T>(req: Request, work: () => Promise<T>): Promise<T> {
  if (holding) { req.resume(); throw new MediaRejected("Se está subiendo otro archivo. Espera a que termine y prueba otra vez."); }
  holding = true;
  try { return await upload(req, work); } finally { holding = false; }
}
/** The body of the request goes to the database as it arrives. */
export const receiveUpload = (store: MediaStore, req: Request, filename: string) => upload(req, async () => {
  // Another reader already took the body (a JSON, for example): it is not a file.
  if (req.readableEnded) throw new MediaRejected("El archivo está vacío.");
  return saveUpload(store, arriving(req), String(req.headers["content-type"] ?? ""), filename);
});

/** Which bytes were asked for. Null: that stretch does not exist. */
export function mediaRange(total: number, range?: string): { status: 200 | 206; start: number; end: number } | null {
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!m || (!m[1] && !m[2])) return { status: 200, start: 0, end: total - 1 };
  const start = Math.max(0, m[1] ? Number(m[1]) : total - Number(m[2])), end = Math.min(total - 1, m[1] && m[2] ? Number(m[2]) : total - 1);
  return start > end ? null : { status: 206, start, end };
}
/** Until what was written has left, or whoever asked is gone. It leaves no listener behind: a big file waits hundreds of times. */
const drained = (res: Response) => new Promise<void>((resolve) => {
  const done = () => { res.off("drain", done); res.off("close", done); resolve(); };
  res.on("drain", done); res.on("close", done);
});
/** Answers with the stretch that was asked for, and reads only that. A HEAD reads nothing of the file. */
export async function sendMedia(store: MediaStore, id: string, req: Request, res: Response): Promise<void> {
  const head = await store.head(id);
  if (!head) return void res.status(404).end();
  const asked = mediaRange(head.bytes, req.headers.range);
  res.set({ "Content-Type": head.contentType, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" });
  if (!asked) return void res.status(416).set({ "Content-Range": `bytes */${head.bytes}` }).end();
  res.status(asked.status).set({ "Content-Length": String(asked.end - asked.start + 1), ...(asked.status === 206 ? { "Content-Range": `bytes ${asked.start}-${asked.end}/${head.bytes}` } : {}) });
  if (req.method === "HEAD") return void res.end();
  try {
    for await (const part of readMedia(store, head, asked.start, asked.end)) {
      if (res.destroyed) return;
      // The next piece is read only when this one has left.
      if (!res.write(part)) await drained(res);
    }
    res.end();
  } catch { res.destroy(); } // the length was already promised: a cut is the only honest answer
}
