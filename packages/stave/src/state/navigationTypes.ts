import type { TerminalSource } from "@solir/protocol";
export interface SourceList {
  readonly roots: readonly TerminalSource[];
  readonly available: readonly TerminalSource[];
  readonly generation: bigint;
  readonly status: "loading" | "ready" | "failed";
}
