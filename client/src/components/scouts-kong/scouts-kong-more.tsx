import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ExternalLink } from "lucide-react";
import { sayError, scoutsApi, type ScoutGroupPost, type ScoutSummary } from "./scouts-kong-data";
import { copyNow } from "./scouts-kong-lead";
import { chip, focus, main, quiet, textLink, wrap } from "./scouts-kong-style";

/** The companies that he did not ask for: one tap and they are out of the way, and another one brings them all back. */
export function PartnersAway({ count, away, onDone }: { count: number; away: number; onDone: () => void }) {
  const lock = useRef(false), [busy, setBusy] = useState(false), [said, setSaid] = useState("");
  async function tap(back: boolean) { if (lock.current) return; lock.current = true; setBusy(true); setSaid(""); try { const n = await (back ? scoutsApi.restorePartners() : scoutsApi.discardPartners()); setSaid(back ? `${n === 1 ? "Volvió 1 negocio" : `Volvieron ${n} negocios`}. Sigue sin gastarse en ellos.` : ""); onDone(); } catch (reason) { setSaid(sayError(reason)); } finally { lock.current = false; setBusy(false); } }
  if (!count && !away && !said) return null;
  return <div data-testid="scouts-partners" className="mb-3 rounded-2xl bg-[#17131f] px-4 py-3 text-[15px] leading-snug">{count > 0 && <><p>Hay {count} {count === 1 ? "negocio" : "negocios"} que no pediste. Ya no se buscan ni se gasta en ellos.</p><button type="button" disabled={busy} onClick={() => void tap(false)} className={`${quiet} mt-2 w-full`}>{busy ? "Un momento…" : "Descartar todos los negocios"}</button></>}
    {away > 0 && <div className={`flex items-center justify-between gap-3 ${count ? "mt-2" : ""}`}><p role="status">{away} {away === 1 ? "negocio descartado" : "negocios descartados"}.</p><button type="button" disabled={busy} onClick={() => void tap(true)} className={chip}>{busy ? "Un momento…" : "Deshacer"}</button></div>}{said && <p role="status" className="mt-2">{said}</p>}</div>;
}

/** What is missing to find more people, as the exact thing to do. */
export function TurnOnSources({ sources }: { sources: ScoutSummary["sources"] }) {
  const off = sources.filter(source => !source.on && source.steps.length); if (!off.length) return null;
  return <section aria-labelledby="scouts-turn-on" data-testid="scouts-turn-on" className="mb-5 rounded-2xl border border-[#5d5870] px-4 py-3"><h2 id="scouts-turn-on" className="text-lg font-semibold">Para encontrar gente sola</h2><p className="text-[15px] leading-snug text-[#c4bfd2]">Sin esto solo entra lo que tú pegues.</p>
    {off.map(source => <details key={source.id}><summary className={`flex min-h-12 cursor-pointer items-center justify-between rounded text-base font-medium ${focus}`}>Conectar {source.label}<ChevronDown className="h-5 w-5 text-[#c4bfd2]" aria-hidden="true" /></summary>
      <ol className="space-y-3 pb-3">{source.steps.map((step, index) => <li key={index} className="text-[15px] leading-snug"><p className={wrap}>{index + 1}. {step.text}</p>{step.detail && <p className={`mt-0.5 text-sm text-[#a9a4b8] ${wrap}`}>{step.detail}</p>}{step.url && <a href={step.url} target="_blank" rel="noopener noreferrer" className={textLink}>Abrir<ExternalLink className="h-4 w-4" aria-hidden="true" /><span className="sr-only"> el paso {index + 1} de {source.label}</span></a>}</li>)}</ol></details>)}</section>;
}

/** Guestlists that are open now, one text for each group and day. He pastes it himself: no machine opens Facebook. */
export function GroupPosts() {
  const query = useQuery({ queryKey: ["scouts", "posts"], queryFn: ({ signal }) => scoutsApi.posts(signal), retry: false, staleTime: 60_000, refetchOnWindowFocus: false }), [errors, setErrors] = useState<Record<string, string>>({}), [local, setLocal] = useState<Record<string, boolean>>({}), busy = useRef(new Set<string>()), posts = query.data?.posts ?? [], done = (post: ScoutGroupPost) => local[post.key] ?? post.done, left = posts.filter(post => !done(post));
  async function mark(post: ScoutGroupPost, value: boolean) { if (busy.current.has(post.key)) return; busy.current.add(post.key); setLocal(all => ({ ...all, [post.key]: value })); setErrors(({ [post.key]: _old, ...rest }) => rest); try { await scoutsApi.markPost(post.key, value); } catch (reason) { setLocal(all => ({ ...all, [post.key]: !value })); setErrors(all => ({ ...all, [post.key]: sayError(reason) })); } finally { busy.current.delete(post.key); } }
  return <details data-testid="scouts-groups" className="border-t border-[#25212f] py-3"><summary className={`flex min-h-12 cursor-pointer items-center justify-between rounded text-lg font-semibold ${focus}`}>Para publicar en grupos{left.length > 0 && ` (${left.length})`}<ChevronDown className="h-5 w-5 text-[#c4bfd2]" aria-hidden="true" /></summary>
    <p className="text-[15px] leading-snug text-[#c4bfd2]">Guestlists abiertas ahora en KONG. Uno por grupo al día: el botón copia el texto y abre el grupo; tú lo pegas con la página de Kong.</p>
    {query.isPending ? <p role="status" className="py-3 text-[15px]">Leyendo…</p> : query.isError ? <p role="alert" className="py-3 text-[15px]">No se pudo leer. <button type="button" onClick={() => void query.refetch()} className={textLink}>Volver a leer</button></p> : !posts.length ? <p className={`py-3 text-[15px] ${wrap}`}>{query.data.why}</p>
      : <ul role="list" className="mt-2 divide-y divide-[#25212f]">{posts.map(post => <li key={post.key} className="py-4" data-testid="scouts-group-post"><p className="font-semibold [overflow-wrap:anywhere]"><bdi>{post.name}</bdi></p>{post.rule && <p className={`mt-0.5 text-sm leading-snug text-[#c4bfd2] ${wrap}`}>Su regla: {post.rule}</p>}
        {done(post) ? <div className="mt-2 flex items-center justify-between gap-3 text-[15px]"><p className="text-[#8be0b0]">Copiado hoy. Mañana toca otro.</p><button type="button" onClick={() => void mark(post, false)} className={chip}>No lo publiqué</button></div>
          : <><p dir="auto" className={`mt-2 rounded-2xl bg-[#17131f] px-4 py-3 text-[15px] leading-relaxed ${wrap}`}>{post.text}</p><a href={post.url} target="_blank" rel="noopener noreferrer nofollow" className={`${main} mt-3 w-full`} onClick={event => { if (!copyNow(post.text)) { event.preventDefault(); setErrors(all => ({ ...all, [post.key]: "No se pudo copiar. Mantén pulsado el texto y toca Copiar." })); return; } void mark(post, true); }}>Copiar y abrir el grupo</a></>}
        {errors[post.key] && <p role="alert" className="mt-2 text-[15px] text-[#ff8089]">{errors[post.key]}</p>}</li>)}</ul>}</details>;
}
