import { execFileSync } from "node:child_process";
import { closeSync, constants, openSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

export async function withTurnGate(ctx, name, run) {
  const path = join(ctx.home, "sample-repo", name);
  execFileSync("/usr/bin/mkfifo", ["-m", "600", path]);
  const gate = openSync(path, constants.O_RDWR | constants.O_NONBLOCK);
  const release = () => {
    if (writeSync(gate, "1") !== 1) throw new Error("Missing turn release");
  };
  try {
    return await run(release);
  } finally {
    closeSync(gate);
    unlinkSync(path);
  }
}
