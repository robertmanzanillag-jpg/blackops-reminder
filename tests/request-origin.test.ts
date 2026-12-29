import assert from "node:assert/strict";
import test from "node:test";
import { requireSameOriginAuthRequest } from "../server/local-auth";
import { isAllowedRequestOrigin } from "../server/request-origin";

function withEnv<T>(env: Record<string, string | undefined>, run: () => T): T {
  const saved = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { return run(); }
  finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("request origin accepts only the exact published and configured origins", () => {
  withEnv({ PUBLIC_APP_URL: "https://preview.example", PUBLIC_BASE_URL: undefined, EXPO_PUBLIC_DOMAIN: undefined }, () => {
    const request = { protocol: "https", host: "internal.replit.app" };
    assert.equal(isAllowedRequestOrigin(request, "https://robertwebsites.com"), true);
    assert.equal(isAllowedRequestOrigin(request, "https://preview.example"), true);
    assert.equal(isAllowedRequestOrigin(request, "https://internal.replit.app"), true);
    assert.equal(isAllowedRequestOrigin(request, "https://robertwebsites.com.evil.example"), false);
    assert.equal(isAllowedRequestOrigin(request, "https://robertwebsites.com/"), false);
    assert.equal(isAllowedRequestOrigin(request, "http://robertwebsites.com"), false);
    assert.equal(isAllowedRequestOrigin(request, "https://unrelated.example"), false);
  });
});

test("local auth accepts the published origin without relaxing Fetch Metadata checks", () => {
  const headers: Record<string, string> = { host: "internal.replit.app", origin: "https://robertwebsites.com" };
  let nextCalls = 0, statusCode = 200;
  const req = {
    protocol: "https",
    get: (name: string) => headers[name.toLowerCase()],
  } as any;
  const res = {
    status(code: number) { statusCode = code; return this; },
    json() { return this; },
  } as any;

  withEnv({ PUBLIC_APP_URL: "https://preview.example", PUBLIC_BASE_URL: undefined, EXPO_PUBLIC_DOMAIN: undefined }, () => {
    requireSameOriginAuthRequest(req, res, () => { nextCalls++; });
    assert.equal(nextCalls, 1);
    headers.origin = "https://robertwebsites.com.evil.example";
    requireSameOriginAuthRequest(req, res, () => { nextCalls++; });
    assert.equal(statusCode, 403);
    headers.origin = "https://robertwebsites.com";
    headers["sec-fetch-site"] = "cross-site";
    requireSameOriginAuthRequest(req, res, () => { nextCalls++; });
    assert.equal(statusCode, 403);
    assert.equal(nextCalls, 1);
  });
});
