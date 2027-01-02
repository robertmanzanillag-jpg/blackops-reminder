// The web door of "Redes KONG": the owner signed in and nobody else. Every yes comes with the mark of what he was looking at.
import express, { type Express, type Request, type Response } from "express";
import { z } from "zod";
import { isKongDay, KONG_FORMATS, KONG_SOCIAL_NETWORKS, kongDay, kongMonday } from "@shared/kong-social";
import { addKongClip, addKongSong, approveKongItems, changeKongFormats, editKongItem, judgeKongClip, kongClubNames, kongComingDjs, kongReport, kongSocialEnabled, kongTiktokList, kongWeekView, linkKongByHand, orderKongAuto, markKongByHand, rejectKongItem, uploadKongClip, type KongDeps } from "./kong-social";
import { configuredKongSocial } from "./kong-social-runtime";
import { kongItem, KongSocialError } from "./kong-social-store";
import { arriving, MediaRejected, oneUpload, upload } from "./social-hub/media";
import { isAllowedRequestOrigin } from "./request-origin";
import { getAuthenticatedCurrentUserId, getSystemUserId } from "./user-context";

const mark = z.string().regex(/^[0-9a-f]{64}$/);
const approve = z.object({ ids: z.array(z.string().uuid()).min(1).max(200), hashes: z.array(mark).min(1).max(200) }).strict();
const edit = z.object({ hash: mark, caption: z.string().max(5000), hashtags: z.array(z.string().max(60)).max(30), slotAt: z.string().datetime({ offset: true }), networks: z.array(z.enum(KONG_SOCIAL_NETWORKS)).max(4), youtubeTitle: z.string().max(300).nullish() }).strict();

export function registerKongSocialRoutes(app: Pick<Express, "get" | "post">, options: { env?: NodeJS.ProcessEnv; deps?: () => Promise<KongDeps>; user?: (req: Request) => string | null; owner?: () => string; sameOrigin?: (req: Request) => boolean } = {}) {
  const env = options.env ?? process.env, open = options.deps ?? (() => configuredKongSocial(env)), user = options.user ?? getAuthenticatedCurrentUserId, system = options.owner ?? getSystemUserId;
  const same = options.sameOrigin ?? ((req: Request) => { const origin = req.get("origin"); return !!origin && isAllowedRequestOrigin({ protocol: req.protocol, host: req.get("host") }, origin); });
  const door = (method: "get" | "post", path: string, work: (req: Request, deps: KongDeps) => Promise<unknown>, off?: (req: Request) => unknown, type = "application/json") => app[method](`/api/kong-social${path}`, async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store"); const no = (status: number, error: string, problems?: string[]) => res.status(status).json({ error, ...(problems?.length ? { problems } : {}) });
    try {
      const who = user(req); if (!who) return no(401, "Entra con tu cuenta."); if (who !== system()) return no(403, "Solo el dueño puede ver y aprobar las redes de KONG.");
      // A tap in this app and not in a page that somebody else made.
      if (method === "post" && (!same(req) || !req.is(type))) return no(403, "Ese pedido no vino de la oficina.");
      if (!kongSocialEnabled(env)) return off ? res.json(off(req)) : no(503, "Redes KONG está apagado en este servidor.");
      return res.json(await work(req, await open()));
    } catch (error) { if (error instanceof KongSocialError) return no(error.status, error.message, error.problems); if (error instanceof MediaRejected) return no(400, error.message); if (error instanceof z.ZodError) return no(400, "Falta algo o no tiene la forma correcta."); if ((error as { code?: string })?.code === "23505") return no(409, "Ese hueco ya está ocupado."); return no(503, "No pude leer o guardar ahora. Prueba otra vez."); }
  });
  const id = (req: Request) => String(req.params.id), monday = (req: Request) => { const asked = req.query.weekOf; if (asked === undefined || asked === "") return undefined; if (!isKongDay(asked)) throw new KongSocialError(400, "Esa semana no existe."); return kongMonday(asked); }, today = (req: Request) => { const asked = req.query.day; if (asked === undefined || asked === "") return undefined; if (!isKongDay(asked)) throw new KongSocialError(400, "Ese día no existe."); return asked; };

  /** Only whether it is on, for the button of the office. */
  door("get", "/enabled", async () => ({ enabled: true }), () => ({ enabled: false }));
  door("get", "/week", (req, deps) => kongWeekView(deps, monday(req)), req => ({ enabled: false, weekOf: monday(req) ?? kongMonday(kongDay(Date.now())), items: [], accounts: [], missing: [] }));
  door("get", "/report", (req, deps) => kongReport(deps, today(req)), req => ({ day: today(req) ?? kongDay(Date.now()), generatedAt: null, published: null, results: null, waiting: null, failures: null, scouts: { written: null, replies: null } }));
  door("post", "/approve", async (req, deps) => { const { ids, hashes } = approve.parse(req.body), done = await approveKongItems(deps, ids, hashes); return { items: done.rows.map(row => kongItem(row)), approved: done.approved, changed: done.changed }; });
  door("post", "/items/:id", async (req, deps) => ({ item: kongItem(await editKongItem(deps, id(req), edit.parse(req.body))) }));
  door("post", "/items/:id/reject", async (req, deps) => ({ item: kongItem(await rejectKongItem(deps, id(req), z.object({ hash: mark }).strict().parse(req.body).hash)) }));
  for (const network of ["tiktok", "instagram"] as const) door("post", `/items/:id/${network}-scheduled`, async (req, deps) => { const input = z.object({ hash: mark, scheduled: z.boolean() }).strict().parse(req.body); return { item: kongItem(await markKongByHand(deps, id(req), network, input.hash, input.scheduled)) }; });
  for (const network of ["tiktok", "instagram"] as const) door("post", `/items/:id/${network}-link`, async (req, deps) => { const input = z.object({ hash: mark, url: z.string().trim().min(8).max(500).nullable() }).strict().parse(req.body); return { item: kongItem(await linkKongByHand(deps, id(req), network, input.hash, input.url)) }; });
  // He asked for another kind of video in pieces that still wait for him.
  door("post", "/formats", async (req, deps) => { const { changes } = z.object({ changes: z.array(z.object({ id: z.string().uuid(), hash: mark, format: z.enum(KONG_FORMATS) }).strict()).min(1).max(60) }).strict().parse(req.body), done = await changeKongFormats(deps, changes); return { items: done.rows.map(row => kongItem(row)), changed: done.changed }; });
  // "Publicar solo" and "Parar todo": his own session in this app. A call that brings a key is a machine, whoever it says it is.
  const his = (req: Request) => { if (req.get("authorization")) throw new KongSocialError(400, "Eso solo se cambia en la pantalla, con tu sesión."); return user(req)!; };
  door("post", "/auto", async (req, deps) => orderKongAuto(deps, z.object({ on: z.boolean() }).strict().parse(req.body).on ? "on" : "off", his(req)));
  door("post", "/stop", async (req, deps) => { z.object({}).strict().parse(req.body); return orderKongAuto(deps, "stop", his(req)); });
  door("get", "/tiktok", (_req, deps) => kongTiktokList(deps), () => ({ items: [] }));
  // The names of the songs to look for inside TikTok and Instagram: his private list, kept in the database and never in the code.
  const names = z.object({ songs: z.array(z.object({ dj: z.string().trim().min(1).max(80).nullable(), song: z.string().trim().min(1).max(200).nullable(), search_text: z.string().trim().min(1).max(200).nullable() })).min(1).max(500) });
  door("get", "/song-names", async (_req, deps) => ({ songs: await deps.store.songNames() }));
  door("post", "/song-names", async (req, deps) => { await deps.store.saveSongNames(names.parse(req.body).songs.flatMap(row => row.dj && row.song ? [{ dj: row.dj, title: row.song, searchText: row.search_text ?? `${row.dj} ${row.song}` }] : [])); return { songs: await deps.store.songNames() }; });
  const body = (req: Request, limit: number, tooBig: string) => new Promise<Buffer>((resolve, reject) => express.raw({ type: () => true, limit })(req, req.res!, error => error ? reject(new KongSocialError(400, tooBig)) : resolve(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0))));
  const songs = async (deps: KongDeps) => ({ songs: await deps.store.songs(), djs: await kongComingDjs(deps) });
  door("get", "/songs", (_req, deps) => songs(deps));
  // The song itself, as a file: POST /songs?dj=Name&start=30. It is never given back to the web. The body is read only for the owner.
  door("post", "/songs", async (req, deps) => { const input = z.object({ dj: z.string().trim().min(1).max(60), start: z.coerce.number().min(0).max(3600).default(0) }).parse(req.query);
    await oneUpload(req, async () => addKongSong(deps, input.dj, input.start, await body(req, 60 * 1_048_576, "El archivo pasa de 60 MB o llegó cortado."))); return songs(deps); }, undefined, "audio/*");
  const clips = async (deps: KongDeps) => ({ clips: (await deps.store.everyClip()).map(({ id: clip, venue, mediaId, createdAt, state, general }) => ({ id: clip, venue, general: !!general, url: `/social-hub-media/${mediaId}`, createdAt, state })), venues: await kongClubNames(deps) });
  door("get", "/clips", (_req, deps) => clips(deps));
  door("post", "/clips", async (req, deps) => { const input = z.object({ url: z.string().max(300), venue: z.string().trim().min(2).max(80), ownerLooked: z.literal(true), general: z.boolean().optional() }).strict().parse(req.body); await addKongClip(deps, input.url, input.venue, input.general); return clips(deps); });
  // His own videos from the screen: POST /clips/upload?venue=Name with the file as the body, and then his answer. With general=1 it is of no event: `venue` is then where it was filmed, whatever its name, and only he reads it.
  door("post", "/clips/upload", async (req, deps) => { const { venue, general } = z.object({ venue: z.string().trim().min(2).max(80), general: z.enum(["0", "1"]).optional() }).parse(req.query); await upload(req, () => uploadKongClip(deps, venue, String(req.get("content-type")), "video-del-dueno", arriving(req), general === "1")); return clips(deps); }, undefined, "video/*");
  door("post", "/clips/:id", async (req, deps) => { const { use } = z.union([z.object({ use: z.literal(true), ownerLooked: z.literal(true) }).strict(), z.object({ use: z.literal(false) }).strict()]).parse(req.body), late = await judgeKongClip(deps, id(req), use); return { ...await clips(deps), late }; });
}
