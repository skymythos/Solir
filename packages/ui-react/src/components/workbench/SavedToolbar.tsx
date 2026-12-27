import { workbenchLimits } from "@solir/stave";
import { ArrowLeft, LockKeyhole } from "lucide-react";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { ToolBar, ToolButton } from "../ui/ToolChrome";
import { openTurn } from "../../lib/turnTab";
import type { WorkspaceTabDescriptor, TurnReference } from "@solir/stave";
interface Props {
  readonly tab: WorkspaceTabDescriptor;
  readonly turn: TurnReference;
}
export function SavedToolbar({ tab, turn }: Props) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const opener = useSlice(
    (s) =>
      s.workspaceTabs.find(
        (item) =>
          item.id === tab.openerTabId &&
          item.kind === "diff" &&
          (turn.commit ||
            item.turn?.id === turn.id ||
            (item.lastTurn && s.review?.turnId === turn.id))
      )?.id
  );
  function back() {
    if (opener) {
      void dispatch({ kind: "workspaceTab.select", tabId: opener });
      return;
    }
    if (turn.commit) {
      const id = "review:" + JSON.stringify([turn.sessionId, turn.rootKey, turn.id]);
      void dispatch({
        kind: "workspaceTab.upsert",
        activate: true,
        tab: { id, kind: "diff", order: 0, title: turn.id.slice(0, workbenchLimits.turnPrefix) },
      }).then(() =>
        dispatch({
          kind: "tool.adjust",
          viewKey,
          tabId: id,
          options: {
            source: "commit",
            base: turn.id,
            repository: turn.rootKey ?? "",
            focus: tab.targetId,
          },
        })
      );
      return;
    }
    openTurn(dispatch, t, { id: turn.id, sessionId: turn.sessionId }, { path: tab.targetId });
  }
  let side = t("review.turnAfter");
  if (turn.side === "before") side = t("review.turnBefore");
  if (turn.commit) {
    side = turn.id.slice(0, workbenchLimits.turnPrefix);
    if (turn.side === "before") side += "^";
  }
  return (
    <ToolBar>
      <ToolButton label={(turn.commit && t("repo.back")) || t("review.backToTurn")} onClick={back}>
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
