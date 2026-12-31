import { applyKongTechPass, emptyKongTechState, kongTechDay, KONG_TECH_TARGETS, type KongTechCheck, type KongTechState } from "../../shared/kong-tech-team";
import { applyKongWatchSignals, emptyKongWatchState, type KongWatchState } from "../../shared/kong-watch-alerts";
import { KONG_SCREENS_DEVICES, KONG_SCREEN_IDS } from "../../shared/kong-screens";

/** Invented states, built with the watcher's own rules. `good` = everything that can be measured is fine; `bad` = events do not answer. */
export function kongCrewFixture(kind: "good" | "bad", now: number): { state: KongTechState; watch: KongWatchState; signals: unknown } {
  const iso = (minutes: number) => new Date(now - minutes * 60_000).toISOString(), bad = kind === "bad";
  const pass = (minutes: number) => ({ at: now - minutes * 60_000, sha: "a".repeat(40), skipped: [], checks: KONG_TECH_TARGETS.map((target): KongTechCheck => ({ target: target.id, ok: true, ms: target.baseMs, bytes: target.baseBytes || 1000, code: null, ...(bad && target.id === "events" ? { ok: false, code: "HTTP_500" } : {}) })) });
  const state = applyKongTechPass(applyKongTechPass(emptyKongTechState(), pass(42)), pass(12));
  const area = { resultAt: iso(95), attention: [] };
  Object.assign(state, {
    org: { checkedAt: iso(12), kongRead: true, briefAt: iso(300), legal: [], legalAt: null, areas: { datos: area, confianza: area, crecimiento: area }, repairAt: iso(600), reviewAt: iso(540), academy: null },
    flow: { checkedAt: iso(12), canRepair: !bad, blockers: bad ? [{ code: "PAUSED", text: "La reparación está en pausa. Reanúdala desde la oficina." }] : [], journal: {}, sourceTotal: null },
    ready: { checkedAt: iso(12), measured: true, reason: null, headSha: null, count: 2, changes: [{ pr: 101, title: "fix: la lista de locales carga más rápido" }, { pr: 102, title: "feat: botón para guardar un evento" }], awaitingApproval: bad ? 1 : 0, awaitingDeployment: [] },
    reports: [{ day: kongTechDay(now), quiet: false, builtAt: iso(20), text: bad ? "KONG: todavía NO publiques: 1 de 2 cambios no está listo.\nCon sus pruebas bien:\n- La lista de locales carga más rápido (#101)\nNo están listos:\n- Botón para guardar un evento (#102): sus pruebas no han terminado.\nAl publicar salen todos juntos; por eso conviene esperar.\n\nSigue abierto:\n- Lista de eventos: respondió con error 500."
      : "KONG: listo para publicar (2 cambios)\nLo que cambia:\n- La lista de locales carga más rápido (#101)\n- Botón para guardar un evento (#102)\nTambién se probaron todos juntos. Publica de madrugada: por la noche es cuando KONG tiene más gente.\n\nRevisiones: 48 comprobaciones, todas bien.\nNo hay fallos abiertos." }],
    messages: [{ key: "diario:x", group: "diario", kind: "diario", state: "sent", claim: "x", at: iso(18) }],
  });
  const watch = emptyKongWatchState();
  Object.assign(watch, { at: iso(12), alerts: applyKongWatchSignals([], [], now), screens: { at: iso(130), rows: KONG_SCREEN_IDS.flatMap(screen => KONG_SCREENS_DEVICES.map(device => ({ screen, device, state: "ok", codes: [] }))) } });
  const signals = { checkedAt: iso(14), rows: [{ id: "money", label: "Dinero, 24 horas", text: "cobrados sin entrada 0; cobrados dos veces 0" }, { id: "whatsapp", label: "Lector de WhatsApp", text: "leyó hace menos de una hora" }, { id: "app", label: "App", text: "no medido" }] };
  return { state, watch, signals: bad ? undefined : signals };
}
