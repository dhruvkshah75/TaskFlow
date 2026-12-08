// The TaskFlow floor: an isometric, working model of the system.
//
//   client dock ─▶ API gate ─▶ dispatcher ─┬─▶ express belt (high priority, raised) ─┐
//                                           └─▶ standard belt (low priority) ─────────┤
//                                                                                     ▼
//                               PostgreSQL archive ◀── completed tasks ◀── worker machines (2–20)
//
// Task cubes ride the belts and queue up when every worker is busy. Workers take
// the express queue first. In "auto" mode the load comes in bursts and a KEDA-like
// rule raises or retires machines from the queue depth; the landing page's scaling
// controls switch to a fixed worker count. All geometry is drawn with one flat
// "isometric" shader that lights faces like the TaskFlow logo: bright tops, warm
// front faces, deeper side faces.

import {
  WebGLRenderer,
  Scene,
  OrthographicCamera,
  Group,
  Mesh,
  InstancedMesh,
  BoxGeometry,
  CylinderGeometry,
  PlaneGeometry,
  InstancedBufferAttribute,
  ShaderMaterial,
  Color,
  Object3D,
  Vector2,
  Vector3,
  Timer,
  MathUtils,
  HalfFloatType,
  NeutralToneMapping,
  UnrealBloomPass,
} from "../vendor/three.min.js";
import { animate } from "../vendor/anime.esm.min.js";

const COLORS = {
  bg: 0x07080a,
  line: 0xaab0bd,
  body: 0x353a45,
  bodyDark: 0x1d2026,
  belt: 0x101216,
  ember: 0xf88008, // logo top face
  ice: 0xcfe0ff,
  paper: 0xf2f1ec,
};

/* Camera framings: target, azimuth/elevation in degrees, visible height in world
   units, and where the target sits on screen (shift, as a fraction of the view). */
export const VIEWS = {
  hero: { x: 0.2, y: 0, z: 0, az: 28, el: 30, height: 19.5, shiftX: 0.04, shiftY: 0.13 },
  heroNarrow: { x: 0.6, y: 0, z: 0, az: 78, el: 58, height: 34, shiftX: 0, shiftY: 0.27 },
  workers: { x: 6.5, y: 0.5, z: 0, az: 40, el: 33, height: 9.5, shiftX: 0.2, shiftY: 0.02 },
  workersNarrow: { x: 6.5, y: 0.5, z: 0, az: 62, el: 46, height: 12, shiftX: 0, shiftY: -0.24 },
  calm: { x: 0, y: 0, z: 0, az: 20, el: 44, height: 22, shiftX: 0.1, shiftY: 0 },
  calmNarrow: { x: 0, y: 0, z: 0, az: 80, el: 60, height: 30, shiftX: 0, shiftY: 0 },
  closing: { x: 0.5, y: 0, z: 0, az: 12, el: 56, height: 23, shiftX: 0.12, shiftY: 0.1 },
  closingNarrow: { x: 0.5, y: 0, z: 0, az: 84, el: 62, height: 30, shiftX: 0, shiftY: 0.05 },
  blueprint: { x: 0, y: 0, z: 0, az: 0, el: 88, height: 17, shiftX: 0.2, shiftY: -0.02 },
  blueprintNarrow: { x: 0.6, y: 0, z: 0, az: 90, el: 88, height: 40, shiftX: 0, shiftY: 0.3 },
  transit: { x: 0, y: 0, z: 0, az: 10, el: 70, height: 34, shiftX: 0, shiftY: 0 },
  transitNarrow: { x: 0, y: 0, z: 0, az: 84, el: 72, height: 40, shiftX: 0, shiftY: 0 },
};

/* ------------------------------------------------------------------ layout */

const Y_BELT = 0.26;
const Y_DECK = 1.32;
const CUBE = 0.34;
const HALF = CUBE / 2;
const GATE_X = -7.6;
const DB = new Vector3(12.3, 0, 0);
const DB_TOP = new Vector3(12.3, 1.62, 0);
const MACHINE_H = 0.95;

const SLOTS = (() => {
  const order = [2, 1, 3, 0, 4];
  const slots = [];
  for (let c = 0; c < 4; c++)
    for (const r of order) slots.push(new Vector3(4.65 + c * 1.25, 0, -2.5 + r * 1.25));
  return slots;
})();

const ANCHORS = {
  submit: new Vector3(-12.4, 1.75, 0),
  queue: new Vector3(-3.6, 1.85, -0.3),
  execute: new Vector3(6.5, 1.55, -2.9),
  persist: new Vector3(12.3, 1.95, 0),
};

/* ----------------------------------------------------------------- shaders */

const ISO_VERTEX = /* glsl */ `
  uniform vec3 uColor;
  uniform float uGlow;
  #ifdef INSTANCED_GLOW
    attribute float aGlow;
  #endif
  varying vec3 vNormalW;
  varying vec3 vPosW;
  varying vec3 vColor;
  varying float vGlow;

  void main() {
    mat4 world = modelMatrix;
    #ifdef USE_INSTANCING
      world = modelMatrix * instanceMatrix;
    #endif
    vec4 position4 = world * vec4(position, 1.0);
    vPosW = position4.xyz;
    vNormalW = normalize(mat3(world) * normal);
    vColor = uColor;
    #ifdef USE_INSTANCING_COLOR
      vColor = instanceColor;
    #endif
    vGlow = uGlow;
    #ifdef INSTANCED_GLOW
      vGlow = aGlow;
    #endif
    gl_Position = projectionMatrix * viewMatrix * position4;
  }
`;

const SHARED_FRAGMENT = /* glsl */ `
  uniform float uLevel;
  uniform vec3 uBg;
  uniform vec2 uFade;

  // Dim in perceptual terms: squaring the level keeps a "10%" floor from glowing
  // once the output is sRGB-encoded.
  vec3 finish(vec3 color, vec3 worldPosition, float floorLevel) {
    float fade = 1.0 - smoothstep(uFade.x, uFade.y, length(worldPosition.xz));
    return mix(uBg, color, floorLevel * fade);
  }
  vec3 finish(vec3 color, vec3 worldPosition) {
    return finish(color, worldPosition, uLevel * uLevel);
  }
`;

const ISO_FRAGMENT = /* glsl */ `
  uniform float uWarm;
  uniform vec3 uFront;
  uniform vec3 uSide;
  varying vec3 vNormalW;
  varying vec3 vPosW;
  varying vec3 vColor;
  varying float vGlow;
  ${SHARED_FRAGMENT}

  void main() {
    vec3 n = normalize(vNormalW);
    // Logo lighting: bright tops, a warm front face, a deeper side face.
    float shade = 0.4 + 0.6 * max(n.y, 0.0) + 0.5 * max(dot(n, uFront), 0.0) + 0.3 * max(dot(n, uSide), 0.0);
    shade = min(shade, 1.0);
    vec3 warmShadow = mix(vec3(1.0), vec3(1.0, 0.62, 0.66), uWarm);
    vec3 color = vColor * shade * mix(warmShadow, vec3(1.0), shade);
    color += vColor * vGlow * smoothstep(0.3, 0.8, uLevel); // lights go out when the floor is dimmed
    gl_FragColor = vec4(finish(color, vPosW), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const PLANE_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vPosW;
  void main() {
    vUv = uv;
    vec4 position4 = modelMatrix * vec4(position, 1.0);
    vPosW = position4.xyz;
    gl_Position = projectionMatrix * viewMatrix * position4;
  }
`;

// The floor is invisible except for a fine grid and the dashed cluster boundary.
const FLOOR_FRAGMENT = /* glsl */ `
  uniform vec3 uLine;
  varying vec2 vUv;
  varying vec3 vPosW;
  ${SHARED_FRAGMENT}

  float gridLine(vec2 p, float cell) {
    vec2 coord = p / cell;
    vec2 g = abs(fract(coord - 0.5) - 0.5) / fwidth(coord);
    return 1.0 - min(min(g.x, g.y), 1.0);
  }

  float roundedBox(vec2 p, vec2 halfSize, float radius) {
    vec2 q = abs(p) - halfSize + radius;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
  }

  void main() {
    vec2 p = vPosW.xz;
    float minor = gridLine(p, 1.0) * 0.05;
    float major = gridLine(p, 4.0) * 0.08;
    vec3 color = uBg + uLine * max(minor, major);

    // Cluster boundary ("namespace: taskflow"), dashed like the system map.
    float d = abs(roundedBox(p - vec2(2.6, 0.0), vec2(11.4, 4.0), 1.2));
    float edge = 1.0 - smoothstep(0.0, fwidth(d) * 1.5 + 0.015, d - 0.03);
    vec2 q = abs(p - vec2(2.6, 0.0));
    float along = q.x > 11.4 - 1.2 ? p.y : p.x;
    float dash = step(0.45, fract(along * 1.4));
    color += uLine * edge * dash * 0.22;

    // The grid stays faintly visible behind reading sections.
    gl_FragColor = vec4(finish(color, vPosW, max(uLevel, 0.45)), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Belt surfaces: chevrons that move with the tasks riding on them.
const BELT_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uSpeed;
  uniform float uLength;
  uniform vec3 uBase;
  uniform vec3 uStripe;
  uniform float uStripeStrength;
  varying vec2 vUv;
  varying vec3 vPosW;
  ${SHARED_FRAGMENT}

  void main() {
    float x = vUv.x * uLength - uTime * uSpeed;
    float c = fract(x / 0.55 + abs(vUv.y - 0.5) * 0.9);
    float band = smoothstep(0.0, 0.08, c) * (1.0 - smoothstep(0.2, 0.3, c));
    vec3 color = mix(uBase, uStripe, band * uStripeStrength);
    color *= 0.7 + 0.3 * smoothstep(0.0, 0.14, min(vUv.y, 1.0 - vUv.y));
    gl_FragColor = vec4(finish(color, vPosW), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/* ------------------------------------------------------------------ helpers */

function seededRandom(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Path {
  constructor(points) {
    this.points = points.map((p) => new Vector3(...p));
    this.lengths = [0];
    for (let i = 1; i < this.points.length; i++)
      this.lengths.push(this.lengths[i - 1] + this.points[i].distanceTo(this.points[i - 1]));
    this.length = this.lengths[this.lengths.length - 1];
  }
  at(distance, out) {
    const d = MathUtils.clamp(distance, 0, this.length);
    let i = 1;
    while (i < this.lengths.length - 1 && this.lengths[i] < d) i++;
    const span = this.lengths[i] - this.lengths[i - 1] || 1;
    return out.lerpVectors(this.points[i - 1], this.points[i], (d - this.lengths[i - 1]) / span);
  }
}

/* --------------------------------------------------------------------- API */

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ view: string, level: number, still: boolean, tags?: HTMLElement | null }} options
 */
export function createScene(canvas, { view = "hero", level = 1, still = false, tags = null }) {
  const compact = window.innerWidth < 760;
  const bloom = !compact && !still;
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: "high-performance",
    ...(bloom ? { outputBufferType: HalfFloatType } : {}),
  });
  renderer.setClearColor(new Color(COLORS.bg), 1);
  renderer.toneMapping = NeutralToneMapping;
  const pixelRatio = Math.min(window.devicePixelRatio || 1, compact ? 1.5 : 1.75);
  renderer.setPixelRatio(pixelRatio);

  const scene = new Scene();
  const camera = new OrthographicCamera(-10, 10, 10, -10, 0.1, 120);
  const world = new Group();
  scene.add(world);

  if (bloom) {
    renderer.setEffects([new UnrealBloomPass(new Vector2(window.innerWidth, window.innerHeight), 0.34, 0.35, 0.92)]);
  }

  /* ----- materials ----- */

  const shared = {
    uLevel: { value: level },
    uBg: { value: new Color(COLORS.bg) },
    uFade: { value: new Vector2(18, 32) },
    uTime: { value: 0 },
    uFront: { value: new Vector3(0, 0, 1) },
    uSide: { value: new Vector3(1, 0, 0) },
  };
  const cache = new Map();
  const isoMaterial = (color, glow, warm) =>
    new ShaderMaterial({
      uniforms: {
        uLevel: shared.uLevel,
        uBg: shared.uBg,
        uFade: shared.uFade,
        uFront: shared.uFront,
        uSide: shared.uSide,
        uColor: { value: new Color(color) },
        uGlow: { value: glow },
        uWarm: { value: warm },
      },
      vertexShader: ISO_VERTEX,
      fragmentShader: ISO_FRAGMENT,
    });
  /** Shared material for static parts; pass `own: true` for a light that changes on its own. */
  function iso(color, { glow = 0, warm = 0, own = false } = {}) {
    if (own) return isoMaterial(color, glow, warm);
    const key = `${color}-${glow}-${warm}`;
    if (!cache.has(key)) cache.set(key, isoMaterial(color, glow, warm));
    return cache.get(key);
  }
  const instancedIso = (warm = 0) =>
    new ShaderMaterial({
      defines: { INSTANCED_GLOW: "" },
      uniforms: {
        uLevel: shared.uLevel,
        uBg: shared.uBg,
        uFade: shared.uFade,
        uFront: shared.uFront,
        uSide: shared.uSide,
        uColor: { value: new Color(0xffffff) },
        uGlow: { value: 0 },
        uWarm: { value: warm },
      },
      vertexShader: ISO_VERTEX,
      fragmentShader: ISO_FRAGMENT,
    });

  function block(w, h, d, x, y, z, material) {
    const mesh = new Mesh(new BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    world.add(mesh);
    return mesh;
  }

  /* ----- floor ----- */

  const floor = new Mesh(
    new PlaneGeometry(160, 160),
    new ShaderMaterial({
      uniforms: { ...shared, uLine: { value: new Color(COLORS.line) } },
      vertexShader: PLANE_VERTEX,
      fragmentShader: FLOOR_FRAGMENT,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  world.add(floor);

  /* ----- belts ----- */

  function beltSegment(a, b, width, { stripe = COLORS.line, strength = 0.12, speed = 2.4, raised = false, trim = null }) {
    const start = new Vector3(...a);
    const end = new Vector3(...b);
    const length = start.distanceTo(end);
    const slope = Math.atan2(end.y - start.y, end.x - start.x);
    const middle = start.clone().add(end).multiplyScalar(0.5);
    const thickness = raised ? 0.22 : Y_BELT;
    const body = new Mesh(new BoxGeometry(length, thickness, width), iso(COLORS.bodyDark));
    body.position.copy(middle);
    body.position.y -= thickness / 2;
    body.rotation.z = slope;
    world.add(body);

    const top = new Mesh(
      new PlaneGeometry(length, width * 0.82),
      new ShaderMaterial({
        uniforms: {
          ...shared,
          uSpeed: { value: speed },
          uLength: { value: length },
          uBase: { value: new Color(COLORS.belt) },
          uStripe: { value: new Color(stripe) },
          uStripeStrength: { value: strength },
        },
        vertexShader: PLANE_VERTEX,
        fragmentShader: BELT_FRAGMENT,
      }),
    );
    top.position.copy(middle);
    top.position.y += 0.004;
    top.rotation.set(-Math.PI / 2, 0, 0);
    top.rotateOnWorldAxis(new Vector3(0, 0, 1), slope);
    world.add(top);

    if (trim) {
      for (const side of [-1, 1]) {
        const rail = new Mesh(new BoxGeometry(length, 0.06, 0.06), iso(trim, { glow: 0.9, warm: 1 }));
        rail.position.copy(middle);
        rail.position.z += side * (width / 2 - 0.03);
        rail.position.y += 0.03;
        rail.rotation.z = slope;
        world.add(rail);
      }
    }
  }

  const intakePath = new Path([[-11.45, Y_BELT + HALF, 0], [-4.4, Y_BELT + HALF, 0]]);
  const expressPath = new Path([[-2.85, Y_BELT + HALF, -1.5], [-0.6, Y_DECK + HALF, -1.5], [3.35, Y_DECK + HALF, -1.5]]);
  const standardPath = new Path([[-2.85, Y_BELT + HALF, 1.0], [3.35, Y_BELT + HALF, 1.0]]);

  beltSegment([-11.5, Y_BELT, 0], [-4.35, Y_BELT, 0], 0.9, { speed: 3.0 });
  beltSegment([-2.85, Y_BELT, 1.0], [3.5, Y_BELT, 1.0], 0.9, { speed: 2.4, stripe: COLORS.ice, strength: 0.08 });
  const express = { speed: 2.4, stripe: COLORS.ember, strength: 0.18, raised: true, trim: COLORS.ember };
  beltSegment([-2.85, Y_BELT, -1.5], [-0.6, Y_DECK, -1.5], 0.9, express);
  beltSegment([-0.6, Y_DECK, -1.5], [3.5, Y_DECK, -1.5], 0.9, express);
  for (const x of [0.2, 1.75, 3.25]) block(0.22, Y_DECK - 0.22, 0.22, x, (Y_DECK - 0.22) / 2, -1.5, iso(COLORS.body));

  /* ----- stations ----- */

  // Client dock with a ">_" prompt on its front face.
  block(1.9, 1.15, 1.9, -12.4, 0.575, 0, iso(COLORS.body));
  block(1.5, 0.08, 1.5, -12.4, 1.19, 0, iso(COLORS.bodyDark));
  const prompt = iso(COLORS.ember, { glow: 1.2, warm: 1 });
  const glyph = new Group();
  for (const sign of [1, -1]) {
    const stroke = new Mesh(new BoxGeometry(0.3, 0.07, 0.04), prompt);
    stroke.position.set(-0.08, sign * 0.08, 0);
    stroke.rotation.z = -sign * 0.6;
    glyph.add(stroke);
  }
  const underscore = new Mesh(new BoxGeometry(0.28, 0.07, 0.04), prompt);
  underscore.position.set(0.3, -0.17, 0);
  glyph.add(underscore);
  glyph.position.set(-12.55, 0.62, 0.97);
  world.add(glyph);

  // API gate (FastAPI): tasks pass under it; its strip flashes as each is persisted.
  block(0.34, 1.75, 0.34, GATE_X, 0.875, -0.78, iso(COLORS.body));
  block(0.34, 1.75, 0.34, GATE_X, 0.875, 0.78, iso(COLORS.body));
  block(0.5, 0.32, 2.0, GATE_X, 1.9, 0, iso(COLORS.body));
  const gateLight = iso(COLORS.ember, { glow: 0.6, warm: 1, own: true });
  block(0.52, 0.07, 1.7, GATE_X, 1.73, 0, gateLight);

  // Dispatcher (queue manager): sorts tasks onto the two lanes; its beacon renews the leader lease.
  block(1.5, 1.35, 4.1, -3.6, 0.675, -0.3, iso(COLORS.body));
  block(1.1, 0.1, 3.5, -3.6, 1.4, -0.3, iso(COLORS.bodyDark));
  const beacon = iso(COLORS.ember, { glow: 0.4, warm: 1, own: true });
  const beaconMesh = new Mesh(new CylinderGeometry(0.18, 0.18, 0.28, 24), beacon);
  beaconMesh.position.set(-3.6, 1.6, -1.6);
  world.add(beaconMesh);

  // KEDA: a mast beside the queues that polls their depth.
  block(0.16, 2.3, 0.16, 3.6, 1.15, 2.55, iso(COLORS.body));
  const kedaLight = iso(COLORS.ice, { glow: 0.3, own: true });
  const kedaMesh = new Mesh(new CylinderGeometry(0.2, 0.2, 0.14, 24), kedaLight);
  kedaMesh.position.set(3.6, 2.36, 2.55);
  world.add(kedaMesh);

  // PostgreSQL archive: three stacked disks with lit seams.
  const seam = iso(COLORS.ice, { glow: 0.35, own: true });
  for (let i = 0; i < 3; i++) {
    const disk = new Mesh(new CylinderGeometry(1.05, 1.05, 0.42, 48), iso(COLORS.body));
    disk.position.set(DB.x, 0.21 + i * 0.5, DB.z);
    world.add(disk);
    if (i < 2) {
      const ring = new Mesh(new CylinderGeometry(1.07, 1.07, 0.06, 48), seam);
      ring.position.set(DB.x, 0.45 + i * 0.5, DB.z);
      world.add(ring);
    }
  }
  const dbTop = new Mesh(new CylinderGeometry(0.75, 0.75, 0.04, 48), iso(COLORS.bodyDark));
  dbTop.position.set(DB.x, 1.43, DB.z);
  world.add(dbTop);

  /* ----- workers ----- */

  const pads = new InstancedMesh(new BoxGeometry(1.0, 0.04, 1.0), iso(COLORS.bodyDark), SLOTS.length);
  const machines = new InstancedMesh(new BoxGeometry(0.86, MACHINE_H, 0.86), iso(COLORS.body), SLOTS.length);
  const lampGeometry = new BoxGeometry(0.5, 0.05, 0.5);
  const lampGlow = new Float32Array(SLOTS.length);
  lampGeometry.setAttribute("aGlow", new InstancedBufferAttribute(lampGlow, 1));
  const lamps = new InstancedMesh(lampGeometry, instancedIso(1), SLOTS.length);
  const dummy = new Object3D();
  const palette = { high: new Color(COLORS.ember), low: new Color(COLORS.ice), done: new Color(COLORS.paper) };
  SLOTS.forEach((slot, i) => {
    dummy.position.set(slot.x, 0.02, slot.z);
    dummy.updateMatrix();
    pads.setMatrixAt(i, dummy.matrix);
    lamps.setColorAt(i, palette.low);
  });
  for (const mesh of [pads, machines, lamps]) {
    mesh.frustumCulled = false;
    world.add(mesh);
  }

  const workers = SLOTS.map(() => ({ rise: 0, active: false, task: null, retiring: false, tween: null }));

  /* ----- tasks ----- */

  const MAX_TASKS = compact ? 150 : 260;
  const cubeGeometry = new BoxGeometry(CUBE, CUBE, CUBE);
  const cubeGlow = new Float32Array(MAX_TASKS);
  cubeGeometry.setAttribute("aGlow", new InstancedBufferAttribute(cubeGlow, 1));
  const cubes = new InstancedMesh(cubeGeometry, instancedIso(1), MAX_TASKS);
  cubes.frustumCulled = false;
  world.add(cubes);
  for (let i = 0; i < MAX_TASKS; i++) cubes.setColorAt(i, palette.low);

  const tasks = Array.from({ length: MAX_TASKS }, (_, i) => ({
    i,
    alive: false,
    high: false,
    phase: "",
    d: 0,
    t: 0,
    duration: 0,
    lane: null,
    worker: -1,
    from: new Vector3(),
    to: new Vector3(),
    pos: new Vector3(),
    scale: 1,
    spin: 0,
  }));
  const lanes = {
    express: { path: expressPath, order: [], capacity: 11 },
    standard: { path: standardPath, order: [], capacity: 14 },
  };

  const random = seededRandom(2026);
  const sim = {
    mode: "auto",
    manualWorkers: 2,
    clock: 0,
    debt: 0,
    spawned: 0,
    lastIntake: null,
    nextPoll: 1,
    idleSince: 0,
    gateFlash: 0,
    dbFlash: 0,
    kedaFlash: 0,
  };

  function rate() {
    if (sim.mode === "manual") return { 2: 0.8, 10: 4.2, 20: 7.5 }[sim.manualWorkers] ?? 2;
    const phase = (sim.clock + 9) % 16;
    return phase < 5 ? 5.2 : 0.9; // a burst, then a quiet stretch
  }

  function spawn() {
    const task = tasks.find((candidate) => !candidate.alive);
    if (!task) return;
    task.alive = true;
    task.high = sim.spawned++ % 8 === 0; // one in eight is urgent, as on the architecture page
    task.phase = "intake";
    task.d = 0;
    task.t = 0;
    task.scale = 1;
    task.spin = 0;
    cubes.setColorAt(task.i, task.high ? palette.high : palette.low);
    cubeGlow[task.i] = task.high ? 1.05 : 0.22;
    sim.lastIntake = task;
  }

  function raise(worker, value) {
    worker.tween?.pause();
    if (still) {
      worker.rise = value;
      return;
    }
    worker.tween = animate(worker, {
      rise: value,
      duration: value ? 1100 : 600,
      delay: value ? random() * 220 : 0,
      ease: value ? "outElastic(1, .55)" : "inBack(1.6)",
    });
  }

  function retire(worker) {
    worker.active = false;
    worker.retiring = false;
    raise(worker, 0);
  }

  function setWorkerCount(count) {
    workers.forEach((worker, index) => {
      const wanted = index < count;
      if (wanted && (!worker.active || worker.retiring)) {
        worker.active = true;
        worker.retiring = false;
        raise(worker, 1);
      } else if (!wanted && worker.active && !worker.retiring) {
        worker.retiring = true;
        if (!worker.task) retire(worker);
      }
    });
  }

  const activeCount = () => workers.filter((worker) => worker.active && !worker.retiring).length;
  const backlog = () => tasks.filter((task) => task.alive && task.phase === "sort").length;

  function poll() {
    sim.kedaFlash = 1;
    if (sim.mode === "manual") return setWorkerCount(sim.manualWorkers);
    const waiting = lanes.standard.order.length + lanes.express.order.length + backlog();
    const current = activeCount();
    const target = MathUtils.clamp(Math.ceil(waiting / 1.6) + 2, 2, 20);
    if (waiting === 0) {
      if (!sim.idleSince) sim.idleSince = sim.clock;
    } else sim.idleSince = 0;
    if (target > current) setWorkerCount(target);
    else if (sim.idleSince && sim.clock - sim.idleSince > 4 && current > 2) setWorkerCount(Math.max(2, current - 3));
  }

  function step(dt) {
    sim.clock += dt;
    shared.uTime.value += dt;

    // Arrivals at the client dock, kept a cube apart on the intake belt.
    sim.debt = Math.min(sim.debt + rate() * dt, 4);
    const intakeClear = !sim.lastIntake || sim.lastIntake.phase !== "intake" || sim.lastIntake.d > 0.46;
    if (sim.debt >= 1 && intakeClear) {
      sim.debt -= 1;
      spawn();
    }

    if (sim.clock >= sim.nextPoll) {
      sim.nextPoll += 2;
      poll();
    }

    for (const task of tasks) {
      if (!task.alive) continue;
      switch (task.phase) {
        case "intake": {
          const before = task.d;
          task.d += 3.0 * dt;
          intakePath.at(task.d, task.pos);
          if (before < GATE_X + 11.45 && task.d >= GATE_X + 11.45) sim.gateFlash = 1;
          if (task.d >= intakePath.length) {
            task.phase = "sort";
            task.t = 0;
          }
          break;
        }
        case "sort": {
          task.t += dt;
          const lane = task.high ? lanes.express : lanes.standard;
          if (task.t > 0.3 && lane.order.length < lane.capacity) {
            task.phase = "belt";
            task.lane = lane;
            task.d = 0;
            lane.order.push(task);
            lane.path.at(0, task.pos);
          }
          break;
        }
        case "belt": {
          const index = task.lane.order.indexOf(task);
          const stop = task.lane.path.length - index * 0.46;
          task.d = Math.min(task.d + 2.4 * dt, stop);
          task.lane.path.at(task.d, task.pos);
          break;
        }
        case "hop": {
          task.t = Math.min(1, task.t + dt / 0.55);
          task.pos.lerpVectors(task.from, task.to, task.t);
          task.pos.y += 4 * 1.1 * task.t * (1 - task.t);
          task.spin = task.t * Math.PI * 0.5;
          if (task.t >= 1) {
            task.phase = "work";
            task.t = 0;
            task.duration = 1.2 + random() * 0.9;
          }
          break;
        }
        case "work": {
          task.t += dt;
          task.scale = Math.max(0, 1 - task.t / 0.22);
          if (task.t >= task.duration) {
            const worker = workers[task.worker];
            task.phase = "out";
            task.t = 0;
            task.from.copy(task.to);
            task.to.copy(DB_TOP);
            task.scale = 0;
            cubes.setColorAt(task.i, palette.done);
            cubeGlow[task.i] = 0.08;
            worker.task = null;
            if (worker.retiring) retire(worker);
          }
          break;
        }
        case "out": {
          task.t = Math.min(1, task.t + dt / 0.95);
          task.pos.lerpVectors(task.from, task.to, task.t);
          task.pos.y += 4 * 2.2 * task.t * (1 - task.t);
          task.scale = task.t < 0.12 ? task.t / 0.12 : task.t > 0.9 ? (1 - task.t) / 0.1 : 1;
          task.spin = -task.t * Math.PI;
          if (task.t >= 1) {
            task.alive = false;
            sim.dbFlash = 1;
          }
          break;
        }
      }
    }

    // Free workers claim the express queue first, then the standard queue.
    for (let w = 0; w < workers.length; w++) {
      const worker = workers[w];
      if (!worker.active || worker.retiring || worker.task || worker.rise < 0.85) continue;
      const lane = [lanes.express, lanes.standard].find(
        (candidate) => candidate.order[0] && candidate.order[0].d >= candidate.path.length - 0.02,
      );
      if (!lane) break;
      const task = lane.order.shift();
      task.phase = "hop";
      task.t = 0;
      task.worker = w;
      task.from.copy(task.pos);
      task.to.set(SLOTS[w].x, MACHINE_H + HALF, SLOTS[w].z);
      worker.task = task;
    }

    sim.gateFlash = Math.max(0, sim.gateFlash - dt * 3);
    sim.dbFlash = Math.max(0, sim.dbFlash - dt * 2.5);
    sim.kedaFlash = Math.max(0, sim.kedaFlash - dt * 1.6);
  }

  function writeInstances() {
    for (const task of tasks) {
      if (task.alive && task.phase !== "sort") {
        dummy.position.copy(task.pos);
        dummy.rotation.set(0, 0, task.spin);
        dummy.scale.setScalar(Math.max(task.scale, 0.0001));
      } else {
        dummy.position.set(0, -10, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(0.0001);
      }
      dummy.updateMatrix();
      cubes.setMatrixAt(task.i, dummy.matrix);
    }
    cubes.instanceMatrix.needsUpdate = true;
    cubes.instanceColor.needsUpdate = true;
    cubeGeometry.attributes.aGlow.needsUpdate = true;

    workers.forEach((worker, i) => {
      const rise = Math.max(0.0001, worker.rise);
      dummy.rotation.set(0, 0, 0);
      dummy.position.set(SLOTS[i].x, (MACHINE_H * rise) / 2 + 0.02, SLOTS[i].z);
      dummy.scale.set(1, rise, 1);
      dummy.updateMatrix();
      machines.setMatrixAt(i, dummy.matrix);
      dummy.position.y = MACHINE_H * rise + 0.03;
      dummy.scale.setScalar(worker.rise < 0.05 ? 0.0001 : 1);
      dummy.updateMatrix();
      lamps.setMatrixAt(i, dummy.matrix);
      const task = worker.task;
      const working = task && task.phase === "work";
      lamps.setColorAt(i, working && task.high ? palette.high : palette.low);
      lampGlow[i] = working ? 1.15 : worker.active ? 0.14 : 0;
    });
    machines.instanceMatrix.needsUpdate = true;
    lamps.instanceMatrix.needsUpdate = true;
    lamps.instanceColor.needsUpdate = true;
    lampGeometry.attributes.aGlow.needsUpdate = true;

    gateLight.uniforms.uGlow.value = 0.5 + sim.gateFlash * 2.2;
    seam.uniforms.uGlow.value = 0.3 + sim.dbFlash * 1.6;
    kedaLight.uniforms.uGlow.value = 0.25 + sim.kedaFlash * 2.2;
    beacon.uniforms.uGlow.value = 0.3 + Math.max(0, Math.sin((sim.clock * Math.PI * 2) / 3)) ** 8 * 2.4;
  }

  /* ----- camera rig ----- */

  const narrow = () => canvas.clientWidth / Math.max(canvas.clientHeight, 1) < 0.9;
  const resolve = (name) => (narrow() && VIEWS[`${name}Narrow`]) || VIEWS[name] || VIEWS.hero;
  const rig = { ...resolve(view), level, pointerX: 0, pointerY: 0 };
  let currentView = view;
  let pointerX = 0;
  let pointerY = 0;

  function placeCamera() {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    const h = rig.height;
    const w = h * (width / height);
    const sx = rig.shiftX * w;
    const sy = rig.shiftY * h;
    camera.left = -w / 2 - sx;
    camera.right = w / 2 - sx;
    camera.top = h / 2 - sy;
    camera.bottom = -h / 2 - sy;
    const az = MathUtils.degToRad(rig.az + rig.pointerX * 3);
    shared.uFront.value.set(Math.sin(az - 0.44), 0, Math.cos(az - 0.44));
    shared.uSide.value.set(Math.sin(az + 1.13), 0, Math.cos(az + 1.13));
    const el = MathUtils.degToRad(MathUtils.clamp(rig.el + rig.pointerY * 2, 5, 88));
    const r = 50;
    camera.position.set(
      rig.x + r * Math.cos(el) * Math.sin(az),
      rig.y + r * Math.sin(el),
      rig.z + r * Math.cos(el) * Math.cos(az),
    );
    camera.lookAt(rig.x, rig.y, rig.z);
    camera.updateProjectionMatrix();
  }

  /* ----- floor tags: DOM labels pinned to the stations ----- */

  const tagElements = tags ? [...tags.querySelectorAll("[data-anchor]")] : [];
  const projected = new Vector3();
  function placeTags() {
    if (!tagElements.length) return;
    const visible = MathUtils.clamp((rig.level - 0.55) * 3, 0, 1) * (currentView.startsWith("hero") ? 1 : 0);
    tags.style.opacity = visible.toFixed(3);
    if (!visible) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    for (const element of tagElements) {
      projected.copy(ANCHORS[element.dataset.anchor]).project(camera);
      const x = ((projected.x + 1) / 2) * width;
      const y = ((1 - projected.y) / 2) * height;
      element.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      // A label that would sit under the navigation bar stays hidden.
      element.style.visibility = y < 124 || x < 24 || x > width - 24 ? "hidden" : "visible";
    }
  }

  /* ----- loop ----- */

  const framing = (target) => ({
    x: target.x,
    y: target.y,
    z: target.z,
    az: target.az,
    el: target.el,
    height: target.height,
    shiftX: target.shiftX,
    shiftY: target.shiftY,
  });

  function render() {
    shared.uLevel.value = rig.level;
    writeInstances();
    placeCamera();
    renderer.render(scene, camera);
    placeTags();
  }

  function resize() {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    Object.assign(rig, framing(resolve(currentView)));
    if (still) render();
  }

  const timer = new Timer();
  timer.connect(document);
  let tick = 0;
  function frame() {
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05);
    step(dt);
    rig.pointerX += (pointerX - rig.pointerX) * Math.min(1, dt * 2);
    rig.pointerY += (pointerY - rig.pointerY) * Math.min(1, dt * 2);
    // Behind reading sections the floor is barely visible: draw it at half rate.
    if (rig.level < 0.15 && tick++ % 2) return;
    render();
  }

  // Start with two workers and traffic already on the belts.
  setWorkerCount(2);
  workers.slice(0, 2).forEach((worker) => {
    worker.tween?.pause();
    worker.rise = 1;
  });
  for (let i = 0; i < 300; i++) step(1 / 30);

  window.addEventListener("resize", resize);
  if (!still && matchMedia("(pointer: fine)").matches) {
    window.addEventListener(
      "pointermove",
      (event) => {
        pointerX = event.clientX / window.innerWidth - 0.5;
        pointerY = 0.5 - event.clientY / window.innerHeight;
      },
      { passive: true },
    );
  }
  resize();
  if (still) render();
  else renderer.setAnimationLoop(frame);

  function tween(params, duration, ease) {
    if (still) {
      Object.assign(rig, params);
      render();
      return Promise.resolve();
    }
    return animate(rig, { ...params, duration, ease, composition: "replace" }).then(() => {});
  }

  return {
    /** Moves the camera to a named framing. */
    goTo(name, duration = 1600, ease = "inOutCubic") {
      currentView = name;
      return tween(framing(resolve(name)), duration, ease);
    },
    /** Jumps straight to a framing (a page arriving mid-transition starts here). */
    jumpTo(name) {
      currentView = name;
      Object.assign(rig, framing(resolve(name)));
      if (still) render();
    },
    setLevel(value, duration = 900) {
      return tween({ level: value }, duration, "outQuad");
    },
    /** Fixed worker count for the landing page's scaling controls. */
    setWorkers(count) {
      sim.mode = "manual";
      sim.manualWorkers = count;
      setWorkerCount(count);
      if (still) {
        workers.forEach((worker, i) => (worker.rise = i < count ? 1 : 0));
        render();
      }
    },
    /** Back to bursts of work, scaled automatically from the queue depth. */
    auto() {
      sim.mode = "auto";
    },
    get view() {
      return currentView;
    },
  };
}
