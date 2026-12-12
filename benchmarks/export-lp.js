/**
 * Writes the stage-3 ordering problem out as a CPLEX LP file, and reads a
 * solver's answer back in.
 *
 * `sankeyOrderNodesExact` solves the model with whatever solver it is handed,
 * and `flex-sankey/solver` supplies HiGHS. Some readers would rather use a
 * solver they already have, CPLEX or Gurobi among them, either because they
 * hold a licence or because they want to check our optimality claims against
 * an independent implementation. The model is already emitted in CPLEX LP
 * format, which both read natively, so nothing has to be reimplemented. This
 * script exposes that as a command.
 *
 *     node benchmarks/export-lp.js energy-05
 *     node benchmarks/export-lp.js --all
 *
 * writes `out/lp/<dataset>.lp`. Solve it however you like, for example
 *
 *     gurobi_cl ResultFile=energy-05.sol out/lp/energy-05.lp
 *
 * then read the answer back to recover the ordering, not merely the objective:
 *
 *     node benchmarks/export-lp.js energy-05 --solution energy-05.sol
 *
 * which installs the ordering with `applyOrdering`, recounts the crossings
 * from the layout itself rather than trusting the file, and reports whether
 * the result agrees with the objective the solver wrote.
 *
 * The solution reader accepts the plain `name value` form that Gurobi,
 * `glpsol -w` and HiGHS all write, with `#` comments ignored. CPLEX writes XML
 * by default. Either use its `write <file> sol` after setting the solution
 * format to plain text, or convert the XML, which carries the same pairs as
 * `<variable name=... value=.../>` elements.
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  sankeyLayers,
  sankeyAddDummies,
  orderingProgram,
  applyOrdering,
} from "../src/layout/index.js";
import { suites } from "./manifest.js";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "datasets");
const lpDir = join(here, "out", "lp");

const argv = process.argv.slice(2);
const all = argv.includes("--all");
const solutionAt = argv.indexOf("--solution");
const solutionFile = solutionAt === -1 ? null : argv[solutionAt + 1];
// The index holding --solution's own argument, which is not a dataset name.
// -1 when there is no --solution, so that no index is excluded.
const consumed = solutionAt === -1 ? -1 : solutionAt + 1;
const named = argv.filter((a, i) => !a.startsWith("--") && i !== consumed);

/** Every dataset id the benchmark knows about, in suite order. */
const known = suites.flatMap((s) => s.datasets.map((d) => d.id));

if (!all && named.length !== 1) {
  console.error("usage: node benchmarks/export-lp.js <dataset> [--solution <file>]");
  console.error("       node benchmarks/export-lp.js --all");
  console.error(`datasets: ${known.join(", ")}`);
  process.exit(1);
}
if (solutionFile && all) {
  console.error("--solution reads one dataset's answer, so name that dataset rather than --all");
  process.exit(1);
}

/**
 * The layout the model is built from. The same construction `exact.js` and
 * `run.js` use, so an exported model is the one the paper's numbers describe.
 * @param {string} id
 */
function layoutFor(id) {
  if (!known.includes(id)) {
    throw new Error(`unknown dataset ${id}. One of: ${known.join(", ")}`);
  }
  const { links } = JSON.parse(readFileSync(join(dataDir, `${id}.json`), "utf8"));
  return sankeyAddDummies(sankeyLayers({ links }, { nodeAlign: "center" }));
}

/**
 * Parses `name value` lines into the column map `applyOrdering` expects.
 * Blank lines and `#` comments are skipped. Anything that is not two fields
 * is skipped too, which is what lets a Gurobi header through unharmed.
 * @param {string} text
 */
function readSolution(text) {
  /** @type {Record<string, { Primal: number }>} */
  const columns = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length !== 2) continue;
    const value = Number(parts[1]);
    if (!Number.isFinite(value)) continue;
    columns[parts[0]] = { Primal: value };
  }
  return columns;
}

if (solutionFile) {
  const id = named[0];
  const layout = layoutFor(id);
  const program = orderingProgram(layout);
  if (program.trivial) {
    console.log(`${id}: no pair of links can cross, so every order is optimal`);
    process.exit(0);
  }
  const columns = readSolution(readFileSync(solutionFile, "utf8"));
  const found = program.stats.orderVariables;
  const present = Object.keys(columns).length;
  if (!present) {
    throw new Error(`no "name value" pairs found in ${solutionFile}`);
  }
  const solved = applyOrdering(layout, program, columns);

  // Recounted from the ordering rather than read off the solver's objective,
  // so a mangled or truncated solution file shows up as a disagreement here
  // instead of being quietly believed.
  console.log(`${id}: read ${present} columns from ${solutionFile}`);
  console.log(`  ordering variables in the model   ${found}`);
  console.log(`  crossings, recounted from the layout   ${solved.crossings}`);
  const stated = /Objective value\s*=\s*(-?[\d.]+)/i.exec(readFileSync(solutionFile, "utf8"));
  if (stated) {
    const objective = Math.round(Number(stated[1]));
    console.log(`  objective stated in the file           ${objective}`);
    console.log(
      objective === solved.crossings
        ? "  the two agree"
        : "  THE TWO DISAGREE: the solution file does not describe this model"
    );
  }
  process.exit(0);
}

const targets = all ? known : named;
mkdirSync(lpDir, { recursive: true });

console.log("dataset                binaries     rows   bytes  file");
for (const id of targets) {
  const program = orderingProgram(layoutFor(id));
  if (program.trivial) {
    console.log(`${id.padEnd(22)} no pair of links can cross, nothing to solve`);
    continue;
  }
  const file = join(lpDir, `${id}.lp`);
  writeFileSync(file, program.lp);
  console.log(
    `${id.padEnd(22)} ${String(program.stats.binaries).padStart(8)} ` +
      `${String(program.stats.constraints).padStart(8)} ` +
      `${String(Math.round(program.lp.length / 1024) + "K").padStart(7)}  ` +
      `benchmarks/out/lp/${id}.lp`
  );
}
