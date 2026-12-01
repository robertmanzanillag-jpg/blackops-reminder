import { djActivitySchema, type DjActivity } from "../shared/kong-dj-activity";

export function createDjActivityReader(request: typeof fetch = fetch, clock = Date.now) {
  let cached: DjActivity | null = null;
  let expires = 0;
  let pending: Promise<DjActivity | null> | undefined;
  return async (key: string | undefined): Promise<DjActivity | null> => {
    if (!key) return null;
    if (clock() < expires) return cached;
    if (!pending) pending = (async () => {
      try {
        const response = await request("https://kongnightlife.com/api/integrations/dj-invitations/activity", {
          redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3500),
          headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        });
        if (!response.ok) throw Error("unavailable");
        cached = djActivitySchema.parse(await response.json());
      } catch { cached = null; }
      expires = clock() + (cached ? 30_000 : 10_000);
      return cached;
    })().finally(() => { pending = undefined; });
    return pending;
  };
}

export const readDjActivity = createDjActivityReader();
