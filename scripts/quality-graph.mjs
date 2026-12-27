import { dirname } from "node:path";
import { dependencies, reachable, visibility } from "./quality-dsm.mjs";

export const staveLayers = [
  "packages/stave/src/controllers",
  "packages/stave/src/intents",
  "packages/stave/src/state",
];

export function architecture(files) {
  const groups = Map.groupBy(files, ({ path }) => dirname(path));
  const nodes = new Map();
  for (const [name, members] of groups) {
    const imports = new Set(members.flatMap((file) => file.imports));
    imports.delete(name);
    const dependencies = [...imports].filter((id) => groups.has(id)).sort();
    nodes.set(name, {
      name,
      files: members.length,
      lines: members.reduce((sum, file) => sum + file.lines, 0),
      dependencies,
      fanOut: dependencies.length,
      fanIn: 0,
      cohesion: sharedImports(members),
    });
  }
  const modules = [...nodes.values()].sort((a, b) => b.lines - a.lines);
  const { closure, incoming, metrics } = visibility(dependencies(modules));
  for (const node of modules) {
    for (const id of node.dependencies) nodes.get(id).fanIn++;
    node.vfi = incoming.get(node.name);
    node.vfo = closure.get(node.name).size;
  }
  return { ...metrics, modules };
}

function sharedImports(members) {
  if (members.length < 2) return null;
  let matches = 0;
  for (const [index, file] of members.entries()) {
    const imports = new Set(file.references);
    for (const other of members.slice(index + 1)) {
      const targets = new Set(other.references);
      const union = imports.union(targets);
      if (union.size) matches += imports.intersection(targets).size / union.size;
    }
  }
  return Number(((200 * matches) / (members.length * (members.length - 1))).toFixed(2));
}

function overlapPercent(count, union) {
  if (!union) return null;
  return Number(((100 * count) / union).toFixed(2));
}

export function staveChanges(commits) {
  const counts = new Map();
  const touched = [];
  let together = 0;
  for (const files of commits) {
    const focused = files.filter((file) =>
      staveLayers.some((layer) => file.startsWith(layer + "/"))
    );
    const layers = staveLayers.filter((layer) =>
      focused.some((file) => file.startsWith(layer + "/"))
    );
    if (!layers.length) continue;
    touched.push(layers);
    if (layers.length === staveLayers.length) together++;
    if (layers.length < 2) continue;
    for (const file of new Set(focused)) counts.set(file, (counts.get(file) ?? 0) + 1);
  }
  const pairs = [];
  for (const [index, a] of staveLayers.entries()) {
    for (const b of staveLayers.slice(index + 1)) {
      const union = touched.filter((layers) => layers.includes(a) || layers.includes(b)).length;
      const count = touched.filter((layers) => layers.includes(a) && layers.includes(b)).length;
      pairs.push({ a, b, count, union, overlap: overlapPercent(count, union) });
    }
  }
  const hotspots = Array.from(counts, ([file, commits]) => ({ file, commits }))
    .sort((a, b) => b.commits - a.commits || a.file.localeCompare(b.file))
    .slice(0, 10);
  return { touched: touched.length, together, pairs, hotspots };
}

export function cochanges(commits, sources) {
  const totals = new Map();
  const pairs = new Map();
  const sample = [];
  let broad = 0;
  for (const paths of commits) {
    const files = paths.filter((path) => sources.has(path));
    const modules = [...new Set(files.map(dirname))].sort();
    if (!modules.length) continue;
    if (modules.length > 20) {
      broad++;
      continue;
    }
    sample.push(files);
    for (const [i, name] of modules.entries()) {
      totals.set(name, (totals.get(name) ?? 0) + 1);
      for (const other of modules.slice(i + 1)) {
        const key = JSON.stringify([name, other]);
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
      }
    }
  }
  const ranking = [];
  for (const [key, count] of pairs) {
    if (count < 3) continue;
    const [a, b] = JSON.parse(key);
    const union = totals.get(a) + totals.get(b) - count;
    ranking.push({ a, b, count, overlap: overlapPercent(count, union) });
  }
  ranking.sort((x, y) => y.overlap - x.overlap || y.count - x.count);
  return {
    considered: commits.length,
    withoutSources: commits.length - sample.length - broad,
    sampled: sample.length,
    stave: staveChanges(sample),
    broad,
    ranking,
  };
}

function typeDependency(edge) {
  return edge.dependencyTypes.some((kind) => kind === "type-only" || kind === "type-import");
}

function runtimeGraph(modules) {
  const nodes = new Map(modules.map((m) => [m.source, m.dependencies]));
  const paths = new Map();
  for (const [source, dependencies] of nodes) {
    const runtime = dependencies.filter((d) => !typeDependency(d) && nodes.has(d.resolved));
    paths.set(
      source,
      runtime.map((d) => d.resolved)
    );
  }
  return paths;
}

function layerImports(modules, from, paths, check) {
  const members = modules.filter((m) => m.source.startsWith(from + "/"));
  if (!members.length) throw new Error("Missing layer " + from);
  const pairs = members.flatMap(({ source }) => {
    const targets = reachable(source, (id) => paths.get(id));
    check?.(from, source, targets);
    return Array.from(targets, (target) => ({ source, target }));
  });
  return { direct: members.flatMap((m) => m.dependencies), pairs };
}

function layerLink(from, to, { direct, pairs }) {
  const edges = direct.filter((d) => d.resolved.startsWith(to + "/"));
  const types = edges.filter(typeDependency).length;
  const targets = pairs.filter(({ target }) => target.startsWith(to + "/"));
  const consumers = new Set(targets.map(({ source }) => source)).size;
  return { from, to, types, runtime: edges.length - types, reachable: targets.length, consumers };
}

export function layerDependencies(modules, layers, check) {
  const paths = runtimeGraph(modules);
  const imports = new Map(layers.map((from) => [from, layerImports(modules, from, paths, check)]));
  const links = [];
  for (const [from, group] of imports) {
    for (const to of imports.keys()) {
      if (from !== to) links.push(layerLink(from, to, group));
    }
  }
  return links;
}

export function staveDependencies(modules) {
  const [controllers, , state] = staveLayers;
  const forbidden = [state + "/store.ts", state + "/sessionViewBinding.ts"];
  const layers = layerDependencies(modules, staveLayers, (from, source, targets) => {
    if (from !== controllers) return;
    const bootstrap = forbidden.find((file) => targets.has(file));
    if (bootstrap) throw new Error(source + " reaches store construction via " + bootstrap);
  });
  for (const link of layers) {
    if (link.from === controllers && link.to === state) continue;
    if (link.reachable)
      throw new Error("Disallowed runtime dependency from " + link.from + " to " + link.to);
  }
  return layers;
}
