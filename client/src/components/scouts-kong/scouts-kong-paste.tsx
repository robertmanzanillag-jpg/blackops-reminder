import { useMemo, useRef, useState } from "react";
import * as Sheet from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { readPasted, sayError, scoutsApi, ScoutError, type ScoutLead } from "./scouts-kong-data";
import { chip, field, focus, main, quiet, wrap } from "./scouts-kong-style";

type Result = { kind: "nueva" | "repetida" | "rechazada" | "sin saber" | "sin enviar"; title: string; why: string };
const LOOK: Record<Result["kind"], string> = { nueva: "text-[#8be0b0]", repetida: "text-[#c9b2ff]", rechazada: "text-[#ff8089]", "sin saber": "text-[#ffcf8a]", "sin enviar": "text-[#ffcf8a]" };
const KINDS = Object.keys(LOOK) as Result["kind"][];

/** The only way in for Reddit and closed Facebook groups, one or many at once. Only what the server really saved leaves the box. */
export function PasteConversations({ onSaved }: { onSaved: (lead: ScoutLead) => void }) {
  const [open, setOpen] = useState(false), [words, setWords] = useState(""), [progress, setProgress] = useState(""), [error, setError] = useState(""), [results, setResults] = useState<Result[]>([]), lock = useRef(false), area = useRef<HTMLTextAreaElement>(null);
  const blocks = useMemo(() => readPasted(words), [words]), busy = !!progress, tally = (kind: Result["kind"]) => results.filter(row => row.kind === kind).length;
  async function save() {
    if (lock.current) return; if (!blocks.length) { setError("Pega primero lo que escribió la persona."); return area.current?.focus(); }
    lock.current = true; setError(""); setResults([]);
    const done: Result[] = [], left: string[] = []; let first: ScoutLead | null = null, stopped = "";
    for (const [index, block] of blocks.entries()) {
      const title = (block.body.group_name ? `${block.body.group_name}: ` : "") + (block.body.text || block.raw).replace(/\s+/g, " ").slice(0, 70); let row: Result;
      setProgress(`Guardando ${index + 1} de ${blocks.length}…`);
      if (stopped) row = { kind: "sin enviar", title, why: stopped };
      else if (block.problem) row = { kind: "rechazada", title, why: block.problem };
      else try { const { lead, existing } = await scoutsApi.paste(block.body); first ??= lead; row = { kind: existing ? "repetida" : "nueva", title, why: existing ? "Ya la tenías guardada." : "" }; }
      catch (reason) {
        const known = reason instanceof ScoutError ? reason : null; row = known && ["YA_VISTO", "MISMA_PERSONA"].includes(known.code) ? { kind: "repetida", title, why: known.message } : { kind: !known || known.unsure ? "sin saber" : "rechazada", title, why: sayError(reason) };
        // No connection, no session or switched off: the rest would fail the same way.
        if (!known || [0, 401, 403, 503].includes(known.status)) stopped = "No se envió porque falló la anterior.";
      }
      if (row.kind !== "nueva" && row.kind !== "repetida") left.push(block.raw);
      done.push(row); setResults([...done]); setWords([...left, ...blocks.slice(index + 1).map(own => own.raw)].join("\n---\n"));
    }
    setProgress(""); lock.current = false; if (first) onSaved(first);
  }
  return <Sheet.Root open={open} onOpenChange={setOpen}>
    <Sheet.Trigger className={`${quiet} w-full`}>Pegar conversaciones</Sheet.Trigger>
    <Sheet.Portal>
      <Sheet.Overlay className="fixed inset-0 z-[250] bg-black/60" />
      <Sheet.Content className="fixed inset-x-0 bottom-0 z-[251] mx-auto max-h-[92svh] max-w-xl overflow-y-auto rounded-t-3xl bg-[#17131f] px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5 text-white outline-none [color-scheme:dark] lg:bottom-auto lg:top-[4vh] lg:rounded-3xl">
        <Sheet.Title className="pr-12 text-2xl font-bold">Pegar conversaciones</Sheet.Title>
        <Sheet.Description className="mt-1 text-[15px] leading-snug text-[#c4bfd2]">Para Reddit y grupos cerrados de Facebook, que los scouts no abren. Una o varias. No pegues teléfonos ni correos.</Sheet.Description>
        <form className="mt-4 space-y-3" noValidate onSubmit={event => { event.preventDefault(); void save(); }}>
          <label className="block text-sm text-[#c4bfd2]" htmlFor="scouts-paste-words">Conversaciones</label>
          <textarea id="scouts-paste-words" ref={area} value={words} readOnly={busy} onChange={event => { setWords(event.target.value); setError(""); }} rows={9} aria-describedby="scouts-paste-help" placeholder={"Enlace: https://…\nGrupo: nombre del grupo\nReglas: sí\nLo que escribió la persona"} className={field} />
          <p id="scouts-paste-help" className="text-sm leading-snug text-[#c4bfd2]">Solo hace falta lo que escribió la persona. Si copias también cuándo (“3 d”, “December 20”), no te lo pregunto. Lo demás es opcional; pon “Reglas: sí” solo si leíste que el grupo deja promocionar. Varias juntas: pega cada texto con su enlace, uno debajo de otro. Si no tienen enlace, separa con una línea ---.</p>
          <div className="flex min-h-11 items-center justify-between gap-3"><p className="text-[15px]" role="status">{progress || (blocks.length ? `${blocks.length} ${blocks.length === 1 ? "conversación" : "conversaciones"} en la caja` : "")}</p>
            {blocks.length > 0 && !busy && <button type="button" className={chip} onClick={() => { setWords(value => `${value.trimEnd()}\n---\n`); area.current?.focus(); }}>Añadir otra</button>}</div>
          {error && <p role="alert" className="text-[15px] text-[#ff8089]">{error}</p>}
          <button type="submit" disabled={busy} className={`${main} w-full`}>{busy ? "Guardando…" : blocks.length > 1 ? `Guardar las ${blocks.length}` : "Guardar"}</button>
        </form>
        {results.length > 0 && <section aria-label="Cómo quedó" className="mt-5 border-t border-[#34303f] pt-4" data-testid="scouts-paste-results">
          <p role="status" className="text-base font-semibold">{KINDS.filter(tally).map(kind => `${tally(kind)} ${kind}${tally(kind) > 1 && !kind.startsWith("sin") ? "s" : ""}`).join(", ")}.{!busy && words && " Lo que no entró sigue en la caja."}</p>
          <ul className="mt-2 space-y-2">{results.map((row, index) => <li key={index} className={`text-[15px] leading-snug ${wrap}`}><strong className={LOOK[row.kind]}>{row.kind[0].toUpperCase() + row.kind.slice(1)}.</strong> <bdi>{row.title}</bdi>{row.why && <span className="block text-sm text-[#c4bfd2]">{row.why}</span>}</li>)}</ul>
          {!busy && tally("nueva") + tally("repetida") > 0 && <Sheet.Close className={`${quiet} mt-4 w-full`}>Ver las conversaciones</Sheet.Close>}
        </section>}
        <Sheet.Close className={`absolute right-3 top-3 grid h-11 w-11 place-items-center rounded-full text-[#c4bfd2] ${focus}`}><X className="h-5 w-5" aria-hidden="true" /><span className="sr-only">Cerrar</span></Sheet.Close>
      </Sheet.Content>
    </Sheet.Portal>
  </Sheet.Root>;
}
