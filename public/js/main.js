// Entry point for both pages. Loads after site.js / architecture.js, which keep
// owning the page's behaviour; this module only adds the WebGL floor and motion.

import { initTransitions, arrive } from "./transition.js";
import {
  introLanding,
  landingInteractions,
  landingScroll,
  introArchitecture,
  architectureScroll,
  architectureInteractions,
  initAccordions,
} from "./motion.js";

window.__taskflowMotion = true;

const root = document.documentElement;
const page = root.dataset.page === "architecture" ? "architecture" : "landing";
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const arriving = root.classList.contains("arriving");

try {
  sessionStorage.removeItem("tf-warp");
} catch (error) {
  /* storage unavailable */
}

/* ---------- Which framing of the floor each section asks for ---------- */

const sections = [...document.querySelectorAll("[data-scene-view]")];
const fallback = { view: "calm", level: 0.12 };

const narrowQuery = matchMedia("(max-aspect-ratio: 9/10)");

function sectionHere() {
  const line = window.innerHeight * 0.45;
  for (const section of sections) {
    const rect = section.getBoundingClientRect();
    if (rect.top <= line && rect.bottom > line) {
      const { sceneView, sceneLevel, sceneLevelNarrow } = section.dataset;
      const level = narrowQuery.matches && sceneLevelNarrow ? sceneLevelNarrow : sceneLevel;
      return { view: sceneView, level: Number(level) };
    }
  }
  return fallback;
}

/** Workers shown on the floor follow the pressed scaling button while its section is on screen. */
function pressedWorkers() {
  const pressed = document.querySelector('.scale-button[aria-pressed="true"]');
  return pressed ? Number(pressed.dataset.workers) : 2;
}

/* ---------- WebGL floor ---------- */

let scene = null;
const getScene = () => scene;
let last = { view: null, level: null };

function sync({ force = false, duration = 1600, ease = "inOutCubic" } = {}) {
  if (!scene || root.classList.contains("is-leaving")) return;
  const here = sectionHere();
  if (force || here.view !== last.view) {
    scene.goTo(here.view, duration, ease);
    if (here.view === "workers") scene.setWorkers(pressedWorkers());
    else if (last.view === "workers" || force) scene.auto();
  }
  if (force || here.level !== last.level) scene.setLevel(here.level, duration * 0.6);
  last = here;
}

const sceneReady = (async () => {
  const canvas = document.querySelector(".scene");
  if (!canvas) return;
  // Let the page paint first unless a transition is waiting on the floor.
  if (!arriving) await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 60)));
  try {
    const { createScene } = await import("./scene.js");
    const here = sectionHere();
    scene = createScene(canvas, {
      view: arriving ? "transit" : here.view,
      level: arriving ? 1 : here.level,
      still: reduced,
      tags: document.querySelector(".floor-tags"),
    });
    if (!arriving) {
      last = here;
      if (here.view === "workers") scene.setWorkers(pressedWorkers());
    }
  } catch (error) {
    root.classList.add("no-webgl");
    console.warn("TaskFlow: WebGL floor unavailable, using the static background.", error);
  }
})();

let queued = false;
window.addEventListener(
  "scroll",
  () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      sync();
    });
  },
  { passive: true },
);

/* ---------- Navigation state ---------- */

const header = document.querySelector(".nav-shell");
const markScrolled = () => header?.classList.toggle("is-scrolled", window.scrollY > 8);
window.addEventListener("scroll", markScrolled, { passive: true });
markScrolled();

/* ---------- Motion ---------- */

initAccordions({ reduced });
if (page === "landing") landingInteractions({ getScene, reduced });
else architectureInteractions({ reduced });

const intro = page === "landing" ? introLanding : introArchitecture;

if (reduced) {
  root.classList.add("intro-done");
  root.classList.remove("arriving");
} else {
  if (page === "landing") landingScroll();
  else architectureScroll();
  initTransitions({ page, getScene, onRestore: () => sync({ force: true, duration: 0 }) });

  if (arriving) {
    arrive({
      ready: sceneReady,
      onReveal: () => {
        sync({ force: true, duration: 1800, ease: "outCubic" });
        intro({ delay: 260 });
      },
    });
  } else {
    intro({ delay: 120 });
  }
}
