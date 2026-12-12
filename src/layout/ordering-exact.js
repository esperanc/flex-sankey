/**
 * Stage 3, solved exactly.
 *
 * `sankeyOrderNodes` reduces crossings with a median sweep and simulated
 * annealing. This module replaces that stage with a mixed-integer program and
 * hands it to a solver, which answers the question the heuristic cannot: how
 * far from optimal is the layout?
 *
 * The formulation is the standard linear-ordering model for layered crossing
 * minimisation. One binary `x` per pair of nodes in a layer says which comes
 * first, triples are tied together by transitivity so the variables describe a
 * total order, and one binary per pair of links records whether they cross.
 *
 * ```
 *   minimise  sum of crossing variables
 *   s.t.      0 <= x_ij + x_jk - x_ik <= 1          for i < j < k in a layer
 *             c   >= |x_ac - x_bd|                   links a->b and c->d
 *             c   >= 1 - |x_ac - x_bd|               links a->d and c->b
 * ```
 *
 * Building the program and solving it are kept apart on purpose.
 * `orderingProgram` is pure, needs no solver, and emits CPLEX LP text, so the
 * same model can be written to a file and given to any solver that reads it.
 * `sankeyOrderNodesExact` is the drop-in stage, and takes an already-loaded
 * solver rather than importing one, which keeps the library free of runtime
 * dependencies. See `solver/` for loading HiGHS.
 *
 * Crossings are counted by `layout/crossings`, the same module the heuristic
 * uses, so the two stages are directly comparable.
 *
 * @module layout/ordering-exact
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import { layerNeighbours, sankeyCountCrossings } from "./crossings.js";
import { sankeyOrderLayoutLinks } from "./ordering.js";

/**
 * @typedef {import("./dummies.js").NavigableLayout} NavigableLayout
 * @typedef {import("./layers.js").SankeyNode} SankeyNode
 */

/**
 * A solver able to read CPLEX LP text.
 *
 * This is the shape of a loaded `highs` instance, but nothing here is specific
 * to HiGHS: anything with a matching `solve` will do.
 *
 * @typedef {object} LpSolver
 * @property {(lp: string, options?: Record<string, unknown>) => LpSolution} solve
 */

/**
 * @typedef {object} LpSolution
 * @property {string} Status One of HiGHS's model-status strings. `"Optimal"`
 *   is the only one that proves optimality; `"Time limit reached"` still
 *   carries the best solution found.
 * @property {number} ObjectiveValue
 * @property {Record<string, { Primal: number }>} Columns Keyed by variable name.
 * @property {number} [PrimalBound] The best objective value found, when the
 *   solver reports one. The same figure as `ObjectiveValue`, read from the
 *   log rather than the result.
 * @property {number} [DualBound] The best lower bound proved, when the solver
 *   reports one. HiGHS prints it rather than returning it, so it is present
 *   only for a solver loaded with `{ captureLog: true }`.
 * @property {number} [Gap] Relative gap between the two bounds, as a fraction.
 * @property {string[]} [Log] The solver's own output, when captured.
 */

/**
 * @typedef {object} OrderingProgram
 * @property {string} lp The model as CPLEX LP text, ready for any solver.
 * @property {boolean} trivial True when the layout admits no crossing at all,
 *   in which case there is nothing to solve and `lp` is empty.
 * @property {ProgramStats} stats
 * @property {(columns: Record<string, { Primal: number }>) => SankeyNode[][]} order
 *   Turns a solved column set into one array of nodes per layer, hidden nodes
 *   back in the positions they held.
 */

/**
 * @typedef {object} ProgramStats
 * @property {number} binaries Total binary variables.
 * @property {number} orderVariables Of those, the pairwise-order variables.
 * @property {number} crossingVariables Of those, the crossing indicators.
 * @property {number} constraints Rows in the model.
 * @property {number} fixed Order variables pinned by a `rank` constraint.
 */

/** Wrap a long LP expression so no single line grows unmanageable. */
const WRAP = 160;

/**
 * Builds the mixed-integer program for stage 3.
 *
 * Pure: it neither solves anything nor touches `layout`.
 *
 * @param {NavigableLayout} layout Typically the result of `sankeyAddDummies`.
 * @param {object} [options]
 * @param {number|null} [options.upperBound=null] A crossing count already
 *   known to be achievable, usually from a heuristic run. Added as a
 *   constraint, which cannot cut off the optimum because the optimum is at
 *   least as good. It is not reliably a speed-up: on the energy datasets the
 *   extra dense row costs more than the pruning saves. Measure before using it.
 * @returns {OrderingProgram}
 */
export function orderingProgram(layout, { upperBound = null } = {}) {
  if (typeof layout.nextNode !== "function") {
    throw new TypeError(
      "orderingProgram needs a navigable layout: run sankeyAddDummies first"
    );
  }

  const { outgoingNodes } = layerNeighbours(layout);
  const layers = layout.layers;

  // Hidden nodes carry no visible link, so their position cannot affect the
  // objective. Leaving them out of the model removes variables that would only
  // slow the solver down; they go back into the slots they already occupy.
  const free = layers.map((layer) => layer.filter((node) => !node.hidden));
  /** @type {Map<SankeyNode, number>[]} */
  const indexIn = free.map((layer) => new Map(layer.map((n, i) => [n, i])));

  /** @type {string[]} */
  const objective = [];
  /** @type {string[]} */
  const rows = [];
  /** @type {string[]} */
  const binaries = [];
  /** @type {string[]} */
  const bounds = [];

  // ---------------------------------------------------------------- order

  // x[l][i * n + j], for i < j, is 1 when node i precedes node j in layer l.
  /** @type {string[][]} */
  const xOf = [];
  let fixed = 0;
  let nextX = 0;

  free.forEach((layer, l) => {
    const n = layer.length;
    /** @type {string[]} */
    const table = new Array(n * n);
    xOf[l] = table;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const name = `x${nextX++}`;
        table[i * n + j] = name;
        // A node given an explicit rank keeps its place relative to the other
        // ranked nodes, exactly as the heuristic's rankSort enforces. A pinned
        // variable is left out of the Binaries section: a section entry there
        // would reset its bounds to the full [0, 1] and undo the pin.
        const ri = layer[i].rank;
        const rj = layer[j].rank;
        if (ri !== undefined && rj !== undefined && ri !== rj) {
          bounds.push(` ${name} = ${ri < rj ? 1 : 0}`);
          fixed++;
        } else {
          binaries.push(name);
        }
      }
    }
    // Transitivity. Without it the variables need not describe any order.
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        for (let k = j + 1; k < n; k++) {
          const ij = table[i * n + j];
          const jk = table[j * n + k];
          const ik = table[i * n + k];
          rows.push(` ${ij} + ${jk} - ${ik} <= 1`);
          rows.push(` ${ij} + ${jk} - ${ik} >= 0`);
        }
      }
    }
  });

  // ------------------------------------------------------------ crossings

  let nextC = 0;

  for (let l = 0; l + 1 < layers.length; l++) {
    const nL = free[l].length;
    const nR = free[l + 1].length;
    if (nL < 2 || nR < 2) continue;

    // Every visible link of unit span across this gap, as a pair of indices.
    /** @type {[number, number][]} */
    const edges = [];
    for (const node of free[l]) {
      const a = indexIn[l].get(node);
      if (a === undefined) continue;
      for (const other of outgoingNodes.get(node) ?? []) {
        const b = indexIn[l + 1].get(other);
        if (b !== undefined) edges.push([a, b]);
      }
    }

    // Two links cross when their endpoints sit in opposite orders. Grouping
    // the link pairs by the two node pairs they involve collapses parallel
    // links into a weight, so a bundle of ten ribbons costs one variable
    // rather than forty-five.
    //
    // For left pair A < C and right pair B < D there are two families:
    // (A->B, C->D) crosses when A and C are ordered unlike B and D, and
    // (A->D, C->B) crosses when they are ordered alike. Exactly one family
    // crosses in any given order, so both carry a weight and neither needs the
    // other to be correct.
    /** @type {Map<string, [number, number]>} */
    const weight = new Map();
    for (let p = 0; p < edges.length; p++) {
      const [a1, b1] = edges[p];
      for (let q = p + 1; q < edges.length; q++) {
        const [a2, b2] = edges[q];
        if (a1 === a2 || b1 === b2) continue;
        const flip = a1 > a2;
        const A = flip ? a2 : a1;
        const C = flip ? a1 : a2;
        const pA = flip ? b2 : b1; // partner of the earlier left node
        const pC = flip ? b1 : b2;
        const B = pA < pC ? pA : pC;
        const D = pA < pC ? pC : pA;
        const unlike = pA > pC ? 1 : 0; // 1 = the (A->D, C->B) family
        const key = `${A}_${C}_${B}_${D}`;
        let w = weight.get(key);
        if (!w) weight.set(key, (w = [0, 0]));
        w[unlike]++;
      }
    }

    for (const [key, [wLike, wUnlike]] of weight) {
      const [A, C, B, D] = key.split("_").map(Number);
      const xac = xOf[l][A * nL + C];
      const xbd = xOf[l + 1][B * nR + D];
      // (A->B, C->D): crosses when exactly one of x_ac, x_bd is 1.
      if (wLike > 0) {
        const c = `c${nextC++}`;
        binaries.push(c);
        objective.push(wLike === 1 ? `+ ${c}` : `+ ${wLike} ${c}`);
        rows.push(` ${c} - ${xac} + ${xbd} >= 0`);
        rows.push(` ${c} + ${xac} - ${xbd} >= 0`);
      }
      // (A->D, C->B): crosses when x_ac and x_bd agree.
      if (wUnlike > 0) {
        const c = `c${nextC++}`;
        binaries.push(c);
        objective.push(wUnlike === 1 ? `+ ${c}` : `+ ${wUnlike} ${c}`);
        rows.push(` ${c} - ${xac} - ${xbd} >= -1`);
        rows.push(` ${c} + ${xac} + ${xbd} >= 1`);
      }
    }
  }

  /**
   * Reads a solved column set back into one node array per layer.
   *
   * A node's position is the number of nodes that precede it, which the
   * transitivity constraints guarantee to be a permutation.
   *
   * @param {Record<string, { Primal: number }>} columns
   * @returns {SankeyNode[][]}
   */
  const order = (columns) => {
    /** @param {string} name */
    const on = (name) => (columns[name]?.Primal ?? 0) > 0.5;
    return layers.map((layer, l) => {
      const nodes = free[l];
      const n = nodes.length;
      const before = nodes.map((_, i) => {
        let count = 0;
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          const earlier = j < i ? on(xOf[l][j * n + i]) : !on(xOf[l][i * n + j]);
          if (earlier) count++;
        }
        return count;
      });
      const sorted = nodes
        .map((node, i) => ({ node, at: before[i], i }))
        .sort((a, b) => a.at - b.at || a.i - b.i)
        .map((e) => e.node);
      // Put the hidden nodes back where they were.
      const out = layer.slice();
      let k = 0;
      for (let i = 0; i < out.length; i++) {
        if (!out[i].hidden) out[i] = sorted[k++];
      }
      return out;
    });
  };

  const stats = {
    binaries: binaries.length,
    orderVariables: nextX,
    crossingVariables: nextC,
    constraints: rows.length + (upperBound === null || nextC === 0 ? 0 : 1),
    fixed
  };

  if (nextC === 0) {
    return { lp: "", trivial: true, stats, order };
  }

  if (upperBound !== null) {
    rows.push(` ${wrap(objective)} <= ${upperBound}`);
  }

  const lp = [
    "Minimize",
    ` obj: ${wrap(objective)}`,
    "Subject To",
    ...rows,
    ...(bounds.length ? ["Bounds", ...bounds] : []),
    "Binaries",
    ` ${wrap(binaries)}`,
    "End",
    ""
  ].join("\n");

  return { lp, trivial: false, stats, order };
}

/**
 * Installs a solved ordering into a layout.
 *
 * The companion to `orderingProgram` for callers that run the solver
 * themselves, which is what a page does when it sends the model to a worker.
 * It reorders the layers, re-sorts each node's links to match, and recounts
 * the crossings, so the layout is in exactly the state the next stage expects.
 *
 * @param {NavigableLayout} layout The same layout the program was built from.
 * @param {OrderingProgram} program
 * @param {Record<string, { Primal: number }>} columns The solver's columns.
 *   Only the ordering variables are read, so a worker may send back those
 *   alone.
 * @returns {NavigableLayout & { crossings: number }}
 */
export function applyOrdering(layout, program, columns) {
  layout.layers = program.order(columns);
  sankeyOrderLayoutLinks(layout);
  return Object.assign(layout, { crossings: sankeyCountCrossings(layout) });
}

/**
 * Joins terms into wrapped LP lines.
 * @param {string[]} terms
 */
function wrap(terms) {
  /** @type {string[]} */
  const lines = [];
  let line = "";
  for (const term of terms) {
    if (line.length + term.length + 1 > WRAP) {
      lines.push(line);
      line = "";
    }
    line += (line ? " " : "") + term;
  }
  if (line) lines.push(line);
  return lines.join("\n ");
}

/**
 * @typedef {object} ExactReport
 * @property {string} status The solver's model status. `"Optimal"` means the
 *   crossing count is provably the least achievable; any other value means the
 *   solve stopped early and the layout is merely the best found.
 * @property {boolean} proved Convenience for `status === "Optimal"`.
 * @property {number} seconds Wall-clock time spent in the solver.
 * @property {number|null} bound A proved lower bound on the crossing count:
 *   no ordering of these nodes has fewer. Equal to `crossings` when the run
 *   proved optimality. `null` when the solver reported no bound, which is the
 *   case unless it was loaded with `{ captureLog: true }`.
 * @property {number|null} gap Relative distance between `crossings` and
 *   `bound`, as the solver computed it. `0` when optimality was proved.
 * @property {ProgramStats} stats Model size.
 */

/**
 * Orders nodes within layers by solving the crossing-minimisation program.
 *
 * A drop-in alternative to `sankeyOrderNodes`: same input, same mutation of
 * `layout`, same `crossings` and `history` on the way out, plus an `exact`
 * report saying whether optimality was actually proved.
 *
 * The solver is passed in rather than imported, so the library keeps no
 * runtime dependency. `loadHighsSolver` from `flex-sankey/solver` produces one.
 *
 * @param {NavigableLayout} layout
 * @param {object} options
 * @param {LpSolver} options.solver A loaded solver, e.g. from `loadHighsSolver()`.
 * @param {number|null} [options.timeLimit=10] Seconds before the solver gives
 *   up and returns its best solution. `null` removes the limit, which is what
 *   a reproducible benchmark wants and what an interactive page does not.
 * @param {number|null} [options.upperBound=null] A crossing count known to be
 *   achievable, from a previous heuristic run.
 * @param {Record<string, unknown>} [options.solverOptions] Passed through to
 *   the solver, overriding anything set here.
 * @returns {NavigableLayout & {
 *   crossings: number,
 *   history: { steps: number, crossings: number }[],
 *   exact: ExactReport
 * }}
 */
export function sankeyOrderNodesExact(
  layout,
  { solver, timeLimit = 10, upperBound = null, solverOptions = {} } = /** @type {any} */ ({})
) {
  if (!solver || typeof solver.solve !== "function") {
    throw new TypeError(
      "sankeyOrderNodesExact needs a solver: await loadHighsSolver() and pass it as { solver }"
    );
  }

  const before = sankeyCountCrossings(layout);
  const program = orderingProgram(layout, { upperBound });

  // No pair of links can cross, so every order is optimal and the solver has
  // nothing to decide.
  if (program.trivial) {
    sankeyOrderLayoutLinks(layout);
    return Object.assign(layout, {
      crossings: before,
      history: [{ steps: 0, crossings: before }],
      exact: {
        status: "Optimal",
        proved: true,
        seconds: 0,
        bound: before,
        gap: 0,
        stats: program.stats
      }
    });
  }

  const started = Date.now();
  const solution = solver.solve(program.lp, {
    output_flag: false,
    ...(timeLimit === null ? {} : { time_limit: timeLimit }),
    ...solverOptions
  });
  const seconds = (Date.now() - started) / 1000;

  const usable =
    solution.Columns &&
    solution.Status !== "Infeasible" &&
    solution.Status !== "Model error" &&
    solution.Status !== "Load error";

  // Recounted rather than read off the objective, so the reported figure comes
  // from the same code as every other crossing count in the library.
  if (usable) {
    applyOrdering(layout, program, solution.Columns);
  } else {
    sankeyOrderLayoutLinks(layout);
  }
  const crossings = sankeyCountCrossings(layout);

  return Object.assign(layout, {
    crossings,
    history: [
      { steps: 0, crossings: before },
      { steps: 1, crossings }
    ],
    exact: {
      status: solution.Status,
      proved: solution.Status === "Optimal",
      seconds,
      // A proved run needs no log to know its own bound. Otherwise the dual
      // bound is whatever the solver reported, and null when it reported
      // none, which is the case unless the solver captures its log.
      bound: solution.Status === "Optimal"
        ? crossings
        : (typeof solution.DualBound === "number"
            ? Math.ceil(solution.DualBound - 1e-9)
            : null),
      gap: solution.Status === "Optimal"
        ? 0
        : (typeof solution.Gap === "number" ? solution.Gap : null),
      stats: program.stats
    }
  });
}
