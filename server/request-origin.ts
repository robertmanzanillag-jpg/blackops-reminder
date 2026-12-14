const PUBLISHED_APP_ORIGIN = "https://robertwebsites.com";

type RequestOriginContext = {
  protocol: string;
  host?: string | null;
};

function normalizeConfiguredOrigin(value: string): string | undefined {
  const candidate = value.startsWith("http://") || value.startsWith("https://")
    ? value
    : `https://${value}`;
  try {
    return new URL(candidate).origin;
  } catch {
    return undefined;
  }
}

/** Accept only exact browser origins; paths, credentials, and lookalike hosts fail closed. */
export function isAllowedRequestOrigin(request: RequestOriginContext, origin: string): boolean {
  if (!origin || !request.host) return false;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.origin !== origin || parsed.username || parsed.password) return false;

  const requestOrigin = normalizeConfiguredOrigin(`${request.protocol}://${request.host}`);
  const configured = [
    process.env.PUBLIC_APP_URL,
    process.env.PUBLIC_BASE_URL,
    process.env.EXPO_PUBLIC_DOMAIN,
  ].filter((value): value is string => Boolean(value?.trim()))
    .map(normalizeConfiguredOrigin)
    .filter((value): value is string => Boolean(value));

  return parsed.origin === PUBLISHED_APP_ORIGIN ||
    parsed.origin === requestOrigin ||
    configured.includes(parsed.origin);
}
