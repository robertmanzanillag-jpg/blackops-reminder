import type { Express, Request, Response } from "express";
import { getAuthenticatedCurrentUserId, getSystemUserId } from "./user-context";
import { officeSameOrigin } from "./office-routes";
import { createRepairInbox, repairLinkIdentity, RepairInboxError } from "./repair-inbox";

type Inbox = ReturnType<typeof createRepairInbox>;
export const REPAIR_LINK_PATH = "/api/integrations/office-repairs/link";

/** Off until OFFICE_REPAIR_LINK_PUBLIC_KEY holds the linked computer's Ed25519 public key. */
async function configuredInbox(): Promise<Inbox> {
  const { getCouncilStore } = await import("./agent-council-store");
  return createRepairInbox({ store: await getCouncilStore(), owner: getSystemUserId(), identity: repairLinkIdentity(process.env.OFFICE_REPAIR_LINK_PUBLIC_KEY) });
}

export function registerRepairInboxRoutes(app: Express, options: { inbox?: () => Promise<Inbox>; owner?: (req: Request) => boolean; sameOrigin?: (req: Request) => boolean } = {}) {
  const inbox = options.inbox || configuredInbox, sameOrigin = options.sameOrigin || officeSameOrigin;
  const owner = options.owner || ((req: Request) => { const id = getAuthenticatedCurrentUserId(req); return !!id && id === getSystemUserId(); });
  const send = async (res: Response, work: () => Promise<unknown>) => {
    res.set("Cache-Control", "no-store");
    try { res.json(await work()); }
    catch (error) {
      if (error instanceof RepairInboxError) return res.status(error.status).json({ code: error.code });
      res.status(503).json({ code: "REPAIR_INBOX_UNAVAILABLE" });
    }
  };
  const denied = (res: Response) => res.status(403).json({ code: "REPAIR_OWNER_REQUIRED" });

  app.get("/api/office-repairs", (req, res) => owner(req) ? send(res, async () => (await inbox()).view()) : denied(res));
  app.post("/api/office-repairs", (req, res) => owner(req) && sameOrigin(req) ? send(res, async () => (await inbox()).create(req.body)) : denied(res));
  app.post("/api/office-repairs/:ticket/decision", (req, res) => owner(req) && sameOrigin(req)
    ? send(res, async () => ({ order: await (await inbox()).decide(String(req.params.ticket), req.body?.candidate, req.body?.value) })) : denied(res));
  app.post("/api/office-repairs/:ticket/cancel", (req, res) => owner(req) && sameOrigin(req)
    ? send(res, async () => (await inbox()).cancel(String(req.params.ticket))) : denied(res));
  // No browser session here: the signature of the linked computer is the only credential.
  app.post(REPAIR_LINK_PATH, (req, res) => send(res, async () => (await inbox()).link(req.rawBody as Buffer | undefined, req.get("x-ceo-link-signature"))));
}
