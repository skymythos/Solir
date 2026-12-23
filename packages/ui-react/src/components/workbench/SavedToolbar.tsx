import { ArrowLeft, LockKeyhole } from "lucide-react";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { ToolBar, ToolButton } from "./ToolChrome";
import { openTurn } from "./turnTab";
import type { WorkspaceTabDescriptor, TurnReference } from "@solir/stave";
interface Props {
  readonly tab: WorkspaceTabDescriptor;
  readonly turn: TurnReference;
}
export function SavedToolbar({ tab, turn }: Props) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const opener = useSlice(
    (s) =>
      s.workspaceTabs.find(
        (item) =>
          item.id === tab.openerTabId &&
          item.kind === "diff" &&
          (item.turn?.id === turn.id || (item.lastTurn && s.review?.turnId === turn.id))
      )?.id
  );
  function back() {
    if (opener) {
      void dispatch({ kind: "workspaceTab.select", tabId: opener });
      return;
    }
    openTurn(dispatch, t, { id: turn.id, sessionId: turn.sessionId }, { path: tab.targetId });
  }
  let side = t("review.turnAfter");
  if (turn.side === "before") side = t("review.turnBefore");
  return (
    <ToolBar>
      <ToolButton label={t("review.backToTurn")} onClick={back}>
        <ArrowLeft />
      </ToolButton>
      <span className="min-w-0 flex-1 truncate font-medium" title={tab.targetId}>
        {tab.targetId}
      </span>
      <span
        className="inline-flex shrink-0 items-center gap-1.5 text-muted-foreground"
        title={t("review.saved")}
      >
        <LockKeyhole size={13} />
        {side}
      </span>
    </ToolBar>
  );
}
