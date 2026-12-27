import assert from "node:assert/strict";
import test from "node:test";
import {
  architectureBudget,
  compareArchitecture,
  compareVisibility,
  visibility,
} from "./quality-dsm.mjs";
import { enforceArchitecture } from "./quality.mjs";

test("disconnected additions cannot dilute new paths through a split module", () => {
  const before = { a: ["b"], b: [], c: [] };
  const after = { ...before, a: ["bridge"], bridge: ["b", "c"], d: [], e: [], f: [] };
  const result = compareVisibility(before, after);
  assert.ok(result.current.propagation < result.previous.propagation);
  assert.deepEqual(result.matched, {
    modules: 3,
    before: { pairs: 4, propagation: 44.44 },
    after: { pairs: 5, propagation: 55.56 },
  });
  assert.throws(() => enforceArchitecture(result), /Shared module/);
});

test("raw growth and new mutual dependencies fail independently of shared pair counts", () => {
  const first = { a: ["b"], b: ["c"], c: [] };
  const more = compareVisibility({ a: [], b: [] }, { a: [], b: [], c: ["a", "b"] });
  assert.throws(() => enforceArchitecture(more), /Propagation cost/);
  const cycle = compareVisibility(first, { a: [], b: ["c"], c: ["b"] });
  assert.throws(() => enforceArchitecture(cycle), /mutual/);
  assert.deepEqual(compareVisibility(cycleGraph(), first).failures, []);
});

function cycleGraph() {
  return { a: ["b"], b: ["c"], c: ["a"] };
}

test("cycles distinguish multiple components and tolerate shrinking the old component", () => {
  const first = cycleGraph();
  const smaller = { ...first, c: ["b"] };
  assert.deepEqual(compareVisibility(first, smaller).failures, []);
  const { metrics } = visibility({ ...smaller, d: ["e"], e: ["d"], f: [] });
  assert.deepEqual(metrics.cycles, [
    ["b", "c"],
    ["d", "e"],
  ]);
  assert.equal(metrics.largestCyclePercent, 33.33);
  assert.throws(() => visibility({ a: ["missing"] }), /Unknown/);
  assert.throws(() => compareVisibility({ a: [] }, { b: [] }), /No shared/);
});

test("architecture budgets block larger hotspots, fan-out and cohesion regressions", () => {
  const leaf = { lines: 10, dependencies: [], fanOut: 0, cohesion: null };
  const modules = [
    { name: "owner", lines: 5001, fanOut: 1, dependencies: ["leaf"], cohesion: 34 },
    { name: "leaf", ...leaf },
  ];
  const graphs = { go: { modules } };
  const reference = architectureBudget(graphs);
  const check = () => enforceArchitecture(compareArchitecture(graphs, reference));
  check();
  modules[0].lines++;
  assert.throws(check, /lines/);
  modules[0].lines--;
  modules[0].cohesion = 33.99;
  assert.throws(check, /shared imports/);
  modules[0].cohesion = 34;
  modules.push({ name: "third", ...leaf });
  modules[0].dependencies = ["leaf", "third"];
  modules[0].fanOut++;
  assert.throws(check, /fan-out/);
  modules[0].lines = 4999;
  check();
  modules[1].lines = 5001;
  assert.throws(check, /New oversized/);
  assert.throws(() => compareArchitecture(graphs, { hotspots: {} }), /Missing reference/);
});

test("An increase in a hotspot's shared visibility cannot hide behind unrelated reductions", () => {
  const module = (name, dependencies, lines = 1) => ({
    name,
    lines,
    dependencies,
    fanOut: dependencies.length,
    cohesion: 10,
  });
  const graphs = {
    go: {
      modules: [
        module("host", ["leaf"], 6000),
        module("leaf", []),
        module("service", []),
        module("other", ["service", "leaf"]),
      ],
    },
  };
  const before = architectureBudget(graphs);
  graphs.go.modules[0] = module("host", ["other"], 6000);
  graphs.go.modules[3] = module("other", ["leaf"]);
  const result = compareArchitecture(graphs, before);
  assert.deepEqual(result.comparison.go.failures, []);
  assert.deepEqual(
    result.comparison.go.changes.find((c) => c.name === "host"),
    { name: "host", before: { vfi: 1, vfo: 2 }, after: { vfi: 1, vfo: 3 } }
  );
  assert.throws(() => enforceArchitecture(result), /shared VFO/);
});

test("The Stave layer budget protects direct and transitive imports even with identical module adjacency", () => {
  const layer = {
    from: "controllers",
    to: "state",
    types: 7,
    runtime: 4,
    reachable: 12,
    consumers: 3,
  };
  const graphs = {
    web: {
      modules: [{ name: "controllers", lines: 100, fanOut: 0, dependencies: [], cohesion: 0 }],
      layers: [layer],
    },
  };
  const before = structuredClone(architectureBudget(graphs));
  for (const metric of ["types", "runtime", "reachable", "consumers"]) {
    layer[metric]++;
    assert.throws(
      () => enforceArchitecture(compareArchitecture(graphs, before)),
      new RegExp(metric)
    );
    layer[metric]--;
  }
  assert.deepEqual(compareArchitecture(graphs, before).failures, []);
  assert.throws(() => compareArchitecture(graphs, { ...before, layers: [] }), /boundary/);
  delete layer.types;
  assert.throws(() => compareArchitecture(graphs, before), /metric/);
});
