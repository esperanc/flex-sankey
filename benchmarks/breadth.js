/**
 * How constant is a ribbon's breadth?
 *
 * A reviewer of the paper asked the sharpest possible version of this: if a
 * vertical line meets a ribbon, is the intersection always the same length,
 * or could the middle of a ribbon thin out to something close to a curve?
 *
 * The paper pins the breadth only where a ribbon meets a node face, so the
 * question is fair and the answer has to be measured rather than asserted.
 * Two different quantities are measured here, because they answer two
 * different questions and they do not agree:
 *
 *   - the **vertical section**, the length of the intersection of a vertical
 *     line with the ribbon. This is what the reviewer asked about.
 *   - the **perpendicular breadth**, the distance from a point on one
 *     boundary to the nearer boundary, measured across the ribbon rather than
 *     down the page. This is what "a ribbon of constant breadth" ought to
 *     mean.
 *
 * They differ by the ribbon's lean: a band of constant perpendicular breadth
 * `s` leaning at an angle θ necessarily has a vertical section of `s/cos θ`.
 * So a growing vertical section is not a defect, and the measurement below
 * separates the two so the paper can say which is which.
 *
 * Run with `npm run bench:breadth`.
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { outlinePathPoints } from "../src/paths/outline.js";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "out");

/** The nominal breadth every measurement below is compared against. */
const SIZE = 30;
/** Horizontal gap between the two node faces. */
const RUN = 300;
/** Tangent length, i.e. how curved the ribbon is. */
const TANGENT = 120;

/**
 * Evaluates a cubic Bézier.
 * @param {number[][]} P
 * @param {number} t
 * @returns {number[]}
 */
function bezier(P, t) {
  const m = 1 - t;
  return [
    m * m * m * P[0][0] + 3 * m * m * t * P[1][0] + 3 * m * t * t * P[2][0] + t * t * t * P[3][0],
    m * m * m * P[0][1] + 3 * m * m * t * P[1][1] + 3 * m * t * t * P[2][1] + t * t * t * P[3][1],
  ];
}

/**
 * The y of a boundary at a given x. The boundaries are x-monotone over the
 * range sampled, so bisection on the parameter is safe and exact enough.
 * @param {number[][]} P
 * @param {number} x
 */
function yAt(P, x) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (bezier(P, mid)[0] < x) lo = mid;
    else hi = mid;
  }
  return bezier(P, (lo + hi) / 2)[1];
}

/**
 * Shortest distance from a point to a curve, by dense sampling.
 * @param {number[][]} P
 * @param {number[]} q
 */
function distanceToCurve(P, q) {
  let best = Infinity;
  for (let i = 0; i <= 2000; i++) {
    const p = bezier(P, i / 2000);
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Both breadth measures for one ribbon geometry.
 * @param {Parameters<typeof outlinePathPoints>[0]} spec
 */
function measure(spec) {
  const [c0, c1] = outlinePathPoints(spec);

  // Vertical sections, over the x range where both boundaries are defined.
  const x0 = Math.max(c0[0][0], c1[0][0]);
  const x1 = Math.min(c0[3][0], c1[3][0]);
  let vMin = Infinity;
  let vMax = -Infinity;
  for (let i = 1; i < 100; i++) {
    const x = x0 + ((x1 - x0) * i) / 100;
    const gap = Math.abs(yAt(c1, x) - yAt(c0, x));
    vMin = Math.min(vMin, gap);
    vMax = Math.max(vMax, gap);
  }

  // Perpendicular breadth. The ends are skipped: there the nearest point on
  // the opposite boundary is its endpoint, which measures the end cap rather
  // than the breadth.
  let pMin = Infinity;
  let pMax = -Infinity;
  for (let i = 5; i <= 95; i++) {
    const d = distanceToCurve(c1, bezier(c0, i / 100));
    pMin = Math.min(pMin, d);
    pMax = Math.max(pMax, d);
  }

  return { vMin, vMax, pMin, pMax };
}

const rows = [];
for (const rise of [0, 20, 60, 120, 200, 300]) {
  const a = [0, 0];
  const b = [RUN, rise];
  // Anchored at the node centres, which is the construction the library uses
  // and the one the paper describes. The node centres are offset from the
  // ribbon's own ends, so the reference line genuinely slants.
  const spec = {
    a,
    b,
    at: [TANGENT, 0],
    bt: [-TANGENT, 0],
    size: SIZE,
    maxAngle: 20,
    ap: [0, -40],
    bp: [RUN, rise + 55],
  };
  const { vMin, vMax, pMin, pMax } = measure(spec);
  const lean = (Math.atan2(rise, RUN) * 180) / Math.PI;
  rows.push({
    rise,
    leanDegrees: lean,
    verticalMin: vMin,
    verticalMax: vMax,
    perpendicularMin: pMin,
    perpendicularMax: pMax,
    // What a band of constant perpendicular breadth would have to show.
    verticalPredicted: SIZE / Math.cos((lean * Math.PI) / 180),
  });
}

const pct = (/** @type {number} */ v) => `${(((v - SIZE) / SIZE) * 100).toFixed(1)}%`;

console.log(`ribbon breadth ${SIZE}, run ${RUN}, tangent ${TANGENT}, maxAngle 20\n`);
console.log("lean    vertical section      perpendicular breadth   s/cos(lean)");
for (const r of rows) {
  console.log(
    `${r.leanDegrees.toFixed(1).padStart(4)}°  ` +
      `${r.verticalMin.toFixed(2).padStart(6)} to ${r.verticalMax.toFixed(2).padStart(6)} ` +
      `(${pct(r.verticalMax).padStart(6)})   ` +
      `${r.perpendicularMin.toFixed(2).padStart(6)} to ${r.perpendicularMax.toFixed(2).padStart(6)} ` +
      `(${pct(r.perpendicularMin).padStart(6)})   ` +
      `${r.verticalPredicted.toFixed(2).padStart(6)}`
  );
}

const neverThinner = rows.every((r) => r.verticalMin >= SIZE - 1e-6);
const worstPerp = Math.min(...rows.map((r) => r.perpendicularMin));
const gentle = rows.filter((r) => r.leanDegrees <= 22);
const worstGentlePerp = Math.min(...gentle.map((r) => r.perpendicularMin));

console.log("");
console.log(
  `vertical section never shorter than the nominal breadth: ${neverThinner ? "yes" : "NO"}`
);
console.log(
  `perpendicular breadth at leans up to 22°: never below ` +
    `${worstGentlePerp.toFixed(2)} (${pct(worstGentlePerp)})`
);
console.log(
  `perpendicular breadth at the steepest lean measured (45°): ` +
    `${worstPerp.toFixed(2)} (${pct(worstPerp)})`
);

mkdirSync(outDir, { recursive: true });
writeFileSync(
  join(outDir, "breadth.csv"),
  ["lean,verticalMin,verticalMax,perpendicularMin,perpendicularMax,verticalPredicted"]
    .concat(
      rows.map((r) =>
        [
          r.leanDegrees.toFixed(2),
          r.verticalMin.toFixed(4),
          r.verticalMax.toFixed(4),
          r.perpendicularMin.toFixed(4),
          r.perpendicularMax.toFixed(4),
          r.verticalPredicted.toFixed(4),
        ].join(",")
      )
    )
    .join("\n") + "\n"
);
console.log(`\nwrote ${rows.length} rows to out/breadth.csv`);
