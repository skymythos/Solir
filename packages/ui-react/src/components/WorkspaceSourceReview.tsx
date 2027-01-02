import { commitWidth } from "@solir/protocol";
import { useId } from "react";
import type { GitStatusSummary } from "@solir/protocol";
import { GitBranch } from "lucide-react";
import { useI18n } from "../i18n";

export type Origin = "current" | "head";

function TrackedFiles({ status }: { readonly status: GitStatusSummary }) {
  const { t } = useI18n();
  if (!status.files.some((file) => !file.untracked)) return null;
  return (
    <details className="text-[12px]">
      <summary className="cursor-pointer text-muted-foreground">{t("reviewSend.changes")}</summary>
      <ul className="mt-2 max-h-32 overflow-auto rounded-md bg-secondary/50 p-2 font-mono text-[11px]">
        {status.files
          .filter((f) => !f.untracked)
          .map((file) => (
            <li key={file.path} className="flex gap-2 py-0.5">
              <span className="font-bold">
                {file.stagedCode}
                {file.unstagedCode}
              </span>
              <span className="flex-1 break-all">{file.path}</span>
              <span className="text-[var(--ok)]">+{file.additions}</span>
              <span className="text-destructive">−{file.deletions}</span>
            </li>
          ))}
      </ul>
    </details>
  );
}
function BranchHeader({ status }: { readonly status: GitStatusSummary }) {
  return (
    <div className="flex items-center gap-1.5 text-[13px] font-medium">
      <GitBranch className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate" title={status.branch}>
        {status.branch}
      </span>
      {Boolean(status.headSha) && (
        <code className="shrink-0 text-xs text-muted-foreground">
          {status.headSha.slice(0, commitWidth.detail)}
        </code>
      )}
    </div>
  );
}

export function WorkspaceSourceReview({
  status,
  origin,
  setOrigin,
  untracked,
  setUntracked,
}: {
  readonly status: GitStatusSummary;
  readonly origin: Origin;
  readonly setOrigin: (value: Origin) => void;
  readonly untracked: readonly string[];
  readonly setUntracked: (value: string[]) => void;
}) {
  const { t } = useI18n();
  const radioGroup = useId();
  const staged = status.files.filter((f) => !f.untracked && f.stagedCode.trim()).length;
  const edited = status.files.filter((f) => !f.untracked && f.unstagedCode.trim()).length;
  const extra = status.files.filter((f) => f.untracked);
  const toggle = (p: string) => {
    if (untracked.includes(p)) return setUntracked(untracked.filter((v) => v !== p));
    setUntracked([...untracked, p]);
  };
  return (
    <div className="space-y-2">
      <BranchHeader status={status} />
      {!status.files.length && (
        <p className="text-xs text-muted-foreground">{t("reviewSend.clean")}</p>
      )}
      {status.files.length > 0 && (
        <>
          <p className="text-xs text-muted-foreground">{t("reviewSend.location")}</p>
          <p className="text-xs text-muted-foreground">
            {t("reviewSend.counts", { staged, edited, extra: extra.length })}
          </p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {(["head", "current"] as const).map((value) => (
              <label
                key={value}
                className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-[13px] has-checked:border-primary/60 has-checked:bg-muted/40"
              >
                <input
                  className="accent-foreground"
                  type="radio"
                  name={radioGroup}
                  data-testid={`baseline-${value}`}
                  value={value}
                  checked={origin === value}
                  onChange={() => setOrigin(value)}
                />
                {t(({ current: "reviewSend.current", head: "reviewSend.head" } as const)[value])}
              </label>
            ))}
          </div>
          <TrackedFiles status={status} />

          {origin === "current" && (
            <>
              <p className="text-xs text-muted-foreground">{t("reviewSend.currentHint")}</p>
              {extra.length > 0 && (
                <fieldset>
                  <legend className="text-xs font-medium">{t("reviewSend.include")}</legend>
                  <div className="mt-1 max-h-36 overflow-auto">
                    {extra.map((file) => (
                      <label
                        key={file.path}
                        className="flex cursor-pointer items-center gap-2 py-1 font-mono text-[11px] break-all"
                      >
                        <input
                          className="accent-foreground"
                          type="checkbox"
                          value={file.path}
                          checked={untracked.includes(file.path)}
                          onChange={() => toggle(file.path)}
                        />
                        {file.path}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
