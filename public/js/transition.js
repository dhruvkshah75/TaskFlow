// Page transitions between the landing page and the architecture page.
//
// The screen behaves like the status board. Leaving: LEDs switch on across the
// screen in a wave that starts where the reader clicked, orange at the wavefront
// and settling to dark, while the WebGL camera moves up to the board until it
// fills the view. Arriving: the page starts under the same dark LEDs with its
// camera at the board; the LEDs switch off from the centre outwards while the
// camera pulls back and the board loads the page's program. A flag in
// sessionStorage (read by the inline script in each page's <head>) links the two.

import { animate } from "../vendor/anime.esm.min.js";

const PAGES = new Set(["index.html", "architecture.html"]);
const pageName = (pathname) => pathname.split("/").pop() || "index.html";

const HOT = [255, 122, 26];
const WARM = [255, 236, 214];
const UNLIT = [26, 25, 23];
const FLOOR = "#050505";

/** An LED grid painted on the curtain canvas. */
function createBoard(canvas) {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  const size = width < 760 ? 16 : 20;
  const cols = Math.ceil(width / size);
  const rows = Math.ceil(height / size);
  const radius = size * 0.34;

  const mix = (a, b, t) => `rgb(${Math.round(a[0] + (b[0] - a[0]) * t)},${Math.round(a[1] + (b[1] - a[1]) * t)},${Math.round(a[2] + (b[2] - a[2]) * t)})`;

  /**
   * @param {(col: number, row: number) => number} stateAt  -1 hidden, 0..1 just lit → settled
   * @param {number[]} glowColor colour of a freshly lit LED
   */
  function paint(stateAt, glowColor = HOT) {
    context.clearRect(0, 0, width, height);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const state = stateAt(col, row);
        if (state < 0) continue;
        const x = col * size;
        const y = row * size;
        context.fillStyle = FLOOR;
        context.fillRect(x, y, size, size);
        context.fillStyle = state < 1 ? mix(glowColor, UNLIT, state) : `rgb(${UNLIT.join(",")})`;
        context.beginPath();
        context.arc(x + size / 2, y + size / 2, radius, 0, Math.PI * 2);
        context.fill();
      }
    }
  }
  const clear = () => context.clearRect(0, 0, width, height);
  return { cols, rows, size, paint, clear };
}

/**
 * Plays the reveal on a page reached through a transition.
 * @param {{ ready: Promise<unknown>, onReveal: () => void }} options
 */
export function arrive({ ready, onReveal }) {
  const root = document.documentElement;
  const canvas = document.querySelector(".curtain");
  if (!canvas) {
    root.classList.remove("arriving");
    onReveal();
    return;
  }
  const board = createBoard(canvas);
  board.paint(() => 1);
  canvas.style.background = "transparent";

  const cx = board.cols / 2;
  const cy = board.rows / 2;
  const reach = Math.hypot(cx, cy) + 4;
  const timeout = new Promise((resolve) => setTimeout(resolve, 900));
  Promise.race([ready, timeout]).then(() => {
    onReveal();
    const wave = { front: 0 };
    animate(wave, {
      front: reach,
      duration: 900,
      ease: "inQuad",
      // LEDs flare warm white as the front passes, then switch off.
      onUpdate: () =>
        board.paint((col, row) => {
          const behind = wave.front - Math.hypot(col - cx, row - cy);
          if (behind > 2.5) return -1;
          return behind > 0 ? 1 - behind / 2.5 : 1;
        }, WARM),
    }).then(() => {
      board.clear();
      canvas.style.background = "";
      root.classList.remove("arriving");
    });
  });
}

/**
 * Intercepts links between the two pages.
 * @param {{ page: string, getScene: () => any, onRestore: () => void }} options
 */
export function initTransitions({ page, getScene, onRestore }) {
  const root = document.documentElement;
  const canvas = document.querySelector(".curtain");
  let leaving = null;
  let pointer = { x: window.innerWidth / 2, y: window.innerHeight / 2 };

  document.addEventListener("pointerdown", (event) => (pointer = { x: event.clientX, y: event.clientY }), {
    passive: true,
  });

  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link || link.hasAttribute("download")) return;
    if (link.target && link.target !== "_self") return;

    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin) return;
    const target = pageName(url.pathname);
    if (!PAGES.has(target) || target === pageName(location.pathname)) return;

    event.preventDefault();
    if (leaving || !canvas) return;
    // Keyboard activation has no pointer position: start the wave from the link itself.
    const from = event.detail === 0 ? centerOf(link) : pointer;
    leave(url.href, from);
  });

  function centerOf(element) {
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  function leave(href, from) {
    try {
      sessionStorage.setItem("tf-warp", JSON.stringify({ at: Date.now(), from: page }));
    } catch (error) {
      /* Private mode: the next page simply plays its normal intro. */
    }
    root.classList.add("is-leaving");

    const scene = getScene();
    scene?.setLevel(1, 500);
    scene?.goTo("transit", 900, "inCubic");

    const board = createBoard(canvas);
    const ox = from.x / board.size;
    const oy = from.y / board.size;
    const reach = Math.max(
      Math.hypot(ox, oy),
      Math.hypot(board.cols - ox, oy),
      Math.hypot(ox, board.rows - oy),
      Math.hypot(board.cols - ox, board.rows - oy),
    ) + 4;
    const wave = { front: 0 };
    leaving = animate(wave, {
      front: reach,
      duration: 760,
      ease: "inQuad",
      // Orange at the wavefront, settling to unlit LEDs behind it.
      onUpdate: () =>
        board.paint((col, row) => {
          const behind = wave.front - Math.hypot(col + 0.5 - ox, row + 0.5 - oy);
          if (behind < 0) return -1;
          return Math.min(1, behind / 4);
        }),
    });
    leaving.then(() => location.assign(href));
  }

  // Coming back through the back/forward cache restores the page under the curtain.
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || !leaving) return;
    leaving.pause();
    leaving = null;
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    root.classList.remove("is-leaving");
    onRestore();
  });
}
