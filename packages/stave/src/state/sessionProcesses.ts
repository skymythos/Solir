import type { SessionProcessesResponse } from "@solir/protocol";
export interface SessionProcessList {
  readonly snapshot?: SessionProcessesResponse;
  readonly busy?: "list" | "stop" | "stop-all";
  readonly failed?: boolean;
}
