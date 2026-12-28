import {
  isSessionCliLocked,
  modelAvailable,
  revisionSelection,
  sessionRuntime,
  type StaveState,
} from "@solir/stave";
import { useI18n } from "../i18n";
import { modelChoiceLabel } from "../lib/engineLabels";
import { useComposerSelection, useSlice } from "./StaveContext";

type Revision = StaveState["historyActions"][string];

function useRevisionModel(action: Revision) {
  const { t } = useI18n();
  const view = useComposerSelection();
  const session = useSlice((s) => s.sessions.find((item) => item.id === action.sessionId));
  const clis = useSlice((s) => s.clis);
  let selection = { model: "", effort: "" };
  if (session) selection = revisionSelection(view, session, action);
  const cli = clis.find((row) => row.id === action.toolId);
  const runtime = sessionRuntime(cli, session, selection.model);
  const unavailable =
    !session ||
    !modelAvailable({ clis, sessions: [session] }, session.id, action.toolId, selection);
  const editableRuntime = view.selectedCli === action.toolId && runtime;
  const changed =
    action.error === "changed" ||
    action.revision !== session?.revision ||
    action.toolId !== session?.cli;
  return {
    selection,
    editableRuntime,
    unavailable,
    changed,
    label: modelChoiceLabel(selection, runtime, t),
  };
}

export function useRevisionStatus(action: Revision) {
  const model = useRevisionModel(action);
  const running = useSlice((s) => s.streamingBySession[action.sessionId]);
  const queued = useSlice((s) => s.queuedBySession[action.sessionId]?.length);
  const uncertain = useSlice((s) => s.pendingReceipts[action.sessionId] === action.id);
  const locked = useSlice(isSessionCliLocked);
  const busy = Boolean(running || queued || locked);
  const modelLocked = busy || !!action.pending || uncertain;
  return {
    ...model,
    busy,
    uncertain,
    modelLocked,
    disabled: modelLocked || model.unavailable || !action.text.trim(),
  };
}

export type RevisionStatus = ReturnType<typeof useRevisionStatus>;
