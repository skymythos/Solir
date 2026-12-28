import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { digest } from "../../workflow-scope.mjs";

export function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), "solir-workflow-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (name, value) => writeFileSync(join(cwd, name), value);
  const git = (...args) =>
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  const commit = (message) =>
    git(
      "-c",
      "user.name=Tests",
      "-c",
      "user.email=tests@local",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      message
    );
  git("init", "-q", "-b", "main");
  write("main.ts", "base");
  write("other.ts", "base");
  git("add", ".");
  commit("test: create baseline");
  const invoke = (script, ...args) => {
    const result = spawnSync(process.execPath, [resolve("scripts/" + script + ".mjs"), ...args], {
      cwd,
      encoding: "utf8",
    });
    if (result.status !== 0) throw Error(result.stderr || "Unexpected exit");
    return result.stdout.trim();
  };
  return {
    cwd,
    git,
    commit,
    write,
    flow: (...args) => invoke("workflow", ...args),
    product: (...args) => invoke("product-review", ...args),
  };
}

export const localPlan = {
  model: "One draft per thread",
  owner: "Composer in the session view",
  impact: "Only the active draft changes, no new sends",
  verify: "Switch threads and check both drafts",
};

export function fillSystemPlan(a) {
  Object.assign(a, localPlan, {
    trace: "Before: replace the draft. After: controller commits to the original session.",
    commit: "Accept the final event once",
    recovery: "Discard pending input and retain the last draft",
    budget: "No extra agent turns or network calls",
    ablation: "Reuse the existing draft store",
  });
  for (const m of a.modules)
    Object.assign(m, { contract: "Apply only to the matching draft", lifetime: "session" });
}

export const pageOwner = "packages/ui-react/src/Composer.tsx";

function pageFixture(cwd, dir, write) {
  const modules = [
    "apps/canvas/src/main.tsx",
    "packages/ui-react/src/components/shell/SolirWorkspace.tsx",
    pageOwner,
  ];
  const sources = {};
  for (const path of modules) {
    mkdirSync(join(cwd, path, ".."), { recursive: true });
    write(path, "original");
    sources[path] = statSync(join(cwd, path)).mode + ":" + digest("original");
  }
  for (const name of ["base", "choice"]) {
    const folder = join(dir, "previews", name);
    mkdirSync(folder, { recursive: true });
    if (name === "choice") sources[pageOwner] = "changed";
    writeFileSync(join(folder, "index.html"), name);
    writeFileSync(
      join(folder, "build.json"),
      JSON.stringify({ modules, sources, build: digest(name) })
    );
  }
}

function pngChunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

export function journey(t) {
  const { cwd, write, product } = project(t);
  const path = product("init", "handoff", "design", "--", "main.ts", pageOwner);
  const dir = join(cwd, path, "..");
  const record = JSON.parse(readFileSync(join(cwd, path)));
  const save = () => write(path, JSON.stringify(record));
  const run = (phase, ...args) => product(phase, "handoff", ...args);
  const { plan } = record;
  pageFixture(cwd, dir, write);
  Object.assign(plan.preview, {
    owner: pageOwner,
    variant: "choice",
    viewport: "desktop",
    fixtures: "sample thread",
    control: "unchanged sidebar",
  });
  plan.request = "Continue the current thread in another runtime";
  fillSystemPlan(plan.architecture);
  plan.architecture.statechart = {
    states: "ready and sending",
    events: "submit",
    stale: "ignore old id",
    safety: "one receipt",
    progress: "on reconnect",
    model: "handoff",
  };
  const d = plan.design;
  Object.assign(d, {
    scene: "active thread",
    payoff: "preserve work",
    nonGoals: "new thread",
    copy: "Keep the destination",
    visuals: "Brand mark",
  });
  d.references = [
    { source: "A", lesson: "keep context" },
    { source: "B", lesson: "avoid reset" },
  ];
  Object.assign(d.style, { tokens: ["foreground"], forbid: "duplicate actions" });
  Object.assign(d.critique, {
    rejected: "modal",
    verified: "inline",
    tradeoff: "space",
    styleCheck: "legible",
  });
  const j = d.journeys[0];
  j.cancel = "keep old runtime";
  const image = (name, index, width = 1) => {
    const header = Buffer.from("00000001000000010806000000", "hex");
    header.writeUInt32BE(width);
    const png = Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      pngChunk("IHDR", header),
      pngChunk(
        "IDAT",
        deflateSync(
          Buffer.from([0, ...Array.from({ length: width }, () => [index, 0, 0, 255]).flat()])
        )
      ),
      pngChunk("IEND", Buffer.alloc(0)),
    ]);
    writeFileSync(join(dir, name), png);
  };
  image("anchor.png", 1);
  image("before.png", 0);
  for (const [i, frame] of j.frames.entries()) {
    Object.assign(frame, { visible: "thread", screen: "chat", action: "continue" });
    image(frame.image, i + 2);
  }
  save();
  return { cwd, dir, write, record, run, save, image };
}
