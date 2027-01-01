import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { KongCrewState } from "@shared/kong-crew";
import { buildRobot, type Kit } from "@/components/kong-crew/kong-crew-robots";

/** The two scouts: one looks around, the other reads the rules. Decoration only: the words beside them say the same. They move for four seconds and rest. */
export default function ScoutsKongRobots({ state, still }: { state: KongCrewState; still: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null), [lost, setLost] = useState(false);
  useEffect(() => {
    const own = canvas.current; if (!own) return;
    let renderer: THREE.WebGLRenderer; try { renderer = new THREE.WebGLRenderer({ canvas: own, antialias: true, alpha: true, powerPreference: "low-power" }); } catch { setLost(true); return; }
    const geometries = new Map<string, THREE.BufferGeometry>(), materials: THREE.Material[] = [], dot = document.createElement("canvas"); dot.width = dot.height = 64;
    const pen = dot.getContext("2d")!, fade = pen.createRadialGradient(32, 32, 0, 32, 32, 32); fade.addColorStop(0, "#fff"); fade.addColorStop(1, "rgba(255,255,255,0)"); pen.fillStyle = fade; pen.fillRect(0, 0, 64, 64);
    const glow = new THREE.CanvasTexture(dot), kit: Kit = { glow, material: item => { materials.push(item); return item; }, geometry: <T extends THREE.BufferGeometry>(key: string, make: () => T) => { const old = geometries.get(key) as T | undefined; if (old) return old; const made = make(); geometries.set(key, made); return made; } };
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15; renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.setSize(own.clientWidth, own.clientHeight, false);
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(24, own.clientWidth / Math.max(1, own.clientHeight), 0.1, 30); const far = Math.max(1, 1.36 / camera.aspect); camera.position.set(0, 1.7 * far, 4.4 * far); camera.lookAt(0, 0.7, 0);
    const key = new THREE.DirectionalLight("#fff", 2.3), back = new THREE.DirectionalLight("#7f5bff", 2); key.position.set(-3, 5, 6); back.position.set(3, 3, -5); scene.add(key, back, new THREE.HemisphereLight("#cfc4ff", "#0a0612", 0.8));
    const crew = (["vigilante", "revisor"] as const).map((id, index) => { const robot = buildRobot(id, kit, index * 1.7); robot.root.position.set(index ? 0.5 : -0.56, 0, 0); robot.root.rotation.y = index ? -0.18 : 0.18; robot.paint(state); scene.add(robot.root); return robot; });
    let raf = 0, begun = 0;
    const draw = (time: number) => { crew.forEach(robot => robot.move(time)); renderer.render(scene, camera); };
    const loop = (now: number) => { begun ||= now; const time = (now - begun) / 1000; draw(time); if (time < 4) raf = requestAnimationFrame(loop); };
    const gone = () => setLost(true); own.addEventListener("webglcontextlost", gone);
    draw(0.6); if (!still && state === "trabajando") raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); own.removeEventListener("webglcontextlost", gone); geometries.forEach(item => item.dispose()); materials.forEach(item => item.dispose()); glow.dispose(); renderer.dispose(); };
  }, [state, still]);
  return lost ? null : <canvas ref={canvas} aria-hidden="true" data-testid="scouts-robots" className="h-[6.5rem] w-36 max-[359px]:w-28" />;
}
