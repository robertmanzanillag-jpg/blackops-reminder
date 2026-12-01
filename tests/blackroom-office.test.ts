import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BLACKROOM_OFFICE_DESKS, blackRoomNetworkCoverage, nextBlackRoomCloudClipsRun } from "../shared/blackroom-office";
import { BLACKROOM_DEPARTMENT_ORDER } from "../shared/blackroom-team";

test("Black Room office lists every Black Room agent once", () => {
  const ids = BLACKROOM_OFFICE_DESKS.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of BLACKROOM_DEPARTMENT_ORDER) assert.ok(ids.includes(id), id);
  for (const id of ["blackroom-clips", "blackroom-mac-bridge"]) assert.ok(ids.includes(id), id);
  // DJ invitations belong to KONG, not Black Room.
  assert.ok(!ids.some((id) => id.startsWith("kong")));
});

test("network coverage only counts connected Black Room accounts", () => {
  const cov = blackRoomNetworkCoverage([
    { network: "facebook", brand: "blackroom", connected: true },
    { network: "tiktok", brand: "blackroom", connected: true },
    { network: "youtube", brand: "blackroom", connected: false },
    { network: "instagram", brand: "kong", connected: true },
  ]);
  assert.deepEqual(cov.connected, ["facebook", "tiktok"]);
  assert.deepEqual(cov.missing, ["instagram", "youtube"]);
  assert.deepEqual(blackRoomNetworkCoverage(undefined).connected, []);
});

test("next cloud clips run follows the workflow cron", () => {
  assert.equal(nextBlackRoomCloudClipsRun(Date.parse("2026-12-01T10:00:00Z")).toISOString(), "2026-12-01T13:17:00.000Z");
  assert.equal(nextBlackRoomCloudClipsRun(Date.parse("2026-12-01T13:17:00Z")).toISOString(), "2026-12-02T13:17:00.000Z");
  const yml = readFileSync(".github/workflows/blackroom-cloud-clips.yml", "utf8");
  assert.match(yml, /cron: "17 13 \* \* \*"/);
});

test("office entry points: top-bar button and department click", () => {
  const page = readFileSync("client/src/pages/agents-office.tsx", "utf8");
  assert.match(page, /data-testid="office-open-blackroom"/);
  assert.match(page, /Oficina Black Room/);
  const world = readFileSync("client/src/components/agents-world-office/agents-office-world.tsx", "utf8");
  assert.match(world, /id === "blackroom"[^\n]*onOpenBlackRoomOffice/);
  const scene = readFileSync("client/src/components/agents-world-office/office-scene.ts", "utf8");
  assert.match(scene, /departmentId === "blackroom"/);
  const office = readFileSync("client/src/components/blackroom-office.tsx", "utf8");
  for (const id of ["clips-start", "clips-pause", "bridge-start", "bridge-pause", "ScheduleEditor", "/social-hub", "clips-next-run"]) assert.ok(office.includes(id), id);
});

test("Black Room controls show one action, a status chip and the disabled reason", async () => {
  const { blackRoomAgentControl, BLACKROOM_PRIVATE_VIDEOS_HINT } = await import("../shared/blackroom-office");
  const running = blackRoomAgentControl({ loaded: true, paused: false, pending: false });
  assert.deepEqual([running.chip, running.label, running.disabled], ["Trabajando", "Pausar", false]);
  const paused = blackRoomAgentControl({ loaded: true, paused: true, pending: false, queueLength: 2, phase: "idle" });
  assert.deepEqual([paused.chip, paused.label, paused.action, paused.disabled, paused.privateHint], ["En pausa", "Iniciar", "start", false, null]);
  const idle = blackRoomAgentControl({ loaded: true, paused: false, pending: false, queueLength: 0, phase: "idle" });
  assert.equal(idle.chip, "Esperando sets nuevos");
  assert.equal(idle.privateHint, BLACKROOM_PRIVATE_VIDEOS_HINT);
  const priv = blackRoomAgentControl({ loaded: true, paused: false, pending: false, queueLength: 0, phase: "error", lastError: "YOUTUBE_VIDEO_UNAVAILABLE: Private video" });
  assert.equal(priv.privateHint, BLACKROOM_PRIVATE_VIDEOS_HINT);
  const busy = blackRoomAgentControl({ loaded: true, paused: false, pending: true });
  assert.equal(busy.disabled, true);
  assert.ok(busy.disabledReason);
  assert.equal(blackRoomAgentControl({ loaded: false, paused: false, pending: false }).disabledReason, "Cargando el estado…");
});

test("Black Room panels are opaque modals above office overlays with a single control button", () => {
  const desks = readFileSync("client/src/components/blackroom-bridge-desks.tsx", "utf8");
  const office = readFileSync("client/src/components/blackroom-office.tsx", "utf8");
  assert.equal((desks.match(/overlayClassName=\{BLACKROOM_MODAL_OVERLAY_CLASS\}/g) || []).length, 2);
  assert.ok(!/Iniciar \/ Reanudar/.test(desks + office));
  assert.match(office, /z-\[10000\]/);
  assert.match(office, /bg-slate-950/);
});
