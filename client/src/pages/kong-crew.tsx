import { Component, lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import * as Sheet from "@radix-ui/react-dialog";
import { ArrowLeft, X } from "lucide-react";
import { Link } from "wouter";
import { buildKongCrew, kongAgo, type KongCrew, type KongCrewId, type KongCrewInput, type KongCrewPost, type KongCrewState } from "@shared/kong-crew";
import { KONG_CREW_DOT } from "@/components/kong-crew/kong-crew-text";

// The owner's phone screen of "Equipo técnico de KONG". Read-only: same data as the detailed panel, GET /api/kong-tech-team.
const Stage = lazy(() => import("@/components/kong-crew/kong-crew-stage"));
const Detail = lazy(() => import("@/components/kong-tech-team-section").then(module => ({ default: module.KongTechTeamSection })));
const endpoint = "/api/kong-tech-team";
type Answer = { enabled: boolean; view: KongCrewInput["view"] | null; watch?: KongCrewInput["watch"]; signals?: unknown; areas?: KongCrewInput["areas"]; differs?: string[]; /** Why this app is not doing its part, in plain words. */ stopped?: string[] };
const focus = "outline-none focus-visible:ring-2 focus-visible:ring-white";
const quiet = `min-h-11 rounded-full px-3 text-sm text-[#c4bfd2] underline decoration-[#5d5870] underline-offset-4 ${focus}`;
const SEVERITY = { critica: "Crítico", alta: "Alto", media: "Menor" } as const;

/** The 3D part can fail to download or to start: the list says the same. */
class Guard extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
function useReducedMotion() {
  const [reduced, setReduced] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => { const query = matchMedia("(prefers-reduced-motion: reduce)"), change = () => setReduced(query.matches); query.addEventListener("change", change); return () => query.removeEventListener("change", change); }, []);
  return reduced;
}
function summary(posts: KongCrewPost[]) {
  const count = (state: KongCrewState) => posts.filter(post => post.state === state).length;
  return [[count("trabajando"), "trabajando"], [count("problema"), "con problema"], [count("parado"), count("parado") === 1 ? "parado" : "parados"], [count("sin datos"), "sin datos"]].filter(([n]) => n).map(([n, text]) => `${n} ${text}`).join(", ");
}
function PostList({ posts, onSelect }: { posts: KongCrewPost[]; onSelect: (id: KongCrewId) => void }) {
  return <ul className="divide-y divide-[#25212f] px-4" data-testid="kong-crew-list">{posts.map(post => <li key={post.id}>
    <button type="button" aria-haspopup="dialog" onClick={() => onSelect(post.id)} data-state={post.state} className={`flex min-h-14 w-full items-center gap-3 rounded-md py-2 text-left ${focus}`}>
      <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${KONG_CREW_DOT[post.state].dot}`} />
      <span className="flex-1 text-base font-medium text-white">{post.name}</span><span className={`text-sm ${KONG_CREW_DOT[post.state].text}`}>{post.state}</span>
    </button></li>)}</ul>;
}
function PostCard({ post, now, onClose }: { post: KongCrewPost | null; now: number; onClose: () => void }) {
  return <Sheet.Root open={!!post} onOpenChange={open => { if (!open) onClose(); }}>
    <Sheet.Portal>
      <Sheet.Overlay className="fixed inset-0 z-[250] bg-black/45" />
      {post && <Sheet.Content data-testid="kong-crew-card" aria-describedby={undefined} className="fixed inset-x-0 bottom-0 z-[251] mx-auto max-h-[80svh] max-w-xl overflow-y-auto rounded-t-3xl bg-[#17131f] px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5 text-white outline-none motion-safe:animate-in motion-safe:slide-in-from-bottom">
        <Sheet.Title className="pr-12 text-2xl font-bold">{post.name}</Sheet.Title>
        <p className={`mt-1 flex items-center gap-2 text-sm font-medium ${KONG_CREW_DOT[post.state].text}`}><span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${KONG_CREW_DOT[post.state].dot}`} />{post.state === "problema" ? "Con problema" : post.state[0].toUpperCase() + post.state.slice(1)}</p>
        <dl className="mt-4 space-y-4 text-base leading-snug">
          {([["Qué hace", post.job], [post.resultAt ? `Último resultado, ${kongAgo(post.resultAt, now)}` : "Último resultado", post.result], ["Próximo paso", post.next]] as const).map(([label, text]) => <div key={label}><dt className="text-sm text-[#a9a4b8]">{label}</dt><dd className="mt-0.5 break-words">{text}</dd></div>)}
        </dl>
        <Sheet.Close className={`absolute right-3 top-3 grid h-11 w-11 place-items-center rounded-full text-[#c4bfd2] ${focus}`}><X className="h-5 w-5" /><span className="sr-only">Cerrar</span></Sheet.Close>
      </Sheet.Content>}
    </Sheet.Portal>
  </Sheet.Root>;
}
function Block({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <section aria-labelledby={id} className="border-t border-[#25212f] py-5"><h2 id={id} className="mb-2 text-lg font-semibold">{title}</h2>{children}</section>;
}
const LAMP = { up: "bg-[#a274ff] shadow-[0_0_18px_4px_rgba(139,61,255,.65)]", down: "bg-[#ff3347] shadow-[0_0_18px_4px_rgba(255,51,71,.6)]", doubt: "bg-[#ff9a52]", unknown: "border-2 border-[#777089]" } as const;

function Below({ crew }: { crew: KongCrew }) {
  const { kong, failing, ready, report } = crew, name = (id: KongCrewId) => crew.posts.find(post => post.id === id)!.name;
  return <div className="px-4 pb-10">
    <section aria-label="Cómo está KONG" className="flex items-start gap-4 border-t border-[#25212f] py-5" data-testid="kong-now" data-state={kong.state}>
      <span aria-hidden="true" className={`mt-2 h-4 w-4 shrink-0 rounded-full ${LAMP[kong.state]}`} />
      <div><h2 className="text-2xl font-bold leading-tight">{kong.title}</h2><p className="mt-1 text-[15px] text-[#c4bfd2]">{kong.detail}</p></div>
    </section>
    <Block id="kong-failing" title="Qué falla">
      {crew.watchUnreadable && <p role="alert" className="mb-2 text-[15px]">No se pudo leer una parte de la vigilancia. Puede faltar algo aquí.</p>}
      {crew.stale && <p className="mb-2 text-[15px] text-[#c4bfd2]">{failing.length ? "Es lo último que se vio. Puede haber cambiado." : "Sin datos recientes."}</p>}
      {!failing.length ? !crew.stale && <p className="text-[15px] text-[#c4bfd2]">Nada, en lo que se pudo revisar.</p> : <ul className="space-y-4">{failing.map(row => <li key={row.id} className={`border-l-4 pl-3 ${row.severity === "media" ? "border-[#777089]" : "border-[#ff3347]"}`}>
        <p className="break-words text-base leading-snug"><strong>{SEVERITY[row.severity]}.</strong> {row.text}</p><p className="mt-1 break-words text-sm text-[#a9a4b8]">{row.note} Lo lleva {name(row.post)}.</p></li>)}</ul>}
    </Block>
    <Block id="kong-ready" title="Listo para publicar">
      {!ready ? <p className="text-[15px] text-[#c4bfd2]">Sin datos.</p> : <>
        <p className="text-base">{ready.count === 0 ? "No hay cambios esperando." : ready.count === 1 ? "Hay 1 cambio esperando." : `Hay ${ready.count} cambios esperando.`}{ready.count > 0 && ` ${ready.tests === "ok" ? "Pasaron sus pruebas." : ready.tests === "failed" ? "No publiques: no pasan sus pruebas." : ready.tests === "waiting" ? "No publiques todavía: faltan pruebas." : "Todavía no hay pruebas de hoy."}`}</p>
        {ready.titles.length > 0 && <ul className="mt-2 space-y-1.5 text-[15px] text-[#c4bfd2]">{ready.titles.slice(0, 5).map((row, index) => <li key={index} className="break-words">{row.text}{row.pr ? ` (#${row.pr})` : ""}</li>)}{ready.count > Math.min(5, ready.titles.length) && <li>y {ready.count - Math.min(5, ready.titles.length)} más</li>}</ul>}
        {ready.awaiting > 0 && <p className="mt-2 text-[15px]">{ready.awaiting === 1 ? "1 arreglo espera" : `${ready.awaiting} arreglos esperan`} tu aprobación.</p>}</>}
    </Block>
    <Block id="kong-report" title={report && !report.today ? `Informe del ${report.day}` : "Informe de esta noche"}>
      {!report ? <p className="text-[15px] text-[#c4bfd2]">Todavía no hay informe.</p> : <>
        <p className="mb-2 text-sm text-[#a9a4b8]">{report.today ? `Va así a las ${report.hour}, hora de Miami.` : "El de hoy todavía no está."}</p>
        <p className={`whitespace-pre-wrap break-words text-[15px] leading-relaxed`}>{report.text.split("\n\n")[0]}</p>
        {report.text.includes("\n\n") && <details className="mt-2"><summary className={`flex min-h-11 cursor-pointer items-center rounded text-[15px] text-[#c9b2ff] ${focus}`}>Leer el informe completo</summary><p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[#dcd8e6]">{report.text.slice(report.text.indexOf("\n\n") + 2)}</p></details>}</>}
    </Block>
  </div>;
}
function More() {
  const [open, setOpen] = useState(false);
  return <details className="border-t border-[#25212f] px-4 py-2" onToggle={event => setOpen(event.currentTarget.open)} data-testid="kong-crew-detail">
    <summary className={`flex min-h-12 cursor-pointer items-center rounded text-lg font-semibold ${focus}`}>Ver detalle</summary>
    {open && <Suspense fallback={<p role="status" className="py-4">Abriendo el detalle…</p>}><div className="pb-8 pt-2"><Detail /></div></Suspense>}
  </details>;
}

export default function KongCrewPage() {
  const query = useQuery<Answer>({
    queryKey: [endpoint], refetchInterval: 60_000, refetchOnWindowFocus: "always", staleTime: 0, retry: false,
    queryFn: async () => {
      const response = await fetch(endpoint, { credentials: "same-origin" });
      if (!response.ok) { await response.text().catch(() => ""); throw new Error(response.status === 503 ? "KONG_TECH_UNAVAILABLE" : "UNAVAILABLE"); }
      return response.json();
    },
  });
  const [now, setNow] = useState(() => Date.now()), [selected, setSelected] = useState<KongCrewId | null>(null), [paused, setPaused] = useState(false), [asList, setAsList] = useState(false), [no3d, setNo3d] = useState(false), reduced = useReducedMotion();
  useEffect(() => { setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, [query.dataUpdatedAt]);
  const data = query.isError ? undefined : query.data, view = data?.view;
  const crew = useMemo(() => view ? buildKongCrew({ view, watch: data?.watch, signals: data?.signals, areas: data?.areas, differs: data?.differs }, now) : null, [view, data, now]);
  const list = crew && <PostList posts={crew.posts} onSelect={setSelected} />;
  return <main className="min-h-screen bg-black text-white [color-scheme:dark]" data-testid="kong-crew">
    <div className="mx-auto max-w-xl">
      <header className="px-4 pt-3">
        <Link href="/agents-office" className={`-ml-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-sm text-[#c4bfd2] ${focus}`}><ArrowLeft className="h-4 w-4" aria-hidden="true" />Oficina</Link>
        <h1 className="mt-1 text-[1.7rem] font-bold leading-tight tracking-[-0.02em]">Equipo técnico de KONG</h1>
        {crew && <p className="mt-1 text-[15px] leading-snug text-[#c4bfd2] [text-wrap:balance]" data-testid="kong-crew-summary">{summary(crew.posts)}.</p>}
      </header>
      {query.isPending && <p role="status" className="px-4 py-10">Buscando al equipo…</p>}
      {query.isError && <div role="alert" className="space-y-3 px-4 py-10"><p>No se pudo leer el equipo. No sé cómo está KONG ahora.</p><button type="button" onClick={() => void query.refetch()} className={`min-h-11 rounded-full bg-white px-5 font-semibold text-black ${focus}`}>Volver a leer</button></div>}
      {!!data?.stopped?.length && <div role="alert" className="mx-4 mt-3 rounded-2xl border border-[#ff6b6b] px-4 py-3 text-[15px] leading-snug" data-testid="kong-crew-stopped"><p className="font-semibold">Hay que arreglar esto en los ajustes</p>{data.stopped.map(text => <p key={text} className="mt-1">{text}</p>)}</div>}
      {data && !view && <p className="px-4 py-10">{data.enabled ? "El equipo está encendido y todavía no ha hecho su primera revisión." : "El equipo está apagado en este servidor."}</p>}
      {crew && <>
        {no3d || asList ? <div className="py-3">{list}</div> : <Guard fallback={<div className="py-3">{list}</div>}><Suspense fallback={<div role="status" className="grid h-[min(31rem,64svh)] min-h-[25rem] place-items-center text-[#a9a4b8]">Preparando el escenario…</div>}>
          <Stage posts={crew.posts} kong={crew.kong.state} selected={selected} still={paused || reduced} onSelect={setSelected} onUnavailable={() => setNo3d(true)} />
        </Suspense></Guard>}
        <div className="flex items-center justify-center gap-2 pb-3">
          {!no3d && !asList && !reduced && <button type="button" className={quiet} onClick={() => setPaused(value => !value)}>{paused ? "Reanudar movimiento" : "Pausar movimiento"}</button>}
          {!no3d && <button type="button" className={quiet} onClick={() => setAsList(value => !value)}>{asList ? "Ver el escenario" : "Ver como lista"}</button>}
        </div>
        <Below crew={crew} /><More />
        <PostCard post={crew.posts.find(post => post.id === selected) ?? null} now={now} onClose={() => setSelected(null)} />
      </>}
    </div>
  </main>;
}
