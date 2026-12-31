import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { KongCrewId, KongCrewPost, KongNow } from "@shared/kong-crew";
import { buildRobot, type Kit, type Robot } from "./kong-crew-robots";
import { KONG_CREW_DOT } from "./kong-crew-text";

type Props = { posts: KongCrewPost[]; kong: KongNow["state"]; selected: KongCrewId | null; still: boolean; onSelect: (id: KongCrewId) => void; onUnavailable: () => void };
type Engine = { update: (posts: KongCrewPost[], kong: KongNow["state"], selected: KongCrewId | null, still: boolean) => void; stop: () => void };

/** Places on the stage, x and depth, in the order of the posts. Hand-set so that no name covers another at 360 px. */
const PLACES: ReadonlyArray<readonly [number, number]> = [[0, 3.05], [-1.62, 2.5], [1.62, 2.5], [-1.95, 0.2], [1.95, 0.2], [-2.02, -2.5], [2.02, -2.5], [-0.74, -4.3], [0.74, -4.3]];
const CORE_Y = 1.1, FRAME_MS = 1000 / 40, TRAIL = 5;
const CORE = { up: ["#8b3dff", "#3b0f91"], down: ["#ff2a40", "#6b0010"], doubt: ["#c06a3a", "#4a1c06"], unknown: ["#4a4358", "#0c0a12"] } as const;

function softDot() {
  const canvas = document.createElement("canvas"); canvas.width = canvas.height = 128;
  const pen = canvas.getContext("2d")!, fade = pen.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [at, alpha] of [[0, 1], [0.25, 0.55], [0.55, 0.16], [1, 0]]) fade.addColorStop(at, `rgba(255,255,255,${alpha})`);
  pen.fillStyle = fade; pen.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(canvas);
}

function start(canvas: HTMLCanvasElement, box: HTMLElement, buttons: Map<KongCrewId, HTMLButtonElement>, order: KongCrewId[], lost: () => void): Engine {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "low-power" });
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15; renderer.setClearColor("#000000"); renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  const geometries = new Map<string, THREE.BufferGeometry>(), materials: THREE.Material[] = [], glow = softDot();
  const kit: Kit = { glow, material: item => { materials.push(item); return item; }, geometry: <T extends THREE.BufferGeometry>(key: string, make: () => T) => { let own = geometries.get(key) as T | undefined; if (!own) geometries.set(key, own = make()); return own; } };
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60), world = new THREE.Group(); scene.add(world);
  scene.fog = new THREE.Fog("#000000", 15, 27);
  const key = new THREE.DirectionalLight("#ffffff", 2.3); key.position.set(-3, 7, 8); const back = new THREE.DirectionalLight("#7f5bff", 1.6); back.position.set(3, 4, -7);
  const heart = new THREE.PointLight("#8b3dff", 26, 9, 1.8); heart.position.set(0, CORE_Y, 0); scene.add(new THREE.HemisphereLight("#cfc4ff", "#0a0612", 0.75), key, back); world.add(heart);

  // The core stands for KONG: a cut stone, lit from inside, with its edges drawn.
  const stone = new THREE.Group(); stone.position.set(0, CORE_Y, 0); world.add(stone);
  const cut = kit.geometry("core", () => new THREE.IcosahedronGeometry(0.8, 1)), coreSkin = kit.material(new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.24, metalness: 0.42 }));
  const edge = kit.material(new THREE.LineBasicMaterial({ transparent: true, opacity: 0.55 })); stone.add(new THREE.Mesh(cut, coreSkin), new THREE.LineSegments(kit.geometry("edges", () => new THREE.EdgesGeometry(cut, 1)), edge)); stone.scale.set(1, 1.22, 1);
  const haloSkin = kit.material(new THREE.SpriteMaterial({ map: glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })), halo = new THREE.Sprite(haloSkin); halo.position.set(0, CORE_Y, 0); halo.scale.set(5, 5, 1); world.add(halo);
  const ringSkin = kit.material(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.5, depthWrite: false })), flat = (inner: number, outer: number, opacity: number, sides = 72) => { const skin = opacity === 0 ? ringSkin : kit.material(new THREE.MeshBasicMaterial({ color: "#6d4bb8", transparent: true, opacity, depthWrite: false })); const mesh = new THREE.Mesh(kit.geometry(`flat:${outer}`, () => new THREE.RingGeometry(inner, outer, sides)), skin); mesh.rotation.x = -Math.PI / 2; mesh.position.y = 0.006; world.add(mesh); return mesh; };
  flat(0.93, 0.98, 0); flat(1.28, 1.292, 0.5);
  const base = new THREE.Mesh(kit.geometry("base", () => new THREE.CylinderGeometry(0.7, 0.9, 0.12, 10)), kit.material(new THREE.MeshStandardMaterial({ color: "#1b1428", roughness: 0.35, metalness: 0.5, flatShading: true }))); base.position.set(0, 0.06, 0); world.add(base);

  // One robot per post, each with its light path to the core.
  const crew = order.map((id, index) => {
    const [x, z] = PLACES[index], robot: Robot = buildRobot(id, kit, index * 1.7); robot.root.position.set(x, 0, z); robot.root.rotation.y = -x * 0.13; world.add(robot.root);
    const from = new THREE.Vector3(x * 0.86, 0.75, z * 0.86), to = new THREE.Vector3(x * 0.2, CORE_Y, z * 0.2), path = new THREE.QuadraticBezierCurve3(from, new THREE.Vector3(x * 0.55, 1.75, z * 0.55), to);
    const beamSkin = kit.material(new THREE.MeshBasicMaterial({ color: "#8b5cf6", transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false })), beam = new THREE.Mesh(kit.geometry(`beam:${id}`, () => new THREE.TubeGeometry(path, 24, 0.009, 5)), beamSkin); world.add(beam);
    const sparks = Array.from({ length: TRAIL }, (_, at) => { const skin = kit.material(new THREE.SpriteMaterial({ map: glow, color: at ? "#a274ff" : "#f3ecff", transparent: true, opacity: 1 - at * 0.17, blending: THREE.AdditiveBlending, depthWrite: false })), spark = new THREE.Sprite(skin); spark.scale.setScalar(0.34 - at * 0.045); world.add(spark); return spark; });
    return { id, robot, path, beam, sparks, foot: new THREE.Vector3(x, 0, z), offset: index * 0.37 };
  });

  let width = 0, height = 0, still = true, live = false, seen = true, raf = 0, last = 0, clock = 0, turn = 0, wanted = 0, kong: KongNow["state"] = "unknown", alive = true, chosen: KongCrewId | null = null;
  const spot = new THREE.Vector3(), point = new THREE.Vector3();
  function draw(step: number) {
    clock += step;
    turn += (wanted - turn) * Math.min(1, step * 6); world.rotation.y = turn + (still ? 0 : 0.07 * Math.sin(clock * 0.35));
    const turning = kong === "up" ? clock * 0.35 : 0.3; stone.rotation.y = turning; stone.rotation.x = kong === "up" ? 0.12 * Math.sin(clock * 0.5) : 0.08; let flash = 0;
    for (const item of crew) {
      item.robot.move(clock); const working = item.robot.state === "trabajando";
      item.robot.root.scale.setScalar((item.foot.z > 1 ? 0.88 : item.foot.z < -1 ? 1.06 : 0.96) * (item.id === chosen ? 1.12 : 1));
      item.beam.visible = working; const lap = (clock * 0.42 + item.offset) % 1.35;
      if (working && lap > 0.92 && lap < 1.12) flash = Math.max(flash, 1 - Math.abs(lap - 1.0) * 9);
      item.sparks.forEach((spark, at) => { const t = lap - at * 0.035; spark.visible = working && t > 0 && t < 1; if (spark.visible) spark.position.copy(item.path.getPoint(t, point)); });
    }
    const glowing = kong === "unknown" ? 0.12 : 0.62; haloSkin.opacity = glowing + flash * 0.22 + (kong === "down" && !still ? 0.14 * Math.sin(clock * 3) : 0); heart.intensity = kong === "unknown" ? 4 : 24 + flash * 16; coreSkin.emissiveIntensity = 0.4 + flash * 0.9;
    renderer.render(scene, camera);
    // The names are real buttons laid over each robot: they follow it.
    for (const item of crew) {
      const button = buttons.get(item.id); if (!button) continue;
      const cos = Math.cos(world.rotation.y), sin = Math.sin(world.rotation.y); spot.set(item.foot.x * cos + item.foot.z * sin, 0, item.foot.z * cos - item.foot.x * sin); spot.project(camera);
      button.style.transform = `translate(-50%, -100%) translate(${((spot.x + 1) / 2 * width).toFixed(1)}px, ${((1 - spot.y) / 2 * height + (item.foot.z > 1 ? 50 : 41)).toFixed(1)}px)`;
    }
  }
  const moving = () => alive && !still && seen && !document.hidden && live;
  function loop(now: number) { raf = 0; if (!moving()) return; if (now - last >= FRAME_MS - 2) { const step = Math.min(0.1, (now - last) / 1000); last = now; draw(step); } raf = requestAnimationFrame(loop); }
  function wake() { if (!alive) return; if (moving()) { if (!raf) { last = performance.now(); raf = requestAnimationFrame(loop); } } else { cancelAnimationFrame(raf); raf = 0; if (!document.hidden && width) { turn = wanted; draw(0); } } }
  function fit() { width = box.clientWidth; height = box.clientHeight; if (!width || !height) return; renderer.setSize(width, height, false); camera.aspect = width / height;
    const far = 13.6 * Math.max(1, 0.79 / camera.aspect); camera.position.set(0, far * 0.72, far * 0.72); camera.lookAt(0, 0.1, -0.12); camera.updateProjectionMatrix(); wake(); }

  // A sideways drag looks around a little; up and down stays for scrolling the page.
  let grabbed: number | null = null;
  const down = (event: PointerEvent) => { grabbed = event.clientX; }, drag = (event: PointerEvent) => { if (grabbed === null) return; wanted = Math.max(-0.32, Math.min(0.32, (event.clientX - grabbed) / width * 1.3)); if (!moving()) wake(); }, drop = () => { if (grabbed === null) return; grabbed = null; wanted = 0; wake(); };
  const gone = (event: Event) => { event.preventDefault(); lost(); };
  box.addEventListener("pointerdown", down); window.addEventListener("pointermove", drag); window.addEventListener("pointerup", drop); window.addEventListener("pointercancel", drop); canvas.addEventListener("webglcontextlost", gone); document.addEventListener("visibilitychange", wake);
  const size = new ResizeObserver(fit), view = new IntersectionObserver(rows => { seen = rows[0]?.isIntersecting ?? true; wake(); }); size.observe(box); view.observe(box);
  return {
    update(posts, nextKong, selected, nextStill) {
      kong = nextKong; still = nextStill; chosen = selected; for (const item of crew) item.robot.paint(posts.find(row => row.id === item.id)?.state ?? "sin datos");
      const [light, deep] = CORE[kong]; coreSkin.color.set(light); coreSkin.emissive.set(deep); edge.color.set(kong === "unknown" ? "#6b6480" : kong === "down" ? "#ffc0c0" : "#dcc8ff"); haloSkin.color.set(light); heart.color.set(light); ringSkin.color.set(light);
      // Nothing recent = nothing moves.
      live = kong === "up" || kong === "down" || crew.some(item => item.robot.state === "trabajando" || item.robot.state === "problema"); wake();
    },
    stop() {
      alive = false; cancelAnimationFrame(raf); size.disconnect(); view.disconnect(); document.removeEventListener("visibilitychange", wake); canvas.removeEventListener("webglcontextlost", gone);
      box.removeEventListener("pointerdown", down); window.removeEventListener("pointermove", drag); window.removeEventListener("pointerup", drop); window.removeEventListener("pointercancel", drop);
      geometries.forEach(item => item.dispose()); materials.forEach(item => item.dispose()); glow.dispose(); renderer.dispose(); if (!canvas.isConnected) renderer.forceContextLoss();
    },
  };
}

export default function KongCrewStage({ posts, kong, selected, still, onSelect, onUnavailable }: Props) {
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), buttons = useRef(new Map<KongCrewId, HTMLButtonElement>()), engine = useRef<Engine | null>(null), failed = useRef(onUnavailable);
  const [ready, setReady] = useState(false), order = posts.map(post => post.id).join(); failed.current = onUnavailable;
  useEffect(() => {
    try { engine.current = start(canvas.current!, box.current!, buttons.current, order.split(",") as KongCrewId[], () => failed.current()); setReady(true); } catch { failed.current(); }
    return () => { engine.current?.stop(); engine.current = null; };
  }, [order]);
  useEffect(() => { engine.current?.update(posts, kong, selected, still); }, [posts, kong, selected, still, order]);
  return <div ref={box} className="relative h-[min(31rem,64svh)] min-h-[25rem] w-full touch-pan-y select-none overflow-hidden bg-black" data-testid="kong-crew-stage">
    <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 h-full w-full" />
    <ul className={ready ? "" : "invisible"}>{posts.map(post => <li key={post.id}>
      <button type="button" ref={node => { if (node) buttons.current.set(post.id, node); else buttons.current.delete(post.id); }} onClick={() => onSelect(post.id)} data-testid={`kong-robot-${post.id}`} data-state={post.state} aria-haspopup="dialog" aria-label={`${post.name}: ${post.state}. Ver qué hace.`}
        className="absolute left-0 top-0 flex h-[7.25rem] w-[5rem] items-end justify-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-white">
        <span className="pb-1 text-center leading-[1.15] [text-shadow:0_0_6px_#000,0_0_2px_#000]">
          <span className="block text-[13px] font-semibold text-white">{post.name}</span>
          <span className={`block text-xs font-medium ${KONG_CREW_DOT[post.state].text}`}>{post.state}</span>
        </span>
      </button>
    </li>)}</ul>
  </div>;
}
