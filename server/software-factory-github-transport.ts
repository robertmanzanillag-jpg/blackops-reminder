import { FACTORY_ASISTENTE_BASE_BRANCHES, FACTORY_ASISTENTE_REPOSITORY } from "./software-factory-github-client";

const API_ROOT = "https://api.github.com";
const REPOSITORY_ROOT = `/repos/${FACTORY_ASISTENTE_REPOSITORY}`;
const OWNER = FACTORY_ASISTENTE_REPOSITORY.split("/")[0];
const sha = /^[a-f0-9]{40}$/;
const hash = /^[a-f0-9]{64}$/;
const factoryBranch = /^factory\/[a-f0-9]{40}-[a-f0-9]{64}$/;
const acceptedMediaTypes = new Set(["application/vnd.github+json", "application/vnd.github.object+json"]);

type ValidatedRequest = {
  target: URL;
  method: "GET" | "POST";
  headers: Headers;
  body?: string;
};

function safeRepositoryPath(value: string) {
  if (!value || value.length > 1000 || /[\\:\x00-\x20\x7f]/.test(value)) return false;
  const parts = value.split("/");
  return parts.every(part => !!part && part !== "." && part !== ".." && !part.startsWith(".") &&
    !/^(?:credentials|secrets|node_modules|id_rsa|id_ed25519)$/i.test(part) &&
    !/\.(?:key|pem|p12|pfx)$/i.test(part));
}

function safeBranch(value: string) {
  return (FACTORY_ASISTENTE_BASE_BRANCHES as readonly string[]).includes(value) || factoryBranch.test(value);
}

function parseBody(init: RequestInit): Record<string, any> {
  if (typeof init.body !== "string" || Buffer.byteLength(init.body) > 2 * 1024 * 1024) {
    throw Error("FACTORY_GITHUB_TRANSPORT_BODY_INVALID");
  }
  let body: unknown;
  try { body = JSON.parse(init.body); } catch { throw Error("FACTORY_GITHUB_TRANSPORT_BODY_INVALID"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw Error("FACTORY_GITHUB_TRANSPORT_BODY_INVALID");
  return body as Record<string, any>;
}

function queryExactly(target: URL, expected: Record<string, string>) {
  const entries = [...target.searchParams.entries()];
  return entries.length === Object.keys(expected).length &&
    entries.every(([key, value]) => expected[key] === value);
}

function validateReadRoute(target: URL, route: string) {
  if (route === "" && !target.search) return true;
  // Artifact archives are downloaded with redirects disabled at the request
  // boundary; callers must validate the signed destination before fetching it.
  if (/^\/actions\/artifacts\/[1-9][0-9]{0,19}\/zip$/.test(route)) return !target.search;
  if (/^\/git\/(?:commits|trees|blobs)\/[a-f0-9]{40}$/.test(route)) {
    if (route.startsWith("/git/trees/")) return queryExactly(target, { recursive: "1" });
    return !target.search;
  }
  if (/^\/git\/ref\/heads\/(?:main|codex\/replit-factory-20261213|codex\/office-integrated-repair-20261106|claude\/integration-20261111|factory\/[a-f0-9]{40}-[a-f0-9]{64})$/.test(route)) {
    return !target.search;
  }
  if (route.startsWith("/contents/")) {
    const encoded = route.slice("/contents/".length);
    let decoded: string;
    try { decoded = encoded.split("/").map(segment => decodeURIComponent(segment)).join("/"); }
    catch { return false; }
    if (!safeRepositoryPath(decoded) || decoded.split("/").some(part => part.toLowerCase() === ".github")) return false;
    const ref = target.searchParams.get("ref");
    return !!ref && sha.test(ref) && queryExactly(target, { ref });
  }
  if (route === "/pulls") {
    const head = target.searchParams.get("head") ?? "";
    const base = target.searchParams.get("base") ?? "";
    const state = target.searchParams.get("state") ?? "";
    const perPage = target.searchParams.get("per_page") ?? "";
    const [headOwner, branch] = head.split(":");
    return queryExactly(target, { head, base, state, per_page: perPage }) &&
      headOwner === OWNER && safeBranch(branch) &&
      (FACTORY_ASISTENTE_BASE_BRANCHES as readonly string[]).includes(base) && state === "all" && perPage === "100";
  }
  return false;
}

function validateWriteRoute(target: URL, route: string, init: RequestInit) {
  if (target.search) return false;
  if (route === "/git/blobs") {
    const body = parseBody(init);
    return Object.keys(body).sort().join(",") === "content,encoding" &&
      body.encoding === "base64" && typeof body.content === "string" &&
      body.content.length <= 1_900_000 && Buffer.from(body.content, "base64").toString("base64") === body.content;
  }
  if (route === "/git/trees") {
    const body = parseBody(init);
    return Object.keys(body).sort().join(",") === "base_tree,tree" && sha.test(body.base_tree) &&
      Array.isArray(body.tree) && body.tree.length > 0 && body.tree.length <= 64 &&
      body.tree.every((entry: any) => entry && Object.keys(entry).sort().join(",") === "mode,path,sha,type" &&
        safeRepositoryPath(entry.path) && entry.path.split("/").every((part: string) => part.toLowerCase() !== ".github") &&
        sha.test(entry.sha) && entry.type === "blob" && ["100644", "100755"].includes(entry.mode));
  }
  if (route === "/git/commits") {
    const body = parseBody(init);
    return Object.keys(body).sort().join(",") === "message,parents,tree" && sha.test(body.tree) &&
      Array.isArray(body.parents) && body.parents.length === 1 && sha.test(body.parents[0]) &&
      typeof body.message === "string" && /^Factory candidate [a-f0-9]{64}$/.test(body.message);
  }
  if (route === "/git/refs") {
    const body = parseBody(init);
    return Object.keys(body).sort().join(",") === "ref,sha" &&
      typeof body.ref === "string" && /^refs\/heads\/factory\/[a-f0-9]{40}-[a-f0-9]{64}$/.test(body.ref) &&
      typeof body.sha === "string" && sha.test(body.sha);
  }
  if (route === "/pulls") {
    const body = parseBody(init);
    return Object.keys(body).sort().join(",") === "base,body,draft,head,title" &&
      typeof body.head === "string" && factoryBranch.test(body.head) &&
      (FACTORY_ASISTENTE_BASE_BRANCHES as readonly string[]).includes(body.base) &&
      body.draft === true && typeof body.title === "string" && body.title.length <= 200 &&
      typeof body.body === "string" && body.body.length <= 10000;
  }
  return false;
}

/** Reads needed by the GitHub Actions check lane (dedicated token only): the
 * pinned workflow source, its runs, their jobs and their artifact listings. */
function validateActionsReadRoute(target: URL, route: string) {
  if (/^\/contents\/\.github\/workflows\/[A-Za-z0-9_-]+\.ya?ml$/.test(route)) {
    const ref = target.searchParams.get("ref");
    return !!ref && sha.test(ref) && queryExactly(target, { ref });
  }
  return /^\/actions\/(?:workflows\/[1-9][0-9]{0,19}\/runs|runs\/[1-9][0-9]{0,19}(?:\/artifacts|\/attempts\/[1-9][0-9]{0,5}\/jobs)?)$/.test(route);
}

function validateRequest(url: string, init: RequestInit, actionsReads = false): ValidatedRequest {
  const target = new URL(url);
  const method = (init.method || "GET").toUpperCase();
  const route = target.pathname.startsWith(REPOSITORY_ROOT)
    ? target.pathname.slice(REPOSITORY_ROOT.length)
    : "\0";
  if (target.origin !== API_ROOT || target.username || target.password || target.hash ||
      (target.pathname !== REPOSITORY_ROOT && !target.pathname.startsWith(REPOSITORY_ROOT + "/")) ||
      !["GET", "POST"].includes(method) || !init.signal) {
    throw Error("FACTORY_GITHUB_TRANSPORT_SCOPE_INVALID");
  }
  init.signal.throwIfAborted();
  const permitted = method === "GET"
    ? validateReadRoute(target, route) || (actionsReads && validateActionsReadRoute(target, route))
    : validateWriteRoute(target, route, init);
  if (!permitted) throw Error(method === "GET" ? "FACTORY_GITHUB_TRANSPORT_READ_DENIED" : "FACTORY_GITHUB_TRANSPORT_WRITE_DENIED");

  const headers = new Headers(init.headers);
  const accept = headers.get("Accept") || "application/vnd.github+json";
  if (!acceptedMediaTypes.has(accept)) throw Error("FACTORY_GITHUB_TRANSPORT_MEDIA_INVALID");
  headers.set("Accept", accept);
  headers.set("X-GitHub-Api-Version", "2026-03-10");
  headers.set("Content-Type", "application/json");
  return { target, method: method as "GET" | "POST", headers, ...(typeof init.body === "string" ? { body: init.body } : {}) };
}

/** Dedicated worker credential remains supported; it is never returned, logged,
 * placed in arguments, or sent outside the narrowly scoped repository API. */
export function createAsistenteGitHubTransport(token: string, transport: typeof fetch = fetch) {
  if (!/^github_pat_[A-Za-z0-9_]{40,250}$/.test(token)) throw Error("FACTORY_GITHUB_CREDENTIAL_REQUIRED");
  return async (url: string, init: RequestInit): Promise<Response> => {
    const request = validateRequest(url, init, true);
    request.headers.set("Authorization", `Bearer ${token}`);
    const route = request.target.pathname.slice(REPOSITORY_ROOT.length);
    const artifactZip = request.method === "GET" && /^\/actions\/artifacts\/[1-9][0-9]{0,19}\/zip$/.test(route);
    try {
      return await transport(request.target.href, {
        method: request.method, headers: request.headers, ...(request.body ? { body: request.body } : {}),
        signal: init.signal, redirect: artifactZip ? "manual" : "error", credentials: "omit",
      });
    } catch { throw Error("FACTORY_GITHUB_TRANSPORT_UNCONFIRMED"); }
  };
}

/** GitHub (App) transport. Replit injects authentication through its connector
 * proxy; this adapter never reads or handles an OAuth token. */
export function createAsistenteGitHubConnectorTransport(
  proxy: (path: string, init: RequestInit) => Promise<Response>,
) {
  if (typeof proxy !== "function") throw Error("FACTORY_GITHUB_CONNECTOR_REQUIRED");
  return async (url: string, init: RequestInit): Promise<Response> => {
    const request = validateRequest(url, init);
    request.headers.delete("Authorization");
    try {
      return await proxy(`${request.target.pathname}${request.target.search}`, {
        method: request.method, headers: request.headers, ...(request.body ? { body: request.body } : {}),
        signal: init.signal, redirect: "error", credentials: "omit",
      });
    } catch { throw Error("FACTORY_GITHUB_TRANSPORT_UNCONFIRMED"); }
  };
}

/** Lazy SDK construction keeps unit-test composition independent of connector
 * availability; production fails explicitly if the configured connection is absent. */
export async function createReplitAsistenteGitHubTransport() {
  const { ReplitConnectors } = await import("@replit/connectors-sdk");
  const connectors = new ReplitConnectors();
  return createAsistenteGitHubConnectorTransport((path, init) =>
    connectors.proxy("github", path, { method: init.method, headers: Object.fromEntries(new Headers(init.headers).entries()), signal: init.signal, ...(typeof init.body === "string" ? { body: JSON.parse(init.body) } : {}) }));
}
