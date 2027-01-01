// Which accounts are KONG's. Nothing goes out on them without the owner's own yes, whatever brand a post says it is of.
import type { SocialNetwork } from "@shared/social-hub";
import { METRICOOL_IMPORTED_ACCOUNTS } from "@shared/social-hub-accounts";

type Account = { network: string; accountId: string; label?: string; brand?: string; handle?: string };
const bare = (text: string) => text.trim().toLowerCase().replace(/^(?:@|u\/)+/, "");
/** Wider than what is used to publish: a page that only looks like KONG's waits for a yes too. */
const LOOKS = /(?:^|[^a-z])kong(?:$|[^a-z])|kong\.app|kongnightlife/i;
const IMPORTED: Account[] = METRICOOL_IMPORTED_ACCOUNTS;

/** `connected`: the accounts that signed in, and the ones of the settings. A post may name one by its number or by its label. */
export function isKongAccount(network: SocialNetwork, accountId: string, connected: readonly Account[] = []): boolean {
  if (LOOKS.test(accountId)) return true;
  return [...IMPORTED, ...connected].some((a) => a.network === network && (bare(a.accountId) === bare(accountId) || (!!a.label && bare(a.label) === bare(accountId)) || (!!a.handle && bare(a.handle) === bare(accountId)))
    && (a.brand?.trim().toLowerCase() === "kong" || LOOKS.test(a.label ?? "") || LOOKS.test(a.handle ?? "")));
}
