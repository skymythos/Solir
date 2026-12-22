import { check, fields, unique } from "./workflow-scope.mjs";

export function solutionTemplate() {
  return {
    operation: "",
    call: "",
    rollback: "",
    evidence: [{ id: "", kind: "", source: "", finding: "" }],
    peers: [{ product: "", decision: "", evidence: "", mechanism: "", takeaway: "", limit: "" }],
    peerGap: "",
    decisions: [
      { id: "", owner: "", question: "", choice: "", alternative: "", tradeoff: "", evidence: [] },
    ],
    scenarios: ["success", "failure", "control"].map((kind) => ({
      id: "",
      kind,
      decision: "",
      trigger: "",
      expected: "",
      verify: "",
    })),
    metrics: [{ id: "", unit: "", baseline: null, target: null, measure: "" }],
  };
}

function ids(rows, name) {
  check(Array.isArray(rows), "Missing " + name);
  const keys = rows.map((row) => row?.id);
  unique(keys, name + " IDs");
  for (const key of keys) check(/^[a-z][a-z0-9-]*$/.test(key), "Invalid " + name + " ID");
  return new Set(keys);
}

function reviewDecisions(solution, modules) {
  const sources = ids(solution.evidence, "evidence");
  for (const item of solution.evidence) {
    fields(item, ["source", "finding"]);
    check(
      ["observed", "code", "documented", "hypothesis"].includes(item.kind),
      "Unknown evidence kind"
    );
  }
  const owners = new Set(modules.map((m) => m.name));
  for (const d of solution.decisions) {
    fields(d, ["question", "choice", "alternative", "tradeoff"]);
    check(owners.has(d.owner), "Unknown decision owner for " + d.id);
    check(d.choice.trim() !== d.alternative.trim(), "Compare a distinct alternative for " + d.id);
    unique(d.evidence, "evidence references");
    check(
      d.evidence.every((id) => sources.has(id)),
      "Unknown evidence for " + d.id
    );
    check(
      solution.evidence.some((e) => d.evidence.includes(e.id) && e.kind !== "hypothesis"),
      "Decision needs evidence beyond hypotheses: " + d.id
    );
  }
}

function reviewPeers(s) {
  check(Array.isArray(s.peers), "Missing peer comparison");
  if (s.peers.length < 2) fields(s, ["peerGap"]);
  const products = new Set();
  for (const peer of s.peers) {
    fields(peer, ["product", "mechanism", "takeaway", "limit", "decision", "evidence"]);
    const name = peer.product.trim().toLowerCase().replaceAll(/\s+/g, " ");
    check(!products.has(name), "Duplicate peer product " + name);
    products.add(name);
    const decision = s.decisions.find((d) => d.id === peer.decision);
    check(
      decision?.evidence.includes(peer.evidence),
      "Link peer evidence to its decision: " + name
    );
    const source = s.evidence.find((item) => item.id === peer.evidence);
    check(source.kind !== "hypothesis", "Peer mechanism needs primary evidence: " + name);
  }
}

function reviewScenarios(solution, decisions) {
  const risks = new Set(decisions);
  const kinds = new Set();
  for (const s of solution.scenarios) {
    fields(s, ["trigger", "expected", "verify"]);
    check(decisions.has(s.decision), "Unknown decision for " + s.id);
    check(["success", "failure", "control"].includes(s.kind), "Unknown scenario kind");
    if (s.kind === "failure") risks.delete(s.decision);
    kinds.add(s.kind);
  }
  check(!risks.size, "Missing failure case for " + [...risks].join(", "));
  check(kinds.has("success") && kinds.has("control"), "Include success and unaffected control");
}

export function reviewSolution(plan, outcome, phase) {
  const s = plan.solution;
  check(
    s && plan.architecture?.modules,
    "System solution required. Create a new review before implementation."
  );
  fields(s, ["operation", "call", "rollback"]);
  const decisions = ids(s.decisions, "decision");
  const scenarios = ids(s.scenarios, "scenario");
  const metrics = ids(s.metrics, "metric");
  reviewDecisions(s, plan.architecture.modules);
  reviewPeers(s);
  reviewScenarios(s, decisions);
  for (const metric of s.metrics) {
    fields(metric, ["unit", "measure"]);
    check(Number.isFinite(metric.target), "Expected numeric target for " + metric.id);
    if (metric.baseline === null) continue;
    const baseline = metric.baseline;
    check(Number.isFinite(baseline?.value), "Expected numeric baseline for " + metric.id);
    check(
      s.evidence.some((e) => e.id === baseline.evidence && e.kind === "observed"),
      "Baseline needs observed evidence for " + metric.id
    );
  }
  if (!["seal", "deliver"].includes(phase)) return;
  for (const id of scenarios) {
    const result = outcome.results?.[id];
    check(result?.passed === true, "Missing passing result for " + id);
    fields(result, ["observed", "proof"]);
  }
  for (const id of metrics) {
    const measurement = outcome.measurements?.[id];
    check(Number.isFinite(measurement?.actual), "Missing measurement for " + id);
    fields(measurement, ["comparison", "proof"]);
  }
}

export function showSolution(s) {
  console.log("\n## User operation\n", s.operation, "\nConsumer", s.call);
  console.log("\n## Evidence");
  for (const e of s.evidence) console.log("-", e.id, "(" + e.kind + ")", e.source, e.finding);
  console.log("\n## Comparable implementations");
  for (const p of s.peers)
    console.log(
      "-",
      p.product,
      "[" + p.evidence + " => " + p.decision + "]",
      p.mechanism,
      "\n  Takeaway",
      p.takeaway,
      "\n  Limit",
      p.limit
    );
  if (s.peerGap) console.log("- Research gap", s.peerGap);
  console.log("\n## Decisions");
  for (const d of s.decisions) {
    console.log("\n###", d.question);
    console.log(d.choice, "\n- Owner", d.owner, "\n- Evidence", d.evidence.join(", "));
    console.log("- Alternative", d.alternative, "\n- Tradeoff", d.tradeoff);
    for (const c of s.scenarios.filter((item) => item.decision === d.id))
      console.log(
        "-",
        c.id,
        "(" + c.kind + ")",
        c.trigger,
        "=>",
        c.expected,
        "\n  Verify",
        c.verify
      );
  }
  console.log("\n## Targets");
  for (const m of s.metrics)
    console.log("-", m.id, m.baseline?.value ?? "unmeasured", "=>", m.target, m.unit, m.measure);
  console.log("\n## Rollback\n", s.rollback);
}
