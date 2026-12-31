/**
 * Narrow client-only contract for the Three 0.180.0 API used by this renderer.
 * The installed runtime has no declarations in this checkout. No packages are
 * installed and no untyped module shim is used. This is not a full Three SDK.
 */
declare module 'three' {
  export const SRGBColorSpace: 'srgb';
  export class Vector2 {
    constructor(x?: number, y?: number);
    set(x: number, y: number): this;
  }
  export class Vector3 {
    constructor(x?: number, y?: number, z?: number);
    x: number; y: number; z: number;
    set(x: number, y: number, z: number): this;
    setScalar(value: number): this;
    clone(): Vector3;
    copy(value: Vector3): this;
    add(value: Vector3): this;
    sub(value: Vector3): this;
    distanceTo(value: Vector3): number;
    length(): number;
    setLength(value: number): this;
    normalize(): this;
    multiplyScalar(value: number): this;
    setFromSpherical(value: Spherical): this;
    project(camera: Camera): this;
    toArray(): number[];
  }
  export class Spherical {
    theta: number; phi: number;
    setFromVector3(value: Vector3): this;
  }
  export class Object3D {
    position: Vector3;
    scale: Vector3;
    rotation: { x: number; y: number; z: number };
    visible: boolean;
    parent: Object3D | null;
    userData: Record<string, unknown>;
    add(...objects: Object3D[]): this;
  }
  export class Group extends Object3D {}
  export class Scene extends Object3D { fog: Fog | null; }
  export class Camera extends Object3D {}
  export class PerspectiveCamera extends Camera {
    constructor(fov?: number, aspect?: number, near?: number, far?: number);
    aspect: number;
    updateProjectionMatrix(): void;
    lookAt(x: number, y: number, z: number): void;
  }
  export class Fog { constructor(color: string | number, near?: number, far?: number); }
  export class HemisphereLight extends Object3D {
    constructor(skyColor?: string | number, groundColor?: string | number, intensity?: number);
  }
  export class DirectionalLight extends Object3D {
    constructor(color?: string | number, intensity?: number);
  }
  export class BufferGeometry { dispose(): void; }
  export class BoxGeometry extends BufferGeometry { constructor(width?: number, height?: number, depth?: number); }
  export class SphereGeometry extends BufferGeometry { constructor(radius?: number, widthSegments?: number, heightSegments?: number); }
  export class CylinderGeometry extends BufferGeometry { constructor(radiusTop?: number, radiusBottom?: number, height?: number, radialSegments?: number); }
  export class TorusGeometry extends BufferGeometry { constructor(radius?: number, tube?: number, radialSegments?: number, tubularSegments?: number); }
  export class Material { dispose(): void; opacity: number; visible: boolean; }
  export class Color { constructor(color?: string | number); set(color: string | number): this; }
  export class PointLight extends Object3D { constructor(color?: string | number, intensity?: number, distance?: number, decay?: number); color: Color; intensity: number; }
  export class IcosahedronGeometry extends BufferGeometry { constructor(radius?: number, detail?: number); }
  export class ConeGeometry extends BufferGeometry { constructor(radius?: number, height?: number, radialSegments?: number); }
  export class CapsuleGeometry extends BufferGeometry { constructor(radius?: number, length?: number, capSegments?: number, radialSegments?: number); }
  export class PlaneGeometry extends BufferGeometry { constructor(width?: number, height?: number); }
  export class RingGeometry extends BufferGeometry { constructor(innerRadius?: number, outerRadius?: number, thetaSegments?: number); }
  export class EdgesGeometry extends BufferGeometry { constructor(geometry: BufferGeometry, thresholdAngle?: number); }
  export class QuadraticBezierCurve3 { constructor(a: Vector3, b: Vector3, c: Vector3); getPoint(t: number, target?: Vector3): Vector3; }
  export class TubeGeometry extends BufferGeometry { constructor(path: QuadraticBezierCurve3, tubularSegments?: number, radius?: number, radialSegments?: number); }
  export class MeshBasicMaterial extends Material { constructor(parameters?: { color?: string | number; map?: Texture; transparent?: boolean; opacity?: number; blending?: number; depthWrite?: boolean; toneMapped?: boolean }); color: Color; }
  export class LineBasicMaterial extends Material { constructor(parameters?: { color?: string | number; transparent?: boolean; opacity?: number }); color: Color; }
  export class LineSegments extends Object3D { constructor(geometry?: BufferGeometry, material?: Material); }
  export const AdditiveBlending: number;
  export const ACESFilmicToneMapping: number;
  export class MeshStandardMaterial extends Material { constructor(parameters?: { color?: string | number; roughness?: number; metalness?: number; flatShading?: boolean; emissive?: string | number; emissiveIntensity?: number }); color: Color; emissive: Color; emissiveIntensity: number; }
  export class SpriteMaterial extends Material { constructor(parameters?: { map?: Texture; depthTest?: boolean; color?: string | number; transparent?: boolean; opacity?: number; blending?: number; depthWrite?: boolean }); color: Color; }
  export class Mesh extends Object3D { constructor(geometry?: BufferGeometry, material?: Material); }
  export class Sprite extends Object3D { constructor(material?: SpriteMaterial); }
  export class Texture { colorSpace: string; dispose(): void; }
  export class CanvasTexture extends Texture { constructor(canvas: HTMLCanvasElement); }
  export class Raycaster {
    setFromCamera(coords: Vector2, camera: Camera): void;
    intersectObjects(objects: Object3D[], recursive?: boolean): { object: Object3D }[];
  }
  export class WebGLRenderer {
    constructor(parameters?: { canvas?: HTMLCanvasElement; antialias?: boolean; alpha?: boolean; powerPreference?: WebGLPowerPreference });
    outputColorSpace: string;
    toneMapping: number;
    toneMappingExposure: number;
    info: { render: { calls: number } };
    setPixelRatio(value: number): void;
    setClearColor(color: string | number): void;
    setSize(width: number, height: number, updateStyle?: boolean): void;
    render(scene: Object3D, camera: Camera): void;
    dispose(): void;
    forceContextLoss(): void;
  }
}
declare module 'three/addons/controls/OrbitControls.js' {
  import { Camera, Vector3 } from 'three';
  export class OrbitControls {
    constructor(camera: Camera, domElement?: HTMLElement);
    enableDamping: boolean;
    minDistance: number; maxDistance: number;
    minPolarAngle: number; maxPolarAngle: number;
    target: Vector3;
    update(): boolean;
    addEventListener(type: 'change', listener: () => void): void;
    removeEventListener(type: 'change', listener: () => void): void;
    dispose(): void;
  }
}
declare module 'three/addons/geometries/RoundedBoxGeometry.js' {
  import { BufferGeometry } from 'three';
  export class RoundedBoxGeometry extends BufferGeometry { constructor(width?: number, height?: number, depth?: number, segments?: number, radius?: number); }
}
