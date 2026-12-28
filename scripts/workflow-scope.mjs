import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

export function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

export function fields(value, keys) {
  for (const key of keys)
    check(typeof value?.[key] === "string" && value[key].trim(), "Missing " + key);
}

export function unique(values, label) {
  check(
    Array.isArray(values) &&
      values.length &&
      new Set(values).size === values.length &&
      values.every((v) => typeof v === "string" && v.trim()),
    "Expected distinct " + label
  );
}

export function taskId(name) {
  check(/^[a-zA-Z0-9][\w.-]{0,79}$/.test(name ?? ""), "Invalid task name");
  return name;
}

export function localPath(file) {
  check(typeof file === "string" && !/[\x00-\x1f\\]/.test(file), "Invalid path");
  check(
    !file.startsWith("-") &&
      file
        .split("/")
        .every(
          (p) =>
            p &&
            p !== "." &&
            p !== ".." &&
            !/^(?:\.git|\.ssh|\.aws|\.env.*|.*\.(?:pem|key|p12))$/i.test(p)
        ),
    "Unsafe repository path: " + file
  );
  return file;
}

export function digest(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function regularFile(path) {
  localPath(path);
  check(
    realpathSync(path) === resolve(path) && lstatSync(path).isFile(),
    "Expected regular file: " + path
  );
  return readFileSync(path);
}

export function fingerprint(path) {
  return digest(regularFile(path));
}

export function owns(roots, path) {
  return roots.some((root) => path === root || path.startsWith(root + "/"));
}

function git(...args) {
  return execFileSync("git", ["--literal-pathspecs", ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}

export function changes(roots, base = "HEAD") {
  check(base === "HEAD" || /^[0-9a-f]{40}$/.test(base), "Expected a full base commit");
  const names = [
    ...git("diff", "--name-only", "--no-renames", "-z", base, "--", ...roots),
    ...git("ls-files", "--others", "--exclude-standard", "-z", "--", ...roots),
  ];
  return [...new Set(names)].sort().map(localPath);
}

export function snapshot(roots) {
  const paths = git("ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ...roots);
  return Object.fromEntries(
    paths
      .filter((p) => existsSync(p))
      .map((p) => [p, [lstatSync(p).mode, fingerprint(p)].join(":")])
  );
}

export function since(before, roots) {
  check(
    roots.every((path) => owns(before.roots, path)),
    "Outside task ownership"
  );
  const now = snapshot(roots);
  return [...new Set([...Object.keys(before.files), ...Object.keys(now)])]
    .filter((path) => owns(roots, path) && now[path] !== before.files[path])
    .sort();
}

const routes = JSON.parse(readFileSync(new URL("./model-scope.json", import.meta.url)));

export function modelTargets(files) {
  return Object.entries(routes)
    .filter(([, patterns]) =>
      patterns.some((pattern) => {
        const rule = new RegExp(pattern, "i");
        return files.some((path) => rule.test(path + "/"));
      })
    )
    .map(([name]) => name);
}

const broadRoot = /^(apps|packages|crates|cmd|internal)$/;

export function architectureScope(paths) {
  const groups = new Map();
  for (const path of paths) {
    const parts = path.split("/");
    let area = "root";
    if (parts.length > 1) area = parts[0];
    if (broadRoot.test(area)) area = parts.slice(0, 2).join("/");
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area).push(path);
  }
  const reasons = [];
  if (groups.size > 1) reasons.push("multiple code areas");
  if (paths.some((path) => broadRoot.test(path))) reasons.push("broad scope");
  if (modelTargets(paths).length) reasons.push("shared model boundary");
  return { groups, reasons };
}

function hasParentScope(path, roots) {
  for (let end = path.indexOf("/"); end >= 0; end = path.indexOf("/", end + 1)) {
    if (roots.has(path.slice(0, end))) return true;
  }
  return false;
}

export function delegationHint(paths, groups) {
  const roots = new Set(paths);
  if (
    roots.size !== paths.length ||
    paths.some((p) => broadRoot.test(p) || hasParentScope(p, roots))
  )
    return "Narrow broad or overlapping paths before assigning writers.";
  if (groups.size < 2) return "Work solo by default. Check for independent tasks before splitting.";
  if (
    paths.some((p) =>
      /^(proto|packages\/protocol)(\/|$)|(^|\/)generated(\/|$)|\.(proto|pb\.go)$/.test(p)
    )
  )
    return "Keep the contract and generated outputs with one writer. Reassess consumers once stable.";
  return "Use solir-swarm-stage when independent work justifies the token cost. Check authority, free slots and disjoint paths. Start with one or two workers.";
}

export function changeHints(files, base = "HEAD") {
  check(base === "HEAD" || /^[0-9a-f]{40}$/.test(base), "Expected a full base commit");
  const paths = files.filter(
    (p) =>
      /^(apps|internal|packages|proto)\/.*\.(go|rs|swift|tsx?|proto)$/.test(p) &&
      !/(\/generated\/|\.pb\.go$)/.test(p)
  );
  if (!paths.length) return [];
  const patch = git(
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "-U0",
    base,
    "--",
    ...paths
  );
  const lines = patch
    .join("")
    .split("\n")
    .filter((line) => /^[+-](?![+-])/.test(line));
  const signals = [
    [
      /(?:switch|change|select)[_-]?(?:current[_-]?)?account|account[_-]?switch/i,
      "Distinguish a project default from an explicit in-place account switch. Check context consent, session continuity and pending work with solir-agent-identity and solir-agent-runtime.",
    ],
    [
      /refresh[_-]?token|account[_-]?(epoch|id)|revokeGrant|credential|auth\.json/i,
      "Check renewal ownership and stale grants with solir-agent-identity.",
    ],
    [
      /idempotency|advanceQueue|submitSteer|uncertain|sendQueued/i,
      "Compare rejection and lost receipts with solir-interaction-state.",
    ],
    [
      /workerIsolationKey|CODEX_HOME|thread\/resume|allowDirect|NetworkProxy/i,
      "Check worker and egress isolation with solir-agent-runtime.",
    ],
  ];
  return signals.filter(([rule]) => lines.some((line) => rule.test(line))).map(([, hint]) => hint);
}

export function suggestedSkills(files) {
  const skills = new Set();
  if (architectureScope(files).reasons.length) skills.add("solir-solution-design");
  if (modelTargets(files).length) skills.add("verify-solir-formal");
  for (const path of files) {
    if (
      /^(apps|packages|internal|proto)\/.*(?:account[-_]?switch|switch[-_]?account)/i.test(path)
    ) {
      skills.add("solir-agent-identity");
      skills.add("solir-agent-runtime");
      skills.add("solir-interaction-state");
    }
    if (
      /^internal\/(runtime|isolation)(\/|$)|^internal\/clef\/(handlers_codex|thread_scope|follow_up|run_lifecycle)/.test(
        path
      )
    )
      skills.add("solir-agent-runtime");
    if (
      /^internal\/(auth|isolation|maas)(\/|$)|^internal\/sandbox\/(layout|keychain|proxy|relay|profiles)|^internal\/clef\/(handlers_(codex|profiles|sandbox)|rate_limit)|credential|keychain/i.test(
        path
      )
    )
      skills.add("solir-agent-identity");
    if (/^(apps|packages\/(ui-react|stave|i18n))\//.test(path)) skills.add("solir-product-design");
    if (/^(apps|internal|packages|proto)\//.test(path)) {
      skills.add("verify-solir");
      skills.add("solir-architecture-taste");
    }
    if (
      /^(apps|packages|internal|proto)\//.test(path) &&
      /(controller|state\/|sync|orchestration|coordina|verif|approval|thread|session|runtime|motion|scroll|composer)/i.test(
        path
      )
    )
      skills.add("solir-interaction-state");
  }
  return [...skills].sort();
}

export function evidenceDir(...parts) {
  let path = ".solir-verify-evidence";
  for (const part of ["", ...parts]) {
    if (part) path += "/" + taskId(part);
    if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
    check(
      lstatSync(path).isDirectory() && realpathSync(path) === resolve(path),
      "Unsafe evidence directory"
    );
  }
  return path;
}
