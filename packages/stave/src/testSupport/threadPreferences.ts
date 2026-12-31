import {
  ClefOp,
  CoordinationSettingsRequestSchema,
  CoordinationSettingsResponseSchema,
  create,
  fromBinary,
  toBinary,
  type CoordinationSettingsResponse,
} from "@solir/protocol";
import type { setup } from "./continuity";

type LocalProject = Pick<
  Awaited<ReturnType<typeof setup>>,
  "handlers" | "requests" | "state" | "dispatch"
>;

const concurrency = 4;

export function preferenceServer(project: LocalProject) {
  const limits = { suggestions: 4, starts: 2, concurrency, waves: 5, repairs: 1 };
  let newThreads: CoordinationSettingsResponse["newThreads"];
  let version = 0;
  const reads = () =>
    project
      .requests(ClefOp.COORDINATION_SETTINGS)
      .map((request) => fromBinary(CoordinationSettingsRequestSchema, request.payload));
  project.handlers[ClefOp.COORDINATION_SETTINGS] = (request) => {
    const input = fromBinary(CoordinationSettingsRequestSchema, request.payload);
    if (input.newThreads && input.expectedRevision === String(version)) {
      version++;
      newThreads = undefined;
      if (input.newThreads.toolId) newThreads = input.newThreads;
    }
    return toBinary(
      CoordinationSettingsResponseSchema,
      create(CoordinationSettingsResponseSchema, {
        projectId: input.projectId,
        revision: String(version),
        newThreads,
        effective: limits,
        ceiling: limits,
        inherited: limits,
        inheritedManual: false,
      })
    );
  };
  return { writes: () => reads().filter((request) => request.newThreads) };
}

export async function changePreference(project: LocalProject, model: string, effort: string) {
  const { dispatch, state } = project;
  await dispatch({ kind: "nav.setSettingsSection", section: "projects" });
  await dispatch({ kind: "project.coordinationRefresh", projectId: state().activeProjectId ?? "" });
  const { coordinationSettings, sessionViewKey, selectedCli } = state();
  await dispatch({
    kind: "project.threadOptions",
    expectedRevision: coordinationSettings?.revision,
    toolId: selectedCli,
    viewKey: sessionViewKey,
    model,
    effort,
  });
  await dispatch({ kind: "nav.setTab", tab: "chat" });
}
