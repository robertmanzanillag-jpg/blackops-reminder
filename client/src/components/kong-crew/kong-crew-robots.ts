import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { KongCrewId, KongCrewState } from "@shared/kong-crew";

/** Original robots: one family, one shape of head and one tool per post. Built from plain solids, no downloaded models. */
export type Robot = { id: KongCrewId; state: KongCrewState; root: THREE.Group; paint: (state: KongCrewState) => void; move: (time: number) => void };
export type Kit = { geometry: <T extends THREE.BufferGeometry>(key: string, make: () => T) => T; material: <T extends THREE.Material>(material: T) => T; glow: THREE.Texture };

type Look = { shell: string; trim: string; light: string; tool: string; toolGlow: string };
const LOOK: Record<KongCrewState, Look> = {
  trabajando: { shell: "#efeafa", trim: "#7d6ba6", light: "#c9b2ff", tool: "#ffb648", toolGlow: "#5a3300" },
  problema: { shell: "#ff3347", trim: "#7a0f1d", light: "#ffe3e0", tool: "#ff8a80", toolGlow: "#4a0008" },
  parado: { shell: "#5d5870", trim: "#34303f", light: "#777089", tool: "#6a6474", toolGlow: "#000000" },
  "sin datos": { shell: "#4a4559", trim: "#2b2735", light: "#1a1622", tool: "#575165", toolGlow: "#000000" },
};
type Head = "box" | "dome" | "hex" | "wide" | "tall";
const HEADS: Record<KongCrewId, Head> = { vigilante: "dome", pantallas: "box", ciudades: "wide", dinero: "hex", probador: "tall", reparador: "box", pruebas: "dome", revisor: "hex", mensajero: "wide" };
const HEAD_SIZE: Record<Head, [number, number]> = { box: [0.62, 0.46], dome: [0.6, 0.44], hex: [0.62, 0.46], wide: [0.76, 0.4], tall: [0.5, 0.54] };

export function buildRobot(id: KongCrewId, kit: Kit, phase: number): Robot {
  const root = new THREE.Group(), body = new THREE.Group(), head = new THREE.Group(), left = new THREE.Group(), right = new THREE.Group();
  const shell = kit.material(new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.08 })), trim = kit.material(new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.2 }));
  const dark = kit.material(new THREE.MeshStandardMaterial({ color: "#0b0812", roughness: 0.16, metalness: 0.35 })), light = kit.material(new THREE.MeshBasicMaterial({ toneMapped: false })), tool = kit.material(new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.15 }));
  const floor = kit.material(new THREE.MeshBasicMaterial({ map: kit.glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  const box = (w: number, h: number, d: number, r: number) => kit.geometry(`box:${w}:${h}:${d}:${r}`, () => new RoundedBoxGeometry(w, h, d, 3, r));
  const tube = (top: number, bottom: number, h: number, sides = 20) => kit.geometry(`tube:${top}:${bottom}:${h}:${sides}`, () => new THREE.CylinderGeometry(top, bottom, h, sides));
  const ball = (r: number) => kit.geometry(`ball:${r}`, () => new THREE.SphereGeometry(r, 20, 14));
  const pill = (r: number, length: number) => kit.geometry(`pill:${r}:${length}`, () => new THREE.CapsuleGeometry(r, length, 4, 12));
  const ring = (r: number, t: number) => kit.geometry(`ring:${r}:${t}`, () => new THREE.TorusGeometry(r, t, 10, 28));
  const cone = (r: number, h: number, sides = 20) => kit.geometry(`cone:${r}:${h}:${sides}`, () => new THREE.ConeGeometry(r, h, sides));
  const put = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const mesh = new THREE.Mesh(geometry, material); mesh.position.set(x, y, z); Object.assign(mesh.rotation, { x: rx, y: ry, z: rz }); parent.add(mesh); return mesh;
  };

  // Floor light, legs, body.
  put(root, kit.geometry("floor", () => new THREE.PlaneGeometry(1.9, 1.9)), floor, 0, 0.012, 0, -Math.PI / 2);
  for (const side of [-1, 1]) { put(root, pill(0.07, 0.1), trim, side * 0.14, 0.17, 0); put(root, box(0.2, 0.1, 0.28, 0.045), shell, side * 0.14, 0.055, 0.03); }
  root.add(body);
  put(body, box(0.54, 0.46, 0.4, 0.15), shell, 0, 0.5, 0); put(body, tube(0.2, 0.22, 0.07), trim, 0, 0.27, 0);
  put(body, tube(0.075, 0.075, 0.03), light, 0, 0.52, 0.2, Math.PI / 2); put(body, ring(0.085, 0.016), trim, 0, 0.52, 0.205);

  // Head: the outline is what tells one post from another at phone size.
  const kind = HEADS[id], [w, h] = HEAD_SIZE[kind]; head.position.set(0, 0.99, 0); body.add(head);
  put(body, tube(0.07, 0.09, 0.1), trim, 0, 0.76, 0);
  if (kind === "hex") put(head, tube(w / 2, w / 2, h, 6), shell, 0, 0, 0, 0, Math.PI / 6);
  else if (kind === "dome") { put(head, tube(w / 2, w / 2, h * 0.55, 28), shell, 0, -0.08, 0); const dome = put(head, ball(w / 2), shell, 0, 0.04, 0); dome.scale.set(1, 0.72, 1); }
  else put(head, box(w, h, 0.46, 0.14), shell);
  const face = kind === "dome" ? 0.285 : kind === "hex" ? 0.235 : 0.2, faceW = w * 0.74;
  put(head, box(faceW, 0.25, 0.1, 0.05), dark, 0, -0.01, face);
  const eyes = new THREE.Group(); eyes.position.set(0, -0.01, face + 0.052); head.add(eyes);
  for (const side of [-1, 1]) { const eye = put(eyes, pill(0.034, 0.05), light, side * faceW * 0.24, 0, 0); eye.scale.set(1, 1, 0.3); }
  for (const side of [-1, 1]) put(head, tube(0.075, 0.075, 0.07), trim, side * (w / 2 + 0.01), -0.01, 0, 0, 0, Math.PI / 2);

  // Arms swing from the shoulder.
  for (const [arm, side] of [[left, -1], [right, 1]] as const) {
    arm.position.set(side * 0.31, 0.62, 0); body.add(arm);
    put(arm, ball(0.075), trim); put(arm, pill(0.055, 0.16), shell, side * 0.03, -0.14, 0.02); put(arm, ball(0.072), trim, side * 0.04, -0.28, 0.04);
  }
  const hand = (arm: THREE.Group, side: number) => { const held = new THREE.Group(); held.position.set(side * 0.05, -0.3, 0.1); arm.add(held); return held; };
  const rightHand = hand(right, 1), leftHand = hand(left, -1), spin: THREE.Group = new THREE.Group();

  if (id === "vigilante") { // radar
    spin.position.set(0, 0.29, 0); head.add(spin); put(head, tube(0.03, 0.03, 0.12), trim, 0, 0.27, 0);
    put(spin, box(0.42, 0.11, 0.05, 0.02), tool, 0, 0.09, 0); put(spin, ball(0.04), light, 0, 0.17, 0);
  } else if (id === "pantallas") { // two phones
    for (const held of [rightHand, leftHand]) { put(held, box(0.21, 0.37, 0.04, 0.018), tool, 0, 0.1, 0); put(held, box(0.17, 0.3, 0.02, 0.008), light, 0, 0.1, 0.018); }
  } else if (id === "ciudades") { // a map pin above a small skyline
    spin.position.set(0, 0.34, 0); head.add(spin); put(spin, ball(0.1), tool, 0, 0.14, 0); put(spin, cone(0.085, 0.2), tool, 0, 0, 0, Math.PI); put(spin, ball(0.042), dark, 0, 0.15, 0.075);
    for (const [x, height] of [[-0.08, 0.16], [0.02, 0.28], [0.11, 0.2]]) put(rightHand, box(0.08, height, 0.08, 0.008), tool, x, height / 2, 0.02);
  } else if (id === "dinero") { // coins
    for (let index = 0; index < 4; index++) put(leftHand, tube(0.12, 0.12, 0.04, 24), tool, (index % 2) * 0.012, 0.03 + index * 0.05, 0.05);
    rightHand.add(spin); spin.position.set(0, 0.16, 0.04); put(spin, tube(0.14, 0.14, 0.035, 28), tool, 0, 0, 0, Math.PI / 2); put(spin, ring(0.09, 0.014), light, 0, 0, 0.02);
  } else if (id === "probador") { // a pointer: he taps like a customer
    put(rightHand, cone(0.12, 0.26, 3), tool, 0, 0.16, 0.04, 0, 0, 0.5); put(rightHand, box(0.06, 0.16, 0.05, 0.02), tool, 0.09, 0.0, 0.04, 0, 0, 0.5);
    put(body, box(0.4, 0.42, 0.2, 0.08), tool, 0, 0.52, -0.27); put(head, tube(0.25, 0.27, 0.1), tool, 0, 0.28, 0); put(head, box(0.34, 0.035, 0.24, 0.015), tool, 0, 0.245, 0.25);
  } else if (id === "reparador") { // spanner and hard hat
    const grip = new THREE.Group(); grip.position.set(0.02, 0.12, 0.04); Object.assign(grip.rotation, { z: -0.35 }); rightHand.add(grip);
    put(grip, box(0.075, 0.4, 0.05, 0.02), tool); for (const side of [-1, 1]) put(grip, box(0.065, 0.16, 0.06, 0.02), tool, side * 0.075, 0.25, 0); put(grip, box(0.2, 0.07, 0.06, 0.02), tool, 0, 0.18, 0);
    const hat = put(head, ball(0.29), tool, 0, 0.17, 0); hat.scale.set(1, 0.62, 0.95); put(head, tube(0.36, 0.36, 0.035, 28), tool, 0, 0.18, 0.03);
  } else if (id === "pruebas") { // flask
    const flask = new THREE.Group(); flask.position.set(0.02, 0.06, 0.06); rightHand.add(flask);
    put(flask, cone(0.17, 0.27, 24), tool, 0, 0.08, 0); put(flask, tube(0.045, 0.045, 0.16), light, 0, 0.23, 0); put(flask, ring(0.05, 0.014), tool, 0, 0.31, 0, Math.PI / 2);
    for (const side of [-1, 1]) put(head, ring(0.1, 0.018), tool, side * 0.107, -0.01, 0.345);
  } else if (id === "revisor") { // magnifying glass
    put(rightHand, ring(0.15, 0.03), tool, 0, 0.29, 0.05); put(rightHand, tube(0.026, 0.032, 0.2), tool, 0, 0.05, 0.05);
    const lens = kit.material(new THREE.MeshBasicMaterial({ color: "#cbb8ff", transparent: true, opacity: 0.25, depthWrite: false })); put(rightHand, tube(0.14, 0.14, 0.01, 24), lens, 0, 0.29, 0.05, Math.PI / 2);
    put(leftHand, box(0.25, 0.32, 0.035, 0.015), tool, 0, 0.08, 0.02); for (const y of [0.15, 0.08, 0.01]) put(leftHand, box(0.16, 0.022, 0.02, 0.008), dark, 0, y, 0.035);
  } else { // envelope and wings
    const letter = new THREE.Group(); letter.position.set(0, 0.1, 0.06); rightHand.add(letter); put(letter, box(0.38, 0.25, 0.04, 0.015), tool);
    for (const side of [-1, 1]) put(letter, box(0.21, 0.02, 0.02, 0.008), dark, side * 0.085, 0.045, 0.022, 0, 0, side * 0.62);
    for (const side of [-1, 1]) for (const [y, length] of [[0.68, 0.36], [0.56, 0.26]]) put(body, box(length, 0.085, 0.035, 0.017), tool, side * (0.24 + length / 2), y, -0.23, 0, side * 0.35, side * 0.35);
  }

  const robot: Robot = {
    id, state: "sin datos", root,
    paint(state) {
      const look = LOOK[state]; robot.state = state;
      shell.color.set(look.shell); trim.color.set(look.trim); light.color.set(look.light); tool.color.set(look.tool); tool.emissive.set(look.toolGlow);
      shell.emissive.set(state === "problema" ? "#4d0009" : "#000000");
      floor.color.set(state === "problema" ? "#ff2a40" : "#8b5cf6"); floor.opacity = state === "trabajando" ? 0.5 : state === "problema" ? 0.85 : 0; floor.visible = floor.opacity > 0;
      eyes.scale.set(1, state === "parado" ? 0.28 : 1, 1);
    },
    move(time) {
      const t = time + phase, working = robot.state === "trabajando", failing = robot.state === "problema", active = working || failing ? 1 : 0;
      const beat = Math.sin(t * 3.1);
      body.position.y = active * (working ? 0.028 * (1 + beat) : 0); body.rotation.z = active * (failing ? 0.05 * Math.sin(t * 9) * (Math.sin(t * 1.3) > 0.2 ? 1 : 0) : 0.025 * Math.sin(t * 1.55));
      head.rotation.y = active * 0.3 * Math.sin(t * 0.9); head.rotation.x = active ? -0.22 + 0.07 * Math.sin(t * 1.7) : 0.16; head.rotation.z = failing ? active * 0.12 : 0;
      // Still ones let the arms hang; working ones raise the tool.
      right.rotation.x = active ? -0.85 + active * 0.3 * beat : -0.12; left.rotation.x = active ? -0.6 - active * 0.26 * beat : -0.12;
      right.rotation.z = active ? 0.16 : 0.05; left.rotation.z = active ? -0.16 : -0.05;
      if (failing) { left.rotation.x = -2.6 + active * 0.25 * Math.sin(t * 6); left.rotation.z = -0.35; }
      rightHand.rotation.x = -right.rotation.x; leftHand.rotation.x = -left.rotation.x;
      spin.rotation.y = active ? t * (id === "vigilante" ? 1.8 : 1.1) : 0.4;
      const blink = active && Math.sin(t * 0.8) > 0.992 ? 0.12 : 1; if (robot.state !== "parado") eyes.scale.y = blink;
      if (failing) floor.opacity = 0.6 + 0.3 * Math.sin(t * 3);
    },
  };
  return robot;
}
