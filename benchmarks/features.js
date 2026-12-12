/**
 * Measures the three clutter-reducing design features across the energy suite.
 *
 * The manuscript quotes averages for packing, totalizing nodes and hidden
 * nodes: how far packing cuts the number of drawn boxes, and how far the other
 * two cut crossings and overlap. Those numbers had no script behind them, so a
 * change to the ordering settings could move them without anything saying so.
 * This is that script.
 *
 * Every stage but the design feature under test is held at the settings
 * `libraries.js` uses, so these averages sit on the same protocol as every
 * other number in the benchmark: 40 ordering passes at search seed 1.
 *
 * The four configurations are the four panels of the manuscript's strategies
 * figure, built here from the same helpers `figures.js` uses so the figure and
 * the averages cannot drift apart.
 *
 * Usage: `npm run bench:features`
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
  sankeyGeometricLayout,
  sankeyRenderLayout
} from "../src/layout/index.js";
import { buildScene } from "../src/render/scene.js";
import { measureScene } from "../src/metrics/index.js";
import { randomLcg } from "../src/internal/random.js";
import { addTotalizingNodes } from "../src/data/synthetic.js";
import { energySumNodes } from "../src/data/energy.js";
import { suites } from "./manifest.js";
import { CANVAS } from "./libraries.js";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "datasets");
const outDir = join(here, "out");

/** The benchmark's ordering settings. */
const NSTEPS = 40;
const SEARCH_SEED = 1;

/**
 * The comparison benchmark's canvas, not the strategies figure's. A drawn
 * crossing count depends on the canvas, so measuring here on the canvas every
 * other reported number uses keeps the averages comparable with Table 4. The
 * figure's own panels are drawn at its own size by `figures.js`, and the
 * counts in its captions are of those drawings.
 */
const WIDTH = CANVAS.width;
const HEIGHT = CANVAS.height;

/** Hidden in the fourth configuration, as in the figure. */
const HIDDEN = ["Imp.", "Exp.", "Heat & Waste"];

/**
 * One configuration, measured.
 * @param {object} opts
 * @param {any[]} opts.data
 * @param {string[]} [opts.hidden]
 * @param {boolean} [opts.joinDummies]
 */
function measure({ data, hidden, joinDummies = false }) {
  const layout = sankeyAddDummies(
    sankeyLayers({ links: data, hidden }, { nodeAlign: "center" })
  );
  const ordered = sankeyOrderNodes(layout, {
    nsteps: NSTEPS, random: randomLcg(SEARCH_SEED)
  });
  const geometry = sankeyGeometricLayout(ordered, {
    size: HEIGHT, whitespace: 0.3, joinDummies
  });
  const renderLayout = sankeyRenderLayout(geometry, { length: WIDTH });
  const scene = buildScene(renderLayout, { width: WIDTH, height: HEIGHT });
  const metrics = measureScene(scene, { sampleScale: 2 });
  return {
    // Drawn boxes, not graph nodes: every dummy node from stage 2 is painted
    // as one unless packing has merged it away, which is the whole point of
    // the first comparison.
    boxes: scene.nodes.length,
    crossings: metrics.crossings,
    // Counted topologically as well, so the two definitions can be compared.
    topological: ordered.crossings,
    overlap: 100 * metrics.overlapRatio
  };
}

const energy = suites.find((s) => s.id === "energy");
if (!energy) throw new Error("no energy suite in the manifest");

const CONFIGS = [
  { id: "plain", label: "none" },
  { id: "packed", label: "packed paths" },
  { id: "totalizing", label: "+ totalizing nodes" },
  { id: "hidden", label: "+ hidden nodes" }
];

/** @type {any[]} */
const rows = [];
for (const entry of energy.datasets) {
  const { links } = JSON.parse(
    readFileSync(join(dataDir, `${entry.id}.json`), "utf8")
  );
  const totalized = addTotalizingNodes(links, energySumNodes);
  rows.push({
    dataset: entry.id,
    plain: measure({ data: links }),
    packed: measure({ data: links, joinDummies: true }),
    totalizing: measure({ data: totalized, joinDummies: true }),
    hidden: measure({ data: totalized, hidden: HIDDEN, joinDummies: true })
  });
}

/** @param {string} config @param {string} key */
const mean = (config, key) =>
  rows.reduce((a, r) => a + r[config][key], 0) / rows.length;

console.log(`${rows.length} energy datasets, ${NSTEPS} ordering passes at seed ${SEARCH_SEED}\n`);
console.log("configuration          boxes  crossings  overlap %");
for (const { id, label } of CONFIGS) {
  console.log(
    label.padEnd(22) +
      mean(id, "boxes").toFixed(1).padStart(6) +
      mean(id, "crossings").toFixed(1).padStart(11) +
      mean(id, "overlap").toFixed(2).padStart(11)
  );
}

const drop = (/** @type {string} */ a, /** @type {string} */ b, /** @type {string} */ k) =>
  (100 * (mean(a, k) - mean(b, k))) / mean(a, k);

console.log(
  `\npacking cuts drawn boxes by ${drop("plain", "packed", "boxes").toFixed(0)}%, ` +
    `leaving crossings at ${mean("packed", "crossings").toFixed(1)} against ` +
    `${mean("plain", "crossings").toFixed(1)}`
);
console.log(
  `totalizing nodes cut crossings from ${mean("packed", "crossings").toFixed(0)} to ` +
    `${mean("totalizing", "crossings").toFixed(0)}, ` +
    `${drop("packed", "totalizing", "crossings").toFixed(0)}%`
);
console.log(
  `overlap: ${mean("packed", "overlap").toFixed(1)}% packed, ` +
    `${mean("totalizing", "overlap").toFixed(1)}% totalized, ` +
    `${mean("hidden", "overlap").toFixed(1)}% hidden`
);

// Whether the two crossing definitions agree is a claim the manuscript makes,
// so it is checked here rather than asserted.
const disagree = rows.flatMap((r) =>
  CONFIGS.filter((c) => r[c.id].crossings !== r[c.id].topological).map(
    (c) => `${r.dataset}/${c.id}: ${r[c.id].topological} topological, ${r[c.id].crossings} drawn`
  )
);
console.log(
  disagree.length
    ? `\ntopological and drawn counts differ on ${disagree.length} of ` +
        `${rows.length * CONFIGS.length} configurations:\n  ` + disagree.join("\n  ")
    : `\ntopological and drawn counts agree on all ${rows.length * CONFIGS.length} configurations`
);

mkdirSync(outDir, { recursive: true });
const columns = ["dataset", ...CONFIGS.flatMap((c) =>
  ["boxes", "crossings", "topological", "overlap"].map((k) => `${c.id}_${k}`)
)];
writeFileSync(
  join(outDir, "features.csv"),
  [
    columns.join(","),
    ...rows.map((r) =>
      [
        r.dataset,
        ...CONFIGS.flatMap((c) =>
          ["boxes", "crossings", "topological", "overlap"].map((k) =>
            k === "overlap" ? r[c.id][k].toFixed(3) : r[c.id][k]
          )
        )
      ].join(",")
    )
  ].join("\n") + "\n"
);
console.log(`\nwrote ${rows.length} rows to benchmarks/out/features.csv`);
