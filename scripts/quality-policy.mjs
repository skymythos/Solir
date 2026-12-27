import { spawnSync } from "node:child_process";
import { nativeFindings } from "./quality-native.mjs";
import { webFindings } from "./quality-web.mjs";
import { webPolicyFile } from "./quality-sources.mjs";

function goReport() {
  const result = spawnSync("go", ["run", "scripts/solir-go-guard.go", "--json"], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (!result.stdout || result.signal)
    throw new Error("Incomplete Go guard scan " + (result.stderr || result.signal));
  const data = JSON.parse(result.stdout);
  if (
    !data.files ||
    !data.functions ||
    !Array.isArray(data.findings) ||
    result.status !== Number(Boolean(data.findings.length))
  )
    throw new Error("Invalid Go guard result " + result.stderr);
  return data;
}

export async function clientPolicyReport(paths) {
  const web = paths.filter(webPolicyFile);
  const business = web.filter((file) => /^(?:apps|packages)\//u.test(file));
  const native = await nativeFindings(paths);
  const count = (suffix) => paths.filter((path) => path.endsWith(suffix)).length;
  const coverage = {
    webBusiness: business.length,
    webTooling: web.length - business.length,
    rust: count(".rs"),
    swift: count(".swift"),
    kotlin: count(".kt"),
  };
  const findings = [...webFindings(web), ...native];
  return { coverage, findings };
}

export async function policyReport(paths) {
  const go = goReport();
  const client = await clientPolicyReport(paths);
  return {
    coverage: { goAndProto: go.files, goFunctions: go.functions, ...client.coverage },
    findings: [...go.findings, ...client.findings],
  };
}

export function enforcePolicy({ findings }) {
  if (!findings.length) return;
  const details = findings.map(({ rule, path, line, column, message, location }) => {
    const at = location ?? [path, line, column].join(":");
    return "[" + rule + "] " + at + " " + message;
  });
  throw new Error("Source policy violations (" + details.length + ")\n" + details.join("\n"));
}
