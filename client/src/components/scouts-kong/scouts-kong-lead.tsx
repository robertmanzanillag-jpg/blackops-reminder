import { useId, useState } from "react";
import { ExternalLink } from "lucide-react";
import { agoWords, monthFrom, type RoughAge } from "@shared/scouts-kong-people";
import { kongAgo } from "@shared/kong-crew";
import { scoutWordsToConfirm, linkHost, MANY_IN_A_GROUP, saysKongIsMine, sourceName, type ScoutLead, type ScoutState, type ScoutWordRule } from "./scouts-kong-data";
import { chip, field, main, quiet, textLink, wrap } from "./scouts-kong-style";

export const STATE_WORDS: Record<ScoutState, string> = { encontrado: "Pendiente", aprobado: "Por publicar", enviado: "Enviado", respondio: "Respondió", entro_kong: "Entró a KONG", descartado: "Descartada" };
/** The same words go to the server: they teach the scouts. */
const REASONS = [["no viene a Miami", "No viene a Miami"], ["viejo", "Viejo"], ["no es grupo", "No es grupo"], ["el sitio no sirve", "El sitio no sirve"], ["ya tienen plan", "Ya tienen plan"], ["otro", "Otro"]] as const;
export const SAID_NO = "dijo que no";

export type ScoutEdit = { text: string; /** Version of the answer he started from. */ base: number | null };
export type ScoutWork = "state" | "draft" | "write" | "rules" | "send" | "age";
type Props = {
  lead: ScoutLead; now: number; /** His list; null = it could not be read. */ words: ScoutWordRule[] | null; stopped: boolean; busy: ScoutWork | null; error: string; edit: ScoutEdit | null; /** Posted today in this same group; null = not known. */ posted: number | null;
  /** The answer to a real sending was lost: only he can say whether it went out. */ doubt: boolean; /** It came back and can be sent again. */ back: boolean;
  onEdit: (edit: ScoutEdit | null) => void; onState: (to: ScoutState, reason?: string) => void; onAge: (said: RoughAge) => void; onSave: () => void; onWrite: () => void; onRules: (state: "allowed" | "forbidden") => void;
  /** `agreed`: it has a word of his list and he said yes to it with a tap of its own. */ onSend: (words: string, base: number | null, agreed: boolean) => void; /** He copied it to post it himself. False when the tap does not count. */ onCopied: (words: string, base: number | null, agreed: boolean) => boolean; onPosted: (words: string, base: number | null, agreed: boolean) => void; onUnqueue: () => void; onAnswer: (sent: boolean) => void;
};

/** Inside the tap itself: a phone only lets a page copy and open at that moment. */
export function copyNow(words: string) {
  const area = document.createElement("textarea"), back = document.activeElement as HTMLElement | null; let done = false;
  area.value = words; area.readOnly = true; area.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px"; document.body.append(area); area.focus({ preventScroll: true }); area.select(); area.setSelectionRange(0, words.length);
  try { done = document.execCommand("copy"); } catch { /* The caller tries the other way. */ } area.remove(); back?.focus({ preventScroll: true }); return done;
}

/** An address as a person reads it. */
const shown = (url: string) => { const { pathname } = new URL(url); return `${linkHost(url)}${pathname === "/" ? "" : pathname}`; };

/** What strangers wrote is always plain text: never HTML, and never a link made from it. */
export function ScoutLeadCard({ lead, now, words: rules, stopped, busy, error, edit, posted, doubt, back, onEdit, onState, onAge, onSave, onWrite, onRules, onSend, onCopied, onPosted, onUnqueue, onAnswer }: Props) {
  const id = useId(), [asking, setAsking] = useState(false), [copied, setCopied] = useState<boolean | null>(null), [agreedTo, setAgreedTo] = useState<string | null>(null);
  const unsure = lead.bucket === "edad" && lead.state === "encontrado" && !lead.partner, allowed = lead.rules === "allowed", draft = allowed ? lead.draft : null, off = busy !== null, pending = (lead.state === "encontrado" || (lead.state === "aprobado" && back)) && !doubt, queued = lead.state === "aprobado" && !back && !doubt, words = edit?.text ?? draft?.text ?? "", base = edit ? edit.base : draft?.version ?? null;
  const facts = [!lead.nights.length && lead.trip, lead.party && (/^\d+$/.test(lead.party) ? `${lead.party} ${lead.party === "1" ? "persona" : "personas"}` : lead.party), lead.partner ? lead.foundAt && Number.isFinite(Date.parse(lead.foundAt)) && `encontrada ${kongAgo(lead.foundAt, now)}` : lead.posted && Number.isFinite(Date.parse(lead.posted)) ? `escribió ${lead.postedAbout ? "como mucho " : ""}${agoWords(Date.parse(lead.posted), now)}` : unsure ? null : "no consta cuándo escribió"].filter(Boolean);
  const again = async () => { let done = copyNow(words); if (!done) try { await navigator.clipboard.writeText(words); done = true; } catch { /* Said below. */ } setCopied(done); return done; };
  /** He posts it himself: copied and opened inside the tap, because a phone does not wait for the server. */
  const byHand = (style: string) => lead.url ? <a href={lead.url} target="_blank" rel="noopener noreferrer nofollow" className={style} onClick={event => {
    const done = copyNow(words); if (done) { if (!onCopied(words, base, slips.length > 0)) event.preventDefault(); return; }
    event.preventDefault(); const url = lead.url!; void again().then(ok => { if (ok && onCopied(words, base, slips.length > 0)) window.open(url, "_blank", "noopener,noreferrer"); });
  }}>Copiar y abrir</a> : <button type="button" onClick={() => void again()} className={style}>Copiar respuesta</button>;
  const didIt = <button type="button" disabled={off} onClick={() => onPosted(words, base, slips.length > 0)} className={`${quiet} mt-3 w-full`}>{busy ? "Guardando…" : "Ya la publiqué yo"}</button>;
  const openLink = (style: string, label = lead.partner ? lead.partner.contact ? "Abrir su contacto" : "Abrir su web" : "Abrir conversación") => lead.url ? <a href={lead.url} target="_blank" rel="noopener noreferrer nofollow" className={style}>{label}<ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" /><span className="sr-only"> en {linkHost(lead.url)}, en otra ventana</span></a> : <p className="py-2 text-[15px] text-[#c4bfd2]">No hay enlace guardado para abrirla.</p>;
  const reasons = <fieldset className="mt-4" disabled={off}><legend className="mb-2 text-[15px] text-[#c4bfd2]">Descartar porque:</legend><div className="flex flex-wrap gap-2">{[...REASONS, ...(lead.state === "enviado" || lead.state === "respondio" ? [[SAID_NO, "Dijo que no"] as const] : [])].map(([reason, label]) => <button key={reason} type="button" onClick={() => onState("descartado", reason)} className={chip}>{label}</button>)}</div></fieldset>;
  const next = (to: ScoutState, label: string) => <div className="grid grid-cols-[1fr_auto] gap-2"><button type="button" disabled={off} onClick={() => onState(to)} className={main}>{busy === "state" ? "Guardando…" : label}</button><button type="button" disabled={off} aria-expanded={asking} onClick={() => setAsking(value => !value)} className={quiet}>Descartar</button></div>;
  const copiedLine = <p role="status" className={copied === null ? "sr-only" : `mt-2 text-[15px] ${copied ? "text-[#8be0b0]" : "text-[#ffcf8a]"}`}>{copied === null ? "" : copied ? "Respuesta copiada." : "No se pudo copiar. Mantén pulsado el texto de arriba y toca Copiar."}</p>;
  const mode = lead.send.mode, mail = mode === "correo", slips = allowed && pending ? scoutWordsToConfirm(words, rules ?? [], lead.ask) : [], long = lead.send.max !== null && words.length > lead.send.max, partner = lead.partner;

  return <article aria-labelledby={`${id}-ask`} aria-busy={off} data-testid="scout-lead" data-state={lead.state} className="text-white">
    {!allowed && <div className="mb-4 rounded-2xl border-2 border-[#ffb648] px-4 py-3" data-testid="scout-rules-warning">
      <p className="text-base font-semibold text-[#ffcf8a]">{lead.rules === "forbidden" ? "Este grupo prohíbe promocionar" : "No se sabe si este grupo deja promocionar"}</p>
      <p className={`mt-0.5 text-[15px] leading-snug ${wrap}`}>{lead.rulesNote && `${lead.rulesNote}\n`}Por eso no hay respuesta que hable de KONG.</p>
      {lead.rules === "unknown" && lead.state === "encontrado" && <div className="mt-3"><p className="mb-2 text-[15px]">Si abres el grupo y lees sus reglas, dime qué dicen:</p><div className="flex flex-wrap gap-2"><button type="button" disabled={off} onClick={() => onRules("allowed")} className={chip}>Sí deja</button><button type="button" disabled={off} onClick={() => onRules("forbidden")} className={chip}>No deja</button></div></div>}
    </div>}
    <p className="text-sm text-[#c4bfd2] [overflow-wrap:anywhere]"><bdi className="font-semibold text-white">{partner?.name || lead.group || "Grupo sin nombre"}</bdi>{partner && ", aliado"}{lead.source && <>, <bdi>{sourceName(lead.source)}</bdi></>}. <span className="text-[#c9b2ff]">{doubt ? "Sin confirmar" : pending ? "Pendiente" : STATE_WORDS[lead.state]}</span></p>
    <h2 id={`${id}-ask`} tabIndex={-1} data-scout-title="" dir="auto" className={`mt-1.5 text-xl font-bold leading-snug outline-none ${wrap}`}>{lead.ask || (partner ? "No se pudo resumir lo que ofrece. Abre su web." : "No se pudo resumir lo que pide. Abre la conversación.")}</h2>
    {facts.length > 0 && <p className="mt-1.5 text-sm text-[#c4bfd2] [overflow-wrap:anywhere]">{facts.join(" · ")}</p>}
    {!partner && lead.state === "encontrado" && <p data-testid="scout-dates" className="mt-2 text-[15px] leading-snug [overflow-wrap:anywhere]">{lead.nights.length > 0 ? <><strong className="text-[#8be0b0]">Viene: {lead.trip}</strong> → KONG tiene: {lead.nights.map(night => `${night.venue}${night.list ? " (guestlist)" : ""}`).join(", ")}.</> : lead.bucket === "fecha" ? <span className="text-[#ffcf8a]">No dijo la fecha: el mensaje se la pregunta.</span> : lead.bucket === "espera" ? <span className="text-[#ffcf8a]">KONG todavía no tiene nada para esas fechas.</span> : null}</p>}
    {allowed && <p className={`mt-2 text-[15px] leading-snug text-[#c4bfd2] ${wrap}`}><span className="text-[#8be0b0]">Deja promocionar.</span> {lead.rulesNote}</p>}
    {partner && <p className="mt-2 text-[15px] leading-snug text-[#c4bfd2] [overflow-wrap:anywhere]">{partner.email ? `Correo del negocio: ${partner.email}. ` : partner.contact ? `${partner.looked ? "No vi un correo general en su web." : "Todavía no busqué su correo."} Su página de contacto: ${shown(partner.contact)}. ` : partner.looked ? "No vi un correo general ni página de contacto en su web. " : "Todavía no busqué su correo. "}{partner.checked === "viva" ? "Su web abre." : partner.checked === "no_abre" ? "Su web no abre." : "Su web está sin comprobar."}</p>}
    {openLink(`${textLink} mt-1`)}

    {unsure && <div className="mt-3 rounded-2xl border-2 border-[#ffb648] px-4 py-3" data-testid="scout-age"><p className="text-base font-semibold">¿De cuándo es ese mensaje, más o menos?</p><p className="mt-0.5 text-[15px] leading-snug text-[#c4bfd2]">No lo dice. A los de hace más de un mes no se les escribe.</p><div className="mt-3 grid grid-cols-2 gap-2">{([["hoy", "De hoy"], ["semana", "Últimos 7 días"], ["mes", `Este mes, desde el ${new Intl.DateTimeFormat("es", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${monthFrom(now)}T12:00:00Z`))}`], ["viejo", "Más viejo o no sé"]] as const).map(([said, label]) => <button key={said} type="button" disabled={off} onClick={() => onAge(said)} className={quiet}>{label}</button>)}</div>{!monthFrom(now).endsWith("-01") && <p className="mt-2 text-sm text-[#ffcf8a]">Lo del día 1 ya cumplió un mes: si es de ese día, toca “Más viejo o no sé”.</p>}</div>}
    {allowed && pending && !unsure && <form className="mt-1" onSubmit={event => { event.preventDefault(); if (edit) onSave(); }}>
      {edit && lead.draft && edit.base !== lead.draft.version && <div role="status" className="mb-3 rounded-2xl border border-[#ffb648] px-4 py-3 text-[15px]"><p className="font-semibold text-[#ffcf8a]">Esta respuesta cambió en otro sitio. Ahora dice:</p><p dir="auto" className={`mt-1 ${wrap}`}>{lead.draft.text}</p><p className="mt-2 text-[#c4bfd2]">Lo tuyo sigue abajo.</p><div className="mt-2 flex flex-wrap gap-2"><button type="button" className={chip} onClick={() => onEdit({ text: edit.text, base: lead.draft!.version })}>Usar lo mío</button><button type="button" className={chip} onClick={() => onEdit(null)}>Usar la nueva</button></div></div>}
      <label className="block text-sm text-[#c4bfd2]" htmlFor={`${id}-text`}>Tu respuesta. Puedes cambiarla aquí mismo.</label>
      <textarea id={`${id}-text`} dir="auto" rows={Math.min(12, Math.max(5, Math.ceil(words.length / 36) + 1))} value={words} readOnly={off} data-testid="scout-answer" placeholder={busy === "write" ? "Redactando…" : "Todavía no hay respuesta. Toca Redactar o escríbela tú."}
        onChange={event => onEdit(event.target.value === (draft?.text ?? "") && base === (draft?.version ?? null) ? null : { text: event.target.value, base })} className={`${field} bg-[#0d0a14] leading-relaxed`} />
      {mail && lead.send.subject && <p data-testid="scout-subject" className={`mt-2 text-sm text-[#c4bfd2] ${wrap}`}>Asunto del correo: <span className="text-white">{lead.send.subject}</span></p>}
      {mail && lead.send.footer && <p className={`mt-2 border-l-2 border-[#5d5870] pl-3 text-sm text-[#c4bfd2] ${wrap}`}>Al final del correo se añade: {lead.send.footer}</p>}
      {!words && lead.draftMissing && busy !== "write" && <p className={`mt-1 text-[15px] text-[#c4bfd2] ${wrap}`}>{lead.draftMissing}</p>}
      {busy === "write" && <p role="status" className="mt-1 text-[15px] text-[#c4bfd2]">Puede tardar un minuto. Mientras, puedes ver la siguiente.</p>}
      {edit && <div className="flex flex-wrap gap-x-5"><button type="submit" disabled={off || !edit.text.trim()} className={textLink}>{busy === "draft" ? "Guardando…" : "Guardar para luego"}</button><button type="button" disabled={off} onClick={() => onEdit(null)} className={textLink}>{draft ? "Volver a la propuesta" : "Borrar"}</button></div>}
    </form>}
    {allowed && !pending && lead.state !== "descartado" && words && <section aria-label="Tu respuesta" className="mt-2 rounded-2xl bg-[#17131f] px-4 py-3"><p dir="auto" data-testid="scout-answer" className={`text-base leading-relaxed ${wrap}`}>{words}</p></section>}
    {slips.length > 0 && <div role="note" data-testid="scout-words" className="mt-3 rounded-2xl border border-[#ffb648] px-4 py-3 text-[15px] leading-snug [overflow-wrap:anywhere]">{slips.map(({ word, say }) => { const better = lead.language.startsWith("en") ? [say.en] : lead.language.startsWith("es") ? [say.es] : [say.en, say.es], use = better.filter(Boolean); return <p key={word}><strong className="text-[#ffcf8a]">Pediste no decir “{word}”.</strong>{use.length > 0 && ` Di “${use.join("” o “")}”.`}</p>; })}<p className="mt-1 text-[#c4bfd2]">Cámbiala, o confirma abajo que la quieres así.</p></div>}
    {rules === null && pending && allowed && words && <p className="mt-2 text-sm text-[#ffcf8a]">No pude leer tu lista de palabras, así que no la revisé aquí.</p>}
    {error && <p role="alert" className={`mt-3 text-[15px] text-[#ff8089] ${wrap}`}>{error}</p>}
    {pending && allowed && posted !== null && posted >= MANY_IN_A_GROUP - 1 && <p role="note" data-testid="scout-spam" className="mt-3 rounded-2xl border border-[#ffb648] px-4 py-3 text-[15px] leading-snug"><strong className="text-[#ffcf8a]">Hoy ya publicaste {posted} en este grupo.</strong> Muchas el mismo día parecen spam y te pueden sacar. Mejor deja esta para mañana.</p>}

    <div className="mt-3">
      {pending && allowed && !unsure && (stopped ? <p className="text-[15px] text-[#ffcf8a]">Está todo parado. Para mandar esta, toca Reanudar arriba.</p>
        : !words.trim() ? <button type="button" disabled={off} onClick={onWrite} className={`${main} w-full`}>{busy === "write" ? "Redactando…" : "Redactar"}</button>
        : !lead.send.ready && lead.url ? <p data-testid="scout-held" className={`text-[15px] text-[#ffcf8a] ${wrap}`}>Ahora no se puede mandar. {lead.send.why}</p>
        : long ? <p role="alert" className="text-[15px] text-[#ffcf8a]">Es muy larga para este sitio: tiene {words.length} letras y caben {lead.send.max}. Acórtala.</p>
        : !saysKongIsMine(words) ? <div data-testid="scout-own"><p className="text-[15px] text-[#ffcf8a]">Falta decir que KONG es tuya.</p><button type="button" onClick={() => onEdit({ text: `${words.trimEnd()} KONG es mi app.`, base })} className={`${chip} mt-2`}>Añadir “KONG es mi app.”</button></div>
        : slips.length > 0 && agreedTo !== words ? <button type="button" disabled={off} onClick={() => setAgreedTo(words)} className={`${quiet} w-full`} data-testid="scout-words-ok">Sí, quiero usar {slips.map(item => `“${item.word}”`).join(", ")}</button>
        : !lead.url ? <><p className="mb-2 text-[15px] text-[#ffcf8a]">No tiene enlace, así que no se puede mandar desde aquí. Cópiala y publícala donde la viste.</p>{byHand(`${main} w-full`)}{copied !== null && didIt}</>
        : mode === "asistido" ? <>{byHand(`${main} w-full`)}<p className="mt-1.5 text-center text-sm leading-snug text-[#c4bfd2] [text-wrap:balance]">Aquí no se puede enviar solo: la pegas y la publicas tú.</p></>
        : <><button type="button" disabled={off} onClick={() => onSend(words, base, slips.length > 0)} className={`${main} w-full`}>{lead.send.label}</button><div className="mt-1 text-center">{byHand(textLink)}</div></>)}
      {pending && reasons}
      {queued && <>{lead.send.queued ? <><p className="text-[15px] leading-snug text-[#c4bfd2]">{mode === "cola" ? "Espera a la próxima tanda. Todavía no se ha publicado." : "Está por salir. Todavía no se ha enviado."}</p><button type="button" disabled={off} onClick={onUnqueue} className={`${quiet} mt-3 w-full`}>{busy ? "Guardando…" : "Sacar de la cola"}</button></>
        : <><p className="text-[15px] leading-snug text-[#c4bfd2]">La copiaste para publicarla tú. Falta que la publiques.</p>{didIt}<div className="mt-1 flex flex-wrap justify-center gap-x-5"><button type="button" onClick={() => void again()} className={textLink}>Copiar otra vez</button>{lead.undoTo && <button type="button" disabled={off} onClick={onUnqueue} className={textLink}>Devolver a pendientes</button>}</div></>}</>}
      {doubt && <div className="space-y-3" data-testid="scout-question">
        <p className="text-lg font-semibold">Sin confirmar. ¿Salió?</p>
        <p className="text-[15px] text-[#c4bfd2]">Se mandó y no llegó la respuesta. No se repite sola: {partner ? "mira en tus correos enviados si está." : "abre la conversación y mira si está."}</p>
        <div className="grid grid-cols-2 gap-2"><button type="button" disabled={off} onClick={() => onAnswer(true)} className={main}>{busy ? "Guardando…" : "Sí"}</button><button type="button" disabled={off} onClick={() => onAnswer(false)} className={quiet}>No</button></div>
        {reasons}
      </div>}
      {(pending || queued) && copiedLine}
      {lead.state === "enviado" && next("respondio", "Respondió")}
      {lead.state === "respondio" && <><p className="mb-2 text-[15px] text-[#c4bfd2]">Márcalo solo si sabes que ya entró.</p>{next("entro_kong", "Entró a KONG")}</>}
      {lead.state === "entro_kong" && <p className="text-[15px] text-[#c4bfd2]">{lead.joinedBy === "enlace" ? "Se sabe porque entró con su propio enlace." : lead.joinedBy === "manual" ? "Lo marcaste tú." : "No consta cómo se supo."}</p>}
      {lead.state === "descartado" && <p className={`text-[15px] text-[#c4bfd2] ${wrap}`}>Motivo: {lead.discardReason || "no consta"}.</p>}
      {lead.state === "descartado" && lead.undoTo === "encontrado" && <button type="button" disabled={off} onClick={() => onState("encontrado")} className={`${quiet} mt-3 w-full`}>{busy === "state" ? "Guardando…" : "Recuperar"}</button>}
      {asking && (lead.state === "enviado" || lead.state === "respondio") && reasons}
    </div>
  </article>;
}
