/**
 * Renders the manuscript's running example twice: ordered by the heuristic,
 * and ordered by a solver that proves its answer optimal.
 *
 * Everything but stage 3 is held identical to `figures.js`, so the two PDFs
 * differ in the ordering and in nothing else. The point of the pair is that
 * the reader can see what a few percent of crossings looks like.
 *
 * Kept out of `figures.js` because it needs a solver, and the rest of the
 * figures do not: `node benchmarks/figures.js` must keep working for someone
 * who never installed one.
 *
 * Usage: `node benchmarks/exact-figure.js [output-directory] [--time-limit 300]`
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  sankeyLayers, sankeyAddDummies, sankeyOrderNodes, sankeyOrderNodesExact,
  sankeyGeometricLayout, sankeyRenderLayout
} from "../src/layout/index.js";
import { buildScene } from "../src/render/scene.js";
import { paintScene } from "../src/render/theme.js";
import { sceneToPDF } from "../src/render/pdf.js";
import { measureScene } from "../src/metrics/index.js";
import { energyCategories, energyColors } from "../src/data/energy.js";
import { randomLcg } from "../src/internal/random.js";
import { loadHighsSolver } from "../src/solver/index.js";

const here = dirname(fileURLToPath(import.meta.url));

const flag = process.argv.indexOf("--time-limit");
const timeLimit = flag >= 0 ? Number(process.argv[flag + 1]) : 900;
const positional = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const outDir =
  positional.find((a) => a !== String(timeLimit)) ?? join(here, "out", "figures");
mkdirSync(outDir, { recursive: true });

/** The dataset the manuscript's figures use. */
const DATASET = "energy-05";

/**
 * The benchmark's ordering settings, which `figures.js` and `libraries.js`
 * both use. Every crossing count the manuscript reports comes from these, so
 * the caption's gap and the table's agree by construction.
 */
const NSTEPS = 40;
const SEARCH_SEED = 1;

const { links } = JSON.parse(
  readFileSync(join(here, "datasets", `${DATASET}.json`), "utf8")
);

const palette = new Map(energyCategories.map((c, i) => [c, energyColors[i]]));
const colorScale = (/** @type {string} */ key) => palette.get(key) ?? "#8a8a8a";

const base = () =>
  sankeyAddDummies(sankeyLayers({ links }, { nodeAlign: "center" }));

/**
 * Stages 4 to 6, identical for both panels.
 * @param {any} ordered
 */
function draw(ordered) {
  const width = 700;
  const height = 265;
  const geometry = sankeyGeometricLayout(ordered, {
    size: height, whitespace: 0.32, margin: 10
  });
  const renderLayout = sankeyRenderLayout(geometry, {
    length: width, marginLeft: 6, marginRight: 6
  });
  const scene = buildScene(renderLayout, {
    width, height, bias: 1, maxAngle: 20, nodeLabelPadding: 5
  });
  return {
    painted: paintScene(scene, {
      colorScale, pathColor: "source", pathOpacity: 0.55,
      nodeStrokeWidth: 0.4, labelFont: "11px sans-serif"
    }),
    metrics: measureScene(scene, { sampleScale: 2 })
  };
}

const heuristic = sankeyOrderNodes(base(), {
  nsteps: NSTEPS,
  random: randomLcg(SEARCH_SEED)
});

// The panel shows one heuristic run, the same one the manuscript's other
// figures of this dataset show. One run is a draw from a distribution, so the
// spread over ten seeds is printed beside it: a caption that quoted only this
// run's gap could be read as a seed chosen to flatter the solver.
const spread = Array.from({ length: 10 }, (_, i) =>
  sankeyOrderNodes(base(), { nsteps: NSTEPS, random: randomLcg(i + 1) }).crossings
);

const solver = await loadHighsSolver({ captureLog: true });
const optimal = sankeyOrderNodesExact(base(), { solver, timeLimit });

const panels = [
  { name: "fig-exact-heuristic", result: draw(heuristic), label: "heuristic" },
  { name: "fig-exact-optimal", result: draw(optimal), label: "solver" }
];

for (const { name, result } of panels) {
  writeFileSync(
    join(outDir, `${name}.pdf`),
    sceneToPDF(result.painted, { title: name })
  );
}

const { status, proved, seconds, bound, stats } = optimal.exact;

console.log(`${DATASET}: ${stats.binaries} binaries, ${stats.constraints} constraints`);
for (const { name, result, label } of panels) {
  console.log(
    `${name.padEnd(22)} ${label.padEnd(10)} ` +
      `crossings ${String(result.metrics.crossings).padStart(4)}  ` +
      `overlap ${(100 * result.metrics.overlapRatio).toFixed(2).padStart(5)}%  ` +
      `length ${result.metrics.totalLength.toFixed(0).padStart(6)}`
  );
}

// The caption must not say "optimal" unless the solver proved it. Print the
// sentence to use rather than leaving it to be written from memory.
const difference = heuristic.crossings - optimal.crossings;
console.log(
  proved
    ? `\ncaption: the solver proved ${optimal.crossings} crossings optimal in ` +
        `${seconds.toFixed(0)} s; the heuristic's ${heuristic.crossings} is ` +
        `${difference} more, ` +
        `${((100 * difference) / optimal.crossings).toFixed(1)}% above the minimum. ` +
        `Over ten search seeds the heuristic returns ${Math.min(...spread)} to ` +
        `${Math.max(...spread)} crossings, so no seed reaches the optimum.`
    : `\nNOT PROVED (${status} after ${seconds.toFixed(0)} s, lower bound ` +
        `${bound ?? "none"}). The right-hand panel is the best ordering found, ` +
        `not a proved optimum, and the caption must say so. Re-run with a ` +
        `longer --time-limit to close it.`
);
