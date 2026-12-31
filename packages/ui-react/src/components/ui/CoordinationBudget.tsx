import {
  currentCoordination,
  localProjectMain,
  projectCapacity,
  projectExecutionMode,
  projectModePending,
} from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "./button";
import {
  useCoordinationRefresh,
  useProjectRefresh,
  type useBatchConsent,
} from "./useProjectRefresh";

type Consent = Pick<ReturnType<typeof useBatchConsent>, "batchScript">;

function AutomaticNotice({ batchScript }: Consent) {
  const { t } = useI18n();
  const verified = useSlice((s) => !!localProjectMain(s)?.verifiedChange);
  const refresh = useProjectRefresh("projectConfig.get", !verified);
  const configured = useSlice(
    (s) =>
      s.projectConfig?.projectId === s.activeProjectId &&
      s.projectConfig?.namedScripts.some((entry) => entry.name === "verify")
  );
  return (
    <div ref={refresh} className="space-y-1 empty:hidden">
      {batchScript && (
        <div data-testid="batch-script">
          {t(batchScript.notice)}{" "}
          <code dir="ltr" className="whitespace-pre-wrap break-all">
            {batchScript.command}
          </code>
        </div>
      )}
      {configured && <RepairBudget />}
    </div>
  );
}

function ModeNotice({ batchScript }: Consent) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const projectId = useSlice((s) => s.activeProjectId);
  const pending = useSlice(projectModePending);
  const failed = useSlice((s) => s.coordinationRequest?.status === "failed");
  const mode = useSlice((s) => s.composerMode);
  const saved = useSlice(projectExecutionMode);
  if (pending) return <output>{t("coordination.waiting")}</output>;
  if (mode !== "coordinate" && mode !== "propose") return null;
  if (failed && projectId)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2">
        {t("coordination.manualFallback")}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void dispatch({ kind: "project.coordinationRefresh", projectId })}
        >
          {t("coordination.refresh")}
        </Button>
      </div>
    );
  if (mode === "coordinate") return <AutomaticNotice batchScript={batchScript} />;
  if (saved === "coordinate") return <span>{t("coordination.safeDraft")}</span>;
  return null;
}

export function CoordinationBudget({ batchScript }: Consent) {
  const visible = useSlice(
    (s) => s.capabilities.supportsLocalPty && !!localProjectMain(s) && !s.isStreaming
  );
  const refresh = useCoordinationRefresh(visible);
  if (!visible) return null;
  return (
    <div ref={refresh} className="px-1 text-xs text-muted-foreground empty:hidden">
      <ModeNotice batchScript={batchScript} />
    </div>
  );
}

export function RepairBudget() {
  const { t } = useI18n();
  const { repairs } = projectCapacity(useSlice(currentCoordination));
  return <span>{t("threads.repairBudget", { count: repairs })}</span>;
}
