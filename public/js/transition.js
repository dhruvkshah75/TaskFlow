// Page transitions between the landing page and the architecture page.
//
// Leaving: floor tiles flip up across the screen in a wave that starts where the
// reader clicked (orange at the wavefront, like the logo), while the WebGL camera
// rises into a shared overhead "transit" framing. Arriving: the page starts under
// the same tiles with its camera in that framing; the tiles flip away from the
// centre while the camera settles into the page's own view. A flag in
// sessionStorage (read by the inline script in each page's <head>) links the two.

import { animate, stagger, utils } from "../vendor/anime.esm.min.js";

const PAGES = new Set(["index.html", "architecture.html"]);
const pageName = (pathname) => pathname.split("/").pop() || "index.html";
const EMBER = "#f88008";
const EMBER_DIM = "#3a1d06";
const FLOOR = "#07080a";

function buildTiles(curtain) {
  const size = window.innerWidth < 760 ? 76 : 112;
  const cols = Math.ceil(window.innerWidth / size);
  const rows = Math.ceil(window.innerHeight / size);
  curtain.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  curtain.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
  curtain.replaceChildren(...Array.from({ length: cols * rows }, () => document.createElement("i")));
  return { cols, rows, tiles: [...curtain.children] };
}

/**
 * Plays the reveal on a page reached through a transition.
 * @param {{ ready: Promise<unknown>, onReveal: () => void }} options
 */
export function arrive({ ready, onReveal }) {
  const root = document.documentElement;
  const curtain = document.querySelector(".curtain");
  if (!curtain) {
    root.classList.remove("arriving");
    onReveal();
    return;
  }
  const { cols, rows, tiles } = buildTiles(curtain);
  utils.set(tiles, { opacity: 1 });
  curtain.style.background = "transparent";

  const timeout = new Promise((resolve) => setTimeout(resolve, 900));
  Promise.race([ready, timeout]).then(() => {
    onReveal();
    animate(tiles, {
      rotateX: { from: 0, to: 90, duration: 640, ease: "inQuad" },
      opacity: { from: 1, to: 0, duration: 260, delay: 380 },
      backgroundColor: { from: FLOOR, to: EMBER_DIM, duration: 640, ease: "inQuad" },
      delay: stagger(22, { grid: [cols, rows], from: "center" }),
    }).then(() => {
      curtain.replaceChildren();
      curtain.style.background = "";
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
  const curtain = document.querySelector(".curtain");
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
    if (leaving || !curtain) return;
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

    const { cols, rows, tiles } = buildTiles(curtain);
    const col = Math.min(cols - 1, Math.max(0, Math.floor((from.x / window.innerWidth) * cols)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((from.y / window.innerHeight) * rows)));

    const scene = getScene();
    scene?.setLevel(1, 500);
    scene?.goTo("transit", 1000, "inOutCubic");

    // Each tile flashes ember as it lands, so only the travelling wavefront is orange.
    leaving = animate(tiles, {
      rotateX: { from: -90, to: 0, duration: 560, ease: "outQuad" },
      opacity: { from: 0, to: 1, duration: 140 },
      backgroundColor: { from: EMBER, to: FLOOR, duration: 300, delay: 120, ease: "outQuad" },
      delay: stagger(24, { grid: [cols, rows], from: row * cols + col }),
    });
    leaving.then(() => location.assign(href));
  }

  // Coming back through the back/forward cache restores the page under the tiles.
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted || !leaving) return;
    leaving.pause();
    leaving = null;
    curtain.replaceChildren();
    root.classList.remove("is-leaving");
    onRestore();
  });
}
