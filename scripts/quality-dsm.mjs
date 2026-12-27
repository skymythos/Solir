const moduleLines = 5000;
const outgoingModules = 10;

export function reachable(start, dependencies) {
  const seen = new Set([start]);
  for (const id of seen) {
    for (const next of dependencies(id)) seen.add(next);
  }
  return seen;
}

function percent(count, total) {
  return Number(((100 * count) / total).toFixed(2));
}

function cyclicGroups(closure) {
  const visited = new Set();
  const groups = [];
  for (const [id, row] of closure) {
    if (visited.has(id)) continue;
    const group = [...row].filter((other) => closure.get(other).has(id)).sort();
    for (const member of group) visited.add(member);
    if (group.length > 1) groups.push(group);
  }
  return groups.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
}

export function visibility(edges) {
  const names = Object.keys(edges).sort();
  if (!names.length) throw new Error("Empty dependency graph");
  const incoming = new Map(names.map((name) => [name, 0]));
  const closure = new Map();
  let pairs = 0;
  for (const name of names) {
    const row = reachable(name, (target) => {
      if (!incoming.has(target)) throw new Error("Unknown dependency " + target);
      return edges[target];
    });
    for (const id of row) incoming.set(id, incoming.get(id) + 1);
    closure.set(name, row);
    pairs += row.size;
  }
  const cycles = cyclicGroups(closure);
  const largest = cycles[0]?.length ?? 0;
  const metrics = {
    pairs,
    propagation: percent(pairs, names.length ** 2),
    cycles,
    largestCyclePercent: percent(largest, names.length),
  };
  return { closure, incoming, metrics };
}

export function dependencies(modules) {
  return Object.fromEntries(
    modules
      .map(({ name, dependencies }) => [name, dependencies])
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

function hotspot(module) {
  return module.lines > moduleLines || module.fanOut > outgoingModules;
}

export function architectureBudget(graphs) {
  const entries = Object.entries(graphs);
  const modules = Object.values(graphs).flatMap((g) => g.modules);
  return {
    hotspots: Object.fromEntries(
      modules.filter(hotspot).map((m) => [m.name, [m.lines, m.fanOut, m.cohesion]])
    ),
    graphs: Object.fromEntries(entries.map(([name, g]) => [name, dependencies(g.modules)])),
    layers: graphs.web?.layers,
  };
}

function moduleRegressions({ name, lines, fanOut, cohesion }, prior) {
  if (!prior) return ["New oversized or highly connected module " + name];
  const [size, fan, shared] = prior;
  const failures = [];
  if (lines > Math.max(size, moduleLines)) failures.push(name + " lines " + size + " -> " + lines);
  if (fanOut > fan) failures.push(name + " fan-out " + fan + " -> " + fanOut);
  if (shared !== null && (cohesion === null || cohesion < shared))
    failures.push(name + " shared imports (%) " + shared + " -> " + cohesion);
  return failures;
}

function projection(closure, names) {
  let pairs = 0;
  for (const name of names) pairs += closure.get(name).intersection(names).size;
  return { pairs, propagation: percent(pairs, names.size ** 2) };
}

function sharedVisibility(closure, names) {
  const counts = new Map(Array.from(names, (name) => [name, { vfi: 0, vfo: 0 }]));
  for (const source of names) {
    for (const target of closure.get(source).intersection(names)) {
      counts.get(source).vfo++;
      counts.get(target).vfi++;
    }
  }
  return counts;
}

function matchedChanges(before, after, common) {
  const old = sharedVisibility(before, common);
  const current = sharedVisibility(after, common);
  return Array.from(common, (name) => ({
    name,
    before: old.get(name),
    after: current.get(name),
  })).filter(({ before, after }) => before.vfo !== after.vfo || before.vfi !== after.vfi);
}

function newCycles(before, after) {
  const old = new Map();
  for (const group of before) {
    for (const name of group) old.set(name, group);
  }
  return after.filter((group) => !group.every((name) => old.get(group[0])?.includes(name)));
}

export function compareVisibility(previous, current) {
  const before = visibility(previous);
  const after = visibility(current);
  const m = before.closure.size;
  const n = after.closure.size;
  const common = new Set(before.closure.keys()).intersection(new Set(after.closure.keys()));
  if (!common.size) throw new Error("No shared modules in dependency graphs");
  const matched = {
    modules: common.size,
    before: projection(before.closure, common),
    after: projection(after.closure, common),
  };
  const failures = [];
  if (after.metrics.pairs * m ** 2 > before.metrics.pairs * n ** 2)
    failures.push("Propagation cost increased");
  if (matched.after.pairs > matched.before.pairs)
    failures.push("Shared module propagation increased");
  for (const group of newCycles(before.metrics.cycles, after.metrics.cycles))
    failures.push("New mutual dependencies in " + group.join(", "));
  return {
    previous: { modules: m, ...before.metrics },
    current: { modules: n, ...after.metrics },
    matched,
    changes: matchedChanges(before.closure, after.closure, common),
    failures,
  };
}

function layerRegressions(layers, prior) {
  if (!layers && !prior) return [];
  if (
    !Array.isArray(layers) ||
    !Array.isArray(prior) ||
    !prior.length ||
    layers.length !== prior.length
  )
    throw new Error("Missing Stave boundary measurements");
  const failures = [];
  for (const { from, to, ...base } of prior) {
    const current = layers.find((link) => link.from === from && link.to === to);
    if (!current) throw new Error("Missing layer " + from + " -> " + to);
    for (const metric of ["types", "runtime", "reachable", "consumers"]) {
      const values = [base[metric], current[metric]];
      if (!values.every((n) => Number.isSafeInteger(n) && n >= 0))
        throw new Error("Invalid layer metric " + metric);
      if (values[1] > values[0])
        failures.push([from, "->", to, metric, values[0], "->", values[1]].join(" "));
    }
  }
  return failures;
}

export function compareArchitecture(graphs, previous) {
  const comparison = {};
  const failures = [];
  for (const [name, graph] of Object.entries(graphs)) {
    const original = previous.graphs?.[name];
    if (!original) throw new Error("Missing reference graph for " + name);
    const result = compareVisibility(original, dependencies(graph.modules));
    comparison[name] = result;
    failures.push(...result.failures.map((error) => name + " " + error));
    if (name === "web") failures.push(...layerRegressions(graph.layers, previous.layers));
    for (const module of graph.modules.filter(hotspot)) {
      failures.push(...moduleRegressions(module, previous.hotspots[module.name]));
      const change = result.changes.find((entry) => entry.name === module.name);
      if (change && change.after.vfo > change.before.vfo)
        failures.push(module.name + " shared VFO " + change.before.vfo + " -> " + change.after.vfo);
    }
  }
  return { comparison, failures };
}
