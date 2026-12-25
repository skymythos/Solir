import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function readFrontmostPid() {
  const out = execFileSync(
    "osascript",
    [
      "-e",
      'tell application "System Events" to get unix id of first application process whose frontmost is true',
    ],
    { encoding: "utf8", timeout: 5000 }
  ).trim();
  return Number(out);
}

export function findChildPid(parentPid, binaryName) {
  const out = execFileSync("pgrep", ["-P", String(parentPid), "-x", binaryName], {
    encoding: "utf8",
    timeout: 3000,
  }).trim();
  const first = out.split("\n").find(Boolean);
  return Number(first);
}

export function createSampleRepo(home) {
  const repoDir = join(home, "sample-repo");
  mkdirSync(join(repoDir, "src"), { recursive: true });
  mkdirSync(join(repoDir, "data"), { recursive: true });
  writeFileSync(join(repoDir, "README.md"), "# Sample Repo\n");
  writeFileSync(join(repoDir, "src", "hello.ts"), 'export const greeting = "hello";\n');
  writeFileSync(join(repoDir, "data", "items.csv"), "id,name\n1,alpha\n2,beta\n");
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: home };
  const git = (args) => execFileSync("git", args, { cwd: repoDir, env: gitEnv, timeout: 5000 });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Solir QA"]);
  git(["config", "user.email", "qa@solir.local"]);
  git(["add", "."]);
  git(["commit", "-qm", "chore: seed sample repository"]);
  writeFileSync(join(repoDir, "src", "hello.ts"), 'export const greeting = "hello solir";\n');
  return repoDir;
}

export function listRunSockets(home) {
  const runDir = join(home, "run");
  const sockets = readdirSync(runDir).filter((name) => name.endsWith(".sock"));
  return sockets.map((name) => {
    const sockPath = join(runDir, name);
    const mode = (statSync(sockPath).mode & 0o777).toString(8);
    if (mode !== "600") {
      throw new Error("Expected 0600 socket mode for " + name + ", got " + mode);
    }
    return { name, sockPath, mode };
  });
}

export function checkSocketMode(home) {
  const sockets = listRunSockets(home);
  if (sockets.length !== 1) {
    throw new Error("Expected 1 sidecar socket, found " + sockets.length);
  }
  return { sockPath: sockets[0].sockPath, mode: sockets[0].mode };
}

export function checkTcpListeners(appPid, solirdPid) {
  let raw = "";
  try {
    raw = execFileSync(
      "lsof",
      ["-nP", "-a", "-p", appPid + "," + solirdPid, "-iTCP", "-sTCP:LISTEN"],
      { encoding: "utf8", timeout: 5000 }
    );
  } catch (error) {
    if (error.status !== 1) throw error;
    raw = "";
  }
  const lines = raw
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const ownerSolird = line.startsWith("solird");
    const loopback = /127\.0\.0\.1:\d+\s+\(LISTEN\)$/.test(line);
    if (!ownerSolird || !loopback) {
      throw new Error("Unexpected TCP listener: " + line);
    }
  }
  if (lines.length > 1) {
    throw new Error("Expected at most 1 loopback proxy port, found " + lines.length);
  }
  return lines;
}

export function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}
