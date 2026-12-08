// anime.js choreography for both pages.
// One orchestrated load sequence per page; everything else answers the reader:
// scrolling (statement, quick-start lane, route line), clicking (scaling,
// lifecycle steps, map nodes, accordions) or reaching a section once.

import {
  animate,
  createTimeline,
  stagger,
  splitText,
  onScroll,
  createDrawable,
  scrambleText,
  utils,
} from "../vendor/anime.esm.min.js";

const root = document.documentElement;
const $ = (selector, scope = document) => scope.querySelector(selector);
const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];

/** Runs `callback` the first time `element` is sufficiently on screen. */
function whenSeen(element, callback, threshold = 0.35) {
  if (!element) return;
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        callback();
      }
    },
    { threshold },
  );
  observer.observe(element);
}

function finishIntro(timeline) {
  root.classList.add("intro-done");
  utils.cleanInlineStyles(timeline);
}

/**
 * The headline behaves like the floor: the first line's letters drop into place
 * like blocks, the second line is carried in from the left like a belt.
 */
function headline(timeline, title, at) {
  splitText(title, { chars: { class: "char" } });
  const [first, second] = $$(".hero-line", title).filter((line) => line.querySelector(".char"));
  timeline
    .set(title, { opacity: 1 }, at)
    .add($$(".char", first), {
      opacity: [0, 1],
      y: ["-0.85em", "0em"],
      duration: 950,
      delay: stagger(38),
      ease: "outBounce",
    }, at)
    .add($$(".char", second), {
      opacity: [0, 1],
      x: ["-1.6em", "0em"],
      duration: 1100,
      delay: stagger(30, { from: "last" }),
      ease: "outExpo",
    }, at + 380);
}

/* ---------------------------------------------------------------- landing */

export function introLanding({ delay = 0 } = {}) {
  const timeline = createTimeline({
    delay,
    defaults: { ease: "outExpo" },
    onComplete: (self) => finishIntro(self),
  });
  timeline.add(".hero .release", { opacity: [0, 1], y: [14, 0], duration: 800 }, 0);
  headline(timeline, $(".hero [data-intro-title]"), 120);
  timeline
    .add(".hero-side", { opacity: [0, 1], y: [20, 0], duration: 1000 }, 900)
    .add(".hero .facts", { opacity: [0, 1], duration: 700 }, 1150)
    .call(() => {
      $$(".fact-value[data-scramble] > span").forEach((value, index) => {
        animate(value, {
          innerHTML: scrambleText({
            chars: value.parentElement.dataset.scramble,
            revealRate: 22,
            settleDuration: 420,
            delay: index * 160,
          }),
        });
      });
    }, 1150);
  return timeline;
}

/**
 * Scaling controls: pods light up from the first slot, the counter rolls, and the
 * WebGL floor raises or retires worker machines to match.
 */
export function landingInteractions({ getScene, reduced }) {
  const pods = () => $$("#pods .pod");
  const counter = $("#worker-count");
  let workers = 2;
  $$(".scale-button").forEach((button) =>
    button.addEventListener("click", () => {
      const count = Number(button.dataset.workers);
      getScene()?.setWorkers(count);
      if (reduced || count === workers) {
        workers = count;
        return;
      }
      const growing = count > workers;
      const changed = pods().slice(Math.min(workers, count), Math.max(workers, count));
      animate(changed, {
        y: growing ? [-10, 0] : [0, 6, 0],
        scale: growing ? [0.5, 1] : [1, 0.8, 1],
        duration: growing ? 900 : 500,
        delay: stagger(32, { from: growing ? "first" : "last" }),
        ease: growing ? "outBounce" : "outQuad",
      });
      const tally = { value: workers };
      animate(tally, {
        value: count,
        duration: 900,
        ease: "outExpo",
        onUpdate: () => {
          counter.textContent = String(Math.round(tally.value)).padStart(2, "0");
        },
      });
      workers = count;
    }),
  );
}

export function landingScroll() {
  // The statement lights up word by word as it is read.
  const statement = $(".statement-title");
  if (statement) {
    const { words } = splitText(statement, { words: { class: "word" } });
    animate(words, {
      opacity: [0.2, 1],
      duration: 400,
      delay: stagger(90),
      ease: "linear",
      autoplay: onScroll({ target: statement, enter: "85% top", leave: "40% bottom", sync: 0.35 }),
    });
  }

  // The console's pipeline blocks drop in the first time it is on screen.
  const panel = $("#execution-console");
  if (panel) {
    const stages = $$(".stage-symbol", panel);
    utils.set(stages, { opacity: 0 });
    whenSeen(panel, () =>
      animate(stages, {
        opacity: [0, 1],
        y: [-24, 0],
        duration: 900,
        delay: stagger(140, { start: 200 }),
        ease: "outBounce",
      }),
    );
  }

  // The quick-start lane fills in as you move down the three steps.
  const steps = $(".steps");
  if (steps) {
    animate(".steps-lane i", {
      scaleY: [0, 1],
      ease: "linear",
      autoplay: onScroll({ target: steps, enter: "78% top", leave: "52% bottom", sync: 0.4 }),
    });
  }

  // CLI commands are typed out the first time they are on screen.
  const commands = $(".cli-commands");
  if (commands) {
    const typed = $$(":scope > div", commands).map((line) => {
      const prompt = line.querySelector("span");
      prompt?.remove();
      const split = splitText(line, { chars: { class: "tchar" }, words: false });
      if (prompt) line.prepend(prompt, " ");
      return split.chars;
    });
    typed.flat().forEach((char) => (char.style.opacity = "0"));
    whenSeen(commands, () => {
      const timeline = createTimeline();
      typed.forEach((chars, index) =>
        timeline.add(chars, { opacity: [0, 1], duration: 1, delay: stagger(22) }, index === 0 ? 0 : "+=180"),
      );
    }, 0.6);
  }
}

/* ----------------------------------------------------------- architecture */

export function introArchitecture({ delay = 0 } = {}) {
  const timeline = createTimeline({
    delay,
    defaults: { ease: "outExpo" },
    onComplete: (self) => finishIntro(self),
  });
  timeline.add(".breadcrumbs", { opacity: [0, 1], x: [-12, 0], duration: 700 }, 0);
  headline(timeline, $(".arch-hero [data-intro-title]"), 80);
  timeline
    .add(".arch-intro", { opacity: [0, 1], y: [18, 0], duration: 1000 }, 900)
    .set(".route-shell", { opacity: 1 }, 1000)
    .add(".route-track", { scaleX: [0, 1], duration: 1200, ease: "inOutQuart" }, 1000)
    .add(".arch-jumps a", {
      opacity: [0, 1],
      y: [10, 0],
      duration: 700,
      delay: stagger(110),
    }, 1150);
  return timeline;
}

export function architectureScroll() {
  routeLine();
  mapDrawIn();
}

/** The on-page route behaves like a transit line: stations fill as you pass them. */
function routeLine() {
  const shell = $(".route-shell");
  const nav = $(".arch-jumps");
  const fill = $(".route-fill");
  if (!shell || !nav || !fill) return;
  const links = $$(".arch-jumps a");
  const sections = links.map((link) => document.getElementById(link.hash.slice(1)));
  const header = $(".nav-shell");
  let current = -1;
  let queued = false;

  function update() {
    queued = false;
    const headerHeight = header?.offsetHeight || 72;
    shell.classList.toggle("is-stuck", shell.getBoundingClientRect().top <= headerHeight + 1);

    const line = window.innerHeight * 0.38;
    let index = -1;
    let progress = 0;
    sections.forEach((section, i) => {
      const rect = section.getBoundingClientRect();
      if (rect.top <= line) {
        index = i;
        progress = Math.min(1, (line - rect.top) / Math.max(rect.height, 1));
      }
    });

    const dot = (i) => links[i].offsetLeft + 7;
    let width = 0;
    if (index >= 0) {
      const next = index < links.length - 1 ? dot(index + 1) : dot(index);
      width = dot(index) + (next - dot(index)) * progress - 6;
    }
    animate(fill, { width: Math.max(0, width), duration: 260, ease: "outQuad", composition: "replace" });

    if (index !== current) {
      current = index;
      links.forEach((link, i) => {
        if (i === index) link.setAttribute("aria-current", "true");
        else link.removeAttribute("aria-current");
        link.classList.toggle("is-passed", i < index);
      });
      if (index >= 0 && nav.scrollWidth > nav.clientWidth) {
        nav.scrollTo({ left: Math.max(0, links[index].offsetLeft - 24), behavior: "smooth" });
      }
    }
  }

  const schedule = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(update);
    }
  };
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  update();
}

/** The system map assembles itself the first time it is on screen. */
function mapDrawIn() {
  const map = $(".system-map");
  if (!map) return;
  const nodes = $$(".map-node", map);
  const extras = $$(".map-label, .map-edge-control, .map-boundary, .boundary-label, .map-arrow", map);
  utils.set([...nodes, ...extras], { opacity: 0 });

  whenSeen(map, () => {
    const edges = createDrawable($$(".map-edge:not(.map-edge-control)", map));
    createTimeline({ defaults: { ease: "outExpo" } })
      .add(".map-boundary, .boundary-label", { opacity: [0, 1], duration: 600 }, 0)
      .add(nodes, {
        opacity: [0, 1],
        y: [-18, 0],
        duration: 900,
        delay: stagger(90),
        ease: "outBounce",
      }, 100)
      .add(edges, { draw: ["0 0", "0 1"], duration: 900, delay: stagger(110), ease: "inOutQuart" }, 450)
      .add(".map-arrow, .map-label, .map-edge-control", { opacity: [0, 1], duration: 600 }, 1400);
  }, 0.25);
}

export function architectureInteractions({ reduced }) {
  const inspector = ["#component-label", "#component-name", "#component-description", "#component-source"];
  const detail = ["#journey-kicker", "#journey-title", "#journey-description", "#journey-code"];
  const rail = $(".journey-rail");
  const car = $(".journey-rail i");
  const steps = $$("[data-step]");
  const chip = $("#journey-state");
  const chipWrap = $(".state-chip-wrap");
  const flap = $(".state-flap");
  let lastState = chip?.textContent.trim() || "";

  const carOffset = (button) => button.offsetTop + button.offsetHeight / 2 - rail.offsetTop - 7;

  function placeCar(button, instant) {
    if (!rail || !car || !button) return;
    animate(car, {
      y: carOffset(button),
      duration: instant || reduced ? 0 : 900,
      ease: "outElastic(1, .75)",
      composition: "replace",
    });
  }

  const pressed = () => steps.find((step) => step.getAttribute("aria-pressed") === "true");
  placeCar(pressed(), true);
  window.addEventListener("resize", () => placeCar(pressed(), true));

  if (reduced) {
    steps.forEach((step) => step.addEventListener("click", () => placeCar(step, true)));
    return;
  }

  $$("[data-component]").forEach((node) =>
    node.addEventListener("click", () => {
      animate(inspector, { opacity: [0, 1], x: [-10, 0], duration: 600, delay: stagger(50), ease: "outExpo" });
    }),
  );

  steps.forEach((step) =>
    step.addEventListener("click", () => {
      placeCar(step);
      animate(detail, { opacity: [0, 1], y: [14, 0], duration: 700, delay: stagger(60), ease: "outExpo" });

      // Departure board: a visual-only flap scrambles from the old status to the new one.
      const next = chip.textContent.trim();
      if (next === lastState) return;
      flap.textContent = lastState;
      chipWrap.classList.add("is-flipping");
      animate(flap, {
        innerHTML: scrambleText({ text: next, chars: "A-Z_", revealRate: 30, settleDuration: 260 }),
        onComplete: () => chipWrap.classList.remove("is-flipping"),
      });
      lastState = next;
    }),
  );
}

/* ----------------------------------------------------------------- shared */

/** Accordions open and close with their real height instead of snapping. */
export function initAccordions({ reduced }) {
  if (reduced) return;
  $$("details").forEach((details) => {
    const summary = $("summary", details);
    const body = $(".details-body", details);
    if (!summary || !body) return;
    let running = null;
    summary.addEventListener("click", (event) => {
      event.preventDefault();
      if (running) return;
      if (!details.open) {
        details.open = true;
        const height = body.scrollHeight;
        running = animate(body, {
          height: [0, height],
          opacity: [0, 1],
          duration: 560,
          ease: "outExpo",
          onComplete: (self) => {
            utils.cleanInlineStyles(self);
            running = null;
          },
        });
      } else {
        running = animate(body, {
          height: [body.offsetHeight, 0],
          opacity: [1, 0],
          duration: 380,
          ease: "inOutQuad",
          onComplete: (self) => {
            details.open = false;
            utils.cleanInlineStyles(self);
            running = null;
          },
        });
      }
    });
  });
}
