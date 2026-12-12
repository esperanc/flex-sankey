/**
 * Tests for the exact ordering stage.
 *
 * The claim the solver makes is strong — this layout has the fewest crossings
 * possible — so the central test checks it against the answer from trying
 * every permutation of every layer.
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import { describe, it, expect, beforeAll } from "vitest";
import {
  sankeyLayers,
  sankeyAddDummies,
  sankeyOrderNodes,
  sankeyOrderNodesExact,
  orderingProgram,
  sankeyCountCrossings
} from "../src/layout/index.js";
import { loadHighsSolver, highsCdnUrl, HIGHS_VERSION } from "../src/solver/index.js";

import { randomLcg } from "../src/internal/random.js";

/** @typedef {import("../src/layout/layers.js").SankeyNode} SankeyNode */

/**
 * @param {import("../src/layout/layers.js").SankeyLink[]} links
 * @param {string[]} [hidden]
 */
const build = (links, hidden = []) =>
  sankeyAddDummies(sankeyLayers({ links, hidden }, { nodeAlign: "center" }));

/**
 * Every permutation of an array.
 * @param {any[]} a
 * @returns {Generator<any[]>}
 */
function* permutations(a) {
  if (a.length <= 1) {
    yield a.slice();
    return;
  }
  for (let i = 0; i < a.length; i++) {
    for (const rest of /** @type {Generator<any[]>} */ (
      permutations(a.slice(0, i).concat(a.slice(i + 1)))
    )) {
      yield [a[i], ...rest];
    }
  }
}

/**
 * The true minimum, by exhaustion. Only usable on tiny graphs.
 * @param {any} layout
 */
function bruteForceMinimum(layout) {
  const choices = layout.layers.map((/** @type {SankeyNode[]} */ l) => [
    ...permutations(l)
  ]);
  let best = Infinity;
  /** @param {number} i */
  const recurse = (i) => {
    if (i === choices.length) {
      best = Math.min(best, sankeyCountCrossings(layout));
      return;
    }
    for (const p of choices[i]) {
      layout.layers[i] = p;
      recurse(i + 1);
    }
  };
  recurse(0);
  return best;
}

/** Four small graphs, each exercising a different feature. */
const cases = {
  "plain bipartite": {
    links: [
      { source: "a", target: "y", value: 1 },
      { source: "b", target: "x", value: 1 },
      { source: "a", target: "x", value: 1 },
      { source: "b", target: "y", value: 1 },
      { source: "c", target: "x", value: 1 }
    ],
    hidden: []
  },
  "spanning links, so dummies": {
    links: [
      { source: "a", target: "m", value: 1 },
      { source: "b", target: "m", value: 1 },
      { source: "a", target: "z", value: 1 },
      { source: "b", target: "n", value: 1 },
      { source: "m", target: "z", value: 1 },
      { source: "n", target: "z", value: 1 },
      { source: "m", target: "w", value: 1 },
      { source: "n", target: "w", value: 1 }
    ],
    hidden: []
  },
  "parallel links between one pair": {
    links: [
      { source: "a", target: "x", value: 1 },
      { source: "a", target: "x", value: 2 },
      { source: "a", target: "y", value: 1 },
      { source: "b", target: "x", value: 1 },
      { source: "b", target: "y", value: 3 },
      { source: "b", target: "y", value: 1 }
    ],
    hidden: []
  },
  "a hidden node": {
    links: [
      { source: "imp", target: "x", value: 1 },
      { source: "imp", target: "y", value: 1 },
      { source: "a", target: "y", value: 1 },
      { source: "b", target: "x", value: 1 },
      { source: "a", target: "x", value: 1 }
    ],
    hidden: ["imp"]
  }
};

describe("orderingProgram", () => {
  it("refuses a layout that has not been through sankeyAddDummies", () => {
    const layout = sankeyLayers({
      links: [{ source: "a", target: "b", value: 1 }]
    });
    expect(() => orderingProgram(/** @type {any} */ (layout))).toThrow(
      /sankeyAddDummies/
    );
  });

  it("has nothing to solve when no two links can cross", () => {
    // Every link shares an endpoint with every other, and links that share an
    // endpoint never cross, so no order is better than any other.
    const links = [];
    for (const key of ["a", "b", "c", "d"]) {
      links.push({ source: "s", target: key, value: 1 });
      links.push({ source: key, target: "t", value: 1 });
    }
    const program = orderingProgram(build(links));
    expect(program.trivial).toBe(true);
    expect(program.lp).toBe("");
    expect(program.stats.crossingVariables).toBe(0);
    // The middle layer still holds four nodes: C(4,2) = 6 pairs.
    expect(program.stats.orderVariables).toBe(6);
  });

  it("is empty for a single link", () => {
    const program = orderingProgram(
      build([{ source: "a", target: "b", value: 1 }])
    );
    expect(program.trivial).toBe(true);
    expect(program.lp).toBe("");
  });

  it("emits a complete LP document when there is something to solve", () => {
    const program = orderingProgram(build(cases["plain bipartite"].links));
    expect(program.trivial).toBe(false);
    expect(program.lp).toMatch(/^Minimize\n obj: /);
    expect(program.lp).toContain("Subject To");
    expect(program.lp).toContain("Binaries");
    expect(program.lp.trimEnd().endsWith("End")).toBe(true);
    expect(program.stats.crossingVariables).toBeGreaterThan(0);
  });

  it("pins the order of nodes that carry a rank", () => {
    const links = [
      { source: "s", target: "p", value: 1 },
      { source: "s", target: "q", value: 1 },
      { source: "p", target: "t", value: 1 },
      { source: "q", target: "t", value: 1 }
    ];
    const layout = build(links);
    const free = orderingProgram(layout);
    expect(free.stats.fixed).toBe(0);

    layout.nodeMap.p.rank = 1;
    layout.nodeMap.q.rank = 0;
    const ranked = orderingProgram(layout);
    expect(ranked.stats.fixed).toBe(1);
  });
});

describe("sankeyOrderNodesExact", () => {
  /** @type {import("../src/layout/ordering-exact.js").LpSolver} */
  let solver;

  beforeAll(async () => {
    solver = await loadHighsSolver();
  }, 30000);

  it("needs a solver", () => {
    expect(() =>
      sankeyOrderNodesExact(build([{ source: "a", target: "b", value: 1 }]), {
        solver: /** @type {any} */ (undefined)
      })
    ).toThrow(/solver/);
  });

  for (const [name, { links, hidden }] of Object.entries(cases)) {
    it(`finds the true optimum: ${name}`, () => {
      const result = sankeyOrderNodesExact(build(links, hidden), { solver });
      expect(result.exact.proved).toBe(true);
      expect(result.crossings).toBe(bruteForceMinimum(build(links, hidden)));
    });
  }

  it("leaves hidden nodes in the slots they occupied", () => {
    const { links, hidden } = cases["a hidden node"];
    const before = build(links, hidden).layers.map((layer) =>
      layer.map((node) => Boolean(node.hidden))
    );
    const after = sankeyOrderNodesExact(build(links, hidden), {
      solver
    }).layers.map((layer) => layer.map((node) => Boolean(node.hidden)));
    expect(after).toEqual(before);
  });

  it("keeps ranked nodes in rank order", () => {
    const links = [
      { source: "s", target: "p", value: 1 },
      { source: "s", target: "q", value: 1 },
      { source: "p", target: "u", value: 1 },
      { source: "q", target: "v", value: 1 },
      { source: "s", target: "r", value: 1 },
      { source: "r", target: "u", value: 1 }
    ];
    const layout = build(links);
    layout.nodeMap.p.rank = 2;
    layout.nodeMap.q.rank = 1;
    layout.nodeMap.r.rank = 0;
    const result = sankeyOrderNodesExact(layout, { solver });
    const middle = result.layers.find((layer) =>
      layer.some((node) => node.key === "p")
    );
    const ranked = (middle ?? [])
      .filter((node) => node.rank !== undefined)
      .map((node) => node.rank);
    expect(ranked).toEqual([...ranked].sort((a, b) => Number(a) - Number(b)));
  });

  it("never does worse than the heuristic, and reports its own model size", () => {
    // Big enough that the heuristic has real work to do, small enough that the
    // solver closes it in well under the time limit.
    const random = randomLcg(7);
    const links = [];
    for (let layer = 0; layer < 3; layer++) {
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 6; j++) {
          if (random() < 0.3) {
            links.push({
              source: `L${layer}N${i}`,
              target: `L${layer + 1}N${j}`,
              value: 1 + Math.floor(random() * 5)
            });
          }
        }
      }
    }
    const heuristic = sankeyOrderNodes(build(links), {
      nsteps: 20,
      random: randomLcg(1)
    });
    const exact = sankeyOrderNodesExact(build(links), {
      solver,
      timeLimit: 20
    });
    expect(exact.crossings).toBeLessThanOrEqual(heuristic.crossings);
    expect(exact.exact.stats.binaries).toBeGreaterThan(0);
    expect(exact.exact.seconds).toBeGreaterThanOrEqual(0);
    // Whatever the solver did, the layout it leaves behind must be consistent
    // with the library's own crossing count.
    expect(sankeyCountCrossings(exact)).toBe(exact.crossings);
  }, 40000);

  it("sorts each node's links to match the order it chose", () => {
    const { links } = cases["spanning links, so dummies"];
    const result = sankeyOrderNodesExact(build(links), { solver });
    for (const layer of result.layers) {
      layer.forEach((node, i) => {
        /** @type {any} */ (node).position = i;
      });
    }
    for (const layer of result.layers) {
      for (const node of layer) {
        const targets = node.outgoing.map(
          (link) => /** @type {any} */ (result.nextNode(node, link)).position
        );
        expect(targets).toEqual([...targets].sort((a, b) => a - b));
      }
    }
  });
});

describe("loadHighsSolver", () => {
  it("builds a pinned jsDelivr URL", () => {
    expect(highsCdnUrl()).toBe(
      `https://cdn.jsdelivr.net/npm/highs@${HIGHS_VERSION}/build/highs.mjs`
    );
    expect(highsCdnUrl("1.2.3")).toContain("highs@1.2.3");
  });

  it("accepts a factory instead of importing anything", async () => {
    const stub = { solve: () => ({ Status: "Optimal", ObjectiveValue: 0, Columns: {} }) };
    const solver = await loadHighsSolver({
      factory: async (options) => {
        expect(options).toEqual({});
        return stub;
      }
    });
    expect(solver).toBe(stub);
  });

  it("passes module options through to the factory", async () => {
    const locateFile = (/** @type {string} */ f) => `/wasm/${f}`;
    await loadHighsSolver({
      locateFile,
      factory: async (options) => {
        expect(options).toEqual({ locateFile });
        return { solve: () => ({}) };
      }
    });
  });

  it("reads the dual bound and gap out of the solver's log", async () => {
    // HiGHS prints these and does not return them, so captureLog installs a
    // print hook and parses the report. The lines are a real report's.
    const report = [
      "Solving report",
      "  Status            Time limit reached",
      "  Primal bound      64",
      "  Dual bound        30",
      "  Gap               53.12% (tolerance: 0.01%)",
      "  Solution status   feasible"
    ];
    const solver = await loadHighsSolver({
      captureLog: true,
      factory: async (/** @type {any} */ options) => ({
        solve: (/** @type {string} */ _lp, /** @type {any} */ opts) => {
          // captureLog must turn the solver's own output on, or there is no
          // log to read.
          expect(opts.output_flag).toBe(true);
          for (const line of report) options.print(line);
          return { Status: "Time limit reached", ObjectiveValue: 64, Columns: {} };
        }
      })
    });

    const result = solver.solve("Minimize\n obj: x\nEnd\n");
    expect(result.DualBound).toBe(30);
    expect(result.PrimalBound).toBe(64);
    expect(result.Gap).toBeCloseTo(0.5312, 6);
    expect(result.Log).toEqual(report);
    expect(result.Status).toBe("Time limit reached");

    // The buffer is per solve, not cumulative.
    expect(solver.solve("Minimize\n obj: x\nEnd\n").Log).toEqual(report);
  });

  it("reports no bound when the solver reports none", async () => {
    const solver = await loadHighsSolver({
      captureLog: true,
      factory: async (/** @type {any} */ options) => ({
        solve: () => {
          options.print("  Gap               inf");
          return { Status: "Time limit reached", ObjectiveValue: 1, Columns: {} };
        }
      })
    });
    const result = solver.solve("");
    expect(result.DualBound).toBeUndefined();
    expect(result.Gap).toBeUndefined();
  });

  it("explains how to get a solver when Node cannot find one", async () => {
    await expect(
      loadHighsSolver({ source: "definitely-not-a-module" })
    ).rejects.toThrow();
    // Node's loader reads no https: specifier, so the CDN fallback is a
    // browser path only and the Node message must not send the user there.
    await expect(loadHighsSolver({ source: "cdn" })).rejects.toThrow(
      /Only URLs with a scheme|ERR_UNSUPPORTED_ESM_URL_SCHEME|fetch failed/
    );
  });
});
