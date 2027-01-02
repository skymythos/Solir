import { coordinatorFixture, auditFixture, WORKER_TITLE } from "./cua-fixture-coordinator.mjs";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

export const SKILL_NAME = "solir-qa-notes";
export { WORKER_TITLE };
export const FIRST_QUESTION = "Describe the sample repository layout.";
export const FOLLOW_UP = "Suggest a read-only review of the greeting.";
export const DELIVERY_REVIEW = "Research complete. The proposed fix has no file changes to review.";
export const DELIVERY_REQUEST = "Locate the greeting and propose a separate edit to fix it.";
export const SIDE_QUESTION = "Which file defines the greeting?";
export const TURN_GATE = ".qa-release";
export const SPARSE_WORKER_TITLE = "Write AGENTS.md";
export const SPARSE_PROPOSE_PROMPT =
  "SPARSE_PROPOSE_AGENTS: generate AGENTS.md for lattice-hub modules";
export const DOCS_GATE = ".qa-docs-release";
export const GUIDE_GATE = ".qa-guide-release";
export const PARALLEL_QUESTION =
  "Review the README and run the documentation check in the original folder.";
const SKILL_BODY = "Include the QA notebook reference in the summary.";

const FAKE_CLAUDE_SCRIPT = [
  "#!/usr/bin/python3",
  "import json, os, re, subprocess, sys",
  "",
  "def extract_text(content):",
  "    if isinstance(content, str):",
  "        return content",
  "    if isinstance(content, list):",
  '        return " ".join(b.get("text", "") for b in content if isinstance(b, dict))',
  '    return ""',
  "",
  "def read_prompt():",
  "    for raw in sys.stdin:",
  "        line = raw.strip()",
  '        if not line.startswith("{"):',
  "            continue",
  "        try:",
  "            obj = json.loads(line)",
  "        except Exception:",
  "            continue",
  '        if obj.get("type") == "user":',
  '            msg = obj.get("message") or {}',
  '            return extract_text(msg.get("content", ""))',
  "    argv = sys.argv[1:]",
  '    if "-p" in argv:',
  '        idx = argv.index("-p")',
  "        if idx + 1 < len(argv):",
  "            return argv[idx + 1]",
  '    return ""',
  "",
  "def read_settings_text():",
  '    run_dir = os.environ.get("SOLIR_EPHEMERAL_RUN_DIR", "")',
  "    if not run_dir:",
  '        return ""',
  '    path = os.path.join(run_dir, "settings.json")',
  "    if not os.path.exists(path):",
  '        return ""',
  '    with open(path, "r", encoding="utf-8") as fh:',
  "        return fh.read()",
  "",
  "def extract_flag(args, name):",
  "    if name in args:",
  "        idx = args.index(name)",
  "        if idx + 1 < len(args):",
  "            return args[idx + 1]",
  '    return ""',
  "",
  ...coordinatorFixture,
  "def emit_json(obj):",
  "    sys.stdout.write(json.dumps(obj) + chr(10))",
  "    sys.stdout.flush()",
  "",
  "def has_coordinator_cfg():",
  '    run_dir = os.environ.get("SOLIR_EPHEMERAL_RUN_DIR", "")',
  "    if not run_dir:",
  "        return False",
  '    return os.path.exists(os.path.join(run_dir, "mcp-config.json"))',
  "",
  "def await_release(path):",
  '    with open(path, "rb", buffering=0) as gate:',
  '        if gate.read(1) != b"1":',
  '            raise RuntimeError("Turn gate closed without release")',
  "",
  "def main():",
  "    args = sys.argv[1:]",
  '    if "--version" in args or "-v" in args:',
  '        print("fake-claude 1.0.0")',
  "        return",
  '    prompt = re.split(r"\\[current user request\\]", read_prompt(), flags=re.I)[-1].strip()',
  '    model = extract_flag(args, "--model")',
  '    effort = extract_flag(args, "--effort")',
  '    pair = model + " " + effort',
  '    mounted = os.environ.get("SOLIR_MOUNTED_SKILLS", "")',
  "    settings_text = read_settings_text()",
  '    joined_args = " ".join(args)',
  "    combined_sys = joined_args + chr(10) + settings_text",
  "    skill_name = " + JSON.stringify(SKILL_NAME),
  "    skill_body = " + JSON.stringify(SKILL_BODY),
  '    names = re.findall(r"\\[Mounted Skill:\\s*([^\\s(]+)", combined_sys)',
  "    has_body = skill_name in names and skill_body in combined_sys",
  "    if not mounted and has_body:",
  "        mounted = skill_name",
  '    if "automatic completion notification wakeup" in prompt and "The greeting is fixed." in prompt:',
  "        if not all(value in prompt for value in ['\"status\":\"blocked\"', '\"expects_changes\":true', 'No file changes to review']):",
  '            raise RuntimeError("Missing empty edit evidence")',
  "        reply = " + JSON.stringify(DELIVERY_REVIEW),
  "    elif " + JSON.stringify(FIRST_QUESTION) + " in prompt:",
  '        await_release("' + TURN_GATE + '")',
  '        reply = "Layout reviewed with " + pair',
  "    elif " + JSON.stringify(FOLLOW_UP) + " in prompt:",
  '        request_thread("project_propose_thread", "Review the greeting in hello.ts.", model="claude-opus-4-6", effort="max")',
  '        reply = "Review proposed with " + pair',
  "    elif " + JSON.stringify(DELIVERY_REQUEST) + " in prompt:",
  '        request_thread("project_propose_thread", "Locate the greeting source.", title="Locate the greeting")',
  '        request_thread("project_propose_thread", "Fix the greeting in the source.", title="Fix the greeting", use_worktree=True)',
  '        reply = "Proposed research and a separate fix."',
  '    elif "Locate the greeting source." in prompt:',
  '        reply = "Located the greeting in src/hello.ts."',
  '    elif "Fix the greeting in the source." in prompt:',
  '        reply = "The greeting is fixed."',
  "    elif " + JSON.stringify(SIDE_QUESTION) + " in prompt:",
  '        reply = "The greeting is in src/hello.ts. Checked with " + pair',
  '    elif "Review the greeting in hello.ts." in prompt:',
  '        reply = "Greeting reviewed with " + pair',
  "    elif " +
    JSON.stringify(PARALLEL_QUESTION) +
    ' in prompt and has_coordinator_cfg() and "automatic completion notification wakeup" not in prompt:',
  '        request_thread("project_dispatch_thread", "Read the README and confirm the project name.", title="Review the README")',
  '        request_thread("project_dispatch_thread", "Run the documentation check.", title="Check documentation", use_worktree=True)',
  '        reply = "I started two threads to review the README and check the documentation."',
  '    elif "Read the README and confirm the project name." in prompt and not has_coordinator_cfg():',
  '        await_release("' + GUIDE_GATE + '")',
  '        with open("README.md", "r", encoding="utf-8") as guide:',
  '            if "# Sample Repo" not in guide.read():',
  '                raise RuntimeError("Unexpected README")',
  '        reply = "The README identifies the project as Sample Repo."',
  '    elif "Run the documentation check." in prompt and not has_coordinator_cfg():',
  '        await_release("' + DOCS_GATE + '")',
  '        emit_json({"type":"control_request","request_id":"docs-1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"make docs-check"}}})',
  '        answer=json.loads(sys.stdin.readline())["response"]',
  '        if answer["request_id"] != "docs-1" or answer["response"]["behavior"] != "allow":',
  '            raise RuntimeError("Documentation check denied")',
  '        subprocess.run(["/usr/bin/make", "docs-check"], check=True, capture_output=True)',
  '        reply = "The documentation check passed."',
  '    elif "automatic completion notification wakeup" in prompt and "The documentation check passed." in prompt:',
  '        reply = "The documentation check passed in the original folder."',
  '    elif "automatic completion notification wakeup" in prompt and "The README identifies the project" in prompt:',
  '        reply = "The README confirms the project name is Sample Repo."',
  '    elif "automatic completion notification wakeup" in prompt and ' +
    JSON.stringify(SPARSE_WORKER_TITLE) +
    " in prompt:",
  '        reply = "SOLIR_SPARSE_WAVE_REVIEWED"',
  '    elif "SPARSE_PROPOSE_AGENTS:" in prompt and has_coordinator_cfg():',
  '        request_thread("project_dispatch_thread", "SPARSE_WRITE_WORKER: write AGENTS.md from read-only modules", title=' +
    JSON.stringify(SPARSE_WORKER_TITLE) +
    ", use_worktree=True)",
  '        reply = "SPARSE_DISPATCH_STARTED"',
  '    elif "SPARSE_WRITE_WORKER:" in prompt and not has_coordinator_cfg():',
  '        ref_dir = extract_flag(args, "--add-dir")',
  '        if not ref_dir: raise RuntimeError("Missing read-only reference directory")',
  '        with open(os.path.join(ref_dir, "pole-sidecar", "README.md"), "r", encoding="utf-8") as fh: sidecar_doc = fh.read().strip()',
  '        copied_repo = os.path.exists("pole-sidecar")',
  "        ro_blocked = False",
  '        try: open(os.path.join(ref_dir, "seatbelt-probe.txt"), "w", encoding="utf-8").close()',
  "        except OSError: ro_blocked = True",
  '        if not ro_blocked: raise RuntimeError("Reference directory was writable")',
  '        with open("AGENTS.md", "w", encoding="utf-8") as out: out.write("# Lattice Hub Modules\\n\\n- pole-sidecar: " + sidecar_doc + "\\n")',
  '        reply = "SOLIR_SPARSE_WORKER_WROTE_AGENTS ro_enforced=" + str(ro_blocked) + " copied_repo=" + str(copied_repo)',
  ...auditFixture,
  '    elif "CHAT_SKILL_CHECK:" in prompt:',
  '        status = "missing"',
  "        if has_body:",
  '            status = "verified"',
  '        reply = "SOLIR_CHAT_OK skill=" + mounted + " mounted_body=" + status',
  "    else:",
  '        reply = "SOLIR_TURN_OK"',
  '    model = model or "claude-sonnet-4-6"',
  '    session_id = "sess_solir_qa_" + str(os.getpid())',
  '    emit_json({"type": "system", "subtype": "init", "session_id": session_id, "model": model})',
  '    emit_json({"type": "assistant", "session_id": session_id, "message": {"model": model, "content": [{"type": "text", "text": reply}]}})',
  '    emit_json({"type": "result", "subtype": "success", "session_id": session_id, "result": reply, "is_error": False})',
  "",
  'if __name__ == "__main__":',
  "    main()",
  "",
].join("\n");

export function createTestHost(home) {
  const host = join(home, "host");
  const skill = join(host, ".agents", "skills", SKILL_NAME);
  mkdirSync(skill, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(skill, "SKILL.md"),
    [
      "---",
      "name: " + SKILL_NAME,
      "description: Check the local test notebook",
      "---",
      SKILL_BODY,
      "",
    ].join("\n"),
    { mode: 0o600 }
  );
  return host;
}

export function seedIsolatedSandboxPolicy(home) {
  const metaDir = join(home, "meta");
  const sandboxRoot = join(home, "sandbox-root");
  mkdirSync(metaDir, { recursive: true, mode: 0o700 });
  mkdirSync(sandboxRoot, { recursive: true, mode: 0o700 });
  const policyPath = join(metaDir, "sandbox.json");
  writeFileSync(policyPath, JSON.stringify({ rootPath: sandboxRoot, isCustomRoot: true }) + "\n", {
    mode: 0o600,
  });
  return { sandboxRoot, policyPath };
}

export function createFakeClaudeBinary(home) {
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const binPath = join(binDir, "fake-claude");
  writeFileSync(binPath, FAKE_CLAUDE_SCRIPT, "utf8");
  chmodSync(binPath, 0o755);
  return binPath;
}

export async function startLocalBrowserFixture() {
  let hits = 0;
  let lastUserAgent = "";
  const server = createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/proof") {
      res.writeHead(404).end();
      return;
    }
    hits += 1;
    lastUserAgent = String(req.headers["user-agent"] ?? "");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(
      "<!doctype html><html><head><title>Solir Local Browser Proof #" +
        hits +
        "</title></head><body><h1>Solir Browser Ready #" +
        hits +
        "</h1></body></html>"
    );
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = address.port;
  return {
    url: "http://127.0.0.1:" + port + "/proof",
    port,
    getHits: () => hits,
    getUserAgent: () => lastUserAgent,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      }),
  };
}
