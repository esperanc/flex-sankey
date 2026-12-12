# Benchmarks

Every dataset used for measurement is declared in [`manifest.js`](manifest.js)
and nowhere else. A dataset is fully determined by a graph specification plus
three numbers — seed, regularity, optional probability — so the suite
regenerates exactly:

```bash
npm run bench:data
```

The generated link lists are written to `datasets/` and committed, so results
can be audited without regenerating anything. `datasets/summary.md` reports the
shape of each dataset.

## The two suites

| Suite | Datasets | Nodes | Links | Layers | Distinct topologies |
| --- | --- | --- | --- | --- | --- |
| `energy` | 10 | 16–18 | 34–45 | 4–5 | 5 of 10 |
| `layered` | 10 | 52–54 | 133–140 | 6 | 5 of 10 |

**`energy`** is a synthetic national energy balance — the family behind the
figures in the paper.

**`layered`** is an abstract flow graph with no domain attached, generated to a
requested shape by `makeLayeredSpec`. It is about three times the size of the
energy suite, so the comparison spans two scales rather than ten variants of
one. Size is a parameter, not a fixed accident: widen `LAYERED_SHAPE` in the
manifest for larger graphs. Measured cost of a full layout is roughly 0.1 s at
33 nodes, 0.4 s at 54, and 1.9 s at 88.

## Why the optional probability is 0.8

`optionalProbability` is the chance of *keeping* each optional node and link,
and the test is `random() >= optionalProbability`. Since `random()` returns a
value in `[0, 1)`, **a value of exactly 1 keeps everything**: every seed then
yields the same topology and the datasets differ only in flow magnitudes.

At 0.8 each suite yields five distinct node sets across its ten seeds, with the
remainder varying in link count and magnitudes — enough structural variation
for the datasets to be genuinely different graphs, without so much that they
stop being a family.

## Running the comparison

```bash
npm run bench:all      # regenerate datasets, run all libraries, draw charts
```

or individually:

```bash
npm run bench:data     # regenerate datasets from the manifest
npm run bench          # run every library over every dataset
npm run bench:charts   # draw the comparison charts
npm run bench:verify   # confirm the adapters measure what the libraries draw
```

The exact-against-heuristic sweep is separate and slow, and is the only part
of the benchmark that needs a solver:

```bash
npm run bench:exact          # see "The exact-against-heuristic experiment"
npm run bench:exact:charts
npm run bench:features       # the design features, averaged over the suite
npm run bench:breadth        # ribbon breadth between the node faces
npm run bench:scaling        # stage 3 against links per layer boundary
npm run bench:lp -- --all    # export the stage-3 models as CPLEX LP files
```

Results land in `out/` as `results.csv`, `results.json` and six SVG charts —
one per metric per suite, with one group of bars per dataset, coloured by each
library's rank on that dataset.

### How the comparison libraries are driven

`d3-sankey` and `d3-sankey-diagram` are driven through their own published path
generators — `sankeyLinkHorizontal` and `sankeyLink` respectively — so no part
of their geometry is reconstructed here. `npm run bench:verify` renders
`d3-sankey-diagram` properly into a jsdom document and checks that every path
the generator emits is one the library actually draws.

`d3-sankey` strokes its links rather than filling them, so a stroked centre
line encloses no area to measure. It is widened to its own `stroke-width` with
butt caps, matching SVG's default `stroke-linecap`. The reconstruction is exact:
a straight stroked line measures precisely length x width, and a curved one
matches its arc length x width to within a rounding error.

## The exact-against-heuristic experiment

Stage 3 minimises an NP-hard objective, so the library uses a heuristic. How
much that costs is a question the benchmark can answer rather than assert:

```bash
npm run bench:exact          # the sweep; hours, see below
npm run bench:exact:charts   # two figures from its results
```

For each dataset `exact.js` builds the mixed-integer program for the *same*
layout the heuristic was given, solves it, and compares. Results land in
`out/exact.json`, `out/exact.csv` and `out/paper-exact.csv`, and are written
after every dataset so a sweep stopped partway still leaves usable output.

### The formulation

One binary per ordered pair of nodes in a layer, `x_ij = 1` when *i* precedes
*j*; transitivity constraints `0 <= x_ij + x_jk - x_ik <= 1` over every triple,
which are what force the variables to describe a total order; and one binary
per pair of links that could cross, constrained to 1 exactly when the ordering
variables put them in crossing position. Minimising the sum of the second kind
gives the fewest crossings any ordering of these nodes admits.

Dummy nodes are ordered like any others, since a crossing between routed
segments is a crossing. Hidden nodes are left out of the model and put back in
the slots they held, matching what the heuristic does. Nodes carrying an
explicit `rank` have their pair variables pinned in a `Bounds` section.

The model is built by `orderingProgram`, which solves nothing: the size of a
problem can be inspected without committing to a run.

### Why the comparison is honest

**Both sides are counted by the same function.** The exact stage recounts its
result with `sankeyCountCrossings` rather than reporting the solver's
objective. A formulation error would surface as a disagreement between the two
instead of being published as an improvement. The formulation was also checked
against brute force over every permutation of every layer on small instances,
including cases with dummy nodes, parallel links and hidden nodes.

**A run that does not finish is marked, not dropped.** HiGHS reports a dual
bound, a value no ordering can beat, so an unfinished solve still bounds the
true optimum from below. HiGHS prints the bound instead of returning it, which
is why the sweep loads the solver with `{ captureLog: true }`.

The bound is recorded, and on the layered suite it is too weak to be worth
converting into a gap. It reached only about 22% of the best ordering found,
which is a property of the linear relaxation of a linear-ordering program and
not of the solver. `atMostAboveOptimum` is in `exact.csv` for completeness; the
console summary reports the bound as a fraction of the incumbent instead,
because a percentage derived from a relaxation this loose would describe the
relaxation rather than the heuristic.

**Both crossing counts are recorded.** The solver minimises the layered model's
count. What a reader sees is crossings in the finished drawing, which `run.js`
measures from the rasterised scene. They are different quantities, so the sweep
draws both orderings on `libraries.js`'s own canvas and records
`heuristicDrawn` and `exactDrawn` beside the model counts. `heuristicDrawn`
reproduces the `flex-sankey` row of `results.csv` exactly, which is what makes
the two tables comparable.

**The heuristic is reported at the benchmark's own settings.** 40 passes at
search seed 1, the configuration `libraries.js` uses, so the heuristic column
is the number the rest of the benchmark reports. The sweep also runs ten
search seeds and records the best, mean and worst, which separates the
heuristic's limitations from the variance of a randomised search.

### Time limits

Declared per suite in `exact.js` rather than passed on the command line, so
the published numbers come from a stated design:

| Suite | Limit | Why |
| --- | --- | --- |
| `energy` | 900 s | Enough to close. These instances prove optimality. |
| `real` | 900 s | Same scale as `energy`. |
| `layered` | 300 s | Does not close at any limit we can afford. Reported as a scale limit, not as a gap measurement. |

`--time-limit N` overrides all of them, and `--suite` or `--dataset` narrows
the sweep.

### What the timings are worth

The structural results are reproducible and were confirmed on four
independent sweeps: every proved optimum, every heuristic count and every
model size came out identical. The timings are not reproducible in the same
way, and two cautions apply to them.

**They need an otherwise idle machine.** HiGHS checks its time limit between
branch-and-bound nodes, so under load a single node can overshoot the limit by
a wide margin. A sweep taken while the host was busy had the layered instances
report 916 s to 1154 s against a 300 s limit, and on one of them the heuristic
column, which involves no solver at all, read 99.5 s against 0.43 s on a quiet
host. Repeating that sweep with the desktop quiet brought every layered run
back to 300 s. The heuristic column is the canary: if it sits far above the
figures in `results.csv`, the sweep was measured on a loaded machine and its
times should be discarded.

**An unfinished solve is not deterministic.** HiGHS makes decisions that
depend on elapsed time, so two runs of the same unproved instance end on
different incumbents and different dual bounds: across sweeps, layered
instances finished on 525 against 529, 523 against 525 and 585 against 586,
and the bounds moved further still, one of them reading 118 after 300 s of
undisturbed search against 37 after 916 s of contended search. Proved results
do not vary: all eleven optima, every heuristic count and every model size came
out identical on all four sweeps. This is why the layered rows are reported as
"did not close" rather than as measurements of anything.

### What it found

11 of the 21 datasets proved optimal: all ten energy instances and the
published UK one. None of the ten layered instances closed.

| | proved | heuristic above optimum | time |
| --- | --- | --- | --- |
| `energy` | 10 of 10 | 8.3% mean, 3.8–13.8% | 10 s to 372 s |
| `real` | 1 of 1 | 36.8% | 110 s |
| `layered` | 0 of 10 | not determined | over 300 s |

The heuristic did not reach the optimum on any instance, at any of the ten
search seeds. The largest gap is on the only non-synthetic dataset. The write-up
is in [`docs/findings.md`](../docs/findings.md); the figures are
`out/exact-crossings.svg` and `out/exact-cost.svg`.

## Reproducibility

Two independent sources of randomness are both pinned:

- **dataset generation** is deterministic given the specification and options;
- **the ordering stage** takes an injectable `random`, seeded here. Left to its
  default it uses `Math.random`, and two runs on the same graph can disagree on
  the crossing count.

Crossing counts in `summary.md` come from 40 ordering passes at a fixed seed,
on the layering the benchmark adapter uses (`nodeAlign: "center"`). They are
reported as an indication of each dataset's difficulty rather than as the
benchmark result, but because the probe and the adapter now lay out the same
problem, they do agree with the `flex-sankey` rows of `results.csv`.

## What is measured

Three figures per diagram, each defined precisely enough to reimplement from
this description alone.

**Crossings.** The number of proper intersections between the centre lines of
two *different* links. A proper intersection is one interior to both segments:
links that merely touch at a shared endpoint do not count, and neither does a
link meeting itself where it passes through a dummy node. Centre lines come
from flattening each ribbon's boundary curves and averaging the two sides.

**Total length.** The summed length of every link's centre line, in pixels,
after flattening curves to a tolerance of 0.25 px.

**Overlap.** Ribbons are filled into an integer coverage buffer by scanline
rasterization under the nonzero winding rule, sampling at sample centres with
no anti-aliasing. Each sample records how many *links* cover it — counting
links, not drawn pieces, so that the several pieces of one link routed through
dummy nodes do not register as overlapping each other where they abut. Two
ratios are reported:

- `overlapRatio` = samples covered by more than one link ÷ samples covered by
  at least one. *What fraction of the inked area is ambiguous?*
- `excessRatio` = Σ(coverage − 1) over covered samples ÷ samples covered.
  *How much ink is piled up?*

They agree when overlaps are shallow and diverge when they are deep. The
default sampling is 2×2 per pixel.

Every diagram is measured by the same code, whether built here or parsed from
another library's SVG, and both go through identical curve flattening — so the
comparison differs only in where the geometry came from, never in how finely
it was sampled.

### Validation

The metrics are checked against shapes whose answers are known analytically:
rectangle areas to the unit at three sample scales, a half-overlapping pair
(union 15000, intersection 5000, ratio exactly 1/3), a nonzero-winding square
with a hole (7500), a semicircle's arc length (157.08, against the chord's
100), and crossing counts for an X, parallel lines, a shared endpoint and a
self-crossing polyline. See `test/metrics.test.js`.
