import { assertSocialWebhookAllowed as assertDestination } from "../../shared/metricool-offline.mjs";

// Native networks may pull media themselves. Check every item, including legacy
// scheduled carousels, before mutating the queue or reading any credentials.
export function mediaProblem(urls: readonly string[] | undefined): string | undefined {
  if (urls == null) return undefined;
  if (!Array.isArray(urls)) return "SOCIAL_HUB_INVALID_MEDIA_URL";
  for (const url of urls) {
    try {
      if (typeof url !== "string") return "SOCIAL_HUB_INVALID_MEDIA_URL";
      // Absolute and protocol-relative inputs must agree with fetch's URL parsing.
      let normalized: URL;
      try { normalized = new URL(url); }
      catch { normalized = new URL(url, "https://local.invalid/"); }
      assertDestination(normalized.href);
    } catch (error) {
      return error instanceof Error && error.message === "METRICOOL_DISABLED"
        ? "METRICOOL_DISABLED" : "SOCIAL_HUB_INVALID_MEDIA_URL";
    }
  }
  return undefined;
}

// Only the anonymous media GET may follow redirects. Check every hop before
// fetching it. API requests, including upload locations, cannot auto-redirect.
export function checkedSocialFetch(transport: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : "url" in input ? input.url : input.href;
    assertDestination(url);
    if (init !== undefined || typeof input !== "string") {
      return transport(input, { ...init, redirect: "error" });
    }
    let current = new URL(url);
    for (let hops = 0; ; hops++) {
      const response = await transport(current.href, { redirect: "manual" });
      const next = response.headers.get("location");
      if (!next || ![301, 302, 303, 307, 308].includes(response.status)) return response;
      await response.body?.cancel();
      if (hops >= 5) throw new Error("SOCIAL_HUB_MEDIA_REDIRECT_LIMIT");
      const target = new URL(next, current);
      assertDestination(target.href);
      if (!["http:", "https:"].includes(target.protocol) || (current.protocol === "https:" && target.protocol !== "https:"))
        throw new Error("SOCIAL_HUB_INVALID_MEDIA_REDIRECT");
      current = target;
    }
  };
}
