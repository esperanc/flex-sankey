/**
 * Loading a mixed-integer solver for the exact ordering stage.
 *
 * The library itself has no runtime dependency, and nothing in `src/layout`
 * imports a solver: `sankeyOrderNodesExact` takes one as an argument. This
 * module is the optional convenience that produces one, and it is the only
 * place in the package that knows the name `highs`.
 *
 * In Node, install the solver alongside the library:
 *
 * ```sh
 * npm install highs
 * ```
 *
 * In a browser with no build step there is nothing to install: the default
 * falls back to the published build on jsDelivr, which also serves the
 * `.wasm` file beside it. That fallback is for browsers alone, Web Workers
 * included. Node's loader reads no `https:` specifier, so under Node the
 * package must be installed.
 *
 * ```js
 * import { loadHighsSolver } from "flex-sankey/solver";
 * import { sankeyOrderNodesExact } from "flex-sankey/layout";
 *
 * const solver = await loadHighsSolver();        // once per page or process
 * sankeyOrderNodesExact(layout, { solver });     // synchronous from here on
 * ```
 *
 * Loading is the only asynchronous part. Once the solver is in hand every
 * stage of the pipeline stays synchronous, as the rest of the library is.
 *
 * @module solver
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

/**
 * The HiGHS build this library is developed against.
 *
 * Pinned rather than floating: a solver version is part of what makes a
 * reported crossing count reproducible. Pass `version` to override it.
 */
export const HIGHS_VERSION = "1.16.0";

/**
 * jsDelivr URL of the HiGHS ES module.
 *
 * The `.wasm` file sits beside it and the loader finds it from its own URL, so
 * no further configuration is needed in a browser.
 *
 * @param {string} [version=HIGHS_VERSION]
 * @returns {string}
 */
export const highsCdnUrl = (version = HIGHS_VERSION) =>
  `https://cdn.jsdelivr.net/npm/highs@${version}/build/highs.mjs`;

/**
 * Imports a module by a specifier the bundler cannot see.
 *
 * Keeping the specifier in a variable stops a bundler resolving `highs` at
 * build time, which would otherwise fail for the many users who never install
 * it.
 *
 * @param {string} specifier
 * @returns {Promise<any>}
 */
const importFactory = async (specifier) => {
  const mod = await import(/* @vite-ignore */ /* webpackIgnore: true */ specifier);
  const factory = mod.default ?? mod;
  if (typeof factory !== "function") {
    throw new TypeError(`${specifier} did not export a solver factory`);
  }
  return factory;
};

/**
 * @typedef {object} LoadSolverOptions
 * @property {"auto"|"package"|"cdn"|string} [source="auto"] Where to get the
 *   solver. `"package"` imports the installed `highs`, `"cdn"` fetches it from
 *   jsDelivr, any other string is treated as a module URL, and `"auto"` tries
 *   the package first and falls back to the CDN in a browser. Node's loader
 *   handles no scheme but `file:` and `data:`, so `"cdn"` and URL sources are
 *   for browsers only.
 * @property {string} [version=HIGHS_VERSION] Version to fetch from the CDN.
 * @property {(options: object) => Promise<any>} [factory] A loader to use
 *   instead of importing anything, for tests or for a bundled copy.
 * @property {boolean} [captureLog=false] Wrap `solve` so that it turns the
 *   solver's own log on, captures it, and reports the dual bound and gap it
 *   prints. Those are not in the solver's JSON result, and without them a run
 *   that hits its time limit says nothing about how far from optimal it got.
 * @property {(file: string, dir: string) => string} [locateFile] Emscripten
 *   hook, needed only when the `.wasm` is served from somewhere unusual.
 * @property {ArrayBuffer|Uint8Array} [wasmBinary] A pre-fetched `.wasm`.
 */

/**
 * Loads HiGHS and returns it, ready to pass to `sankeyOrderNodesExact`.
 *
 * The result is reusable: load once and keep it. Solves are synchronous and
 * must not overlap, so run them one after another, or put each in its own
 * worker.
 *
 * @param {LoadSolverOptions} [options]
 * @returns {Promise<import("../layout/ordering-exact.js").LpSolver>}
 */
export async function loadHighsSolver(options = {}) {
  const {
    source = "auto",
    version = HIGHS_VERSION,
    factory,
    captureLog = false,
    ...moduleOptions
  } = options;

  const load = factory ?? (await resolveFactory(source, version));
  if (!captureLog) return load(moduleOptions);

  /** @type {string[]} */
  const log = [];
  const solver = await load({
    ...moduleOptions,
    print: (/** @type {string} */ line) => log.push(line)
  });
  return withBounds(solver, log);
}

/**
 * Wraps a solver so each solve reports the bounds from its log.
 *
 * HiGHS returns only a status and an objective value. The dual bound, which is
 * what makes an unproved run interpretable, it prints and nothing else. This
 * reads it back, and leaves the rest of the result untouched.
 *
 * @param {any} solver
 * @param {string[]} log A buffer the solver's `print` hook appends to.
 * @returns {import("../layout/ordering-exact.js").LpSolver}
 */
function withBounds(solver, log) {
  return {
    ...solver,
    solve(/** @type {string} */ lp, /** @type {any} */ options = {}) {
      log.length = 0;
      const result = solver.solve(lp, { ...options, output_flag: true });
      return { ...result, Log: log.slice(), ...parseBounds(log) };
    }
  };
}

/**
 * Reads the bound lines out of a HiGHS solving report.
 *
 * Absent fields are left out rather than guessed at, so a caller can tell
 * "the solver did not say" from "the solver said zero".
 *
 * @param {string[]} log
 * @returns {{ PrimalBound?: number, DualBound?: number, Gap?: number }}
 */
function parseBounds(log) {
  /** @type {{ PrimalBound?: number, DualBound?: number, Gap?: number }} */
  const out = {};
  for (const line of log) {
    const primal = /^\s*Primal bound\s+(\S+)/.exec(line);
    if (primal) out.PrimalBound = Number(primal[1]);
    const dual = /^\s*Dual bound\s+(\S+)/.exec(line);
    if (dual) out.DualBound = Number(dual[1]);
    // "Gap  53.12% (tolerance: 0.01%)", or "inf" before any solution is found.
    const gap = /^\s*Gap\s+([\d.]+)%/.exec(line);
    if (gap) out.Gap = Number(gap[1]) / 100;
  }
  for (const key of /** @type {const} */ (["PrimalBound", "DualBound", "Gap"])) {
    if (Number.isNaN(out[key])) delete out[key];
  }
  return out;
}

/** True in Node, false in a browser window or a Web Worker. */
const isNode = () =>
  typeof globalThis.process !== "undefined" &&
  Boolean(/** @type {any} */ (globalThis.process).versions?.node);

/**
 * @param {string} source
 * @param {string} version
 */
async function resolveFactory(source, version) {
  if (source === "cdn") return importFactory(highsCdnUrl(version));
  if (source === "package") return importFactory("highs");
  if (source !== "auto") return importFactory(source);

  try {
    return await importFactory("highs");
  } catch (err) {
    // A bare specifier cannot resolve in a browser without a build step, which
    // is the case the CDN exists for. In Node a failure means it is not
    // installed, and saying so is more use than a module-resolution error.
    // Tested on `process` rather than `document`, because a Web Worker is a
    // browser with no document and is exactly where a long solve belongs.
    if (isNode()) {
      throw new Error(
        "the exact ordering stage needs the HiGHS solver: run `npm install highs`. " +
          "Node cannot import it from a CDN, so { source: \"cdn\" } is no help " +
          "here; to avoid the install, pass a { factory } of your own " +
          `(original error: ${/** @type {Error} */ (err).message})`
      );
    }
    return importFactory(highsCdnUrl(version));
  }
}
