import type { MessageKey, TranslateFn } from "../../../i18n";

const labels: Readonly<Record<string, MessageKey>> = {
  OPEN: "pr.open",
  CLOSED: "pr.closed",
  MERGED: "thread.merged",
  REQUESTED: "pr.requested",
  APPROVED: "pr.approved",
  CHANGES_REQUESTED: "pr.changesRequested",
  DISMISSED: "pr.dismissed",
  COMMENTED: "pr.commented",
  REVIEW_REQUIRED: "pr.required",
  PENDING: "pr.pendingCheck",
  WAITING: "pr.waiting",
  QUEUED: "meter.queued",
  REQUESTED_ACTION: "pr.actionRequired",
  ACTION_REQUIRED: "pr.actionRequired",
  SUCCESS: "pr.success",
  FAILURE: "pr.failure",
  ERROR: "pr.failure",
  CANCELLED: "pr.cancelled",
  SKIPPED: "pr.skipped",
  IN_PROGRESS: "pr.inProgress",
  NEUTRAL: "pr.neutral",
  TIMED_OUT: "pr.timedOut",
  STARTUP_FAILURE: "pr.startupFailure",
  COMPLETED: "pr.completed",
  STALE: "pr.expired",
  EXPECTED: "pr.expected",
};

export function reviewStatus(t: TranslateFn, value: string) {
  const key = labels[value.toUpperCase()];
  if (key) return t(key);
  return value.replaceAll("_", " ");
}

const dates = new Map<string, Intl.DateTimeFormat>();
export function reviewTime(locale: string, time: string) {
  const date = Date.parse(time);
  if (!Number.isFinite(date)) return "";
  let format = dates.get(locale);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
    dates.set(locale, format);
  }
  return format.format(date);
}
