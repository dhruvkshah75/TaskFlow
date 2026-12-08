// The TaskFlow status board: a curved LED dot-matrix wall in a dark room,
// reflected in a glossy floor, showing the system at work.
//
//   QUEUED 012                                        WORKERS 04/20
//   ·······································································
//                         ┌──┐  ▬ ▬ ▬ ▬ ▬ ▬  urgent lane  ▬ ▬ ▸ ║║║║║║║║║║║║║║║║║║║║   ◯
//   ▬ ▬ ▬ ▬ ▬  submit ▸   │  │                                   ║ 20 worker columns ║   ◯ PostgreSQL
//                         └──┘  ▭ ▭ ▭ ▭ ▭ ▭  standard lane ▭ ▭ ▸ ║║║║║║║║║║║║║║║║║║║║   ◯
//
// A small simulation drives it: tasks arrive in bursts, one in eight is
// urgent and takes the orange lane, workers claim urgent work first, and a
// KEDA-like rule boots or retires worker columns from the queue depth. The
// landing page's scaling controls switch to a fixed worker count.
//
// Every page section asks for a camera framing; framings also pick a
// "program" for the board (the flow above, your handler code, the logo), and
// changing program sweeps across the LEDs like a real board reloading.

import {
  WebGLRenderer,
  Scene,
  PerspectiveCamera,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  DataTexture,
  NearestFilter,
  SRGBColorSpace,
  Color,
  Vector2,
  Vector3,
  Timer,
  MathUtils,
  HalfFloatType,
  NeutralToneMapping,
  UnrealBloomPass,
  AdditiveBlending,
} from "../vendor/three.min.js";
import { animate } from "../vendor/anime.esm.min.js";
import { GLYPHS, GLYPH_WIDTH, GLYPH_HEIGHT } from "./ledfont.js";

/* ------------------------------------------------------------------ board */

const COLS = 256;
const ROWS = 96;
const PITCH = 0.1;
const BOARD_W = COLS * PITCH;
const BOARD_H = ROWS * PITCH;
const LIFT = 0.7; // gap between the floor and the bottom of the board
const CENTER_Y = LIFT + BOARD_H / 2;
const RADIUS = 34; // gentle curve, edges toward the viewer

const BG = 0x050505;
const ORANGE = [1, 0.48, 0.1];
const WHITE = [0.96, 0.93, 0.87];
const AMBER_DIM = [0.55, 0.26, 0.06];

/* Camera framings. `program` is what the board shows from that framing. */
export const VIEWS = {
  hero: { program: "code", pos: [-12.5, 2.6, 30], target: [1.6, 4.5, 0], fov: 36 },
  heroNarrow: { program: "code", pos: [-6.2, 5.6, 25], target: [-6.2, 5.6, 0], fov: 60, lift: 0.25 },
  workers: { program: "flow", pos: [-6.5, 2.8, 17.5], target: [1.9, 5.2, 0], fov: 38 },
  workersNarrow: { program: "flow", pos: [6.4, 5.6, 22], target: [6.4, 5.6, 0], fov: 60, lift: 0.27 },
  calm: { program: "flow", pos: [-6, 3, 34], target: [0.5, 3.5, 0], fov: 34 },
  calmNarrow: { program: "flow", pos: [0, 5.6, 40], target: [0, 5.6, 0], fov: 60, lift: 0.2 },
  closing: { program: "logo", pos: [0, 3, 30], target: [0, 4.1, 0], fov: 34 },
  closingNarrow: { program: "logo", pos: [0, 5.6, 46], target: [0, 5.6, 0], fov: 60, lift: 0.24 },
  blueprint: { program: "flow", pos: [10.5, 2.6, 30], target: [-1.3, 4.5, 0], fov: 36 },
  blueprintNarrow: { program: "flow", pos: [4.4, 5.6, 26], target: [4.4, 5.6, 0], fov: 60, lift: 0.27 },
  transit: { program: "blank", pos: [0, CENTER_Y, 5], target: [0, CENTER_Y, 0], fov: 72 },
};

/* ----------------------------------------------------------------- shaders */

const BOARD_VERTEX = /* glsl */ `
  uniform float uRadius;
  varying vec2 vUv;
  varying vec3 vWorld;
  void main() {
    vUv = uv;
    vec3 p = position;
    float a = p.x / uRadius;
    p.z += uRadius * (1.0 - cos(a));
    p.x = uRadius * sin(a);
    vec4 world = modelMatrix * vec4(p, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const BOARD_FRAGMENT = /* glsl */ `
  uniform sampler2D uBoard;
  uniform vec2 uGrid;
  uniform float uLevel;
  uniform float uMirror;
  varying vec2 vUv;
  varying vec3 vWorld;

  void main() {
    vec2 g = vUv * uGrid;
    vec2 cell = floor(g);
    vec2 f = fract(g) - 0.5;
    vec3 led = texture(uBoard, (cell + 0.5) / uGrid).rgb;

    // Round LEDs; far away, where a dot is smaller than a pixel, they average out.
    float px = max(fwidth(g.x), fwidth(g.y));
    float d = length(f);
    float dotMask = 1.0 - smoothstep(0.34 - px * 0.7, 0.34 + px * 0.7, d);
    float flatten = smoothstep(0.4, 1.0, px);
    float coverage = mix(dotMask, 0.4, flatten);
    float halo = exp(-d * d * 9.0) * (1.0 - flatten);

    float level = uLevel * uLevel;
    vec3 lens = vec3(0.018, 0.017, 0.016);
    vec3 color = vec3(0.004) * (1.0 - coverage)
      + coverage * (lens + led * 2.6 * level)
      + led * halo * 0.35 * level;

    if (uMirror > 0.5) {
      // Reflection in the floor: strongest at the seam, gone a little way down.
      color *= 0.2 * pow(1.0 - vUv.y, 4.0);
    }
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const FLOOR_VERTEX = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

// The floor picks up the board's light: a warm spill that falls off with distance.
const FLOOR_FRAGMENT = /* glsl */ `
  uniform vec3 uSpill;
  uniform float uLevel;
  uniform float uHalfWidth;
  varying vec3 vWorld;
  void main() {
    float across = 1.0 - smoothstep(uHalfWidth * 0.6, uHalfWidth * 1.25, abs(vWorld.x));
    float out_ = exp(-max(vWorld.z, 0.0) * 0.22);
    float spill = across * out_ * step(-0.5, vWorld.z);
    vec3 color = uSpill * spill * 0.55 * uLevel * uLevel;
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/* ----------------------------------------------------------------- drawing */

class Frame {
  constructor() {
    this.rgb = new Float32Array(COLS * ROWS * 3);
  }
  clear() {
    this.rgb.fill(0);
  }
  /** LEDs don't add up past full brightness: keep the brighter of the two. */
  dot(x, y, color, a = 1) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS || a <= 0) return;
    const i = (y * COLS + x) * 3;
    const rgb = this.rgb;
    rgb[i] = Math.max(rgb[i], color[0] * a);
    rgb[i + 1] = Math.max(rgb[i + 1], color[1] * a);
    rgb[i + 2] = Math.max(rgb[i + 2], color[2] * a);
  }
  rect(x, y, w, h, color, a = 1) {
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) this.dot(x + xx, y + yy, color, a);
  }
  outline(x, y, w, h, color, a = 1) {
    for (let xx = 0; xx < w; xx++) {
      this.dot(x + xx, y, color, a);
      this.dot(x + xx, y + h - 1, color, a);
    }
    for (let yy = 1; yy < h - 1; yy++) {
      this.dot(x, y + yy, color, a);
      this.dot(x + w - 1, y + yy, color, a);
    }
  }
  text(x, y, string, color, a = 1, scale = 1, colorAt = null) {
    let cursor = x;
    [...string].forEach((ch, index) => {
      const rows = GLYPHS[ch] ?? GLYPHS["?"];
      const tint = colorAt ? colorAt(index) : color;
      for (let r = 0; r < GLYPH_HEIGHT; r++) {
        const bits = rows[r];
        if (!bits) continue;
        for (let c = 0; c < GLYPH_WIDTH; c++) {
          if (bits & (1 << (GLYPH_WIDTH - 1 - c))) {
            if (scale === 1) this.dot(cursor + c, y + r, tint, a);
            else this.rect(cursor + c * scale, y + r * scale, scale - (scale > 2 ? 1 : 0), scale - (scale > 2 ? 1 : 0), tint, a);
          }
        }
      }
      cursor += GLYPH_WIDTH * scale;
    });
  }
}
const textWidth = (string, scale = 1) => [...string].length * GLYPH_WIDTH * scale;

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

/* --------------------------------------------------------------- simulation */

const LANE = { intake: 66, express: 51, standard: 81 };
const X = { intakeEnd: 41, dispatcher: 43, laneStart: 54, head: 126, bank: 134, db: 240 };
const COLUMN = { top: 44, bottom: 91 };
const HISTORY = 124; // queue-depth samples shown in the top band, one every quarter second
const columnX = (i) => X.bank + i * 5;

function createSimulation(random) {
  const sim = {
    mode: "auto",
    manual: 2,
    clock: 0,
    debt: 0,
    spawned: 0,
    completed: 0,
    nextPoll: 1,
    idleSince: 0,
    tasks: [],
    lanes: { express: [], standard: [] },
    backlog: [],
    workers: Array.from({ length: 20 }, (_, i) => ({ i, active: i < 2, boot: i < 2 ? 1 : 0, task: null, flash: 0, retiring: false })),
    dbFlash: 0,
    history: [],
    nextSample: 0,
  };

  const rate = () => {
    if (sim.mode === "manual") return { 2: 0.7, 10: 3.6, 20: 6.4 }[sim.manual] ?? 2;
    return (sim.clock + 10) % 16 < 5 ? 4.6 : 0.8; // a burst, then a quiet stretch
  };

  function setCount(count) {
    sim.workers.forEach((worker) => {
      const wanted = worker.i < count;
      if (wanted && (!worker.active || worker.retiring)) {
        worker.active = true;
        worker.retiring = false;
        animate(worker, { boot: 1, duration: 700, delay: (worker.i % 10) * 40, ease: "outQuad", composition: "replace" });
      } else if (!wanted && worker.active && !worker.retiring) {
        worker.retiring = true;
        if (!worker.task) retire(worker);
      }
    });
  }
  function retire(worker) {
    worker.active = false;
    worker.retiring = false;
    animate(worker, { boot: 0, duration: 500, ease: "inQuad", composition: "replace" });
  }

  const waiting = () => sim.lanes.express.length + sim.lanes.standard.length + sim.backlog.length;
  const activeCount = () => sim.workers.filter((w) => w.active && !w.retiring).length;

  function poll() {
    if (sim.mode === "manual") return setCount(sim.manual);
    const queued = waiting();
    const current = activeCount();
    const target = MathUtils.clamp(Math.ceil(queued / 1.8) + 2, 2, 20);
    if (queued === 0) sim.idleSince ||= sim.clock;
    else sim.idleSince = 0;
    if (target > current) setCount(target);
    else if (sim.idleSince && sim.clock - sim.idleSince > 4 && current > 2) setCount(Math.max(2, current - 3));
  }

  function step(dt) {
    sim.clock += dt;
    sim.debt = Math.min(sim.debt + rate() * dt, 3);
    const last = sim.tasks[sim.tasks.length - 1];
    if (sim.debt >= 1 && (!last || last.phase !== "intake" || last.x > 5)) {
      sim.debt -= 1;
      sim.tasks.push({ high: sim.spawned++ % 8 === 0, phase: "intake", x: -3, y: LANE.intake, t: 0 });
    }
    if (sim.clock >= sim.nextPoll) {
      sim.nextPoll += 2;
      poll();
    }
    if (sim.clock >= sim.nextSample) {
      sim.nextSample += 0.25;
      sim.history.push({ depth: waiting(), urgent: sim.lanes.express.length, workers: activeCount() });
      if (sim.history.length > HISTORY) sim.history.shift();
    }

    for (const task of sim.tasks) {
      switch (task.phase) {
        case "intake":
          task.x += 34 * dt;
          if (task.x >= X.intakeEnd) {
            task.phase = "sort";
            sim.backlog.push(task);
          }
          break;
        case "lane": {
          const lane = task.high ? sim.lanes.express : sim.lanes.standard;
          const stop = X.head - lane.indexOf(task) * 6;
          task.x = Math.min(task.x + 30 * dt, stop);
          break;
        }
        case "hop": {
          task.t = Math.min(1, task.t + dt / 0.32);
          const e = task.t * (2 - task.t);
          task.x = MathUtils.lerp(task.fromX, task.toX, e);
          task.y = MathUtils.lerp(task.fromY, task.toY, e);
          if (task.t >= 1) {
            task.phase = "work";
            task.t = 0;
            task.duration = 1.1 + random() * 0.9;
          }
          break;
        }
        case "work": {
          task.t += dt;
          const worker = sim.workers[task.worker];
          if (task.t >= task.duration) {
            task.phase = "persist";
            task.t = 0;
            task.fromX = columnX(worker.i) + 1;
            task.fromY = COLUMN.top - 3;
            worker.task = null;
            worker.flash = 1;
            if (worker.retiring) retire(worker);
          }
          break;
        }
        case "persist": {
          task.t = Math.min(1, task.t + dt / 0.55);
          const e = task.t * task.t;
          task.x = MathUtils.lerp(task.fromX, X.db + 6, e);
          task.y = MathUtils.lerp(task.fromY, 60, task.t) - Math.sin(task.t * Math.PI) * 6;
          if (task.t >= 1) {
            task.phase = "done";
            sim.completed++;
            sim.dbFlash = 1;
          }
          break;
        }
      }
    }

    // The queue manager moves sorted work onto its lane when there is room.
    while (sim.backlog.length) {
      const task = sim.backlog[0];
      const lane = task.high ? sim.lanes.express : sim.lanes.standard;
      if (lane.length >= 15) break;
      sim.backlog.shift();
      lane.push(task);
      task.phase = "lane";
      task.x = X.laneStart;
      task.y = task.high ? LANE.express : LANE.standard;
    }

    // Free workers take urgent work first.
    for (const worker of sim.workers) {
      if (!worker.active || worker.retiring || worker.task || worker.boot < 0.95) continue;
      const lane = [sim.lanes.express, sim.lanes.standard].find((l) => l[0] && l[0].x >= X.head - 0.01);
      if (!lane) break;
      const task = lane.shift();
      task.phase = "hop";
      task.t = 0;
      task.worker = worker.i;
      task.fromX = task.x;
      task.fromY = task.y;
      task.toX = columnX(worker.i);
      task.toY = COLUMN.bottom - 2;
      worker.task = task;
    }

    sim.tasks = sim.tasks.filter((task) => task.phase !== "done");
    for (const worker of sim.workers) worker.flash = Math.max(0, worker.flash - dt * 6);
    sim.dbFlash = Math.max(0, sim.dbFlash - dt * 3);
  }

  return { sim, step, setCount, waiting, activeCount };
}

/* ----------------------------------------------------------------- programs */

const pad = (n, size) => String(n).padStart(size, "0");

function drawFlow(frame, model, time) {
  const { sim } = model;
  // Header: the words the architecture page's simulation uses.
  frame.text(4, 2, "QUEUED", WHITE, 0.55);
  frame.text(4 + textWidth("QUEUED "), 2, pad(model.waiting(), 3), ORANGE, 1);
  const workers = `${pad(model.activeCount(), 2)}/20`;
  const right = COLS - 4 - textWidth(workers);
  frame.text(right, 2, workers, WHITE, 1);
  frame.text(right - textWidth("WORKERS "), 2, "WORKERS", WHITE, 0.55);

  // History band: queue depth as bars, the worker count as an orange line that follows it.
  const base = 34;
  const offset = HISTORY - sim.history.length;
  sim.history.forEach((sample, k) => {
    const x = 4 + (offset + k) * 2;
    const depth = Math.min(16, sample.depth);
    for (let h = 0; h < depth; h++) frame.dot(x, base - h, h < sample.urgent ? ORANGE : WHITE, h === depth - 1 ? 0.7 : 0.32);
    frame.dot(x, base - Math.round(sample.workers * 0.78), ORANGE, 0.95);
    frame.dot(x + 1, base - Math.round(sample.workers * 0.78), ORANGE, 0.6);
  });
  for (let x = 4; x < COLS - 4; x += 2) frame.dot(x, base + 1, WHITE, 0.1);
  for (let x = 4; x < COLS - 4; x += 3) frame.dot(x, 38, WHITE, 0.06);

  // Lanes and the dispatcher (queue manager).
  for (let x = 0; x < X.intakeEnd; x += 2) frame.dot(x, LANE.intake + 3, WHITE, 0.08);
  for (let x = X.laneStart; x <= X.head + 3; x += 2) {
    frame.dot(x, LANE.express + 3, ORANGE, 0.16);
    frame.dot(x, LANE.standard + 3, WHITE, 0.08);
  }
  frame.outline(X.dispatcher, 43, 8, 51, WHITE, 0.22);
  const lease = Math.max(0, Math.sin((time * Math.PI * 2) / 3)) ** 8; // leader lease renewal
  frame.rect(X.dispatcher + 3, 45, 2, 2, ORANGE, 0.3 + lease * 0.7);

  // Worker columns.
  const height = COLUMN.bottom - COLUMN.top + 1;
  for (const worker of sim.workers) {
    const x = columnX(worker.i);
    frame.rect(x, COLUMN.bottom + 2, 4, 1, WHITE, 0.16);
    if (worker.boot <= 0.01) continue;
    const shown = Math.round(height * worker.boot);
    for (let y = 0; y < shown; y++) {
      const yy = COLUMN.bottom - y;
      const cap = y === 0 || y === shown - 1;
      frame.dot(x, yy, WHITE, cap ? 0.32 : 0.11);
      frame.dot(x + 3, yy, WHITE, cap ? 0.32 : 0.11);
      if (cap) frame.rect(x + 1, yy, 2, 1, WHITE, 0.32);
    }
    const task = worker.task;
    if (task && task.phase === "work") {
      const filled = Math.round(height * Math.min(1, task.t / task.duration));
      const color = task.high ? ORANGE : WHITE;
      for (let y = 0; y < filled; y++) frame.rect(x, COLUMN.bottom - y, 4, 1, color, y >= filled - 2 ? 1 : 0.6);
    }
    if (worker.flash > 0) frame.rect(x, COLUMN.top, 4, height, WHITE, worker.flash * 0.85);
  }

  // PostgreSQL: three stacked disks.
  for (let k = 0; k < 3; k++) {
    const y = 54 + k * 11;
    frame.outline(X.db, y, 14, 8, WHITE, 0.3 + sim.dbFlash * 0.6);
    frame.rect(X.db + 3, y + 3, 8, 2, ORANGE, 0.15 + sim.dbFlash * 0.85);
  }

  // Tasks.
  for (const task of sim.tasks) {
    if (task.phase === "sort" || task.phase === "work") continue;
    if (task.phase === "persist") {
      frame.rect(task.x, task.y, 2, 2, WHITE, 0.95);
      continue;
    }
    const color = task.high ? ORANGE : WHITE;
    frame.rect(task.x, task.y, 4, 3, color, 1);
    frame.rect(task.x - 3, task.y + 1, 3, 1, color, 0.3); // a short motion trail
  }
}

const CODE = [
  [["async", ORANGE], [" ", WHITE], ["def", ORANGE], [" handler", WHITE], ["(payload):", WHITE, 0.6]],
  [["    result ", WHITE], ["=", WHITE, 0.6], [" ", WHITE], ["await", ORANGE], [" process", WHITE], ["(payload)", WHITE, 0.6]],
  [["    ", WHITE], ["return", ORANGE], [" {", WHITE, 0.6], ['"result"', AMBER_DIM, 1.6], [": result}", WHITE, 0.6]],
];

function drawCode(frame, model, time, since) {
  frame.text(6, 4, "process_data.py", WHITE, 0.4);
  for (let x = 4; x < COLS - 4; x += 3) frame.dot(x, 19, WHITE, 0.08);
  let budget = Math.floor(since * 42); // characters typed so far
  let lastX = 6;
  let lastY = 26;
  CODE.forEach((line, row) => {
    let x = 6;
    const y = 26 + row * 16;
    for (const [string, color, a = 1] of line) {
      const shown = Math.max(0, Math.min(string.length, budget));
      if (shown) frame.text(x, y, string.slice(0, shown), color, Math.min(a, 1));
      budget -= string.length;
      x += textWidth(string.slice(0, shown));
      if (shown) {
        lastX = x;
        lastY = y;
      }
    }
  });
  const typed = budget >= 0;
  if (Math.floor(time * 2) % 2 === 0 || !typed) frame.rect(lastX + 1, lastY, 6, 11, ORANGE, typed ? 0.9 : 0.6);
  if (!typed) return;

  // Once the function is written, work leaves it and runs on a strip of workers.
  const { sim } = model;
  const lane = 80;
  const strip = { x: 150, top: 70, bottom: 92 };
  for (let x = 6; x < strip.x - 4; x += 2) frame.dot(x, lane + 2, WHITE, 0.08);
  for (const task of sim.tasks) {
    if (task.phase !== "intake" && task.phase !== "lane") continue;
    const progress = task.phase === "intake" ? (task.x / X.intakeEnd) * 0.45 : 0.45 + ((task.x - X.laneStart) / (X.head - X.laneStart)) * 0.55;
    const x = 6 + progress * (strip.x - 14);
    const color = task.high ? ORANGE : WHITE;
    frame.rect(x, lane, 4, 2, color, 1);
    frame.rect(x - 3, lane, 3, 2, color, 0.25);
  }
  for (const worker of sim.workers) {
    const x = strip.x + worker.i * 5;
    frame.rect(x, strip.bottom + 2, 4, 1, WHITE, 0.16);
    if (worker.boot <= 0.01) continue;
    const height = Math.round((strip.bottom - strip.top + 1) * worker.boot);
    for (let y = 0; y < height; y++) {
      frame.dot(x, strip.bottom - y, WHITE, 0.12);
      frame.dot(x + 3, strip.bottom - y, WHITE, 0.12);
    }
    const task = worker.task;
    if (task && task.phase === "work") {
      const filled = Math.round((strip.bottom - strip.top + 1) * Math.min(1, task.t / task.duration));
      for (let y = 0; y < filled; y++) frame.rect(x, strip.bottom - y, 4, 1, task.high ? ORANGE : WHITE, y >= filled - 2 ? 1 : 0.6);
    }
    if (worker.flash > 0) frame.rect(x, strip.top, 4, strip.bottom - strip.top + 1, WHITE, worker.flash * 0.8);
  }
}

function drawLogo(frame, model, time, since, logo) {
  if (logo) {
    const sweep = ((time * 0.35) % 1.6) - 0.3; // a slow highlight across the board
    for (const [x, y, color] of logo.pixels) {
      const glint = Math.max(0, 1 - Math.abs((x + y) / (COLS + ROWS) - sweep) * 14);
      frame.dot(logo.x + x, logo.y + y, color, 0.85 + glint * 0.3);
    }
  }
  const word = "TaskFlow";
  const x = 86;
  const y = 30;
  const reveal = Math.min(word.length, Math.floor(since * 10));
  frame.text(x, y, word.slice(0, reveal), WHITE, 1, 3);
  // Work keeps arriving underneath.
  for (let xx = 6; xx < COLS - 4; xx += 2) frame.dot(xx, 86, WHITE, 0.06);
  for (const task of model.sim.tasks) {
    if (task.phase !== "intake" && task.phase !== "lane") continue;
    const progress = task.phase === "intake" ? task.x / X.intakeEnd * 0.4 : 0.4 + (task.x - X.laneStart) / (X.head - X.laneStart) * 0.6;
    frame.rect(COLS - 8 - progress * (COLS - 16), 85, 3, 2, task.high ? ORANGE : WHITE, 1);
  }
}

/** Reads the logo into LED pixels once, sized to the board. */
async function loadLogo(url, rows) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const height = rows;
  const width = Math.round((image.naturalWidth / image.naturalHeight) * height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(image, 0, 0, width, height);
  const data = context.getImageData(0, 0, width, height).data;
  const pixels = [];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] < 120) continue;
      pixels.push([x, y, [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255]]);
    }
  return { pixels, width, height, x: 18, y: 25 };
}

/* --------------------------------------------------------------------- API */

/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ view: string, level: number, still: boolean }} options
 */
export function createScene(canvas, { view = "hero", level = 1, still = false }) {
  const compact = window.innerWidth < 760;
  const bloom = !compact && !still;
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: "high-performance",
    ...(bloom ? { outputBufferType: HalfFloatType } : {}),
  });
  renderer.setClearColor(new Color(BG), 1);
  renderer.toneMapping = NeutralToneMapping;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, compact ? 1.5 : 1.75));
  if (bloom) renderer.setEffects([new UnrealBloomPass(new Vector2(window.innerWidth, window.innerHeight), 0.55, 0.5, 0.86)]);

  const scene = new Scene();
  const camera = new PerspectiveCamera(36, 1, 0.1, 200);

  // Board texture: one texel per LED, written from JavaScript every frame.
  const pixels = new Uint8Array(COLS * ROWS * 4);
  const texture = new DataTexture(pixels, COLS, ROWS);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;
  texture.needsUpdate = true;

  const shared = {
    uBoard: { value: texture },
    uGrid: { value: new Vector2(COLS, ROWS) },
    uLevel: { value: level },
    uRadius: { value: RADIUS },
  };
  const boardGeometry = new PlaneGeometry(BOARD_W, BOARD_H, 96, 1);
  const board = new Mesh(
    boardGeometry,
    new ShaderMaterial({ uniforms: { ...shared, uMirror: { value: 0 } }, vertexShader: BOARD_VERTEX, fragmentShader: BOARD_FRAGMENT }),
  );
  board.position.y = CENTER_Y;
  scene.add(board);

  const reflection = new Mesh(
    boardGeometry,
    new ShaderMaterial({ uniforms: { ...shared, uMirror: { value: 1 } }, vertexShader: BOARD_VERTEX, fragmentShader: BOARD_FRAGMENT }),
  );
  reflection.scale.y = -1;
  reflection.position.y = -CENTER_Y;
  scene.add(reflection);

  const spill = new Vector3();
  const floor = new Mesh(
    new PlaneGeometry(200, 200),
    new ShaderMaterial({
      uniforms: { uSpill: { value: spill }, uLevel: shared.uLevel, uHalfWidth: { value: BOARD_W / 2 } },
      vertexShader: FLOOR_VERTEX,
      fragmentShader: FLOOR_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.001;
  floor.renderOrder = 1;
  scene.add(floor);

  /* ----- programs and the wipe between them ----- */

  const random = seededRandom(2026);
  const model = createSimulation(random);
  let logo = null;
  loadLogo(new URL("../assets/logo1.png", import.meta.url).href, 58).then((result) => (logo = result)).catch(() => {});

  const frames = [new Frame(), new Frame()];
  const programs = {
    blank: () => {},
    flow: (frame, time) => drawFlow(frame, model, time),
    code: (frame, time, since) => drawCode(frame, model, time, since),
    logo: (frame, time, since) => drawLogo(frame, model, time, since, logo),
  };
  const show = { current: "blank", next: null, wipe: 0, since: 0, nextSince: 0 };

  function switchProgram(name, instant = false) {
    if (name === show.current && !show.next) return;
    if (instant || still) {
      show.current = name;
      show.next = null;
      show.since = still ? 60 : 0;
      return;
    }
    show.next = name;
    show.nextSince = 0;
    show.wipe = 0;
    animate(show, {
      wipe: 1,
      duration: 900,
      ease: "inOutQuad",
      composition: "replace",
      onComplete: () => {
        show.current = show.next;
        show.since = show.nextSince;
        show.next = null;
        show.wipe = 0;
      },
    });
  }

  function compose(time) {
    const [a, b] = frames;
    a.clear();
    programs[show.current](a, time, show.since);
    if (show.next) {
      b.clear();
      programs[show.next](b, time, show.nextSince);
    }
    const sweep = show.wipe * (COLS + ROWS * 0.5 + 24) - 12;
    let r = 0;
    let g = 0;
    let bl = 0;
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const i = (y * COLS + x) * 3;
        let c0 = a.rgb[i];
        let c1 = a.rgb[i + 1];
        let c2 = a.rgb[i + 2];
        if (show.next) {
          const edge = x + y * 0.5 - sweep;
          if (edge < 0) {
            c0 = b.rgb[i];
            c1 = b.rgb[i + 1];
            c2 = b.rgb[i + 2];
          }
          const glow = Math.max(0, 1 - Math.abs(edge) / 6);
          c0 = Math.max(c0, ORANGE[0] * glow);
          c1 = Math.max(c1, ORANGE[1] * glow);
          c2 = Math.max(c2, ORANGE[2] * glow);
        }
        // Texture rows run bottom-up.
        const o = ((ROWS - 1 - y) * COLS + x) * 4;
        pixels[o] = Math.min(255, c0 * 255);
        pixels[o + 1] = Math.min(255, c1 * 255);
        pixels[o + 2] = Math.min(255, c2 * 255);
        pixels[o + 3] = 255;
        r += c0;
        g += c1;
        bl += c2;
      }
    }
    const n = COLS * ROWS;
    spill.set((r / n) * 3, (g / n) * 3, (bl / n) * 3);
    texture.needsUpdate = true;
  }

  /* ----- camera rig ----- */

  const narrow = () => canvas.clientWidth / Math.max(canvas.clientHeight, 1) < 0.9;
  const resolve = (name) => (narrow() && VIEWS[`${name}Narrow`]) || VIEWS[name] || VIEWS.hero;
  const framing = (target) => ({
    px: target.pos[0],
    py: target.pos[1],
    pz: target.pos[2],
    tx: target.target[0],
    ty: target.target[1],
    tz: target.target[2],
    fov: target.fov,
    lift: target.lift ?? 0,
  });
  const rig = { ...framing(resolve(view)), level, pointerX: 0, pointerY: 0 };
  let currentView = view;
  let pointerX = 0;
  let pointerY = 0;
  switchProgram(resolve(view).program, true);

  function placeCamera() {
    camera.position.set(rig.px + rig.pointerX * 0.8, rig.py + rig.pointerY * 0.5, rig.pz);
    camera.lookAt(rig.tx, rig.ty, rig.tz);
    // `lift` slides the picture up without tilting the camera (phones keep the board above the text).
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    camera.fov = rig.fov;
    camera.setViewOffset(width, height, 0, rig.lift * height, width, height);
  }

  function render(time) {
    shared.uLevel.value = rig.level;
    compose(time);
    placeCamera();
    renderer.render(scene, camera);
  }

  function resize() {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    Object.assign(rig, framing(resolve(currentView)));
    if (still) render(model.sim.clock);
  }

  const timer = new Timer();
  timer.connect(document);
  let tick = 0;
  function frame() {
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05);
    model.step(dt);
    show.since += dt;
    show.nextSince += dt;
    rig.pointerX += (pointerX - rig.pointerX) * Math.min(1, dt * 2);
    rig.pointerY += (pointerY - rig.pointerY) * Math.min(1, dt * 2);
    // Behind reading sections the board is barely visible: draw it at half rate.
    if (rig.level < 0.15 && tick++ % 2) return;
    render(model.sim.clock);
  }

  // Start with traffic already on the board.
  for (let i = 0; i < 240; i++) model.step(1 / 30);
  if (still) model.sim.workers.forEach((worker) => (worker.boot = worker.active ? 1 : 0));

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
  if (still) render(model.sim.clock);
  else renderer.setAnimationLoop(frame);

  function tween(params, duration, ease) {
    if (still) {
      Object.assign(rig, params);
      render(model.sim.clock);
      return Promise.resolve();
    }
    return animate(rig, { ...params, duration, ease, composition: "replace" }).then(() => {});
  }

  return {
    /** Moves the camera to a named framing and loads that framing's program. */
    goTo(name, duration = 1600, ease = "inOutCubic") {
      currentView = name;
      const target = resolve(name);
      switchProgram(target.program, duration === 0);
      return tween(framing(target), duration, ease);
    },
    /** Jumps straight to a framing (a page arriving mid-transition starts here). */
    jumpTo(name) {
      currentView = name;
      const target = resolve(name);
      switchProgram(target.program, true);
      Object.assign(rig, framing(target));
      if (still) render(model.sim.clock);
    },
    setLevel(value, duration = 900) {
      return tween({ level: value }, duration, "outQuad");
    },
    /** Fixed worker count for the landing page's scaling controls. */
    setWorkers(count) {
      model.sim.mode = "manual";
      model.sim.manual = count;
      model.setCount(count);
      if (still) {
        model.sim.workers.forEach((worker) => (worker.boot = worker.i < count ? 1 : 0));
        render(model.sim.clock);
      }
    },
    /** Back to bursts of work, scaled automatically from the queue depth. */
    auto() {
      model.sim.mode = "auto";
    },
    get view() {
      return currentView;
    },
  };
}
