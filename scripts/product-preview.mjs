import { existsSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  check,
  digest,
  evidenceDir,
  fields,
  fingerprint,
  localPath,
  owns,
  regularFile,
  snapshot,
  taskId,
} from "./workflow-scope.mjs";

const entry = "apps/canvas/src/main.tsx";
const shell = "packages/ui-react/src/components/workspace/SolirWorkspace.tsx";
const ui = /^(?:packages\/ui-react|apps\/canvas)\/src\/.+\.(tsx|css)$/;
const native = /^apps\/(?:desktop|ios|android|macos|electron)\/.+\.(swift|kt|rs|tsx|ts)$/;

export function previewTemplate() {
  return {
    surface: "canvas",
    owner: "",
    variant: "",
    baseline: "before.png",
    viewport: "",
    fixtures: "",
    control: "",
  };
}

function pageSources() {
  const inputs = snapshot([
    "apps/canvas",
    "packages/ui-react",
    "packages/stave/src",
    "packages/i18n/src",
    "packages/protocol/src",
    "packages/native-spec/src",
    "pnpm-lock.yaml",
  ]);
  return Object.fromEntries(
    Object.entries(inputs).filter(([file]) => !/(?:\/__tests__\/|\.test\.tsx?$)/.test(file))
  );
}

function loadBuild(root, name) {
  const dir = root + "/previews/" + taskId(name);
  const manifest = JSON.parse(regularFile(dir + "/build.json"));
  check(manifest.build === fingerprint(dir + "/index.html"), "Preview build changed: " + name);
  for (const file of [entry, shell])
    check(
      manifest.modules.includes(file) && manifest.sources[file],
      "Missing Canvas module: " + file
    );
  return manifest;
}

function changedInputs(before, after) {
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  const content = (value) => value?.split(":").at(-1);
  return [...paths].filter((path) => content(before[path]) !== content(after[path]));
}

function compare(base, variant, plan) {
  const changed = changedInputs(base.sources, variant.sources);
  check(changed.length && base.build !== variant.build, "Preview needs a changed page and build");
  for (const path of changed)
    check(owns(plan.scopes, localPath(path)), "Preview changed outside scope: " + path);
  check(
    changed.some((path) => ui.test(path) && variant.modules.includes(path)),
    "Change a rendered UI source"
  );
}

export async function buildPreview(id, name, plan) {
  taskId(name);
  check(
    plan.preview?.surface === "canvas" && plan.visual && plan.kind !== "prototype",
    "Expected a visual Canvas preview"
  );
  const root = evidenceDir("products", id);
  const dir = evidenceDir("products", id, "previews", name);
  check(!existsSync(dir + "/index.html"), "Choose a fresh preview name");
  const sources = pageSources();
  let base;
  if (name !== "base") base = loadBuild(root, "base");
  const modules = new Set();
  const { build } = await import("vite");
  const result = await build({
    root: resolve("apps/canvas"),
    mode: "demo",
    logLevel: "warn",
    build: { write: false },
    plugins: [
      {
        name: "solir-preview-sources",
        generateBundle() {
          for (const id of this.getModuleIds()) {
            const file = relative(process.cwd(), id);
            if (sources[file] && this.getModuleInfo(id)?.isIncluded) modules.add(file);
          }
        },
      },
    ],
  });
  const html = result.output.find((asset) => asset.fileName === "index.html")?.source;
  check(html && modules.has(entry) && modules.has(shell), "Expected the actual Canvas workspace");
  check(isDeepStrictEqual(sources, pageSources()), "Sources changed during preview build");
  const manifest = { sources, modules: [...modules].sort(), build: digest(html) };
  if (base) compare(base, manifest, plan);
  const options = { flag: "wx", mode: 0o600 };
  writeFileSync(dir + "/index.html", html, options);
  writeFileSync(dir + "/build.json", JSON.stringify(manifest) + "\n", options);
  console.log(resolve(dir + "/index.html"));
}

function canvasEvidence(plan, root, phase) {
  const { owner, variant } = plan.preview;
  fields(plan.preview, ["variant"]);
  check(ui.test(owner) && variant !== "base", "Use a real Canvas component and a named variant");
  const base = loadBuild(root, "base");
  const candidate = loadBuild(root, variant);
  for (const item of [base, candidate])
    check(
      item.modules.includes(owner) && item.sources[owner],
      "Page owner missing from Canvas build"
    );
  compare(base, candidate, plan);
  if (["review", "dispatch", "implement"].includes(phase))
    check(
      changedInputs(base.sources, pageSources()).length === 0,
      "Page baseline changed. Review against current sources"
    );
  return [base, candidate];
}

export function previewEvidence(plan, root, phase) {
  const p = plan.preview;
  fields(p, ["surface", "owner", "baseline", "viewport", "fixtures", "control"]);
  localPath(p.owner);
  if (p.surface === "canvas") return digest(JSON.stringify(canvasEvidence(plan, root, phase)));
  check(
    ["native", "mobile", "tauri"].includes(p.surface) && native.test(p.owner),
    "Expected a native UI owner or Canvas"
  );
  check(owns(plan.scopes, p.owner), "Native owner outside scope");
  fields(p, ["baseBuild", "variantBuild", "sourceHash"]);
  if (["review", "dispatch", "implement"].includes(phase))
    check(p.sourceHash === fingerprint(p.owner), "Native page baseline changed");
  const builds = [p.baseBuild, p.variantBuild].map((path) => {
    check(!/\.(html?|gif|png|svg|js|css)$/i.test(path), "Expected a native build");
    return fingerprint(localPath(path));
  });
  check(builds[0] !== builds[1], "Expected distinct native builds");
  return digest(JSON.stringify(builds));
}
