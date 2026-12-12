/**
 * Renders the exact-against-heuristic results as two figures.
 *
 * `exact-crossings.svg` sets the heuristic's answer beside the proved optimum
 * on every dataset that closed, so the price of the heuristic is readable
 * directly. Where the solve did not close, the proved lower bound is drawn
 * instead and marked as a bound rather than a result.
 *
 * `exact-cost.svg` plots time against model size on a log scale. It is the
 * figure that says where the exact stage stops being usable: the energy
 * instances close in minutes, the layered ones do not close at all.
 *
 * Reads `out/exact.json`, written by `npm run bench:exact`.
 *
 * Usage: `npm run bench:exact:charts`
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");

const COLORS = {
  heuristic: "#8c2d1e",
  best: "#c98a7d",
  exact: "#2c4b7c",
  bound: "#8fa6c4",
  grid: "#e5e5e5",
  axis: "#333",
  muted: "#555"
};

/** @param {string} s */
const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The axis label for a dataset: the suite prefix carries no information inside
 * a panel, and the published instance needs a short name to fit beside the ten
 * matrix instances.
 * @param {string} dataset
 */
const tickLabel = (dataset) =>
  dataset === "real-uk-energy-2050" ? "UK 2050" : dataset.replace(/^[a-z]+-/, "");

/**
 * Rounds up to the next "nice" axis bound. Same rule as `charts.js`, so the
 * two sets of figures share an axis style.
 * @param {number} max
 */
function niceCeiling(max) {
  if (!(max > 0)) return 1;
  const magnitude = Math.pow(10, Math.floor(Math.log10(max)));
  const normalized = max / magnitude;
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10].find((s) => normalized <= s) ?? 10;
  return step * magnitude;
}

/**
 * Crossings: heuristic, best of the search seeds, and the optimum.
 *
 * The third bar is the proved optimum where the solve closed and the proved
 * lower bound where it did not. The two are drawn in different colours and
 * the caption says which is which, because conflating them would overstate
 * the result.
 *
 * @param {any[]} rows
 * @returns {string}
 */
function crossingsChart(rows) {
  const width = 780;
  const height = 300;
  const margin = { top: 50, right: 12, bottom: 58, left: 62 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;

  const series = [
    { key: "heuristic", label: "heuristic, one seed", color: COLORS.heuristic },
    { key: "heuristicBest", label: "heuristic, best of 10 seeds", color: COLORS.best },
    { key: "exact", label: "solver", color: COLORS.exact }
  ];

  const top = niceCeiling(
    Math.max(...rows.flatMap((r) => series.map((s) => r[s.key])))
  );
  const groupW = plotW / rows.length;
  const barW = (groupW * 0.8) / series.length;

  const out = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
  );
  out.push(
    `<text x="${margin.left}" y="17" font-family="sans-serif" font-size="13" font-weight="600">Crossings: heuristic against an exact solve</text>`
  );

  let lx = margin.left;
  series.forEach((s, i) => {
    out.push(`<rect x="${lx}" y="27" width="10" height="10" fill="${s.color}"/>`);
    out.push(
      `<text x="${lx + 14}" y="36" font-family="sans-serif" font-size="10" fill="#333">${i + 1}. ${esc(s.label)}</text>`
    );
    lx += 30 + s.label.length * 5.6;
  });
  // Only legend the bound colour when a bar actually uses it. On a panel where
  // every run closed, an unused swatch invites the reader to hunt for it.
  if (rows.some((r) => !r.proved)) {
    out.push(
      `<rect x="${lx}" y="27" width="10" height="10" fill="${COLORS.bound}"/>`
    );
    out.push(
      `<text x="${lx + 14}" y="36" font-family="sans-serif" font-size="10" fill="#333">lower bound only</text>`
    );
  }

  for (let i = 0; i <= 4; i++) {
    const v = (top * i) / 4;
    const y = margin.top + plotH - (plotH * i) / 4;
    out.push(
      `<line x1="${margin.left}" y1="${y.toFixed(1)}" x2="${margin.left + plotW}" y2="${y.toFixed(1)}" stroke="${COLORS.grid}"/>`
    );
    out.push(
      `<text x="${margin.left - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-family="sans-serif" font-size="10" fill="${COLORS.muted}">${v.toFixed(0)}</text>`
    );
  }

  rows.forEach((row, di) => {
    const x0 = margin.left + di * groupW + groupW * 0.1;
    series.forEach((s, si) => {
      // The solver's bar is the optimum when proved, the lower bound when not,
      // and is coloured to say which.
      const value = s.key === "exact" && !row.proved ? (row.lowerBound ?? 0) : row[s.key];
      const color = s.key === "exact" && !row.proved ? COLORS.bound : s.color;
      const h = (value / top) * plotH;
      const x = x0 + si * barW;
      const y = margin.top + plotH - h;
      out.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(barW * 0.86).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" fill="${color}"/>`
      );
      // An unproved bound is a floor, not a value: the arrow says the true
      // optimum lies somewhere above it.
      if (s.key === "exact" && !row.proved && value > 0) {
        const cx = x + (barW * 0.86) / 2;
        out.push(
          `<path d="M${cx.toFixed(1)},${(y - 3).toFixed(1)} l0,-7 m-3,3 l3,-3 l3,3" stroke="${COLORS.exact}" stroke-width="1.2" fill="none"/>`
        );
      }
    });
    out.push(
      `<text x="${(margin.left + di * groupW + groupW / 2).toFixed(1)}" y="${margin.top + plotH + 15}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#333">${esc(tickLabel(row.dataset))}</text>`
    );
  });

  out.push(
    `<line x1="${margin.left}" y1="${margin.top + plotH}" x2="${margin.left + plotW}" y2="${margin.top + plotH}" stroke="${COLORS.axis}"/>`
  );

  const closed = rows.filter((r) => r.proved);
  const meanGap = closed.length
    ? (100 * closed.reduce((a, r) => a + r.aboveOptimum, 0)) / closed.length
    : 0;
  out.push(
    `<text x="${(margin.left + plotW / 2).toFixed(1)}" y="${height - 24}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="${COLORS.muted}">datasets</text>`
  );
  out.push(
    `<text x="${margin.left}" y="${height - 8}" font-family="sans-serif" font-size="10" fill="${COLORS.muted}">` +
      `${closed.length} of ${rows.length} proved optimal; on those the heuristic is ` +
      `<tspan font-weight="600">${meanGap.toFixed(1)}%</tspan> above the optimum on average</text>`
  );

  out.push("</svg>");
  return out.join("");
}

/**
 * The 1-2-5 ticks of a log axis that fall inside [lo, hi].
 * @param {number} lo
 * @param {number} hi
 * @returns {number[]}
 */
function logTicks(lo, hi) {
  const ticks = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
    for (const m of [1, 2, 5]) {
      const v = m * Math.pow(10, e);
      if (v >= lo && v <= hi) ticks.push(v);
    }
  }
  return ticks;
}

/**
 * Tick values for a logarithmic time axis. A 1-2-5 ladder would put ticks at
 * 100 s and 500 s, which print as "1.7 min" and "8.3 min" and read as noise.
 * These are round durations that happen to be spaced close enough to evenly
 * on a log scale.
 * @param {number} lo
 * @param {number} hi
 * @returns {number[]}
 */
const timeTicks = (lo, hi) =>
  [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600].filter((v) => v >= lo && v <= hi);

/**
 * A duration in the largest unit that keeps it readable.
 * @param {number} seconds
 */
function duration(seconds) {
  if (seconds < 60) return `${seconds} s`;
  const minutes = seconds / 60;
  return `${minutes % 1 ? minutes.toFixed(1) : minutes} min`;
}

/**
 * Time against model size, log-log.
 *
 * A run that hit its time limit is drawn hollow with an upward tick: all that
 * is known is that it needed more than the limit.
 *
 * @param {any[]} rows
 * @returns {string}
 */
function costChart(rows) {
  const width = 780;
  const height = 320;
  const margin = { top: 46, right: 16, bottom: 56, left: 64 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;

  const suiteColor = /** @type {Record<string, string>} */ ({
    energy: "#8c2d1e",
    real: "#1f7a4d",
    layered: "#2c4b7c"
  });

  const xs = rows.map((r) => r.binaries);
  const ys = rows.map((r) => Math.max(r.exactSeconds, 0.01));
  // Padding the data beats snapping to whole decades here: the models span
  // well under two decades, and a 100-to-10,000 axis would spend half its
  // width on empty space and squeeze the layered cluster into a blot.
  const xMin = Math.min(...xs) / 1.3;
  const xMax = Math.max(...xs) * 1.3;
  const yMin = Math.min(...ys) / 1.6;
  const yMax = Math.max(...ys) * 1.6;

  const px = (/** @type {number} */ v) =>
    margin.left +
    ((Math.log10(v) - Math.log10(xMin)) / (Math.log10(xMax) - Math.log10(xMin))) * plotW;
  const py = (/** @type {number} */ v) =>
    margin.top +
    plotH -
    ((Math.log10(v) - Math.log10(yMin)) / (Math.log10(yMax) - Math.log10(yMin))) * plotH;

  const out = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
  );
  out.push(
    `<text x="${margin.left}" y="17" font-family="sans-serif" font-size="13" font-weight="600">Cost of an exact solve against model size</text>`
  );

  let lx = margin.left;
  for (const [suite, color] of Object.entries(suiteColor)) {
    if (!rows.some((r) => r.suite === suite)) continue;
    out.push(`<circle cx="${lx + 4}" cy="32" r="4" fill="${color}"/>`);
    out.push(
      `<text x="${lx + 13}" y="36" font-family="sans-serif" font-size="10" fill="#333">${esc(suite)}</text>`
    );
    lx += 30 + suite.length * 6;
  }
  if (rows.some((r) => !r.proved)) {
    out.push(
      `<line x1="${lx + 4}" y1="38" x2="${lx + 4}" y2="25" stroke="#555" stroke-width="1" stroke-opacity="0.5"/>`
    );
    out.push(
      `<circle cx="${lx + 4}" cy="34" r="4" fill="#fff" stroke="#555" stroke-width="1.3"/>`
    );
    out.push(
      `<text x="${lx + 13}" y="36" font-family="sans-serif" font-size="10" fill="#333">stopped at the time limit, so the true cost is higher</text>`
    );
  }

  for (const v of timeTicks(yMin, yMax)) {
    const y = py(v);
    out.push(
      `<line x1="${margin.left}" y1="${y.toFixed(1)}" x2="${margin.left + plotW}" y2="${y.toFixed(1)}" stroke="${COLORS.grid}"/>`
    );
    out.push(
      `<text x="${margin.left - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-family="sans-serif" font-size="10" fill="${COLORS.muted}">${duration(v)}</text>`
    );
  }
  for (const v of logTicks(xMin, xMax)) {
    const x = px(v);
    out.push(
      `<line x1="${x.toFixed(1)}" y1="${margin.top}" x2="${x.toFixed(1)}" y2="${margin.top + plotH}" stroke="${COLORS.grid}"/>`
    );
    // The outermost labels are anchored inward so they cannot run off the
    // figure when the padded domain puts a tick near an edge.
    const edge = x < margin.left + 20 ? "start" : x > margin.left + plotW - 20 ? "end" : "middle";
    out.push(
      `<text x="${x.toFixed(1)}" y="${margin.top + plotH + 15}" text-anchor="${edge}" font-family="sans-serif" font-size="10" fill="${COLORS.muted}">${v.toLocaleString()}</text>`
    );
  }

  for (const row of rows) {
    const x = px(row.binaries);
    const y = py(Math.max(row.exactSeconds, 0.01));
    const color = suiteColor[row.suite] ?? "#555";
    if (row.proved) {
      out.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="${color}" fill-opacity="0.85"/>`);
    } else {
      // The marker is a floor, not a measurement: the run was stopped, so the
      // time it would have needed lies somewhere above. A ray to the top of
      // the plot says that, and ten of them overlapping read as one band
      // rather than as a smudge of arrowheads.
      out.push(
        `<line x1="${x.toFixed(1)}" y1="${(y - 6).toFixed(1)}" x2="${x.toFixed(1)}" y2="${margin.top}" stroke="${color}" stroke-width="1" stroke-opacity="0.3"/>`
      );
      out.push(
        `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="#fff" stroke="${color}" stroke-width="1.4"/>`
      );
    }
  }

  out.push(
    `<line x1="${margin.left}" y1="${margin.top + plotH}" x2="${margin.left + plotW}" y2="${margin.top + plotH}" stroke="${COLORS.axis}"/>`
  );
  out.push(
    `<line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${margin.top + plotH}" stroke="${COLORS.axis}"/>`
  );
  out.push(
    `<text x="${(margin.left + plotW / 2).toFixed(1)}" y="${height - 22}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="${COLORS.muted}">binary variables in the model</text>`
  );
  // Read the heuristic's worst case off the data rather than quoting a figure
  // that a later sweep could falsify.
  const worstHeuristic = Math.max(...rows.map((r) => r.heuristicMs));
  const heuristicText =
    worstHeuristic < 1000
      ? `under ${(Math.ceil(worstHeuristic / 50) * 50) / 1000} s`
      : `under ${Math.ceil(worstHeuristic / 1000)} s`;
  out.push(
    `<text x="${margin.left}" y="${height - 6}" font-family="sans-serif" font-size="10" fill="${COLORS.muted}">` +
      `the heuristic answers every one of these in ${heuristicText}</text>`
  );

  out.push("</svg>");
  return out.join("");
}

// --- main ------------------------------------------------------------------

mkdirSync(outDir, { recursive: true });
const { rows } = JSON.parse(readFileSync(join(outDir, "exact.json"), "utf8"));
if (!rows.length) throw new Error("no rows in out/exact.json: run npm run bench:exact");

// The crossings figure is about the gap between the heuristic and the optimum,
// so it draws the instances where the optimum is known. Putting a dataset whose
// solve ran out of time beside them would invite reading a bound as a result,
// and on the layered suite the bound is far too weak to carry that reading.
const closed = rows.filter((/** @type {any} */ r) => r.proved);
writeFileSync(
  join(outDir, "exact-crossings.svg"),
  crossingsChart(closed.length ? closed : rows)
);
writeFileSync(join(outDir, "exact-cost.svg"), costChart(rows));

console.log("wrote exact-crossings.svg and exact-cost.svg to benchmarks/out/");
