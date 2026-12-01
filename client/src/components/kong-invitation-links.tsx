import { KONG_INVITATION_AGENT_ID, KONG_INVITATION_NAME } from "@shared/kong-invitation-agent";

export const trackingSheetUrl = "https://docs.google.com/spreadsheets/d/1eWnf3nw7ZEV4Ax52KzL8hV0DzywPya7EQ1W6laSN_y0/edit#gid=1359902075";

export function KongInvitationLinks() {
  return <section aria-label={KONG_INVITATION_NAME} className="space-y-2 rounded-lg border p-3">
    <h3 className="font-semibold">{KONG_INVITATION_NAME}</h3>
    <p className="text-sm">El equipo de KONG coordina los correos a artistas. Apps Script realiza los envíos.</p>
    <nav aria-label="Seguimiento de DJs" className="flex flex-wrap gap-4 text-sm underline">
      <a href={`/agents-office?agent=${encodeURIComponent(KONG_INVITATION_AGENT_ID)}`}>Ver agente en Empresa</a>
      <a href="/agents-office?panel=kong-invitations">Ver recibos de campaña</a>
      <a href={trackingSheetUrl} target="_blank" rel="noopener noreferrer">Seguimiento de invitaciones</a>
    </nav>
  </section>;
}
