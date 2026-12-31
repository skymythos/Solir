import {
  threadPullRequestState,
  threadResolved,
  type ProjectThread,
  type StaveState,
} from "@solir/stave";

const groups = {
  review: "idle",
  verified: "idle",
  waiting_approval: "waiting",
  waiting_input: "waiting",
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
  completed: "idle",
} as const satisfies Record<ProjectThread["status"], string>;

export function projectThreadGroup(status: ProjectThread["status"]) {
  return groups[status];
}

export function groupProjectThreads(
  rows: readonly ProjectThread[],
  query: string,
  resolved?: StaveState["resolvedThreads"],
  now = Date.now()
) {
  const result: Record<
    ReturnType<typeof projectThreadGroup> | "review" | "resolved" | "landing",
    ProjectThread[]
  > = {
    review: [],
    waiting: [],
    working: [],
    landing: [],
    suggested: [],
    idle: [],
    resolved: [],
  };
  const value = query.trim().toLocaleLowerCase();
  for (const row of rows) {
    if (value && !matches(row, value)) continue;
    if (threadResolved(row, resolved, now)) {
      result.resolved.push(row);
      continue;
    }
    const phase = threadPullRequestState(row);
    if (phase === "review" || phase === "landing") result[phase].push(row);
    else result[projectThreadGroup(row.status)].push(row);
  }
  return result;
}

function matches(row: ProjectThread, value: string) {
  return [row.title, row.suggestion?.prompt, row.activity?.summary]
    .join(" ")
    .toLocaleLowerCase()
    .includes(value);
}
