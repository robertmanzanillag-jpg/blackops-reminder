import type { Express } from "express";
import { createOfficeWake, officeWakeEnabled, officeWakeSecret, verifyOfficeWake, OFFICE_WAKE_HOLD_MS, OFFICE_WAKE_PATH, type OfficeWakeView } from "./office-wake";
import { runOfficeChild } from "./office-wake-child";

type Wake = Pick<ReturnType<typeof createOfficeWake>, "request" | "status" | "whenIdle">;

/** Pure handler: signed body in, status code and JSON out. Never echoes request content. */
export async function handleOfficeWake(input: {
  env: Readonly<Record<string, string | undefined>>; now: number; wake: Wake;
  rawBody: unknown; signature: unknown; timestamp: unknown;
  /** Test seam for the held status call. */
  hold?: (ms: number) => Promise<void>;
}): Promise<{ status: number; body: OfficeWakeView | { code: string } }> {
  if (!officeWakeEnabled(input.env)) return { status: 503, body: { code: "OFFICE_WAKE_DISABLED" } };
  let request;
  try { request = verifyOfficeWake(input.rawBody, input.signature, input.timestamp, officeWakeSecret(input.env), input.now); }
  catch { return { status: 401, body: { code: "OFFICE_WAKE_UNAUTHORIZED" } }; }
  try {
    if (request.action === "wake") return { status: 200, body: await input.wake.request(request.target) };
    // Held status: keeps a request in flight (instance awake, CPU allocated) while the cycle runs.
    if (request.wait && input.wake.status().state === "running") {
      const hold = input.hold ?? ((ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms).unref?.(); }));
      await Promise.race([input.wake.whenIdle(), hold(OFFICE_WAKE_HOLD_MS)]);
    }
    return { status: 200, body: input.wake.status() };
  } catch { return { status: 409, body: { code: "OFFICE_WAKE_UNCONFIRMED" } }; }
}

let shared: ReturnType<typeof createOfficeWake> | undefined;
function defaultWake() {
  shared ??= createOfficeWake({
    env: process.env,
    now: () => Date.now(),
    runOffice: signal => runOfficeChild({ env: process.env }, signal),
    pokeFactory: async () => {
      const [{ notifyFactoryOrderSaved }, { getSoftwareFactoryOperatorRuntimeStatus }] = await Promise.all([
        import("./software-factory-loop"), import("./software-factory-asistente-runtime")]);
      const operator = getSoftwareFactoryOperatorRuntimeStatus();
      // Only a ready operator has a loop to nudge; a blocked one reports its code and stays blocked.
      if (operator.state === "ready") notifyFactoryOrderSaved();
      return { poked: operator.state === "ready", operator: operator.code };
    },
    log: message => console.warn(`[office-wake] ${message}`),
  });
  return shared;
}
export const stopOfficeWake = () => shared?.stop();

/**
 * Signed machine route for the always-on caller. The exact path is listed in isPublicApiRequest
 * (server/user-context.ts): there is no session, the HMAC in this handler is the only credential.
 */
export function registerOfficeWakeRoutes(app: Express, options: { wake?: Wake; now?: () => number; env?: Readonly<Record<string, string | undefined>> } = {}) {
  app.post(OFFICE_WAKE_PATH, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const env = options.env ?? process.env;
    const result = await handleOfficeWake({
      env, now: (options.now ?? Date.now)(), wake: options.wake ?? defaultWake(),
      rawBody: (req as { rawBody?: unknown }).rawBody, signature: req.get("x-office-wake-signature"), timestamp: req.get("x-office-wake-timestamp"),
    });
    res.status(result.status).json(result.body);
  });
}
