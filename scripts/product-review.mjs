import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  architectureScope,
  check,
  digest,
  evidenceDir,
  fields,
  unique,
  localPath,
  owns,
  regularFile,
  taskId,
} from "./workflow-scope.mjs";
import { capture, media } from "./product-evidence.mjs";
import { buildPreview, previewEvidence, previewTemplate } from "./product-preview.mjs";
import { solutionTemplate, reviewSolution, showSolution } from "./product-solution.mjs";

const kinds = ["analysis", "exact", "fix", "prototype", "design", "style", "architecture"];

function architectureTemplate(kind, scopes, system) {
  const { groups, reasons } = architectureScope(scopes);
  const architecture = { model: "", owner: "", impact: "", verify: "" };
  if (!system && !reasons.length && !["design", "architecture"].includes(kind)) return architecture;
  return {
    ...architecture,
    trace: "",
    commit: "",
    recovery: "",
    budget: "",
    ablation: "",
    statechart: null,
    modules: Array.from(groups, ([name, paths]) => ({ name, paths, contract: "", lifetime: "" })),
  };
}

function architectureReview(plan) {
  const a = plan.architecture;
  fields(a, ["model", "owner", "impact", "verify"]);
  const { reasons } = architectureScope(plan.scopes);
  if (a.modules === undefined) {
    check(
      !reasons.length &&
        !["design", "architecture"].includes(plan.kind) &&
        a.statechart === undefined,
      "System plan required before splitting work: " + [...reasons, plan.kind].join(", ")
    );
    return;
  }
  fields(a, ["trace", "commit", "recovery", "budget", "ablation"]);
  check(Array.isArray(a.modules), "Expected module assignments");
  unique(
    a.modules.map((m) => m.name),
    "module names"
  );
  const assigned = [];
  for (const module of a.modules) {
    fields(module, ["contract", "lifetime"]);
    unique(module.paths, "module paths");
    for (const path of module.paths) {
      check(plan.scopes.includes(path), "Unplanned module path: " + path);
      check(
        !owns(assigned, path) && !assigned.some((other) => owns([path], other)),
        "Overlapping module paths: " + path
      );
      assigned.push(path);
    }
  }
  check(assigned.length === plan.scopes.length, "Missing module assignment");
  if (a.statechart !== null)
    fields(a.statechart, ["states", "events", "stale", "safety", "progress", "model"]);
}

export function template(kind, scopes, system = false) {
  check(kinds.includes(kind), "Expected " + kinds.join(", "));
  const plan = { kind, request: "", scopes, visual: false };
  if (kind === "analysis") return { plan };
  if (["exact", "fix", "prototype"].includes(kind))
    Object.assign(plan, { basis: "", newDecisions: false });
  if (["design", "style"].includes(kind)) {
    plan.visual = true;
    plan.preview = previewTemplate();
    plan.design = {
      scene: "",
      payoff: "",
      nonGoals: "",
      references: [
        { source: "", lesson: "" },
        { source: "", lesson: "" },
      ],
      style: { anchor: "anchor.png", tokens: [""], forbid: "" },
      visuals: "",
      copy: "",
      motion: null,
      journeys: [
        {
          id: "primary",
          cancel: "",
          frames: ["entry", "choice", "result", "return"].map((stage) => ({
            stage,
            screen: "",
            visible: "",
            action: "",
            image: stage + ".png",
          })),
        },
      ],
      critique: { rejected: "", verified: "", tradeoff: "", styleCheck: "", openIssues: [] },
    };
    if (kind === "style")
      Object.assign(plan.design, { journeys: [], board: "board.png", keyframe: "keyframe.png" });
  }
  if (kind !== "style") plan.architecture = architectureTemplate(kind, scopes, system);
  if (kind === "architecture" || (kind === "design" && system)) plan.solution = solutionTemplate();
  const outcome = { finding: "", regression: "", gaps: [], scenarios: {} };
  if (plan.solution) Object.assign(outcome, { results: {}, measurements: {} });
  if (plan.architecture?.modules) outcome.impact = "";
  return {
    plan,
    run: { inputs: [], build: "", surface: "", inputsUsed: [] },
    outcome,
  };
}

function journey(item, image) {
  fields(item, ["id", "cancel"]);
  taskId(item.id);
  const stages = item.frames.map((f) => f.stage);
  check(
    /^entry (step )*choice (step )*result (step )*return$/.test(stages.join(" ")),
    "Show entry, choice, result and return in order"
  );
  for (const frame of item.frames) {
    fields(frame, ["screen", "visible", "image"]);
    if (frame.stage !== "return") fields(frame, ["action"]);
    image(frame.image, item.id + " / " + frame.stage);
  }
}

function designReview(plan, image) {
  const d = plan.design;
  check(plan.visual === true, "Design needs visual evidence");
  fields(d, ["scene", "payoff", "nonGoals", "visuals", "copy"]);
  fields(d.style, ["anchor", "forbid"]);
  unique(d.style.tokens, "design tokens");
  image(d.style.anchor, "Style anchor");
  check(d.references.length >= 2, "Compare two references");
  unique(
    d.references.map((r) => r.source),
    "reference sources"
  );
  for (const r of d.references) fields(r, ["lesson"]);
  fields(d.critique, ["rejected", "verified", "tradeoff", "styleCheck"]);
  check(
    Array.isArray(d.critique.openIssues) && !d.critique.openIssues.length,
    "Resolve open issues before review"
  );
  if (d.motion !== null) {
    fields(d.motion, ["trigger", "interrupt", "reduced", "preview"]);
    image(d.motion.preview, "Motion preview", true);
  }
  if (plan.kind === "style") {
    fields(d, ["board", "keyframe"]);
    image(d.board, "Style board");
    image(d.keyframe, "Keyframe");
    return;
  }
  unique(
    d.journeys.map((j) => j.id),
    "journey IDs"
  );
  for (const j of d.journeys) journey(j, image);
}

function requireDecision(record, version) {
  check(
    record.approval?.by === "user" && record.approval.version === version,
    "Missing user decision for this version"
  );
  fields(record.approval, ["message"]);
}

export function review(record, phase, id, paths = [], parentPhase = phase) {
  check(
    ["review", "dispatch", "implement", "begin", "seal", "deliver"].includes(phase),
    "Unknown phase"
  );
  const { plan } = record;
  fields(plan, ["kind", "request"]);
  check(kinds.includes(plan.kind) && typeof plan.visual === "boolean", "Invalid product plan");
  unique(plan.scopes, "owned paths");
  plan.scopes.forEach(localPath);
  for (const path of paths)
    check(owns(plan.scopes, localPath(path)), "Outside approved scope: " + path);
  const images = [];
  const root = ".solir-verify-evidence/products/" + taskId(id);
  const image = (path, caption, motion = false) => {
    const full = root + "/" + localPath(path);
    const { digest: hash, width, height } = media(full, motion);
    images.push({ caption, hash, width, height, path: resolve(full) });
  };
  if (plan.kind === "analysis") check(phase === "review", "Analysis is read-only");
  if (["exact", "fix", "prototype"].includes(plan.kind)) {
    fields(plan, ["basis"]);
    check(plan.newDecisions === false && !plan.design, "Unresolved product decision");
    check(plan.kind !== "prototype" || !plan.visual, "Use a real-page design for visual previews");
    if (plan.kind === "prototype")
      check(
        plan.scopes.every((p) => p === "prototype/" + id || p.startsWith("prototype/" + id + "/")),
        "Prototype scope must stay isolated"
      );
  }
  const design = ["style", "design"].includes(plan.kind);
  const hashes = [];
  if (design || plan.preview !== undefined) {
    check(plan.visual && plan.preview, "Missing real-page preview");
    hashes.push(previewEvidence(plan, root, parentPhase));
    image(plan.preview.baseline, "Current page");
  }
  if (design) {
    designReview(plan, image);
    const [before, , ...outputs] = images;
    const frames = outputs.filter((i) => i.width && i.caption !== "Style board");
    check(
      frames.some((i) => i.hash !== before.hash),
      "Show the changed page"
    );
    check(
      frames.every((i) => i.width === before.width && i.height === before.height),
      "Compare full frames at the baseline size"
    );
  }
  if (!["analysis", "style"].includes(plan.kind)) {
    architectureReview(plan);
    if (plan.kind === "architecture" || plan.solution !== undefined)
      reviewSolution(plan, record.outcome, phase);
    if (plan.architecture.modules && ["seal", "deliver"].includes(phase))
      fields(record.outcome, ["impact"]);
  }
  const version = digest(JSON.stringify([id, plan, hashes.concat(images.map((i) => i.hash))]));
  if (phase !== "review" && ["design", "style", "architecture"].includes(plan.kind)) {
    requireDecision(record, version);
  }
  if (plan.kind === "style")
    check(phase === "review", "Style approval cannot authorize implementation of a journey");
  if (plan.kind === "design" && plan.design.style.preset) {
    const preset = taskId(plan.design.style.preset);
    const style = JSON.parse(
      regularFile(".solir-verify-evidence/products/" + preset + "/record.json")
    );
    check(style.plan.kind === "style", "Expected a style record");
    const approved = review(style, "review", preset, plan.scopes, phase);
    requireDecision(style, approved.version);
    check(approved.version === plan.design.style.version, "Style version changed");
  }
  return { version, images };
}

function showArchitecture(a) {
  if (!a) return;
  console.log("Model", a.model);
  console.log("Owner", a.owner);
  if (a.modules) {
    console.log("Path", a.trace);
    for (const m of a.modules) console.log("-", m.name, m.lifetime, m.contract, m.paths.join(", "));
    console.log("Commit and recovery", a.commit, a.recovery);
    console.log("Resource limits", a.budget);
    console.log("Removal test", a.ablation);
    if (a.statechart) console.log("Transitions", JSON.stringify(a.statechart));
  }
  console.log("Blast radius", a.impact);
  console.log("Acceptance", a.verify);
}

async function main([phase, name, ...args]) {
  const id = taskId(name);
  const dir = ".solir-verify-evidence/products/" + id;
  const file = dir + "/record.json";
  if (phase === "init") {
    const kind = args.shift();
    const system = args[0] === "--system";
    if (system) args.shift();
    const [separator, ...scopes] = args;
    check(separator === "--" && scopes.length, "init <task> <kind> [--system] -- <paths>");
    check(kind !== "analysis", "Analysis is read-only");
    const record = template(kind, scopes.map(localPath), system);
    evidenceDir("products", id);
    writeFileSync(file, JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return console.log(file);
  }
  if (phase === "preview") {
    check(args.length === 1, "preview <task> <base|variant>");
    return buildPreview(id, args[0], JSON.parse(regularFile(file)).plan);
  }
  if (args.length) check(args.shift() === "--" && args.length, "Use -- <owned paths>");
  if (["dispatch", "implement"].includes(phase)) check(args.length, "Declare owned paths");
  const record = JSON.parse(regularFile(file));
  const { version, images } = review(record, phase, id, args);
  if (phase === "review") {
    showArchitecture(record.plan.architecture);
    if (record.plan.preview) console.log("Page preview", record.plan.preview);
    if (record.plan.solution) showSolution(record.plan.solution);
    for (const image of images) console.log("![" + image.caption + "](" + image.path + ")");
  }
  if (["begin", "seal", "deliver"].includes(phase)) capture(record, phase, id, version);
  console.log(phase, id, version);
}

if (resolve(process.argv[1] ?? ".") === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
