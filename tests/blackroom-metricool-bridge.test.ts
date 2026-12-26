import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import { METRICOOL_DISABLED } from "../shared/metricool-offline.mjs";
import { BlackRoomPublicationBlockedError } from "../server/blackroom-publication-guard";
import {
  BLACKROOM_FACEBOOK_MAIN_URL,
  BLACKROOM_YOUTUBE_CHANNEL_HANDLE,
  BLACKROOM_YOUTUBE_CHANNEL_URL,
  blackRoomMetricoolNetworks,
  listMetricoolMcpTools,
  callMetricoolMcpTool,
  buildBlackRoomFacebookCaption,
  buildBlackRoomYouTubeCaption,
  buildMetricoolPayload,
  buildMetricoolFacebookPayload,
  buildMetricoolYouTubePayload,
  buildMetricoolYouTubeShortPayload,
  buildMetricoolTikTokPayload,
  extractMetricoolMediaId,
  findVerifiedMetricoolPost,
  formatMetricoolMcpDate,
  postMetricoolJsonBytes,
  scheduleBlackRoomMetricoolPost,
} from "../server/blackroom-metricool-bridge";

// Legacy authorization must not override the reviewed, code-level block.
function blocked(error: unknown) {
  assert.ok(error instanceof BlackRoomPublicationBlockedError);
  assert.equal(error.reason, "METRICOOL_DISABLED");
  assert.equal(error.message, "BlackRoom publication blocked: METRICOOL_DISABLED");
  assert.equal(error.definitelyNotSubmitted, true);
  assert.equal(error.retainAttempt, true);
  assert.equal(error.preserveUpload, true);
  return true;
}

async function expectBlockedBytes(payload: string) {
  let launches = 0;
  const spawn = (): never => { launches++; throw new Error("unexpected process"); };
  await assert.rejects(postMetricoolJsonBytes(
    "https://example.invalid/scheduler", "dummy-for-closed-transport-only", payload, 1000, spawn,
  ), blocked);
  assert.equal(launches, 0);
}

type ScheduleOptions = NonNullable<Parameters<typeof scheduleBlackRoomMetricoolPost>[1]>;

async function expectBlockedSchedule(options: ScheduleOptions) {
  const attempts: string[] = [];
  const deny = (kind: string) => async (): Promise<never> => {
    attempts.push(kind);
    throw new Error("unexpected " + kind);
  };
  await assert.rejects(scheduleBlackRoomMetricoolPost(input, {
    ...options,
    fetch: deny("fetch") as unknown as typeof fetch,
    readPublicationControl: deny("control"),
    wait: deny("retry"),
  }), blocked);
  assert.deepEqual(attempts, []);
}

const PUBLISH_AUTHORIZED = { BLACKROOM_METRICOOL_BRIDGE_PUBLISH_AUTHORIZED: "true", METRICOOL_REQUIRE_APPROVAL_FOR_PUBLISH: "false" } as const;
// Authoritative control that allows the test job (any job id) to publish now.
const allowPublication = async () => ({ desiredEnabled: true, queue: { enabled: true, jobs: [{ id: input.jobId, status: "queued" }] } });

const input = {
  jobId: "job-test-1",
  caption: "REDAX flips the pressure switch. #BlackRoomRadio",
  publicationDateTime: "2026-07-22T05:00:00",
  timezone: "America/New_York",
  sourceVideoId: "abc123xyz01",
  durationSeconds: 30,
  videoFormat: "vertical" as const,
  mediaUrl: "https://robplanner.replit.app/api/blackroom-agent/media/upload-1",
};

const mcpSuccess = () => Response.json({
  jsonrpc: "2.0",
  id: "test",
  result: { content: [{ type: "text", text: "Scheduled" }], isError: false },
});

const mcpSuccessSse = () => new Response(
  `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: "test", result: { content: [{ type: "text", text: "Scheduled" }], isError: false } })}\n\n`,
  { headers: { "content-type": "text/event-stream" } },
);

const mcpInfo = (call: { body?: any }) => JSON.parse(call.body.params.arguments.info);

test("formats Metricool MCP dates with the correct daylight-saving offset", () => {
  assert.equal(formatMetricoolMcpDate("2026-07-22T05:00:00", "America/New_York"), "2026-07-22T05:00:00-04:00");
  assert.equal(formatMetricoolMcpDate("2026-01-22T05:00:00", "America/New_York"), "2026-01-22T05:00:00-05:00");
  assert.equal(formatMetricoolMcpDate("2026-07-22T05:00:00", "Europe/Madrid"), "2026-07-22T05:00:00+02:00");
  assert.throws(() => formatMetricoolMcpDate("2026-03-08T02:30:00", "America/New_York"), /does not exist/);
});

test("extracts normalized media ids without accepting unrelated top-level ids", () => {
  assert.equal(extractMetricoolMediaId({ data: { mediaId: "media-123" } }), "media-123");
  assert.equal(extractMetricoolMediaId({ data: { id: 456 } }), "456");
  assert.equal(extractMetricoolMediaId(input.mediaUrl), input.mediaUrl);
  assert.throws(() => extractMetricoolMediaId("not-a-media-url"), /mediaId/);
  assert.throws(() => extractMetricoolMediaId({ id: "request-1" }), /mediaId/);
});

test("builds a TikTok-only auto-publish payload", () => {
  const payload = buildMetricoolTikTokPayload(input, "media-123");
  assert.deepEqual(payload.providers, [{ network: "tiktok" }]);
  assert.deepEqual(payload.media, { mediaId: "media-123" });
  assert.equal(payload.autoPublish, true);
  assert.equal(payload.publicationDate.timezone, "America/New_York");
  assert.equal(payload.tiktokData.privacyOption, "PUBLIC_TO_EVERYONE");
  assert.equal(payload.tiktokData.title, input.caption);
});

test("always supplies a bounded TikTok title without leaking links", () => {
  const payload = buildMetricoolTikTokPayload({
    ...input,
    caption: `${"BlackRoom groove ".repeat(12)}https://example.com/private`,
  }, "media-123");
  assert.ok(payload.tiktokData.title.length > 0);
  assert.ok(payload.tiktokData.title.length <= 100);
  assert.equal(payload.tiktokData.title.includes("https://"), false);
});

test("builds a Facebook payload with clickable full-video and channel links", () => {
  const english = buildMetricoolFacebookPayload(input, "media-123");
  const spanish = buildMetricoolFacebookPayload({ ...input, language: "es" }, "media-123");
  assert.deepEqual(english.providers, [{ network: "facebook" }]);
  assert.equal("tiktokData" in english, false);
  assert.equal(english.facebookData.type, "REEL");
  assert.equal(buildMetricoolFacebookPayload({ ...input, durationSeconds: 120 }, "media-123").facebookData.type, "POST");
  assert.equal(buildMetricoolFacebookPayload({ ...input, videoFormat: "horizontal" }, "media-123").facebookData.type, "POST");
  assert.match(english.text, /Watch the full set on YouTube: https:\/\/www\.youtube\.com\/watch\?v=abc123xyz01/);
  assert.ok(english.text.includes(`Official BlackRoom channel: ${BLACKROOM_YOUTUBE_CHANNEL_URL}`));
  assert.match(english.text, /Follow the full BlackRoom experience/);
  assert.match(spanish.text, /Mira el set completo en YouTube/);
  assert.ok(spanish.text.includes(`Canal oficial de BlackRoom: ${BLACKROOM_YOUTUBE_CHANNEL_URL}`));
  assert.match(spanish.text, /Sigue la experiencia completa de BlackRoom/);
  assert.ok(english.text.endsWith(BLACKROOM_FACEBOOK_MAIN_URL));
  assert.equal(buildMetricoolTikTokPayload(input, "media-123").text.includes(BLACKROOM_FACEBOOK_MAIN_URL), false);
});

test("adds the clickable BlackRoom handle and visible source URL to YouTube Shorts", () => {
  const english = buildMetricoolYouTubeShortPayload(input, "media-123");
  const spanish = buildMetricoolYouTubeShortPayload({ ...input, language: "es" }, "media-123");
  assert.ok(english.text.includes(`BlackRoom channel: ${BLACKROOM_YOUTUBE_CHANNEL_HANDLE}`));
  assert.match(english.text, /Full set: https:\/\/www\.youtube\.com\/watch\?v=abc123xyz01/);
  assert.ok(spanish.text.includes(`Canal BlackRoom: ${BLACKROOM_YOUTUBE_CHANNEL_HANDLE}`));
  assert.match(spanish.text, /Set completo: https:\/\/www\.youtube\.com\/watch\?v=abc123xyz01/);
});

test("publishes to YouTube only when the clip is eligible as a Short", () => {
  const payload = buildMetricoolYouTubeShortPayload(input, "media-123");
  assert.deepEqual(payload.providers, [{ network: "youtube" }]);
  assert.equal(payload.youtubeData.type, "short");
  assert.equal(payload.youtubeData.privacy, "public");
  assert.equal(payload.youtubeData.category, "MUSIC");
  assert.equal(payload.youtubeData.madeForKids, false);
  assert.deepEqual(blackRoomMetricoolNetworks(input), ["tiktok", "facebook", "youtube"]);
  assert.deepEqual(blackRoomMetricoolNetworks({ ...input, videoFormat: "horizontal" }), ["tiktok", "facebook"]);
  assert.deepEqual(blackRoomMetricoolNetworks({ ...input, durationSeconds: 300 }), ["tiktok", "facebook"]);
  assert.throws(() => buildMetricoolYouTubePayload({ ...input, videoFormat: "horizontal" }, "media-456"), /vertical clip/);
  assert.throws(() => buildMetricoolYouTubeShortPayload({ ...input, videoFormat: "horizontal" }, "media-123"), /vertical clip/);
  assert.throws(() => buildMetricoolPayload({ ...input, videoFormat: "horizontal" }, "media-456", "youtube"), /limited to vertical Shorts/);
  assert.throws(() => buildMetricoolPayload({ ...input, durationSeconds: 600 }, "media-789", "youtube"), /limited to vertical Shorts/);
});

test(METRICOOL_DISABLED ? "UTF-8 scheduler body cannot start a process" : "sends Metricool scheduler JSON as exact UTF-8 bytes", async () => {
  if (METRICOOL_DISABLED) {
    return expectBlockedBytes(JSON.stringify({ text: "Café", providers: [{ network: "tiktok" }] }));
  }
  const received = await new Promise<{ body: string; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        response.writeHead(201, { "content-type": "application/json" });
        response.end('{"id":991}');
        server.close();
        resolve({ body: Buffer.concat(chunks).toString("utf8"), headers: request.headers });
      });
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", async () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Test server did not bind"));
      try {
        const response = await postMetricoolJsonBytes(
          `http://127.0.0.1:${address.port}/scheduler`,
          "valid-token-that-is-long-enough",
          JSON.stringify({ text: "Café", providers: [{ network: "tiktok" }] }),
        );
        assert.equal(response.status, 201);
      } catch (error) {
        server.close();
        reject(error);
      }
    });
  });
  assert.deepEqual(JSON.parse(received.body), { text: "Café", providers: [{ network: "tiktok" }] });
  assert.equal(received.headers["x-mc-auth"], "valid-token-that-is-long-enough");
  assert.equal(received.headers["content-type"], "application/json");
  assert.equal(received.headers["content-length"], String(Buffer.byteLength(received.body, "utf8")));
});

test(METRICOOL_DISABLED ? "blocked before any curl stream can reset" : "rejects reset curl streams without crashing the Node process", async () => {
  const cases = [
    { index: 0, name: "request" },
    { index: 1, name: "response" },
    { index: 2, name: "diagnostic" },
  ] as const;

  for (const streamCase of cases) {
    const streams = [new PassThrough(), new PassThrough(), new PassThrough()];
    const child = Object.assign(new EventEmitter(), {
      stdin: streams[0],
      stdout: streams[1],
      stderr: streams[2],
      stdio: streams,
      kill: () => true,
    });
    const spawnProcess = (() => {
      queueMicrotask(() => {
        const error = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
        streams[streamCase.index].destroy(error);
      });
      return child;
    }) as unknown as typeof import("node:child_process").spawn;

    if (METRICOOL_DISABLED) {
      let launches = 0;
      await assert.rejects(postMetricoolJsonBytes(
        "https://example.invalid/scheduler", "dummy-for-closed-transport-only",
        JSON.stringify({ text: streamCase.name }), 1000,
        () => { launches++; throw new Error("unexpected process"); },
      ), blocked);
      assert.equal(launches, 0);
      assert.ok(streams.every(stream => stream.writableLength === 0));
      continue;
    }
    await assert.rejects(
      () => postMetricoolJsonBytes(
        "https://app.metricool.com/api/v2/scheduler/posts",
        "valid-token-that-is-long-enough",
        JSON.stringify({ text: "audio first" }),
        1_000,
        spawnProcess,
      ),
      new RegExp(`${streamCase.name} stream failed: read ECONNRESET`),
    );
  }
});

test(METRICOOL_DISABLED ? "blocked before curl receives arguments or input" : "keeps Metricool auth out of curl arguments and sends it through standard input", async () => {
  const streams = [new PassThrough(), new PassThrough(), new PassThrough()];
  const config: Buffer[] = [];
  streams[0].on("data", (chunk) => config.push(Buffer.from(chunk)));
  let args: readonly string[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: streams[0],
    stdout: streams[1],
    stderr: streams[2],
    stdio: streams,
    kill: () => true,
  });
  const spawnProcess = ((_command: string, receivedArgs: readonly string[]) => {
    args = receivedArgs;
    queueMicrotask(() => {
      streams[1].end('{"id":991}\n201');
      child.emit("close", 0);
    });
    return child;
  }) as unknown as typeof import("node:child_process").spawn;

  const token = "valid-token-that-is-long-enough";
  if (METRICOOL_DISABLED) {
    let launches = 0;
    await assert.rejects(postMetricoolJsonBytes(
      "https://example.invalid/scheduler", token, JSON.stringify({ text: "audio first" }), 1000,
      () => { launches++; throw new Error("unexpected process"); },
    ), blocked);
    assert.equal(launches, 0);
    assert.deepEqual(args, []);
    assert.deepEqual(config, []);
    return;
  }
  const response = await postMetricoolJsonBytes(
    "https://app.metricool.com/api/v2/scheduler/posts",
    token,
    JSON.stringify({ text: "audio first" }),
    1_000,
    spawnProcess,
  );
  assert.equal(response.status, 201);
  assert.equal(args.some((value) => value.includes(token)), false);
  assert.match(Buffer.concat(config).toString("utf8"), new RegExp(`X-Mc-Auth: ${token}`));
  assert.equal(args.includes("--config"), true);
  assert.equal(args.includes("--http1.1"), true);
  assert.equal(args.some((value) => value.startsWith("@") && value.endsWith("payload.json")), true);
});

test("finds exact caption and schedule evidence", () => {
  const post = { id: 99, text: input.caption, publicationDate: { dateTime: input.publicationDateTime } };
  assert.equal(findVerifiedMetricoolPost({ data: [post] }, input.caption, input.publicationDateTime), post);
  assert.equal(findVerifiedMetricoolPost({ data: [{ ...post, text: "different" }] }, input.caption, input.publicationDateTime), null);
});

test(METRICOOL_DISABLED ? "authorization does not unlock MCP scheduling" : "schedules through Metricool's official MCP, then verifies before returning a receipt", async () => {
  const calls: Array<{ url: string; method: string; body?: any; headers?: HeadersInit }> = [];
  const mockFetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    const href = String(url);
    const method = init.method || "GET";
    calls.push({ url: href, method, body: init.body ? JSON.parse(String(init.body)) : undefined, headers: init.headers });
    if (method === "GET" && href.includes("/scheduler/posts")) {
      const verifications = calls.filter((call) => call.method === "GET" && call.url.includes("/scheduler/posts"));
      const tiktok = { id: 991, text: input.caption, publicationDate: { dateTime: input.publicationDateTime } };
      const facebook = { id: 992, text: buildBlackRoomFacebookCaption(input.caption, input.sourceVideoId), publicationDate: { dateTime: input.publicationDateTime } };
      const youtube = { id: 993, text: buildBlackRoomYouTubeCaption(input), publicationDate: { dateTime: input.publicationDateTime } };
      return Response.json({ data: verifications.length === 1 ? [] : verifications.length === 2 ? [tiktok] : verifications.length === 3 ? [tiktok, facebook] : [tiktok, facebook, youtube] });
    }
    if (method === "POST") return calls.filter((call) => call.method === "POST").length === 1 ? mcpSuccessSse() : mcpSuccess();
    return Response.json({ data: [] });
  };
  const options: ScheduleOptions = {
    env: { METRICOOL_USER_TOKEN: "valid-token-that-is-long-enough", METRICOOL_USER_ID: "3558197", ...PUBLISH_AUTHORIZED }, readPublicationControl: allowPublication,
    fetch: mockFetch as typeof fetch,
  };
  if (METRICOOL_DISABLED) return expectBlockedSchedule(options);
  const receipt = await scheduleBlackRoomMetricoolPost(input, options);
  assert.deepEqual(receipt, {
    metricoolId: "991",
    platformReceipts: { tiktok: "991", facebook: "992", youtube: "993" },
    publicationDateTime: input.publicationDateTime,
    caption: input.caption,
    verified: true,
  });
  assert.equal(calls.length, 7);
  assert.equal(calls[1].url, "https://ai.metricool.com/mcp");
  assert.equal(calls[1].body.method, "tools/call");
  assert.equal(calls[1].body.params.name, "createScheduledPost");
  assert.equal("media" in mcpInfo(calls[1]), false);
  assert.deepEqual(mcpInfo(calls[1]).providers, [{ network: "tiktok" }]);
  assert.deepEqual(mcpInfo(calls[3]).providers, [{ network: "facebook" }]);
  assert.deepEqual(mcpInfo(calls[5]).providers, [{ network: "youtube" }]);
  assert.equal(mcpInfo(calls[5]).youtubeData.type, "short");
  assert.equal(calls[1].body.params.arguments.date, "2026-07-22T05:00:00-04:00");
  assert.equal(calls[1].body.params.arguments.blogId, "6585226");
  assert.deepEqual(calls[1].body.params.arguments.mediaFiles, [{
    download_url: input.mediaUrl,
    file_id: `blackroom-${input.sourceVideoId}-tiktok.mp4`,
  }]);
  assert.equal((calls[1].headers as Record<string, string>).accept, "application/json, text/event-stream");
});

test(METRICOOL_DISABLED ? "normalization retry configuration cannot bypass the block" : "retries a transient Metricool media-normalization failure before scheduling", async () => {
  let mcpAttempts = 0;
  const mockFetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    const method = init.method || "GET";
    if (method === "POST") {
      mcpAttempts += 1;
      if (mcpAttempts === 1) return Response.json({
        jsonrpc: "2.0",
        id: "test",
        result: { content: [{ type: "text", text: `Failed to normalize media: ${input.mediaUrl}` }], isError: true },
      });
      return mcpSuccess();
    }
    const posts = mcpAttempts >= 4 ? [
      { id: 991, text: input.caption, publicationDate: { dateTime: input.publicationDateTime } },
      { id: 992, text: buildBlackRoomFacebookCaption(input.caption, input.sourceVideoId), publicationDate: { dateTime: input.publicationDateTime } },
      { id: 993, text: buildBlackRoomYouTubeCaption(input), publicationDate: { dateTime: input.publicationDateTime } },
    ] : mcpAttempts >= 3 ? [
      { id: 991, text: input.caption, publicationDate: { dateTime: input.publicationDateTime } },
      { id: 992, text: buildBlackRoomFacebookCaption(input.caption, input.sourceVideoId), publicationDate: { dateTime: input.publicationDateTime } },
    ] : mcpAttempts >= 2 ? [
      { id: 991, text: input.caption, publicationDate: { dateTime: input.publicationDateTime } },
    ] : [];
    return Response.json({ data: posts });
  };
  const options: ScheduleOptions = {
    env: { METRICOOL_USER_TOKEN: "valid-token-that-is-long-enough", METRICOOL_USER_ID: "3558197", ...PUBLISH_AUTHORIZED }, readPublicationControl: allowPublication,
    fetch: mockFetch as typeof fetch,
    normalizationRetryDelayMs: 0,
    verificationIntervalMs: 0,
  };
  if (METRICOOL_DISABLED) return expectBlockedSchedule(options);
  const receipt = await scheduleBlackRoomMetricoolPost(input, options);
  assert.equal(mcpAttempts, 4);
  assert.deepEqual(receipt.platformReceipts, { tiktok: "991", facebook: "992", youtube: "993" });
});

test(METRICOOL_DISABLED ? "duplicate lookup stays offline" : "returns an existing exact post before uploading media or creating a duplicate", async () => {
  const calls: string[] = [];
  const mockFetch = async (url: string | URL | Request) => {
    calls.push(String(url));
    return Response.json({ data: [
      { id: 991, text: input.caption, publicationDate: { dateTime: input.publicationDateTime } },
      { id: 992, text: buildBlackRoomFacebookCaption(input.caption, input.sourceVideoId), publicationDate: { dateTime: input.publicationDateTime } },
      { id: 993, text: buildBlackRoomYouTubeCaption(input), publicationDate: { dateTime: input.publicationDateTime } },
    ] });
  };
  const options: ScheduleOptions = {
    env: { METRICOOL_USER_TOKEN: "valid-token-that-is-long-enough", METRICOOL_USER_ID: "3558197", ...PUBLISH_AUTHORIZED }, readPublicationControl: allowPublication,
    fetch: mockFetch as typeof fetch,
  };
  if (METRICOOL_DISABLED) return expectBlockedSchedule(options);
  const receipt = await scheduleBlackRoomMetricoolPost(input, options);
  assert.equal(receipt.metricoolId, "991");
  assert.deepEqual(receipt.platformReceipts, { tiktok: "991", facebook: "992", youtube: "993" });
  assert.equal(calls.length, 1);
});

test(METRICOOL_DISABLED ? "legacy caption lookup stays offline" : "recognizes legacy Facebook and YouTube captions without creating duplicates", async () => {
  const legacyFacebook = `${input.caption}\n\nWatch the full set on YouTube: https://www.youtube.com/watch?v=${input.sourceVideoId}\nFollow the full BlackRoom experience: ${BLACKROOM_FACEBOOK_MAIN_URL}`;
  const legacyYoutube = `${input.caption}\n\nFull set: https://www.youtube.com/watch?v=${input.sourceVideoId}\n#Shorts #BlackRoom`;
  const calls: string[] = [];
  const mockFetch = async (url: string | URL | Request) => {
    calls.push(String(url));
    return Response.json({ data: [
      { id: 991, text: input.caption, publicationDate: { dateTime: input.publicationDateTime } },
      { id: 992, text: legacyFacebook, publicationDate: { dateTime: input.publicationDateTime } },
      { id: 993, text: legacyYoutube, publicationDate: { dateTime: input.publicationDateTime } },
    ] });
  };
  const options: ScheduleOptions = {
    env: { METRICOOL_USER_TOKEN: "valid-token-that-is-long-enough", METRICOOL_USER_ID: "3558197", ...PUBLISH_AUTHORIZED }, readPublicationControl: allowPublication,
    fetch: mockFetch as typeof fetch,
  };
  if (METRICOOL_DISABLED) return expectBlockedSchedule(options);
  const receipt = await scheduleBlackRoomMetricoolPost(input, options);
  assert.equal(receipt.metricoolId, "991");
  assert.deepEqual(receipt.platformReceipts, { tiktok: "991", facebook: "992", youtube: "993" });
  assert.equal(calls.length, 1);
});

test(METRICOOL_DISABLED ? "no retry for missing Facebook evidence" : "retries only the missing Facebook post after TikTok was already confirmed", async () => {
  const calls: Array<{ method: string; body?: any }> = [];
  const tiktok = { id: 991, text: input.caption, publicationDate: { dateTime: input.publicationDateTime } };
  const facebook = { id: 992, text: buildBlackRoomFacebookCaption(input.caption, input.sourceVideoId), publicationDate: { dateTime: input.publicationDateTime } };
  const youtube = { id: 993, text: buildBlackRoomYouTubeCaption(input), publicationDate: { dateTime: input.publicationDateTime } };
  const mockFetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    const method = init.method || "GET";
    calls.push({ method, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (method === "POST") return mcpSuccess();
    const gets = calls.filter((call) => call.method === "GET").length;
    return Response.json({ data: gets === 1 ? [tiktok, youtube] : [tiktok, facebook, youtube] });
  };
  const options: ScheduleOptions = {
    env: { METRICOOL_USER_TOKEN: "valid-token-that-is-long-enough", METRICOOL_USER_ID: "3558197", ...PUBLISH_AUTHORIZED }, readPublicationControl: allowPublication,
    fetch: mockFetch as typeof fetch,
  };
  if (METRICOOL_DISABLED) return expectBlockedSchedule(options);
  const receipt = await scheduleBlackRoomMetricoolPost(input, options);
  const posts = calls.filter((call) => call.method === "POST");
  assert.equal(posts.length, 1);
  assert.deepEqual(mcpInfo(posts[0]).providers, [{ network: "facebook" }]);
  assert.deepEqual(receipt.platformReceipts, { tiktok: "991", facebook: "992", youtube: "993" });
});

test(METRICOOL_DISABLED ? "explicit network selection stays offline" : "schedules and verifies only the explicitly requested network", async () => {
  const calls: Array<{ method: string; body?: any }> = [];
  const facebook = { id: 992, text: buildBlackRoomFacebookCaption(input.caption, input.sourceVideoId), publicationDate: { dateTime: input.publicationDateTime } };
  const mockFetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    const method = init.method || "GET";
    calls.push({ method, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (method === "POST") return mcpSuccess();
    const gets = calls.filter((call) => call.method === "GET").length;
    return Response.json({ data: gets === 1 ? [] : [facebook] });
  };
  const options: ScheduleOptions = {
    env: { METRICOOL_USER_TOKEN: "valid-token-that-is-long-enough", METRICOOL_USER_ID: "3558197", ...PUBLISH_AUTHORIZED }, readPublicationControl: allowPublication,
    fetch: mockFetch as typeof fetch,
    networks: ["facebook"],
  };
  if (METRICOOL_DISABLED) return expectBlockedSchedule(options);
  const receipt = await scheduleBlackRoomMetricoolPost(input, options);
  const posts = calls.filter((call) => call.method === "POST");
  assert.equal(posts.length, 1);
  assert.deepEqual(mcpInfo(posts[0]).providers, [{ network: "facebook" }]);
  assert.equal(receipt.metricoolId, "992");
  assert.deepEqual(receipt.platformReceipts, { facebook: "992" });
});

test(METRICOOL_DISABLED ? "no submission or verification polling" : "refuses to confirm when the verification response does not contain the post", async () => {
  const mockFetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    if (init.method !== "POST" && String(url).includes("/scheduler/posts")) return Response.json({ data: [] });
    if (init.method === "POST") return mcpSuccess();
    return Response.json({ data: [] });
  };
  const options: ScheduleOptions = {
    env: { METRICOOL_USER_TOKEN: "valid-token-that-is-long-enough", METRICOOL_USER_ID: "3558197", ...PUBLISH_AUTHORIZED }, readPublicationControl: allowPublication,
    fetch: mockFetch as typeof fetch,
    verificationAttempts: 1,
    verificationIntervalMs: 0,
  };
  if (METRICOOL_DISABLED) return expectBlockedSchedule(options);
  await assert.rejects(() => scheduleBlackRoomMetricoolPost(input, options), /submitted but verification is still pending/);
});

test(METRICOOL_DISABLED ? "verifyOnly cannot read or publish" : "verification-only recovery never POSTs a possibly accepted network twice", async () => {
  const calls: string[] = [];
  const mockFetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push(init.method || "GET");
    return Response.json({ data: [] });
  };
  const options: ScheduleOptions = {
    env: { METRICOOL_USER_TOKEN: "valid-token-that-is-long-enough", METRICOOL_USER_ID: "3558197", ...PUBLISH_AUTHORIZED }, readPublicationControl: allowPublication,
    fetch: mockFetch as typeof fetch,
    verifyOnly: true,
  };
  if (METRICOOL_DISABLED) return expectBlockedSchedule(options);
  await assert.rejects(() => scheduleBlackRoomMetricoolPost(input, options), /verification is still pending/);
  assert.deepEqual(calls, ["GET"]);
});

test(METRICOOL_DISABLED ? "no upstream validation or credential disclosure" : "includes a bounded upstream validation message without leaking auth", async () => {
  const mockFetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    if (init.method !== "POST" && String(url).includes("/scheduler/posts")) return Response.json({ data: [] });
    return Response.json({
      jsonrpc: "2.0",
      id: "test",
      result: { content: [{ type: "text", text: "invalid tiktokData" }], isError: true },
    });
  };
  const options: ScheduleOptions = {
    env: { METRICOOL_USER_TOKEN: "valid-token-that-is-long-enough", METRICOOL_USER_ID: "3558197", ...PUBLISH_AUTHORIZED }, readPublicationControl: allowPublication,
    fetch: mockFetch as typeof fetch,
  };
  if (METRICOOL_DISABLED) return expectBlockedSchedule(options);
  await assert.rejects(() => scheduleBlackRoomMetricoolPost(input, options), (error: Error) => error.message.includes("invalid tiktokData") && !error.message.includes("super-secret-value"));
});

test(METRICOOL_DISABLED ? "no MCP transport or credential disclosure" : "includes a bounded MCP transport error without leaking auth", async () => {
  const mockFetch = async (url: string | URL | Request) => {
    if (String(url).includes("/scheduler/posts")) return Response.json({ data: [] });
    return new Response(JSON.stringify({ error: "could not fetch public MP4", token: "super-secret-value" }), { status: 500 });
  };
  const options: ScheduleOptions = {
    env: { METRICOOL_USER_TOKEN: "valid-token-that-is-long-enough", METRICOOL_USER_ID: "3558197", ...PUBLISH_AUTHORIZED }, readPublicationControl: allowPublication,
    fetch: mockFetch as typeof fetch,
  };
  if (METRICOOL_DISABLED) return expectBlockedSchedule(options);
  await assert.rejects(() => scheduleBlackRoomMetricoolPost(input, options), (error: Error) => error.message.includes("could not fetch public MP4") && !error.message.includes("super-secret-value"));
});

test("MCP discovery and direct calls obey the transport policy", async () => {
  let attempts = 0;
  const fetcher = (async () => {
    attempts++;
    return Response.json({ result: { tools: [], content: [{ type: "text", text: "ok" }] } });
  }) as typeof fetch;
  const token = "dummy-for-closed-transport-only";
  const list = () => listMetricoolMcpTools({ fetch: fetcher, env: { METRICOOL_USER_TOKEN: token } });
  const call = () => callMetricoolMcpTool(fetcher, token, "getAnalyticsDataByMetrics", {});
  if (METRICOOL_DISABLED) {
    await assert.rejects(list, { message: "METRICOOL_DISABLED" });
    await assert.rejects(call, { message: "METRICOOL_DISABLED" });
    assert.equal(attempts, 0);
  } else {
    await list();
    await call();
    assert.equal(attempts, 2);
  }
});
