import { useEffect, useMemo, useRef, useState } from "react";
import { canOpenSocialResult } from "@shared/metricool-offline.mjs";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeft, BarChart3, CalendarDays, Check, ChevronLeft, ChevronRight, Clock, Link2, Loader2, Megaphone, Plus, Send, Upload, X } from "lucide-react";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { NETWORK_CAPABILITIES, SOCIAL_NETWORKS, type SocialMediaKind, type SocialNetwork, type SocialPost } from "@shared/social-hub";

type Connections = {
  apps: Record<SocialNetwork, { ready: boolean; needs: string[] }>;
  connected: Array<{ network: SocialNetwork; accountId: string; label: string; connectedAt: string; expiresAt?: string }>;
  storage?: { backend: string; lastWriteError: { message: string } | null };
};
type Networks = { publishingEnabled: boolean };
type Analytics = {
  byNetwork: Record<string, { posts: number; views: number; likes: number; comments: number; shares: number; engagement: number }>;
  topPosts: Array<{ network: SocialNetwork; externalId: string; engagement: number; views: number }>;
};

const NETWORK_LABEL: Record<SocialNetwork, string> = {
  facebook: "Facebook", instagram: "Instagram", threads: "Threads", tiktok: "TikTok",
  youtube: "YouTube", x: "X", linkedin: "LinkedIn", reddit: "Reddit",
};
const NETWORK_COLOR: Record<SocialNetwork, string> = {
  facebook: "bg-blue-500/15 text-blue-100 border-blue-300/30",
  instagram: "bg-pink-500/15 text-pink-100 border-pink-300/30",
  threads: "bg-zinc-500/15 text-zinc-100 border-zinc-300/30",
  tiktok: "bg-cyan-500/15 text-cyan-100 border-cyan-300/30",
  youtube: "bg-red-500/15 text-red-100 border-red-300/30",
  x: "bg-zinc-500/15 text-zinc-100 border-zinc-300/30",
  linkedin: "bg-sky-500/15 text-sky-100 border-sky-300/30",
  reddit: "bg-orange-500/15 text-orange-100 border-orange-300/30",
};
const STATUS: Record<SocialPost["status"], { label: string; cls: string }> = {
  draft: { label: "Borrador", cls: "border-zinc-300/30 text-zinc-200" },
  pending_approval: { label: "Por aprobar", cls: "border-amber-300/40 bg-amber-500/10 text-amber-100" },
  scheduled: { label: "Programado", cls: "border-violet-300/40 bg-violet-500/10 text-violet-100" },
  publishing: { label: "Publicando", cls: "border-cyan-300/40 bg-cyan-500/10 text-cyan-100" },
  published: { label: "Publicado", cls: "border-emerald-300/40 bg-emerald-500/10 text-emerald-100" },
  partially_published: { label: "Parcial", cls: "border-amber-300/40 bg-amber-500/10 text-amber-100" },
  draft_sent: { label: "Borrador enviado", cls: "border-sky-300/40 bg-sky-500/10 text-sky-100" },
  failed: { label: "Falló", cls: "border-red-300/40 bg-red-500/10 text-red-100" },
  cancelled: { label: "Cancelado", cls: "border-zinc-300/20 text-zinc-400" },
};
const BRANDS = ["blackroom", "kong", "miami-news", "ny-news", "personal"];

/** Some network surely did not get it. What is unconfirmed is never asked again. */
const canAskAgain = (p: SocialPost) => p.results.some((r) => r.status !== "published" && r.status !== "draft" && !r.unconfirmed);
const fmt = (iso: string) => new Date(iso).toLocaleString("es", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const refresh = () => {
  queryClient.invalidateQueries({ queryKey: ["/api/social-hub/posts"] });
  queryClient.invalidateQueries({ queryKey: ["/api/social-hub/connections"] });
};
async function errorText(e: unknown) {
  const m = e instanceof Error ? e.message : String(e);
  try { const j = JSON.parse(m.replace(/^\d+:\s*/, "")); return j.problems?.join(" ") || j.error || m; } catch { return m; }
}

export default function SocialHubPage() {
  const connections = useQuery<Connections>({ queryKey: ["/api/social-hub/connections"] });
  const networks = useQuery<Networks>({ queryKey: ["/api/social-hub/networks"] });
  const posts = useQuery<SocialPost[]>({ queryKey: ["/api/social-hub/posts"] });
  const analytics = useQuery<Analytics>({ queryKey: ["/api/social-hub/analytics"] });

  const accounts = connections.data?.connected ?? [];
  const publishingOn = networks.data?.publishingEnabled ?? false;
  const [presetAt, setPresetAt] = useState<{ value: string; n: number } | null>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const pickSlot = (local: string) => {
    setPresetAt((p) => ({ value: local, n: (p?.n ?? 0) + 1 }));
    composerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="min-h-screen bg-[#03060b] text-white">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_top,rgba(167,139,250,0.16),transparent_35%)]" />
      <main className="relative mx-auto max-w-6xl px-4 py-6 md:px-8">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5">
          <div className="flex items-center gap-3">
            <Link href="/tools">
              <Button variant="ghost" size="icon" data-testid="button-back-tools"><ArrowLeft className="h-5 w-5" /></Button>
            </Link>
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-violet-200/25 bg-violet-300/10">
              <Megaphone className="h-6 w-6 text-violet-100" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.22em] text-violet-200">Social Hub</p>
              <h1 className="text-2xl font-semibold">Publicar en todas tus redes</h1>
            </div>
          </div>
          <Badge variant="outline" className={cn("md:mr-28", publishingOn ? "border-emerald-300/40 text-emerald-100" : "border-amber-300/40 text-amber-100")} data-testid="badge-publishing">
            {publishingOn ? "Publicación externa: activa" : "Publicación externa: apagada"}
          </Badge>
        </header>

        {connections.data?.storage?.lastWriteError && (
          <div className="mb-4 rounded-xl border border-red-300/40 bg-red-500/10 p-3 text-sm text-red-100" data-testid="alert-storage">
            No se pudo guardar en la base de datos: {connections.data.storage.lastWriteError.message}
          </div>
        )}

        <AccountsCard data={connections.data} loading={connections.isLoading} />
        <div className="my-5">
          <WeekCalendar posts={posts.data ?? []} onPick={pickSlot} />
        </div>
        <div className="grid gap-5 lg:grid-cols-[1.1fr_0.9fr]">
          <div ref={composerRef}><Composer accounts={accounts} presetAt={presetAt} /></div>
          <div className="space-y-5">
            <QueueCard posts={posts.data ?? []} loading={posts.isLoading} publishingOn={publishingOn} />
            <AnalyticsCard data={analytics.data} />
          </div>
        </div>
      </main>
    </div>
  );
}

function AccountsCard({ data, loading }: { data?: Connections; loading: boolean }) {
  return (
    <Card className="border-white/10 bg-[#080d18]/88">
      <CardHeader><CardTitle className="flex items-center gap-2 text-white"><Link2 className="h-5 w-5 text-violet-200" />Cuentas conectadas</CardTitle></CardHeader>
      <CardContent>
        {loading ? <Loader2 className="h-5 w-5 animate-spin text-zinc-400" /> : (
          <>
            <div className="mb-4 flex flex-wrap gap-2" data-testid="list-connected">
              {(data?.connected ?? []).length === 0 && <p className="text-sm text-zinc-400">Todavía no hay cuentas conectadas.</p>}
              {(data?.connected ?? []).map((a) => (
                <span key={a.network + a.accountId} className={cn("rounded-full border px-3 py-1 text-sm", NETWORK_COLOR[a.network])}>
                  {NETWORK_LABEL[a.network]} · {a.label}
                  {a.network === "facebook" && <span className="ml-1 text-xs opacity-70" data-testid={`text-page-id-${a.accountId}`}>página {a.accountId}</span>}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              {SOCIAL_NETWORKS.filter((n) => n !== "instagram").map((n) => {
                const ready = data?.apps?.[n]?.ready;
                return ready ? (
                  <a key={n} href={`/api/social-hub/oauth/start/${n}`} data-testid={`button-connect-${n}`}>
                    <Button size="sm" variant="outline" className="border-white/15 bg-black/40 text-white hover:bg-white/10">
                      Conectar {n === "facebook" ? "Facebook + Instagram" : NETWORK_LABEL[n]}
                    </Button>
                  </a>
                ) : (
                  <Button key={n} size="sm" variant="outline" disabled className="border-white/10 text-zinc-500" title={`Falta: ${data?.apps?.[n]?.needs.join(", ")}`}>
                    {NETWORK_LABEL[n]} (sin app)
                  </Button>
                );
              })}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

type Uploaded = { url: string; kind: "image" | "video"; name: string; preview: string };

function Composer({ accounts, presetAt }: { accounts: Connections["connected"]; presetAt: { value: string; n: number } | null }) {
  const [brand, setBrand] = useState("kong");
  const [caption, setCaption] = useState("");
  const [mediaKind, setMediaKind] = useState<SocialMediaKind>("none");
  const [mediaUrls, setMediaUrls] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [when, setWhen] = useState<"best" | "custom">("best");
  const [at, setAt] = useState("");
  const [title, setTitle] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [files, setFiles] = useState<Uploaded[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => { if (presetAt) { setWhen("custom"); setAt(presetAt.value); } }, [presetAt]);
  useEffect(() => {
    if (!files.length) return;
    setMediaKind(files.length > 1 ? "carousel" : files[0].kind);
    setMediaUrls(files.map((f) => f.url).join("\n"));
  }, [files]);

  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading(true); setMsg(null);
    try {
      const added: Uploaded[] = [];
      for (const file of Array.from(list)) {
        const res = await fetch("/api/social-hub/media", { method: "POST", credentials: "include", headers: { "Content-Type": file.type || "application/octet-stream", "X-Filename": encodeURIComponent(file.name) }, body: file });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || `No se pudo subir ${file.name}`);
        added.push({ url: j.url, kind: j.kind, name: file.name, preview: URL.createObjectURL(file) });
      }
      setFiles((f) => [...f, ...added]);
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };
  const removeFile = (url: string) => setFiles((f) => { const next = f.filter((x) => x.url !== url); if (!next.length) { setMediaKind("none"); setMediaUrls(""); } return next; });

  const chosen = accounts.filter((a) => selected.includes(a.network + ":" + a.accountId));
  const limit = chosen.length ? Math.min(...chosen.map((a) => NETWORK_CAPABILITIES[a.network].maxCaptionChars)) : null;

  const create = useMutation({
    mutationFn: async () => {
      const urls = mediaUrls.split(/\s+/).map((s) => s.trim()).filter(Boolean);
      const body = {
        brand, caption, mediaKind, mediaUrls: mediaKind === "none" ? [] : urls,
        targets: chosen.map((a) => ({ network: a.network, accountId: a.accountId, options: a.network === "youtube" || a.network === "reddit" ? { title } : undefined })),
        publishAt: when === "best" ? "best" : new Date(at).toISOString(),
      };
      return (await apiRequest("POST", "/api/social-hub/posts", body)).json();
    },
    onSuccess: (p: SocialPost) => { setMsg({ ok: true, text: `Programado para ${fmt(p.publishAt)}.` }); setCaption(""); setMediaUrls(""); setFiles([]); setMediaKind("none"); refresh(); },
    onError: async (e) => setMsg({ ok: false, text: await errorText(e) }),
  });

  const toggle = (key: string) => setSelected((s) => (s.includes(key) ? s.filter((x) => x !== key) : [...s, key]));

  return (
    <Card className="border-white/10 bg-[#080d18]/88">
      <CardHeader><CardTitle className="flex items-center gap-2 text-white"><Send className="h-5 w-5 text-violet-200" />Nuevo post</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <div>
          <p className="mb-2 text-xs uppercase tracking-[0.18em] text-zinc-500">Dónde publicar</p>
          <div className="flex flex-wrap gap-2">
            {accounts.map((a) => {
              const key = a.network + ":" + a.accountId;
              const on = selected.includes(key);
              return (
                <button key={key} type="button" onClick={() => toggle(key)} data-testid={`toggle-account-${a.network}-${a.accountId}`}
                  className={cn("rounded-full border px-3 py-1 text-sm transition", on ? NETWORK_COLOR[a.network] : "border-white/10 text-zinc-400 hover:text-white")}>
                  {on && <Check className="mr-1 inline h-3 w-3" />}{NETWORK_LABEL[a.network]} · {a.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm text-zinc-400">Marca
            <select value={brand} onChange={(e) => setBrand(e.target.value)} className="mt-1 w-full rounded-md border border-white/15 bg-black/40 p-2 text-white" data-testid="select-brand">
              {BRANDS.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </label>
          <label className="text-sm text-zinc-400">Tipo
            <select value={mediaKind} onChange={(e) => setMediaKind(e.target.value as SocialMediaKind)} className="mt-1 w-full rounded-md border border-white/15 bg-black/40 p-2 text-white" data-testid="select-media-kind">
              <option value="none">Solo texto</option><option value="image">Imagen</option><option value="video">Video</option><option value="carousel">Carrusel</option>
            </select>
          </label>
        </div>

        <div>
          <Textarea value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Texto del post" rows={4} className="border-white/15 bg-black/40 text-white" data-testid="input-caption" />
          {limit !== null && <p className={cn("mt-1 text-xs", caption.length > limit ? "text-red-300" : "text-zinc-500")}>{caption.length} / {limit}</p>}
        </div>

        <div className="space-y-2">
          <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm" multiple className="hidden" onChange={(e) => upload(e.target.files)} data-testid="input-file" />
          <Button type="button" variant="outline" size="sm" disabled={uploading} onClick={() => fileInput.current?.click()} className="border-white/15 bg-black/40 text-white hover:bg-white/10" data-testid="button-upload">
            {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}{uploading ? "Subiendo…" : "Subir foto o video"}
          </Button>
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2" data-testid="list-uploads">
              {files.map((f) => (
                <div key={f.url} className="relative h-20 w-20 overflow-hidden rounded-lg border border-white/15 bg-black">
                  {f.kind === "image" ? <img src={f.preview} alt={f.name} className="h-full w-full object-cover" /> : <video src={f.preview} className="h-full w-full object-cover" muted />}
                  <button type="button" onClick={() => removeFile(f.url)} className="absolute right-1 top-1 rounded-full bg-black/70 p-0.5" aria-label="Quitar" data-testid="button-remove-upload"><X className="h-3 w-3" /></button>
                </div>
              ))}
            </div>
          )}
          {mediaKind !== "none" && files.length === 0 && (
            <Textarea value={mediaUrls} onChange={(e) => setMediaUrls(e.target.value)} placeholder="…o pega la URL pública del archivo (una por línea en carrusel)" rows={2} className="border-white/15 bg-black/40 text-white" data-testid="input-media-urls" />
          )}
        </div>
        {chosen.some((a) => a.network === "youtube" || a.network === "reddit") && (
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Título (YouTube / Reddit)" className="border-white/15 bg-black/40 text-white" data-testid="input-title" />
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant={when === "best" ? "default" : "outline"} onClick={() => setWhen("best")} data-testid="button-when-best">Mejor hora</Button>
          <Button size="sm" variant={when === "custom" ? "default" : "outline"} onClick={() => setWhen("custom")} data-testid="button-when-custom">Elegir hora</Button>
          {when === "custom" && <Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className="w-auto border-white/15 bg-black/40 text-white" data-testid="input-publish-at" />}
        </div>

        <Button className="w-full" disabled={create.isPending || !chosen.length || !caption.trim() || (when === "custom" && !at)} onClick={() => { setMsg(null); create.mutate(); }} data-testid="button-schedule">
          {create.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Clock className="mr-2 h-4 w-4" />}Programar
        </Button>
        {msg && <p className={cn("text-sm", msg.ok ? "text-emerald-300" : "text-red-300")} data-testid="text-composer-result">{msg.text}</p>}
      </CardContent>
    </Card>
  );
}

function QueueCard({ posts, loading, publishingOn }: { posts: SocialPost[]; loading: boolean; publishingOn: boolean }) {
  const [err, setErr] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: async ({ id, action, publishAt }: { id: string; action: "approve" | "cancel" | "publish-now" | "reschedule"; publishAt?: string }) => (await apiRequest("POST", `/api/social-hub/posts/${id}/${action}`, publishAt ? { publishAt } : undefined)).json(),
    onSuccess: () => { setErr(null); refresh(); },
    onError: async (e) => setErr(await errorText(e)),
  });
  const [moveTo, setMoveTo] = useState<Record<string, string>>({});
  // What waits for the owner goes first: an old post would fall out of the list.
  const visible = [...posts].filter((p) => p.status !== "cancelled").sort((a, b) => Number(Boolean(b.held)) - Number(Boolean(a.held)) || b.publishAt.localeCompare(a.publishAt)).slice(0, 25);

  return (
    <Card className="border-white/10 bg-[#080d18]/88">
      <CardHeader><CardTitle className="flex items-center gap-2 text-white"><Clock className="h-5 w-5 text-violet-200" />Cola y aprobaciones</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {loading && <Loader2 className="h-5 w-5 animate-spin text-zinc-400" />}
        {!loading && visible.length === 0 && <p className="text-sm text-zinc-400">No hay posts todavía.</p>}
        {err && <p className="text-sm text-red-300" data-testid="text-queue-error">{err}</p>}
        {visible.map((p) => (
          <div key={p.id} className="rounded-xl border border-white/10 bg-black/30 p-3" data-testid={`post-${p.id}`}>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-zinc-400">{fmt(p.publishAt)} · {p.brand} · {p.createdBy}</span>
              <Badge variant="outline" className={STATUS[p.status].cls}>{STATUS[p.status].label}</Badge>
            </div>
            <p className="line-clamp-2 text-sm text-zinc-200">{p.caption}</p>
            <div className="mt-2 flex flex-wrap gap-1">
              {p.results.map((r) => (
                <span key={r.network + r.accountId} className={cn("rounded-full border px-2 py-0.5 text-xs", NETWORK_COLOR[r.network])} title={r.error}>
                  {NETWORK_LABEL[r.network]} {r.status === "published" ? "✓" : r.status === "failed" ? "✗" : r.status === "draft" ? "borrador" : "…"}
                  {canOpenSocialResult(r.url) && <a href={r.url} target="_blank" rel="noreferrer" className="ml-1 underline">ver</a>}
                </span>
              ))}
            </div>
            {p.results.some((r) => r.error) && <p className="mt-1 text-xs text-red-300">{p.results.filter((r) => r.error).map((r) => r.error).join(" · ")}</p>}
            {p.results.some((r) => r.unconfirmed) && <p className="mt-1 text-xs text-amber-200" data-testid={`text-unconfirmed-${p.id}`}>Puede estar publicado. Míralo primero en la red: de aquí no se vuelve a enviar. Si no salió, crea un post nuevo.</p>}
            {p.held && <p className="mt-1 text-xs text-amber-200" data-testid={`text-held-${p.id}`}>{p.held}</p>}
            {p.status === "draft_sent" && <p className="mt-1 text-xs text-sky-200" data-testid={`text-draft-${p.id}`}>Todavía no está publicado. Abre el aviso en TikTok, pega este texto y publica.</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              {p.status === "draft_sent" && <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(p.caption).catch(() => setErr("No se pudo copiar el texto."))} data-testid={`button-copy-${p.id}`}>Copiar texto</Button>}
              {p.status === "pending_approval" && <Button size="sm" onClick={() => act.mutate({ id: p.id, action: "approve" })} data-testid={`button-approve-${p.id}`}><Check className="mr-1 h-3 w-3" />Aprobar</Button>}
              {(p.held || (p.status === "failed" && canAskAgain(p))) && <>
                <Input type="datetime-local" value={moveTo[p.id] ?? ""} onChange={(e) => setMoveTo({ ...moveTo, [p.id]: e.target.value })} className="h-9 w-auto border-white/15 bg-black/40 text-white" aria-label="Nueva hora" data-testid={`input-move-${p.id}`} />
                <Button size="sm" variant="outline" disabled={!moveTo[p.id] || act.isPending} onClick={() => act.mutate({ id: p.id, action: "reschedule", publishAt: new Date(moveTo[p.id]).toISOString() })} data-testid={`button-move-${p.id}`}>Mover</Button>
              </>}
              {(p.status === "scheduled" || (["partially_published", "draft_sent"].includes(p.status) && canAskAgain(p))) && (
                <Button size="sm" variant="outline" disabled={!publishingOn} title={publishingOn ? "" : "La publicación externa está apagada"} onClick={() => act.mutate({ id: p.id, action: "publish-now" })} data-testid={`button-publish-${p.id}`}>
                  <Send className="mr-1 h-3 w-3" />Publicar ya
                </Button>
              )}
              {["pending_approval", "scheduled", "failed", "draft"].includes(p.status) && (
                <Button size="sm" variant="ghost" className="text-zinc-400" onClick={() => act.mutate({ id: p.id, action: "cancel" })} data-testid={`button-cancel-${p.id}`}><X className="mr-1 h-3 w-3" />Cancelar</Button>
              )}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const toLocalInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const SLOTS = [9, 12, 15, 18, 21];

function WeekCalendar({ posts, onPick }: { posts: SocialPost[]; onPick: (local: string) => void }) {
  const [offset, setOffset] = useState(0);
  const days = useMemo(() => {
    const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() + offset * 7);
    return Array.from({ length: 7 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  }, [offset]);
  const now = Date.now();
  return (
    <Card className="border-white/10 bg-[#080d18]/88">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2 text-white"><CalendarDays className="h-5 w-5 text-violet-200" />Calendario</CardTitle>
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" disabled={offset === 0} onClick={() => setOffset((o) => o - 1)} aria-label="Semana anterior" data-testid="button-week-prev"><ChevronLeft className="h-4 w-4" /></Button>
          <span className="text-xs text-zinc-400">{days[0].toLocaleDateString("es", { day: "numeric", month: "short" })} – {days[6].toLocaleDateString("es", { day: "numeric", month: "short" })}</span>
          <Button size="icon" variant="ghost" onClick={() => setOffset((o) => o + 1)} aria-label="Semana siguiente" data-testid="button-week-next"><ChevronRight className="h-4 w-4" /></Button>
        </div>
      </CardHeader>
      <CardContent>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-zinc-500">Toca una hora para armar una publicación en ese momento.</p>
          <span className="text-xs text-zinc-400">Calendario de Metricool desactivado</span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {days.map((d) => {
            const items = posts.filter((p) => p.status !== "cancelled" && new Date(p.publishAt).toDateString() === d.toDateString()).sort((a, b) => a.publishAt.localeCompare(b.publishAt));
            return (
              <div key={d.toISOString()} className="rounded-lg border border-white/10 bg-black/30 p-2" data-testid={`calendar-day-${d.toISOString().slice(0, 10)}`}>
                <p className="mb-2 text-xs font-semibold capitalize text-zinc-200">{d.toLocaleDateString("es", { weekday: "short", day: "numeric" })}</p>
                {items.map((p) => (
                  <div key={p.id} className="mb-1 rounded border border-violet-300/20 bg-violet-500/15 px-1.5 py-1 text-[11px] text-violet-100" title={p.caption}>
                    <span className="font-semibold">{new Date(p.publishAt).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })}</span>{" "}
                    <span className="opacity-80">{p.results.map((r) => NETWORK_LABEL[r.network][0]).join("")}</span>
                    <p className="truncate">{p.caption}</p>
                  </div>
                ))}
                <div className="mt-1 flex flex-wrap gap-1">
                  {SLOTS.map((h) => {
                    const slot = new Date(d); slot.setHours(h, 0, 0, 0);
                    if (slot.getTime() < now) return null;
                    return (
                      <button key={h} type="button" onClick={() => onPick(toLocalInput(slot))} className="rounded border border-white/10 px-1.5 py-0.5 text-[10px] text-zinc-400 hover:border-violet-300/50 hover:text-white" data-testid={`slot-${d.toISOString().slice(0, 10)}-${h}`}>
                        <Plus className="mr-0.5 inline h-2.5 w-2.5" />{pad(h)}:00
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

function AnalyticsCard({ data }: { data?: Analytics }) {
  const rows = Object.entries(data?.byNetwork ?? {});
  return (
    <Card className="border-white/10 bg-[#080d18]/88">
      <CardHeader><CardTitle className="flex items-center gap-2 text-white"><BarChart3 className="h-5 w-5 text-violet-200" />Analíticas (30 días)</CardTitle></CardHeader>
      <CardContent>
        {rows.length === 0 ? <p className="text-sm text-zinc-400">Aparecen después de los primeros posts publicados (se actualizan cada 6 horas).</p> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs uppercase text-zinc-500"><th>Red</th><th>Posts</th><th>Vistas</th><th>Likes</th><th>Coment.</th></tr></thead>
            <tbody>
              {rows.map(([n, v]) => (
                <tr key={n} className="border-t border-white/10 text-zinc-200">
                  <td className="py-1">{NETWORK_LABEL[n as SocialNetwork] ?? n}</td><td>{v.posts}</td><td>{v.views}</td><td>{v.likes}</td><td>{v.comments}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}
