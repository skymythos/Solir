import { useState } from "react";
import { ChevronDown, ChevronUp, RefreshCw, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { ToolButton } from "../ui/ToolChrome";
import type { FileViewer } from "./useFileViewer";

function RefreshPatch({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  const [pending, wait] = useState(false);
  const { projectId } = m;
  if (!projectId) return null;
  async function refresh() {
    if (pending || !projectId) return;
    wait(true);
    try {
      await m.dispatch({ kind: "project.refreshDiff", projectId });
    } finally {
      wait(false);
    }
  }
  return (
    <ToolButton
      label={t("workbench.refreshDiff")}
      className="ms-auto size-6"
      disabled={pending}
      onClick={() => void refresh()}
    >
      <RefreshCw data-pending={pending} className="data-[pending=true]:animate-spin" />
    </ToolButton>
  );
}

export function FileComparison({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  const {
    visible,
    error,
    toggle,
    position: { index, count },
  } = m.comparison;
  if (!visible) return null;
  return (
    <fieldset
      aria-label={t("viewer.compareLabel")}
      className="flex min-h-8 shrink-0 items-center gap-1 border-b border-border px-2 text-xs text-muted-foreground"
    >
      {error && <span role="alert">{t(error)}</span>}
      {error === "viewer.compareMissing" && <RefreshPatch m={m} />}
      {!error && (
        <>
          <span>{t("viewer.compareLabel")}</span>
          <output className="ms-auto px-1 tabular-nums">
            {!count && t("viewer.compareEmpty")}
            {count > 0 && !index && t("viewer.changeCount", { count })}
            {index > 0 && (
              <>
                {index} / {count}
              </>
            )}
          </output>
          <ToolButton
            label={t("viewer.previous")}
            className="size-6"
            disabled={!count}
            onClick={() => m.tools.current?.navigateChange(-1)}
          >
            <ChevronUp />
          </ToolButton>
          <ToolButton
            label={t("viewer.next")}
            className="size-6"
            disabled={!count}
            onClick={() => m.tools.current?.navigateChange(1)}
          >
            <ChevronDown />
          </ToolButton>
        </>
      )}
      <ToolButton label={t("viewer.hideChanges")} className="size-6" onClick={toggle}>
        <X />
      </ToolButton>
    </fieldset>
  );
}
