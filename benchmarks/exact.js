/**
 * Measures the ordering heuristic against an exact solve of the same problem.
 *
 * Stage 3 minimises an objective that is NP-hard, so the library uses a
 * heuristic. The question this script answers is what that costs: for each
 * benchmark dataset it builds the mixed-integer program for the identical
 * layout, hands it to a solver, and reports how far the heuristic's answer is
 * from one that is provably the best possible.
 *
 * Two things make the comparison honest.
 *
 * Both sides count crossings with the same function. The exact stage recounts
 * its result with `sankeyCountCrossings` rather than reading the solver's
 * objective, so a formulation error would show up as a mismatch instead of
 * being reported as a win.
 *
 * A run that stops at its time limit still says something. The solver's dual
 * bound is a proved lower bound on the optimum, so even an unfinished solve
 * bounds how far from optimal the heuristic can possibly be. Runs that prove
 * nothing are reported as such rather than dropped.
 *
 * Separate from `npm run bench` because it is slow by nature: the largest
 * datasets do not close in any sensible time, and the whole sweep takes
 * roughly an hour at the default limit.
 *
 * Usage:
 *   npm run bench:exact
 *   node benchmarks/exact.js --time-limit 60 --suite energy
 *   node benchmarks/exact.js --dataset energy-05 --time-limit 600
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  sankeyLayers,
  sankeyAddDummies,
  sankeyOrderNodes,
  sankeyOrderNodesExact,
  sankeyGeometricLayout,
  sankeyRenderLayout,
  orderingProgram
} from "../src/layout/index.js";
import { buildScene } from "../src/render/scene.js";
import { measureScene } from "../src/metrics/index.js";
// The canvas comes from the comparison benchmark rather than a second copy of
// the numbers, so a drawn count here is the same measurement `run.js` reports.
import { CANVAS } from "./libraries.js";
import { loadHighsSolver, HIGHS_VERSION } from "../src/solver/index.js";
import { randomLcg } from "../src/internal/random.js";
import { suites } from "./manifest.js";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "datasets");
const outDir = join(here, "out");

/**
 * Ordering passes, matching the benchmark adapter in `libraries.js` so the
 * heuristic figures here are the ones the comparison reports.
 */
const NSTEPS = 40;

/** Search seeds for the heuristic. The first is the one `libraries.js` uses. */
const SEARCH_SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/**
 * Seconds allowed per dataset, by suite.
 *
 * Declared rather than passed, so the published numbers come from a stated
 * experimental design instead of from whatever was typed on the day. The
 * energy suite gets long enough to close: its instances prove optimality in
 * minutes. The layered suite does not close at any limit we can afford, so it
 * gets enough to establish that and no more, and is reported as a scale limit
 * rather than as a gap measurement.
 */
const TIME_LIMITS = { energy: 900, real: 900, layered: 300 };

// --- arguments -------------------------------------------------------------

/** @param {string} name @param {string|null} fallback */
const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? String(process.argv[i + 1]) : fallback;
};

/** Overrides every suite's limit when given. */
const timeLimitArg = arg("time-limit");
const onlySuite = arg("suite");
const onlyDataset = arg("dataset");

/** @type {{ suite: string, id: string }[]} */
const targets = [];
for (const suite of suites) {
  if (onlySuite && suite.id !== onlySuite) continue;
  for (const entry of suite.datasets) {
    if (onlyDataset && entry.id !== onlyDataset) continue;
    targets.push({ suite: suite.id, id: entry.id });
  }
}
if (!targets.length) throw new Error("no datasets selected");

// Cheapest and most informative first: a sweep stopped early then still holds
// the suites that actually close.
const SUITE_ORDER = ["energy", "real", "layered"];
targets.sort(
  (a, b) => SUITE_ORDER.indexOf(a.suite) - SUITE_ORDER.indexOf(b.suite)
);

// --- measurement -----------------------------------------------------------

/** @param {string} id */
const load = (id) =>
  JSON.parse(readFileSync(join(dataDir, `${id}.json`), "utf8")).links;

/** @param {any[]} links */
const base = (links) =>
  sankeyAddDummies(sankeyLayers({ links }, { nodeAlign: "center" }));

/**
 * Crossings in the finished drawing, as `run.js` counts them for every
 * library. The solver minimises the layered model's count, which is not the
 * same quantity: the model counts inversions between consecutive layers,
 * while this counts places where two ribbons actually cross on the canvas.
 * They agree on most instances and not on all, so recording both is the only
 * way to say whether minimising the model improves the picture.
 *
 * Stages 4 to 6 repeat `layoutFlexSankey` in `libraries.js`, on its canvas, so
 * nothing but the ordering differs between the two orderings compared here.
 *
 * @param {any} ordered
 * @returns {number}
 */
function drawnCrossings(ordered) {
  const geometry = sankeyGeometricLayout(ordered, {
    size: CANVAS.height, whitespace: 0.3, joinDummies: false
  });
  const renderLayout = sankeyRenderLayout(geometry, { length: CANVAS.width });
  return measureScene(buildScene(renderLayout, CANVAS), { sampleScale: 2 }).crossings;
}

/** @type {any[]} */
const rows = [];

// Re-emit the CSVs from a finished sweep's `exact.json`, solving nothing. A
// change to a column should not cost another sweep: these runs take hours, and
// the JSON already holds every field the tables are derived from.
if (process.argv.includes("--rewrite")) {
  const saved = JSON.parse(readFileSync(join(outDir, "exact.json"), "utf8"));
  rows.push(...saved.rows);
  writeResults();
  console.log(`rewrote ${rows.length} rows from out/exact.json`);
  process.exit(0);
}

/**
 * A solver instance for one dataset.
 *
 * Deliberately not shared across the sweep. One long-lived WebAssembly
 * instance degrades over twenty-one solves: the energy times are unaffected,
 * but the layered runs then overshoot their time limit by a factor of up to
 * four, because HiGHS checks the clock between nodes and a single relaxation
 * takes far longer late in the process than it does early. A run that reports
 * "stopped at 300 s" has to have stopped at 300 s, so each dataset gets a
 * fresh instance. Loading costs a second or so against solves measured in
 * minutes.
 *
 * `captureLog` is what makes the dual bound readable: HiGHS prints it and
 * does not return it, and without it an unfinished run reports no bound.
 */
const newSolver = () => loadHighsSolver({ captureLog: true });

const limitFor = (/** @type {string} */ suite) =>
  timeLimitArg !== null
    ? Number(timeLimitArg)
    : (TIME_LIMITS[/** @type {keyof typeof TIME_LIMITS} */ (suite)] ?? 300);

console.log(
  `HiGHS ${HIGHS_VERSION}, ${targets.length} dataset` +
    `${targets.length === 1 ? "" : "s"}, limits ` +
    [...new Set(targets.map((t) => `${t.suite} ${limitFor(t.suite)} s`))].join(", ")
);
console.log(
  "dataset                binaries     rows  heuristic  exact  bound    time  status"
);

for (const target of targets) {
  const links = load(target.id);

  // The heuristic, at every search seed. One seed is what the library reports;
  // the spread across seeds says how much of any gap is search variance rather
  // than a limitation of the heuristic itself.
  /** @type {number[]} */
  const heuristicRuns = [];
  /** @type {any} */
  let heuristicOrdering = null;
  let heuristicMs = 0;
  for (const seed of SEARCH_SEEDS) {
    const started = performance.now();
    const ordered = sankeyOrderNodes(base(links), {
      nsteps: NSTEPS,
      random: randomLcg(seed)
    });
    heuristicMs += performance.now() - started;
    heuristicRuns.push(ordered.crossings);
    // The seed the library reports is the one that gets drawn and measured.
    if (seed === SEARCH_SEEDS[0]) heuristicOrdering = ordered;
  }
  const heuristic = heuristicRuns[0];
  const bestOfSeeds = Math.min(...heuristicRuns);
  const worstOfSeeds = Math.max(...heuristicRuns);
  const meanOfSeeds =
    heuristicRuns.reduce((a, b) => a + b, 0) / heuristicRuns.length;

  const { stats } = orderingProgram(base(links));

  const timeLimit = limitFor(target.suite);
  const solver = await newSolver();
  const exact = sankeyOrderNodesExact(base(links), { solver, timeLimit });
  const { bound, gap, proved, status, seconds } = exact.exact;

  // An upper bound on how far the heuristic is from the true optimum, using
  // the solver's proved lower bound. Certain even when the solve did not
  // finish, which is the point of reading the bound at all.
  const atMostAbove =
    bound && bound > 0 ? (heuristic - bound) / bound : null;
  const exactAbove =
    proved && exact.crossings > 0
      ? (heuristic - exact.crossings) / exact.crossings
      : null;

  console.log(
    target.id.padEnd(22) +
      String(stats.binaries).padStart(9) +
      String(stats.constraints).padStart(9) +
      String(heuristic).padStart(11) +
      String(exact.crossings).padStart(7) +
      String(bound ?? "?").padStart(7) +
      `${seconds.toFixed(0)} s`.padStart(8) +
      "  " +
      (proved ? "proved optimal" : status)
  );

  rows.push({
    suite: target.suite,
    dataset: target.id,
    nodes: exact.layers.flat().filter((/** @type {any} */ n) => !n.dummy).length,
    binaries: stats.binaries,
    orderVariables: stats.orderVariables,
    crossingVariables: stats.crossingVariables,
    constraints: stats.constraints,
    heuristic,
    heuristicBest: bestOfSeeds,
    heuristicMean: +meanOfSeeds.toFixed(1),
    heuristicWorst: worstOfSeeds,
    heuristicMs: +(heuristicMs / SEARCH_SEEDS.length).toFixed(1),
    heuristicDrawn: drawnCrossings(heuristicOrdering),
    exact: exact.crossings,
    exactDrawn: drawnCrossings(exact),
    lowerBound: bound,
    proved,
    status,
    solverGap: gap === null ? null : +gap.toFixed(4),
    exactSeconds: +seconds.toFixed(1),
    timeLimit,
    // How much the solver's incumbent improves on the heuristic. Unlike
    // `aboveOptimum` this needs no proof of optimality, so it is the one
    // comparison the layered suite can still support.
    heuristicOverExact:
      exact.crossings > 0 ? +((heuristic - exact.crossings) / exact.crossings).toFixed(4) : null,
    boundOfIncumbent:
      bound && exact.crossings > 0 ? +(bound / exact.crossings).toFixed(4) : null,
    aboveOptimum: exactAbove === null ? null : +exactAbove.toFixed(4),
    atMostAboveOptimum: atMostAbove === null ? null : +atMostAbove.toFixed(4)
  });
  writeResults();
}

// --- output ----------------------------------------------------------------

/**
 * Writes every output file from the rows gathered so far.
 *
 * Called after each dataset rather than once at the end: the sweep runs for
 * hours, and a run stopped partway should still leave usable results on disk.
 */
function writeResults() {
  mkdirSync(outDir, { recursive: true });

  writeFileSync(
    join(outDir, "exact.json"),
    JSON.stringify(
      {
        highs: HIGHS_VERSION,
        timeLimits: timeLimitArg !== null
          ? Object.fromEntries(targets.map((t) => [t.suite, Number(timeLimitArg)]))
          : TIME_LIMITS,
        nsteps: NSTEPS,
        seeds: SEARCH_SEEDS,
        rows
      },
      null,
      2
    ) + "\n"
  );

  const columns = [
    "suite", "dataset", "nodes", "binaries", "orderVariables", "crossingVariables",
    "constraints", "heuristic", "heuristicBest", "heuristicMean", "heuristicWorst",
    "heuristicMs", "heuristicDrawn", "exact", "exactDrawn", "lowerBound",
    "proved", "status", "solverGap", "exactSeconds", "aboveOptimum",
    "heuristicOverExact", "boundOfIncumbent", "atMostAboveOptimum", "timeLimit"
  ];
  writeFileSync(
    join(outDir, "exact.csv"),
    [
      columns.join(","),
      ...rows.map((r) =>
        columns
          .map((c) => (r[c] === null || r[c] === undefined ? "" : String(r[c])))
          .join(",")
      )
    ].join("\n") + "\n"
  );

  // A narrow table for the manuscript: pgfplots and booktabs both read this
  // directly, so no figure in the paper restates a number by hand.
  const paperColumns = [
    "dataset", "binaries", "constraints", "heuristic", "heuristicBest",
    "heuristicDrawn", "exact", "exactDrawn", "lowerBound", "aboveOptimumPct",
    "exactSeconds", "proved"
  ];
  writeFileSync(
    join(outDir, "paper-exact.csv"),
    [
      paperColumns.join(","),
      ...rows.map((r) =>
        [
          r.dataset,
          r.binaries,
          r.constraints,
          r.heuristic,
          r.heuristicBest,
          r.heuristicDrawn,
          r.exact,
          r.exactDrawn,
          r.lowerBound ?? "",
          r.aboveOptimum === null ? "" : (100 * r.aboveOptimum).toFixed(1),
          r.exactSeconds,
          r.proved ? 1 : 0
        ].join(",")
      )
    ].join("\n") + "\n"
  );
}

// --- console summary -------------------------------------------------------

/** @param {any[]} xs @param {string} key */
const mean = (xs, key) =>
  xs.reduce((a, r) => a + r[key], 0) / (xs.length || 1);

console.log("\n=== summary by suite ===");
for (const suite of suites) {
  const all = rows.filter((r) => r.suite === suite.id);
  if (!all.length) continue;
  const closed = all.filter((r) => r.proved);
  console.log(`\n${suite.label} (${all.length} datasets)`);
  console.log(`  proved optimal          ${closed.length} of ${all.length}`);
  console.log(
    `  model size              ${Math.min(...all.map((r) => r.binaries))}\u2013` +
      `${Math.max(...all.map((r) => r.binaries))} binaries, ` +
      `${Math.min(...all.map((r) => r.constraints))}\u2013` +
      `${Math.max(...all.map((r) => r.constraints))} constraints`
  );
  if (closed.length) {
    console.log(
      `  heuristic above optimum ${(100 * mean(closed, "aboveOptimum")).toFixed(1)}% mean, ` +
        `${(100 * Math.max(...closed.map((r) => r.aboveOptimum))).toFixed(1)}% worst`
    );
    console.log(
      `  time to prove           ${mean(closed, "exactSeconds").toFixed(1)} s mean, ` +
        `${Math.max(...closed.map((r) => r.exactSeconds)).toFixed(0)} s worst`
    );
  }
  const bounded = all.filter((r) => !r.proved && r.atMostAboveOptimum !== null);
  if (bounded.length) {
    // Reported as the solver's own progress rather than as a gap figure. The
    // relaxation of this formulation is weak, so on an unfinished run the
    // certified bound is far below the true optimum and a percentage computed
    // from it would be a statement about the relaxation, not the heuristic.
    const better = bounded.filter((r) => r.exact < r.heuristic);
    console.log(
      `  unproved (${bounded.length}): solver beat the heuristic on ` +
        `${better.length}, by ${(100 * mean(better, "heuristicOverExact")).toFixed(1)}% mean`
    );
    console.log(
      `  dual bound              ${(100 * mean(bounded, "boundOfIncumbent")).toFixed(0)}% ` +
        `of the best solution found, too weak to certify a gap`
    );
  }
  console.log(
    `  heuristic cost          ${mean(all, "heuristicMs").toFixed(0)} ms mean, ` +
      `against ${mean(all, "exactSeconds").toFixed(0)} s for the solver`
  );
}

console.log(
  `\nwrote ${rows.length} rows to benchmarks/out/exact.{json,csv} and paper-exact.csv`
);
