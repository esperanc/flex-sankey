/**
 * Where does stage 3's quadratic term actually bite?
 *
 * The paper states that the cost of the pipeline is concentrated in stage 3,
 * because crossings across a layer boundary are counted by comparing every
 * pair of links that cross it. A reviewer asked the obvious follow-up: at
 * what size does that start to matter? This answers it by timing stage 3 on
 * synthetic layered graphs of increasing density.
 *
 * The controlling quantity is not the node count but the number of links
 * crossing one layer boundary, so that is what varies here while the number
 * of layers is held fixed.
 *
 * Run with `npm run bench:scaling`.
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { sankeyLayers, sankeyAddDummies, sankeyOrderNodes } from "../src/layout/index.js";
import { randomLcg } from "../src/internal/random.js";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "out");

/** Layers in every generated graph. Four boundaries. */
const LAYERS = 5;
/** Out-degree of every node, so links per boundary is `perLayer * DEGREE`. */
const DEGREE = 3;
/** The benchmark's ordering protocol, so these times are comparable. */
const NSTEPS = 40;

/**
 * A layered graph of `perLayer` nodes per layer, each linked to `DEGREE`
 * randomly chosen nodes in the next layer.
 * @param {number} perLayer
 * @param {() => number} rnd
 */
function build(perLayer, rnd) {
  const links = [];
  for (let l = 0; l < LAYERS - 1; l++) {
    for (let i = 0; i < perLayer; i++) {
      for (let d = 0; d < DEGREE; d++) {
        links.push({
          source: `n${l}_${i}`,
          target: `n${l + 1}_${Math.floor(rnd() * perLayer)}`,
          value: 1 + Math.floor(rnd() * 9),
        });
      }
    }
  }
  return links;
}

const rows = [];
for (const perLayer of [8, 16, 24, 32, 48, 64, 96, 128]) {
  const links = build(perLayer, randomLcg(1));
  const layout = sankeyAddDummies(sankeyLayers({ links }, { nodeAlign: "center" }));
  const started = performance.now();
  sankeyOrderNodes(layout, { nsteps: NSTEPS, random: randomLcg(1) });
  const ms = performance.now() - started;
  rows.push({
    linksPerBoundary: perLayer * DEGREE,
    nodes: perLayer * LAYERS,
    links: links.length,
    ms,
  });
}

console.log(`stage 3 only, ${LAYERS} layers, out-degree ${DEGREE}, ${NSTEPS} passes\n`);
console.log("links/boundary  nodes  links        ms   vs previous");
for (const [i, r] of rows.entries()) {
  // A quadratic cost quadruples when the boundary width doubles. Printing the
  // ratio against the previous row makes that visible without a fit.
  const prev = rows[i - 1];
  const ratio =
    prev && Math.abs(r.linksPerBoundary / prev.linksPerBoundary - 2) < 0.01
      ? `${(r.ms / prev.ms).toFixed(1)}x for 2x width`
      : "";
  console.log(
    String(r.linksPerBoundary).padStart(14),
    String(r.nodes).padStart(6),
    String(r.links).padStart(6),
    r.ms.toFixed(0).padStart(9),
    "  " + ratio
  );
}

const first = rows.find((r) => r.ms >= 1000);
console.log(
  first
    ? `\nstage 3 first exceeds one second at ${first.linksPerBoundary} links across a boundary`
    : "\nstage 3 stayed under one second at every size measured"
);

mkdirSync(outDir, { recursive: true });
writeFileSync(
  join(outDir, "scaling.csv"),
  ["linksPerBoundary,nodes,links,ms"]
    .concat(rows.map((r) => [r.linksPerBoundary, r.nodes, r.links, r.ms.toFixed(1)].join(",")))
    .join("\n") + "\n"
);
console.log(`wrote ${rows.length} rows to out/scaling.csv`);
