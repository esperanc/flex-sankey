/**
 * Worker: solves one mixed-integer program and sends the answer back.
 *
 * A solve is synchronous and can run for a long time, so running it on the
 * page's own thread would freeze the tab. The split is clean because
 * `orderingProgram` is pure: the page builds the model, this worker turns it
 * into numbers, and the page reads them back into an ordering.
 *
 * Only the ordering variables travel back. The crossing indicators are the
 * bulk of the model and the page has no use for them.
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import { loadHighsSolver } from "../src/solver/index.js";

/** @type {Promise<import("../src/layout/ordering-exact.js").LpSolver>|null} */
let loading = null;

self.onmessage = async (/** @type {MessageEvent} */ event) => {
  const { lp, options = {} } = event.data;
  try {
    if (!loading) {
      loading = loadHighsSolver();
      self.postMessage({ type: "loading" });
    }
    const solver = await loading;
    self.postMessage({ type: "solving" });

    const started = performance.now();
    const solution = solver.solve(lp, { output_flag: false, ...options });
    const seconds = (performance.now() - started) / 1000;

    /** @type {Record<string, { Primal: number }>} */
    const columns = {};
    for (const [name, column] of Object.entries(solution.Columns ?? {})) {
      if (name.charCodeAt(0) === 120) columns[name] = { Primal: column.Primal };
    }

    self.postMessage({
      type: "done",
      status: solution.Status,
      objective: solution.ObjectiveValue,
      seconds,
      columns
    });
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : String(error)
    });
  }
};
