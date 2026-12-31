import type { ProjectThread } from "@solir/stave";

const groups = {
  review: "review",
  verified: "review",
  waiting_approval: "waiting",
  failed: "waiting",
  inspect: "waiting",
  no_changes: "waiting",
  running: "working",
  stopping: "working",
  pending: "suggested",
  idle: "idle",
  unavailable: "idle",
  interrupted: "idle",
  continued: "idle",
  completed: "resolved",
} as const satisfies Record<ProjectThread["status"], string>;

export function projectThreadGroup(status: ProjectThread["status"]) {
  return groups[status];
}

export function groupProjectThreads(rows: readonly ProjectThread[], query: string) {
  const result: Record<ReturnType<typeof projectThreadGroup>, ProjectThread[]> = {
    review: [],
    waiting: [],
    working: [],
    suggested: [],
    idle: [],
    resolved: [],
  };
  const value = query.trim().toLocaleLowerCase();
  for (const row of rows) {
    if (value && !matches(row, value)) continue;
    result[projectThreadGroup(row.status)].push(row);
  }
  return result;
}

function matches(row: ProjectThread, value: string) {
  return [row.title, row.suggestion?.prompt, row.activity?.summary]
    .join(" ")
    .toLocaleLowerCase()
    .includes(value);
}
