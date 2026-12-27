import { referenceLimits } from "@solir/stave";
import { reviewStatus } from "./reviewLabels";
import { CheckCircle2, CircleDashed, MessageSquarePlus, XCircle } from "lucide-react";
import type { GitHubCheckRun } from "@solir/protocol";
import { Button } from "../../ui/button";
import { prLabel, reviewLink, type ReviewProps } from "./usePullRequest";
const failures = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "ERROR",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
]);
const successes = new Set(["SKIPPED", "NEUTRAL", "SUCCESS"]);
function checkOutcome(c: GitHubCheckRun) {
  return (c.conclusion || c.status).toUpperCase();
}
export function failedCheck(check: GitHubCheckRun) {
  return failures.has(checkOutcome(check));
}
function CheckIcon({ result }: { result: string }) {
  if (failures.has(result)) return <XCircle className="size-4 shrink-0 text-destructive" />;
  if (successes.has(result)) return <CheckCircle2 className="size-4 shrink-0 text-[var(--ok)]" />;
  return <CircleDashed className="size-4 shrink-0 text-[var(--warn)]" />;
}

export function Checks({ m, pr }: ReviewProps) {
  const { t } = m;
  const checks = pr.status?.checks ?? [];
  const failed = checks.filter(failedCheck);
  if (!checks.length)
    return <p className="py-8 text-center text-sm text-muted-foreground">{t("pr.noChecks")}</p>;
  const add = (items: GitHubCheckRun[]) => {
    const first = items[0];
    if (!first) return;
    const allFailed = items.every(failedCheck);
    let intro = t("pr.inspectCheck", { pr: prLabel(pr) });
    let label = t("pr.checkAttachment");
    if (allFailed) {
      intro = t("pr.fixChecks", { pr: prLabel(pr) });
      label = t("pr.failingChecks", { count: items.length });
      if (items.length === 1) label = t("pr.oneFailingCheck");
    }
    let subtitle = first.name;
    if (items.length > 1)
      subtitle = t("pr.remainingChecks", { name: first.name, count: items.length - 1 });
    const text = [
      intro,
      pr.status?.url,
      ...items.map((x) =>
        [x.name, checkOutcome(x), reviewLink(x.detailsUrl)].filter(Boolean).join(" · ")
      ),
    ].join("\n");
    const key = items.map((x) => checks.indexOf(x)).join(",");
    m.add({
      kind: "checks",
      id: "checks:" + prLabel(pr) + ":" + pr.head + ":" + key,
      label,
      subtitle: subtitle.slice(0, referenceLimits.label),
      text: text.slice(0, referenceLimits.text),
    });
  };
  return (
    <section>
      {failed.length > 0 && (
        <Button
          variant="outline"
          size="sm"
          className="mb-2 w-full gap-1.5"
          disabled={!m.canAdd}
          onClick={() => add(failed)}
        >
          <MessageSquarePlus className="size-3.5" />
          {t("pr.addFailed")}
        </Button>
      )}
      <div className="divide-y divide-border/60">
        {checks.map((item, i) => (
          <div key={item.name + i} className="flex items-center gap-2 py-2 text-sm">
            <CheckIcon result={checkOutcome(item)} />
            <div className="min-w-0 flex-1">
              <a
                className="block truncate hover:underline"
                href={reviewLink(item.detailsUrl)}
                target="_blank"
                rel="noreferrer"
              >
                {item.name}
              </a>
              <span className="block text-[11px] text-muted-foreground lowercase">
                {reviewStatus(t, checkOutcome(item))}
              </span>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={!m.canAdd}
              title={t("pr.add")}
              aria-label={t("pr.add")}
              onClick={() => add([item])}
            >
              <MessageSquarePlus className="size-3.5" />
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}
