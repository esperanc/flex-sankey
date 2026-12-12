/**
 * Demo: exact crossing minimisation.
 *
 * Stage 3 is a replaceable function, and this page replaces it. The heuristic
 * runs as usual, then the same layout is handed to a mixed-integer solver, and
 * the two answers are drawn one above the other.
 *
 * The solver is HiGHS, compiled to WebAssembly. Nothing is installed and
 * nothing is bundled: the page fetches it from jsDelivr the first time the
 * button is pressed, inside a worker, so a long solve never freezes the tab.
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import {
  page, controls, readout, note, show, energyData, layeredData, energyColorScale
} from "./kit.js";
import {
  sankeyLayers, sankeyAddDummies, sankeyOrderNodes,
  sankeyGeometricLayout, sankeyRenderLayout, orderingProgram, applyOrdering
} from "../src/layout/index.js";
import { buildScene } from "../src/render/scene.js";
import { paintScene } from "../src/render/theme.js";
import { sceneToDOM } from "../src/render/dom.js";
import { randomLcg } from "../src/internal/random.js";
import { HIGHS_VERSION } from "../src/solver/index.js";

const W = 660;
const H = 260;

const ui = page({
  title: "Exact crossing minimisation",
  description:
    "The heuristic against a mixed-integer solver, on the same layout. Stage 3 " +
    "is a function like any other, so swapping it out changes nothing else."
});

const setMetrics = readout(ui.stage);

const panels = document.createElement("div");
ui.stage.appendChild(panels);

const status = document.createElement("p");
status.className = "note";
ui.stage.appendChild(status);

note(
  ui.stage,
  "<strong>How it works.</strong> <code>orderingProgram</code> turns the layout " +
  "into a mixed-integer program in CPLEX LP format: one binary per pair of nodes " +
  "in a layer saying which comes first, transitivity constraints tying triples " +
  "together so the variables describe an order, and one binary per pair of links " +
  "recording whether they cross. Minimise the sum of the second kind and you have " +
  "the fewest crossings any ordering can achieve.<br><br>" +
  "Building the model needs no solver, so the page does that itself and sends only " +
  "the text to a worker. The worker loads " +
  `<a href="https://github.com/ERGO-Code/highs-js">HiGHS ${HIGHS_VERSION}</a> ` +
  "from jsDelivr, solves, and sends back the ordering variables.<br><br>" +
  "<strong>What to expect.</strong> On the energy matrix the solver usually proves " +
  "optimality, and the heuristic is already within a few percent of it. On the " +
  "large layered dataset it will not finish: the status reads " +
  "<em>Time limit reached</em> and the layout is the best found, not the best " +
  "possible. That is the honest shape of the tradeoff. The heuristic answers in " +
  "milliseconds, always; the solver answers exactly, sometimes."
);

const values = controls(
  ui.controls,
  [
    { type: "group", key: "_g1", label: "Data" },
    { type: "select", key: "dataset", label: "dataset", value: "energy",
      options: [
        { value: "energy", label: "energy matrix" },
        { value: "layered", label: "layered, large" }
      ] },
    { type: "range", key: "seed", label: "data seed", min: 0, max: 0.9, step: 0.1, value: 0.5 },

    { type: "group", key: "_g2", label: "Heuristic" },
    { type: "range", key: "nsteps", label: "passes", min: 1, max: 200, step: 1, value: 40 },
    { type: "range", key: "rngSeed", label: "search seed", min: 1, max: 30, step: 1, value: 1 },

    { type: "group", key: "_g3", label: "Solver" },
    { type: "range", key: "timeLimit", label: "time limit", min: 2, max: 120, step: 1, value: 20,
      format: (/** @type {number} */ v) => `${v} s`,
      hint: "The solver returns its best answer when this runs out." },
    { type: "button", key: "_solve", label: "Solve exactly", onClick: () => solve() }
  ],
  () => {
    // A solved layout belongs to one dataset. Changing the time limit does not
    // invalidate it, so the stale check is on the data, not on every control.
    if (exact && exact.of !== signature()) exact = null;
    render();
  }
);

/** Identifies the layout a solution belongs to. */
const signature = () =>
  [values.dataset, values.seed].join("|");

/** @type {Worker|null} */
let worker = null;
/** @type {{ of: string, crossings: number, seconds: number, status: string, scene: any }|null} */
let exact = null;
let busy = false;

/** Lays out the current dataset up to the end of stage 2. */
function base() {
  const links =
    values.dataset === "energy"
      ? energyData({ seed: Number(values.seed) })
      : layeredData({ seed: Number(values.seed), scale: 2 });
  return sankeyAddDummies(sankeyLayers({ links }, { nodeAlign: "center" }));
}

/**
 * Stages 4 to 6 on an ordered layout.
 * @param {any} ordered
 */
function draw(ordered) {
  const geometry = sankeyGeometricLayout(ordered, {
    size: H,
    whitespace: 0.3,
    margin: 10
  });
  const scene = buildScene(sankeyRenderLayout(geometry, { length: W }), {
    width: W,
    height: H,
    nodeLabelPadding: 4
  });
  return paintScene(scene, {
    colorScale: energyColorScale,
    pathColor: "source",
    pathOpacity: 0.5,
    nodeStrokeWidth: 0.4,
    labelFont: "9px sans-serif"
  });
}

/**
 * One labelled diagram.
 * @param {string} title
 * @param {any} painted
 */
function panel(title, painted) {
  const wrap = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = title;
  h.style.cssText = "font-size:13px;margin:14px 0 4px;color:#6b6b73;font-weight:600";
  wrap.append(h);
  wrap.appendChild(
    painted ? sceneToDOM(painted, { interactive: true }) : placeholder()
  );
  return wrap;
}

function placeholder() {
  const box = document.createElement("div");
  box.style.cssText =
    `width:${W}px;height:${H}px;border:1px dashed #d8d8de;border-radius:6px;` +
    "display:flex;align-items:center;justify-content:center;color:#9a9aa2;font-size:13px";
  box.textContent = "press “Solve exactly”";
  return box;
}

function render() {
  const started = performance.now();
  const ordered = sankeyOrderNodes(base(), {
    nsteps: Number(values.nsteps),
    random: randomLcg(Number(values.rngSeed))
  });
  const heuristicSeconds = (performance.now() - started) / 1000;
  const painted = draw(ordered);

  const both = document.createElement("div");
  both.append(
    panel("Heuristic: median sweep with annealed swaps", painted),
    panel("Exact: mixed-integer solver", exact?.scene ?? null)
  );
  show(panels, both);

  /** @type {Record<string, string|number>} */
  const metrics = {
    "heuristic crossings": ordered.crossings,
    "heuristic time": `${heuristicSeconds.toFixed(3)} s`
  };
  if (exact) {
    metrics["exact crossings"] = exact.crossings;
    metrics["above optimum"] = exact.status === "Optimal"
      ? `${(((ordered.crossings - exact.crossings) / Math.max(1, exact.crossings)) * 100).toFixed(1)}%`
      : "not proved";
    metrics["solver"] = exact.status;
    metrics["solve time"] = `${exact.seconds.toFixed(1)} s`;
  }
  setMetrics(metrics);
}

async function solve() {
  if (busy) {
    status.textContent = "A solve is already running. Wait for it to finish.";
    return;
  }
  const layout = base();
  const program = orderingProgram(layout);

  if (program.trivial) {
    status.textContent = "This layout admits no crossing at all: nothing to solve.";
    return;
  }

  busy = true;
  status.textContent =
    `Model: ${program.stats.binaries.toLocaleString()} binary variables, ` +
    `${program.stats.constraints.toLocaleString()} constraints. Fetching the solver…`;

  worker ??= new Worker(new URL("./solve-worker.js", import.meta.url), {
    type: "module"
  });

  worker.onmessage = (event) => {
    const data = event.data;
    if (data.type === "loading") {
      status.textContent =
        `Model: ${program.stats.binaries.toLocaleString()} binary variables, ` +
        `${program.stats.constraints.toLocaleString()} constraints. ` +
        "Fetching HiGHS from jsDelivr…";
      return;
    }
    if (data.type === "solving") {
      status.textContent =
        `Solving ${program.stats.binaries.toLocaleString()} binaries against ` +
        `${program.stats.constraints.toLocaleString()} constraints, ` +
        `up to ${values.timeLimit} s…`;
      return;
    }
    busy = false;
    if (data.type === "error") {
      status.textContent = `The solver could not be loaded or run: ${data.message}`;
      return;
    }

    const solved = applyOrdering(layout, program, data.columns);
    exact = {
      of: signature(),
      crossings: solved.crossings,
      seconds: data.seconds,
      status: data.status,
      scene: draw(solved)
    };
    status.textContent =
      data.status === "Optimal"
        ? `Proved optimal in ${data.seconds.toFixed(1)} s. No ordering of these ` +
          "nodes has fewer crossings."
        : `Stopped after ${data.seconds.toFixed(1)} s with status “${data.status}”. ` +
          "The layout below is the best found, not the best possible.";
    render();
  };

  worker.postMessage({
    lp: program.lp,
    options: { time_limit: Number(values.timeLimit) }
  });
}

render();
