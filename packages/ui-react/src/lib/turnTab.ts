import { workbenchLimits } from "@solir/stave";
import type { IntentDispatcher, TurnReference } from "@solir/stave";
import type { TranslateFn } from "../i18n";

export function openTurn(
  dispatch: IntentDispatcher["dispatch"],
  t: TranslateFn,
  turn: TurnReference,
  { path, openerTabId }: { path?: string; openerTabId?: string } = {}
) {
  let id = "turn:" + JSON.stringify([turn.sessionId, turn.id, turn.side, path]);
  let kind = "diff";
  let title = t("review.thisTurn");
  if (turn.side) {
    kind = "files";
    title = t("review.turnAfter");
    if (turn.side === "before") title = t("review.turnBefore");
  }
  if (turn.commit) {
    id = "commit:" + JSON.stringify([turn.sessionId, turn.rootKey, turn.id, turn.side, path]);
    title = turn.id.slice(0, workbenchLimits.turnPrefix);
    if (turn.side === "before") title += "^";
  }
  if (path) title = (path.split("/").at(-1) ?? path) + " · " + title;
  void dispatch({
    kind: "workspaceTab.upsert",
    activate: true,
    tab: { id, order: 0, kind, title, turn, targetId: path, openerTabId },
  });
}
