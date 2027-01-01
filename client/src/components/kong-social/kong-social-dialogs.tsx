import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { KongSocialError, editPiece } from "./kong-social-api";
import { NETWORK_NAME, allByHand, aloneNetworks, canChange, count, dayWords, destinations, groupNetworks, hands, hashtagText, isApproved, isPast, mediaOf, miamiInput, miamiToIso, networkList, notConnected, pieceName, readHashtags, scheduledIn, whenOf, type PieceGroup } from "./kong-social-model";
import { PieceFile, PieceNetworks, PieceText, filesState, focus, main, other, type Files } from "./kong-social-piece";
import { KONG_SOCIAL_NETWORKS, type KongAccount, type KongMedia, type KongNetwork, type KongPiece } from "./kong-social-types";

export function Panel({ title, onClose, children, wide = false, testId }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; testId: string }) {
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}><Dialog.Portal>
    <Dialog.Overlay className="fixed inset-0 z-[250] bg-black/70" />
    <Dialog.Content data-testid={testId} aria-describedby={undefined} className={cn("fixed inset-x-0 bottom-0 z-[251] mx-auto flex max-h-[92svh] w-full flex-col rounded-t-3xl border border-[#2f2a3b] bg-[#17131f] text-white outline-none [color-scheme:dark] sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2 sm:rounded-3xl", wide ? "max-w-3xl" : "max-w-xl")}>
      <Dialog.Title className="shrink-0 pb-3 pl-5 pr-16 pt-5 text-xl font-bold leading-tight">{title}</Dialog.Title>
      {children}
      <Dialog.Close className={`absolute right-3 top-3 grid h-11 w-11 place-items-center rounded-full text-[#c4bfd2] ${focus}`}><X className="h-5 w-5" aria-hidden="true" /><span className="sr-only">Cerrar</span></Dialog.Close>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}
export const Body = ({ children }: { children: ReactNode }) => <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">{children}</div>;
const Foot = ({ children }: { children: ReactNode }) => <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[#2f2a3b] px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">{children}</div>;
const warn = "mt-2 text-[15px] leading-snug text-[#ffb98a]";

export function PieceViewer({ piece, media, accounts, files, onClose }: { piece: KongPiece; media: KongMedia; accounts: KongAccount[]; files: Files; onClose: () => void }) {
  return <Panel wide testId="kong-social-viewer" title={`${whenOf(piece.slotAt)} · ${piece.venue || "Sin local"}${media === piece.media ? "" : media === piece.media4k ? " · en 4K" : " · versión para TikTok"}`} onClose={onClose}><Body><div className="grid gap-4 sm:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
    <PieceFile piece={piece} media={media} files={files} eager player className="mx-auto max-h-[68svh] max-w-full rounded-xl" />
    <div className="space-y-3"><PieceNetworks piece={piece} accounts={accounts} /><PieceText piece={piece} /></div>
  </div></Body></Panel>;
}

/** The last look at the whole batch. `groups` is a picture of what was on screen: a later reading does not get into it. */
export function ApproveWeek({ weekOf, groups, leftOut, accounts, files, busy, onApprove, onClose }: {
  weekOf: string; groups: PieceGroup[]; leftOut: string[]; accounts: KongAccount[]; files: Files; busy: boolean; onApprove: (pieces: KongPiece[]) => void; onClose: () => void;
}) {
  const [waited, setWaited] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setWaited(true), 20_000); return () => clearTimeout(timer); }, []);
  const stateOf = (group: PieceGroup) => { const states = group.pieces.map(piece => filesState(piece, files)); return states.includes("error") ? "error" : states.every(state => state === "ok") ? "ok" : undefined; };
  const ready = groups.filter(group => stateOf(group) === "ok"), pending = waited ? 0 : groups.filter(group => !stateOf(group)).length;
  const goes = pending ? groups : ready, sent = goes.flatMap(group => group.pieces), lost = groups.length - ready.length, where = destinations(sent), off = notConnected(accounts, where.map(row => row.network).filter(network => sent.some(piece => aloneNetworks(piece).includes(network)))), hand = where.filter(row => row.byHand);
  return <Panel testId="kong-social-approve-week" title={`¿Aprobar ${count(goes.length, "pieza", "piezas")} de la semana del ${dayWords(weekOf)}?`} onClose={onClose}>
    <Body>
      <ul className="space-y-1 text-[15px]" data-testid="approve-destinations">{where.map(row => { const account = accounts.find(item => item.network === row.network); return <li key={row.network}><strong className="font-semibold">{NETWORK_NAME[row.network]}</strong>{account?.label ? ` ${account.label}` : ""}: {row.pieces}{!row.byHand ? "" : row.byHand === row.pieces ? ", las programas tú" : `, ${row.byHand} ${row.byHand === 1 ? "la programas" : "las programas"} tú`}</li>; })}</ul>
      <p className="mt-3 text-[15px] leading-snug text-[#c4bfd2]">{hand.length ? "Cada una sale sola a su hora, menos las que programas tú: esas te quedan en una lista. " : "Cada una sale sola a su hora. "}Si después cambias una, su aprobación se anula.</p>
      {off.length > 0 && <p className={warn}>{networkList(off)}: sin conectar. Ahí no sale nada hasta que se conecte.</p>}
      {!pending && lost > 0 && <p className={warn} data-testid="approve-lost">{lost === 1 ? "1 pieza queda sin aprobar porque su archivo no abrió." : `${lost} piezas quedan sin aprobar porque sus archivos no abrieron.`}</p>}
      {leftOut.map(text => <p key={text} className={warn}>{text}</p>)}
      <ul className="mt-4 divide-y divide-[#2f2a3b] border-t border-[#2f2a3b]">{groups.map(group => { const { lead } = group, all = [...new Map(group.pieces.flatMap(piece => mediaOf(piece).map(media => [media.url, { piece, media }] as const))).values()], texts = [...new Set(group.pieces.map(piece => piece.caption))]; return <li key={group.key} className="flex gap-3 py-3">
        <div className="flex w-16 shrink-0 flex-col gap-1">{all.map(({ piece, media }, index) => <PieceFile key={media.url} piece={piece} media={media} files={files} eager className={cn("rounded-md", index > 0 && "w-9")} />)}</div>
        <div className="min-w-0"><p className="text-[15px] font-semibold">{whenOf(lead.slotAt)} · {lead.venue}</p><p className="text-sm text-[#a9a4b8]">{networkList(groupNetworks(group))}</p>{texts.map(text => <p key={text} lang="en" className="mt-1 line-clamp-2 text-sm [overflow-wrap:anywhere]">{text}</p>)}</div>
      </li>; })}</ul>
    </Body>
    <Foot>
      <Button className={main} disabled={busy || pending > 0 || !ready.length} onClick={() => onApprove(ready.flatMap(group => group.pieces))} data-testid="approve-week-yes">{busy ? "Aprobando…" : pending ? `Cargando archivos (${groups.length - pending} de ${groups.length})` : ready.length ? `Sí, aprobar ${count(ready.length, "pieza", "piezas")}` : "No hay nada que aprobar"}</Button>
      <Button variant="outline" className={other} onClick={onClose}>Volver a mirar</Button>
    </Foot>
  </Panel>;
}

/** All the networks of the post, or only one of them. */
function Which({ pieces, value, onChange, question }: { pieces: KongPiece[]; value: string; onChange: (value: string) => void; question: string }) {
  if (pieces.length < 2) return null;
  return <fieldset><legend className={label}>{question}</legend>{[{ id: "all", text: "Todas las redes" }, ...pieces.map(piece => ({ id: piece.id, text: `Solo ${networkList(piece.networks)}` }))].map(row => <label key={row.id} className="flex min-h-11 items-center gap-3 text-[15px]"><input type="radio" name="kong-which" value={row.id} checked={value === row.id} onChange={() => onChange(row.id)} className={`h-5 w-5 accent-[#a274ff] ${focus}`} />{row.text}</label>)}</fieldset>;
}
export function RejectGroup({ group, busy, onReject, onClose }: { group: PieceGroup; busy: boolean; onReject: (pieces: KongPiece[]) => void; onClose: () => void }) {
  const open = group.pieces.filter(canChange), [which, setWhich] = useState("all"), pieces = which === "all" ? open : open.filter(piece => piece.id === which), alone = pieces.flatMap(aloneNetworks), scheduled = pieces.flatMap(scheduledIn);
  return <Panel testId="kong-social-reject" title="¿Rechazar esta pieza?" onClose={onClose}>
    <Body><p className="mb-4 text-[15px] leading-relaxed">La de {pieceName(group.lead)}. {alone.length ? `No saldrá en ${networkList(alone)}` : "Se quita de la lista para programar"}{pieces.some(isApproved) ? ", aunque ya estaba aprobada" : ""}.</p><Which pieces={open} value={which} onChange={setWhich} question="¿Dónde la rechazas?" />{scheduled.length > 0 && <p className={warn}>Ya la programaste en {networkList(scheduled)}. Bórrala también allí.</p>}</Body>
    <Foot><Button className={`${main} bg-[#b4232f] hover:bg-[#c92d3a]`} disabled={busy} onClick={() => onReject(pieces)}>{busy ? "Rechazando…" : "Sí, rechazar"}</Button><Button variant="outline" className={other} onClick={onClose}>No, dejarla</Button></Foot>
  </Panel>;
}

const label = "mb-1.5 block text-[15px] font-semibold", field = "border-[#4a4458] bg-black/40 text-base md:text-base";
const fieldsOf = (piece: KongPiece, title: string) => ({ caption: piece.caption, tags: hashtagText(piece.hashtags), slot: miamiInput(piece.slotAt), networks: piece.networks, title });
export function EditGroup({ group, accounts, onSaved, onStale, onClose }: { group: PieceGroup; accounts: KongAccount[]; onSaved: (items: KongPiece[], voided: boolean, done: boolean) => void; onStale: () => void; onClose: () => void }) {
  // The pieces as they were when the form opened: each hash goes back with its change.
  const [open] = useState(() => group.pieces.filter(canChange)), [which, setWhich] = useState("all"), [done, setDone] = useState<string[]>([]);
  const chosen = which === "all" ? open : open.filter(piece => piece.id === which), from = chosen[0], owner = chosen.find(piece => piece.networks.includes("youtube")), before = fieldsOf(from, owner?.youtubeTitle ?? "");
  const [now, setNow] = useState(before), { caption, tags, slot, networks, title } = now, set = (change: Partial<typeof now>) => setNow(old => ({ ...old, ...change }));
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<{ kind: string; text: string; more: string[] } | null>(null), [leaving, setLeaving] = useState(false), sending = useRef(false), alert = useRef<HTMLDivElement>(null);
  const edited = { caption: caption !== before.caption, tags: tags !== before.tags, slot: slot !== before.slot, networks: chosen.length === 1 && networks.join() !== before.networks.join(), title: title !== before.title }, dirty = Object.values(edited).some(Boolean);
  const approved = chosen.some(isApproved), photo = from.kind === "flyer_photo", youtube = chosen.length > 1 ? !!owner : networks.includes("youtube"), scheduled = chosen.flatMap(scheduledIn), differ = new Set(chosen.map(piece => `${piece.caption}\n${piece.hashtags.join(" ")}`)).size > 1;
  useEffect(() => { if (problem || leaving) alert.current?.focus(); }, [problem, leaving]);
  const close = () => { if (sending.current) return; if (dirty && !leaving) setLeaving(true); else onClose(); };
  /** What he already wrote stays; the rest takes the values of the network that he chose. */
  const choose = (id: string) => { const next = id === "all" ? open : open.filter(piece => piece.id === id), base = fieldsOf(next[0], next.find(piece => piece.networks.includes("youtube"))?.youtubeTitle ?? ""); setNow({ caption: edited.caption ? caption : base.caption, tags: edited.tags ? tags : base.tags, slot: edited.slot ? slot : base.slot, title: edited.title ? title : base.title, networks: base.networks }); setWhich(id); setProblem(null); };
  const save = async () => {
    if (sending.current) return;
    // The hour of an untouched field is sent as it came, with its seconds.
    const slotAt = edited.slot ? miamiToIso(slot) : from.slotAt, more = [
      ...caption.trim() ? [] : ["Escribe el texto."], ...youtube && !title.trim() ? ["Escribe el título para YouTube."] : [], ...slotAt ? isPast({ ...from, slotAt }, Date.now()) ? ["Esa hora ya pasó. Elige una que venga."] : [] : ["Elige el día y la hora."], ...chosen.length > 1 || networks.length ? [] : ["Elige al menos una red."]];
    setLeaving(false);
    if (more.length || !slotAt) { setProblem({ kind: "rule", text: "Falta corregir esto:", more }); return; }
    sending.current = true; setBusy(true); setProblem(null); const saved: KongPiece[] = []; let at = from;
    try {
      // Only what he changed goes to each network: a text or a title of its own stays as it is.
      for (const piece of chosen.filter(item => !done.includes(item.id))) { at = piece; const nets = chosen.length > 1 ? piece.networks : networks, { item } = await editPiece(piece, { caption: edited.caption ? caption.trim() : piece.caption, hashtags: edited.tags ? readHashtags(tags) : piece.hashtags, slotAt: edited.slot ? slotAt : piece.slotAt, networks: nets, youtubeTitle: nets.includes("youtube") ? (edited.title ? title.trim() : piece.youtubeTitle ?? null) : null }); saved.push(item); }
      onSaved(saved, approved, true);
    } catch (error) {
      const known = error instanceof KongSocialError ? error : new KongSocialError("server", "El servidor no pudo responder."), some = [...done, ...saved.map(piece => piece.id)];
      if (saved.length) { onSaved(saved, approved, false); setDone(some); }
      const half = some.length ? `Ya se guardó en ${networkList(chosen.filter(piece => some.includes(piece.id)).flatMap(piece => piece.networks))}. En ${networkList(at.networks)} no: ` : "";
      setProblem({ kind: known.kind, more: known.problems.filter(text => text !== known.message), text: half + (known.kind === "session" ? "Tu sesión terminó y el cambio no se guardó. Entra en otra pestaña, vuelve aquí y guarda otra vez: tu texto sigue en esta ventana." : known.kind === "changed" ? "La pieza cambió mientras la editabas, así que esto no se guardó. Copia tu texto, cierra esta ventana y mira la versión nueva." : known.kind === "no-answer" ? "No hubo respuesta, así que no sé si se guardó. Copia tu texto, cierra esta ventana y mira cómo quedó." : known.message) });
      if (known.kind === "changed" || known.kind === "no-answer") onStale();
    } finally { sending.current = false; setBusy(false); }
  };
  const offered = KONG_SOCIAL_NETWORKS.filter(network => from.networks.includes(network) || (!from.networks.some(item => item === "tiktok" || item === "instagram") && (network === "facebook" || network === "youtube")));
  const toggle = (network: KongNetwork, on: boolean) => set({ networks: KONG_SOCIAL_NETWORKS.filter(item => item === network ? on : networks.includes(item)) });
  return <Panel testId="kong-social-edit" title={`Editar la de ${whenOf(from.slotAt)}`} onClose={close}>
    <Body><form id="kong-social-edit-form" className="space-y-5" onSubmit={event => { event.preventDefault(); void save(); }}>
      {/* A change that is half saved ends with the same networks. */}{!done.length && <Which pieces={open} value={which} onChange={choose} question="¿Dónde quieres el cambio?" />}
      {approved && <p className="rounded-xl border border-[#ff9a52] px-4 py-3 text-[15px] leading-snug" data-testid="edit-voids">Esta pieza ya está aprobada. Si guardas un cambio, la aprobación se anula y no sale hasta que la apruebes otra vez.{scheduled.length > 0 && ` También la programaste en ${networkList(scheduled)}: cámbiala allí.`}</p>}
      <div><label className={label} htmlFor="kong-edit-caption">Texto</label><Textarea id="kong-edit-caption" lang="en" value={caption} onChange={event => set({ caption: event.target.value })} className={`min-h-40 leading-relaxed ${field}`} />{differ && <p className="mt-1 text-sm text-[#ffb98a]">Ahora cada red tiene su propio texto. Si cambias este, queda igual en todas.</p>}</div>
      <div><label className={label} htmlFor="kong-edit-tags">Hashtags</label><Textarea id="kong-edit-tags" lang="en" autoCapitalize="none" value={tags} onChange={event => set({ tags: event.target.value })} className={`min-h-16 ${field}`} aria-describedby="kong-edit-tags-help" /><p id="kong-edit-tags-help" className="mt-1 text-sm text-[#a9a4b8]">De 5 a 8, separados por espacios. Hay {readHashtags(tags).length}.</p></div>
      {youtube && <div><label className={label} htmlFor="kong-edit-title">Título en YouTube</label><Input id="kong-edit-title" lang="en" maxLength={100} value={title} onChange={event => set({ title: event.target.value })} className={`min-h-11 ${field}`} /></div>}
      <div><label className={label} htmlFor="kong-edit-slot">Día y hora, en Miami</label><Input id="kong-edit-slot" type="datetime-local" value={slot} onChange={event => set({ slot: event.target.value })} className={`min-h-11 w-full max-w-72 ${field}`} /></div>
      {chosen.length === 1 && <fieldset><legend className={label}>Redes</legend>{photo ? <p className="text-[15px] text-[#c4bfd2]">Facebook. Las fotos solo salen ahí.</p> : offered.length === 1 ? <p className="text-[15px] text-[#c4bfd2]">{networkList(offered)}. Es una pieza aparte{allByHand(from) ? ", que programas tú" : ""}.</p> : <div className="grid grid-cols-2 gap-x-3">{offered.map(network => <label key={network} className="flex min-h-11 items-center gap-3 text-[15px]"><Checkbox checked={networks.includes(network)} onCheckedChange={on => toggle(network, on === true)} className={`h-5 w-5 ${focus}`} /><span>{NETWORK_NAME[network]}{hands(from).some(item => item === network) ? <span className="block text-sm text-[#a9a4b8]">lo programas tú</span> : notConnected(accounts, [network]).length > 0 && <span className="block text-sm text-[#ffb98a]">sin conectar</span>}</span></label>)}</div>}</fieldset>}
    </form></Body>
    {(problem || leaving) && <div ref={alert} tabIndex={-1} role="alert" className="max-h-44 shrink-0 overflow-y-auto border-t border-[#ff9a52] px-5 py-3 text-[15px] leading-snug outline-none" data-testid="edit-problem">
      {leaving ? <><p>Tienes cambios sin guardar.</p><div className="mt-2 flex flex-wrap gap-2"><Button variant="outline" className={other} onClick={() => setLeaving(false)}>Seguir editando</Button><Button variant="outline" className={other} onClick={onClose}>Salir sin guardar</Button></div></>
        : <><p>{problem!.text}</p>{problem!.more.length > 0 && <ul className="mt-1 list-disc space-y-1 pl-5">{problem!.more.map(text => <li key={text}>{text}</li>)}</ul>}{problem!.kind === "session" && <a href="/agents-office/redes-kong" target="_blank" rel="noreferrer" className={`mt-1 inline-flex min-h-11 items-center underline underline-offset-4 ${focus}`}>Entrar en otra pestaña</a>}</>}
    </div>}
    {!leaving && <Foot><Button type="submit" form="kong-social-edit-form" className={main} disabled={busy || !dirty || problem?.kind === "changed" || problem?.kind === "no-answer"}>{busy ? "Guardando…" : approved ? "Guardar y anular la aprobación" : "Guardar"}</Button><Button variant="outline" className={other} disabled={busy} onClick={close}>Cancelar</Button></Foot>}
  </Panel>;
}
