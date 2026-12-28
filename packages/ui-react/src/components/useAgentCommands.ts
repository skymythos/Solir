import { matchesRunningModel, supportsAgentFeature, supportsChatMemory } from "@solir/stave";
import { useSlice } from "../primitives/StaveContext";
import { canUseEditor } from "../primitives/ideContext";

export function useAgentCommands(draft: string) {
  const memory = useSlice(supportsChatMemory);
  const editor = useSlice(canUseEditor);
  const image = useSlice((s) => supportsAgentFeature(s, "imageGeneration"));
  const compact = useSlice((s) => supportsAgentFeature(s, "compact"));
  const plan = useSlice((s) => supportsAgentFeature(s, "plan"));
  const canBranch = useSlice((s) => !s.embeddedProjectThread);
  const allowed = {
    image,
    compact,
    plan,
    memories: memory,
    ide: editor,
    side: canBranch,
    fork: canBranch,
  };
  const steer = useSlice((s) => supportsAgentFeature(s, "steer") && matchesRunningModel(s));
  const planning = useSlice((s) => s.collaborationMode === "plan");
  let command = draft.trim().match(/^\/(\w+)(?:\s|$)/)?.[1];
  if (!canBranch) command = command?.toLowerCase();
  const unavailable =
    (planning && !allowed.plan) ||
    Object.entries(allowed).some(([id, enabled]) => id === command && !enabled);

  function permits(id: string) {
    const option = Object.entries(allowed).find(([key]) => key === id);
    return option?.[1] ?? true;
  }
  const mode = useSlice((s) => s.followUpQueueMode);
  const shouldSteer = (alternate: boolean) => steer && (mode === "steer") !== alternate;
  return { permits, unavailable, shouldSteer };
}
