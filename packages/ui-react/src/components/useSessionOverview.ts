import { deriveSessionOverview } from "@solir/stave";
import { useSlice } from "../primitives/StaveContext";

export function useSessionOverview() {
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const projects = useSlice((s) => s.projects);
  const sessions = useSlice((s) => s.sessions);
  const streamingBySession = useSlice((s) => s.streamingBySession);
  const blockDescriptorsBySession = useSlice((s) => s.blockDescriptorsBySession);
  const composerMountedMcps = useSlice((s) => s.composerMountedMcps);
  const mcpServers = useSlice((s) => s.mcpServers);
  const threadsBySession = useSlice((s) => s.threadsBySession);
  const stopBySession = useSlice((s) => s.stopBySession);
  const subagentsBySession = useSlice((s) => s.subagentsBySession);
  const projectConfig = useSlice((s) => s.projectConfig);
  const approvalsById = useSlice((s) => s.approvalsById);
  return deriveSessionOverview({
    activeSessionId,
    activeProjectId,
    projects,
    sessions,
    streamingBySession,
    blockDescriptorsBySession,
    composerMountedMcps,
    mcpServers,
    threadsBySession,
    stopBySession,
    subagentsBySession,
    projectConfig,
    approvalsById,
  });
}
