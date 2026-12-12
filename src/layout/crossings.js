/**
 * Crossing counting, shared by the two stage-3 implementations.
 *
 * The heuristic (`layout/ordering`) and the exact solver (`layout/ordering-exact`)
 * must agree on what a crossing is, or neither the comparison between them nor
 * the numbers in a paper mean anything. Both get the definition from here.
 *
 * @module layout/crossings
 *
 * SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Claudio Esperança and contributors
 */

import { bipartite } from "./bipartite.js";

/**
 * @typedef {import("./dummies.js").NavigableLayout} NavigableLayout
 * @typedef {import("./layers.js").SankeyNode} SankeyNode
 * @typedef {import("./layers.js").SankeyLink} SankeyLink
 */

/**
 * Each node's neighbours in the layer before and after, with every link
 * touching a hidden node left out.
 *
 * Hidden nodes are drawn with a separate encoding, so their links must not
 * influence the ordering, and they take no part in the crossing count.
 *
 * @param {NavigableLayout} layout
 * @returns {{
 *   incomingNodes: Map<SankeyNode, SankeyNode[]>,
 *   outgoingNodes: Map<SankeyNode, SankeyNode[]>,
 *   visible: (link: SankeyLink) => boolean
 * }}
 */
export function layerNeighbours(layout) {
  const { nodeMap, nextNode, prevNode } = layout;

  /** @param {SankeyLink} link */
  const visible = (link) =>
    !(
      nodeMap[link.source].hidden ||
      nodeMap[link.target].hidden ||
      (link.trueSource && nodeMap[link.trueSource].hidden) ||
      (link.trueTarget && nodeMap[link.trueTarget].hidden)
    );

  /** @type {Map<SankeyNode, SankeyNode[]>} */
  const incomingNodes = new Map();
  /** @type {Map<SankeyNode, SankeyNode[]>} */
  const outgoingNodes = new Map();
  for (const node of layout.layers.flat()) {
    incomingNodes.set(
      node,
      node.incoming.filter(visible).map((link) => prevNode(node, link))
    );
    outgoingNodes.set(
      node,
      node.outgoing.filter(visible).map((link) => nextNode(node, link))
    );
  }
  return { incomingNodes, outgoingNodes, visible };
}

/**
 * Total number of crossing link pairs over every adjacent pair of layers.
 *
 * @param {NavigableLayout} layout
 * @returns {number}
 */
export function sankeyCountCrossings(layout) {
  const { outgoingNodes } = layerNeighbours(layout);
  const layers = layout.layers;
  let total = 0;
  for (let i = 1; i < layers.length; i++) {
    total += bipartite(layers[i - 1], layers[i], (node) =>
      outgoingNodes.get(node) ?? []
    ).countCrossings();
  }
  return total;
}
