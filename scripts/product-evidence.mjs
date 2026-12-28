import { crc32 } from "node:zlib";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
  check,
  digest,
  evidenceDir,
  fingerprint,
  localPath,
  regularFile,
  snapshot,
  taskId,
} from "./workflow-scope.mjs";

export function media(path, motion = false) {
  const data = regularFile(path);
  if (motion) {
    check(
      /^GIF8[79]a/.test(data.toString("ascii", 0, 6)) &&
        data.at(-1) === 59 &&
        data.toString("latin1").split("\x21\xf9\x04").length >= 3,
      "Expected an animated GIF: " + path
    );
    return { digest: digest(data) };
  }
  return pngEvidence(data, path);
}

function pngEvidence(data, path) {
  check(
    data.length > 44 &&
      data.toString("hex", 0, 8) === "89504e470d0a1a0a" &&
      data.toString("ascii", 12, 16) === "IHDR" &&
      data.includes("IDAT") &&
      data.toString("ascii", data.length - 8, data.length - 4) === "IEND",
    "Expected a PNG: " + path
  );
  let offset = 8;
  while (offset < data.length) {
    const end = offset + 8 + data.readUInt32BE(offset);
    check(
      end + 4 <= data.length && crc32(data.subarray(offset + 4, end)) === data.readUInt32BE(end),
      "Invalid PNG chunk: " + path
    );
    offset = end + 4;
  }
  const width = data.readUInt32BE(16),
    height = data.readUInt32BE(20);
  check(width && height, "Empty frame");
  return { digest: digest(data), width, height };
}

function captureSources(scopes, legacyDir) {
  const sources = snapshot(scopes);
  const paths = Object.keys(sources).toSorted();
  let order = paths;
  if (legacyDir) {
    const file = legacyDir + "/source-order.json";
    if (!existsSync(file)) return sources;
    order = JSON.parse(regularFile(file));
    check(
      Array.isArray(order) && isDeepStrictEqual(order.toSorted(), paths),
      "Source paths changed, capture again"
    );
  }
  return Object.fromEntries(order.map((path) => [path, sources[path]]));
}

function inputs({ plan, run }, version, legacyDir) {
  check(run.surface?.trim() && Array.isArray(run.inputs), "Declare surface and source inputs");
  const sources = captureSources(plan.scopes, legacyDir);
  for (const file of run.inputs) sources[file] = fingerprint(localPath(file));
  check(Object.keys(sources).length, "No implementation inputs");
  if (plan.visual) {
    check(
      run.build && Array.isArray(run.inputsUsed) && run.inputsUsed.length,
      "Declare build artifact and actual input modes"
    );
    check(["tauri", "native", "mobile"].includes(run.surface), "Preview cannot prove a shipped UI");
  }
  let build = null;
  if (run.build) build = fingerprint(localPath(run.build));
  return digest(JSON.stringify({ version, run, sources, build }));
}

function frameEvidence(dir, id, step, frame) {
  check(
    frame?.state?.trim() && frame.input?.trim() && frame.metric?.trim(),
    "Missing state, input or metric: " + id + " " + step
  );
  return media(dir + "/" + id + "-" + step + ".png");
}

function visualEvidence(record, dir) {
  const { plan, run, outcome } = record;
  let ids = ["primary"];
  if (plan.design) ids = plan.design.journeys.map((j) => j.id);
  const captures = [];
  const modes = new Set();
  for (const id of ids) {
    const scenario = outcome.scenarios[id];
    check(scenario, "Missing observations for " + id);
    const hashes = new Set();
    for (const step of ["before", "choice", "after"]) {
      const frame = scenario[step];
      const shot = frameEvidence(dir, id, step, frame);
      hashes.add(shot.digest);
      modes.add(frame.input);
      captures.push({ id, step, ...shot });
    }
    check(hashes.size === 3, "Duplicate captures for " + id);
    if (plan.design?.motion) captures.push(media(dir + "/" + id + ".gif", true));
  }
  check(
    run.inputsUsed.every((mode) => modes.has(mode)),
    "Missing declared input mode"
  );
  return captures;
}

export function capture(record, phase, id, version) {
  const { plan, outcome } = record;
  const base = ".solir-verify-evidence/products/" + taskId(id);
  if (phase === "begin") {
    const binding = inputs(record, version);
    const key = randomUUID();
    const dir = evidenceDir("products", id, key);
    writeFileSync(dir + "/start.json", JSON.stringify({ binding, version, sourceOrder: "path" }), {
      flag: "wx",
      mode: 0o600,
    });
    console.log("Capture in", dir, "and set outcome.capture to", key);
    return;
  }
  const dir = base + "/" + taskId(outcome.capture);
  const start = JSON.parse(regularFile(dir + "/start.json"));
  check(start.sourceOrder === undefined || start.sourceOrder === "path", "Unknown source order");
  const binding = inputs(record, version, start.sourceOrder === undefined && dir);
  check(start.binding === binding, "Source, run or plan changed, capture again");
  check(outcome.finding?.trim() && outcome.regression?.trim(), "Missing finding or regression");
  check(Array.isArray(outcome.gaps) && !outcome.gaps.length, "Unresolved acceptance gaps");
  let proof;
  if (plan.visual) proof = visualEvidence(record, dir);
  else {
    const log = regularFile(dir + "/result.log");
    check(log.toString().trim(), "Empty verification log");
    proof = digest(log);
  }
  const receipt = JSON.stringify({ binding, version, proof, outcome });
  const file = dir + "/receipt.json";
  if (phase === "seal") writeFileSync(file, receipt + "\n", { flag: "wx", mode: 0o600 });
  else check(regularFile(file).toString().trim() === receipt, "Evidence or observations changed");
  console.log(file);
}
