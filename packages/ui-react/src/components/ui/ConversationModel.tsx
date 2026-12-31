import { canReceiveFollowUp, isSessionCliLocked, sessionRuntime } from "@solir/stave";
import { useI18n } from "../../i18n";
import { modelChoiceLabel } from "../../lib/engineLabels";
import { useComposerSelection, useDispatch, useSlice } from "../../primitives/StaveContext";
import { ModelPicker } from "./ModelPicker";

export function ConversationModel() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const {
    activeSessionId,
    selectedCli,
    selectedModel: selected,
    selectedEffort: effort,
  } = useComposerSelection();
  const session = useSlice((s) => s.sessions.find((item) => item.id === activeSessionId));
  const cli = useSlice((s) => s.clis.find((entry) => entry.id === selectedCli));
  const locked = useSlice(isSessionCliLocked);
  const runtime = sessionRuntime(cli, session, selected);
  if (!runtime) return null;
  const run = session?.latestRun;
  let runningModel;
  if (run && canReceiveFollowUp(run.status)) runningModel = modelChoiceLabel(run, runtime, t);
  return (
    <ModelPicker
      key={viewKey}
      runtime={runtime}
      model={selected}
      effort={effort}
      disabled={locked}
      runningModel={runningModel}
      onChange={(model, nextEffort) => {
        if (model !== selected) {
          void dispatch({ kind: "nav.setModel", model });
          return;
        }
        void dispatch({ kind: "nav.setEffort", effort: nextEffort });
      }}
    />
  );
}
