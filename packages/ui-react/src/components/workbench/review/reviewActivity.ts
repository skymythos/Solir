import type {
  GitHubReview,
  GitHubReviewThread,
  GitHubReviewComment,
  GitHubReviewEvent,
} from "@solir/protocol";
import type { MessageKey, TranslateFn } from "../../../i18n";

export const groups = [
  ["all", "pr.allActivity"],
  ["comments", "pr.allComments"],
  ["people", "pr.people"],
  ["agents", "pr.agents"],
  ["commits", "pr.commits"],
  ["events", "pr.events"],
] as const;
export type ActivityGroup = (typeof groups)[number][0];

const events: Readonly<Record<string, MessageKey>> = {
  MergedEvent: "pr.mergedEvent",
  ClosedEvent: "pr.closedEvent",
  ReopenedEvent: "pr.reopenedEvent",
  ReadyForReviewEvent: "pr.readyEvent",
  ConvertToDraftEvent: "pr.convertedEvent",
  HeadRefForcePushedEvent: "pr.forcePushed",
  ReviewRequestedEvent: "pr.requestEvent",
  APPROVED: "pr.approvedEvent",
  CHANGES_REQUESTED: "pr.changesEvent",
  DISMISSED: "pr.dismissedEvent",
};

type Content =
  | { type: "thread"; thread: GitHubReviewThread }
  | { type: "comment"; item: GitHubReviewComment }
  | { type: "event" | "commit"; event: GitHubReviewEvent; label: string }
  | { type: "description" };

export type ActivityRow = {
  readonly id: string;
  readonly date: string;
  readonly content: Content;
  readonly actors: readonly boolean[];
  readonly text: string;
};

function eventRow(e: GitHubReviewEvent, t: TranslateFn): ActivityRow {
  const label = t(events[e.kind] ?? "pr.activity", { name: e.subject });
  const row = {
    id: "event:" + e.id,
    date: e.createdAt,
    actors: [e.isBot],
    text: [e.author, label, e.subject].join(" "),
  };
  if (e.kind === "PullRequestCommit")
    return { ...row, content: { type: "commit", event: e, label: e.subject } };
  return { ...row, content: { type: "event", event: e, label } };
}

function threadRow(thread: GitHubReviewThread): ActivityRow {
  const comments = thread.comments;
  const text = comments.map((c) => c.author + " " + c.body);
  return {
    id: "thread:" + thread.id,
    date: comments.at(-1)?.createdAt ?? "",
    actors: comments.map((c) => c.isBot),
    text: [thread.path, thread.diffHunk, ...text].join(" "),
    content: { type: "thread", thread },
  };
}

export function activityRows(pr: GitHubReview, t: TranslateFn): ActivityRow[] {
  const rows: ActivityRow[] = [
    ...pr.threads.map(threadRow),
    ...pr.events.map((e) => eventRow(e, t)),
  ];
  for (const c of pr.comments) {
    rows.push({
      id: "comment:" + c.id,
      date: c.createdAt,
      actors: [c.isBot],
      text: c.author + " " + c.body,
      content: { type: "comment", item: c },
    });
  }
  if (pr.body)
    rows.push({
      id: "description",
      actors: [],
      date: pr.createdAt,
      text: pr.author + " " + pr.body,
      content: { type: "description" },
    });
  return rows.toSorted((a, b) => b.date.localeCompare(a.date));
}

const inGroup: Record<ActivityGroup, (row: ActivityRow) => boolean> = {
  all: () => true,
  comments: ({ content }) => content.type === "comment" || content.type === "thread",
  commits: ({ content }) => content.type === "commit",
  events: ({ content }) => content.type === "event",
  agents: ({ actors }) => actors.includes(true),
  people: ({ actors }) => actors.includes(false),
};

type Filters = { group: ActivityGroup; query: string; resolved: boolean; reply?: string };

export function matchesActivity(row: ActivityRow, { group, query, resolved, reply }: Filters) {
  const content = row.content;
  if (content.type === "thread") {
    if (content.thread.id === reply) return true;
    if (content.thread.resolved && !resolved && !query) return false;
  }
  if (!inGroup[group](row)) return false;
  return !query || row.text.toLowerCase().includes(query);
}
