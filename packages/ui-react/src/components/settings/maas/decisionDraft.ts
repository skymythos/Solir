import { useState } from "react";
import { useSlice, useStaveGraph } from "../../../primitives/StaveContext";
import {
  changeMode,
  repairId,
  routesFor,
  savedPolicy,
  watchedHeads,
  withRoutes,
  type Draft,
  type Provider,
} from "./decisionOptions";

export function usePolicy(scope: string) {
  const graph = useStaveGraph();
  const maas = useSlice((s) => s.maas);
  const [draft, setDraft] = useState<Draft>();
  const [failed, setFailed] = useState(false);
  const revision = maas.decisionRevision ?? 0;
  const routes = draft?.routes ?? routesFor(maas, scope);
  const stage = (changes: Partial<Draft>) => {
    setFailed(false);
    setDraft({ revision, routes, ...draft, ...changes });
  };
  const cancel = () => {
    setDraft(undefined);
    setFailed(false);
  };
  const save = async () => {
    if (!draft) return;
    await graph.dispatcher.dispatch({
      kind: "maas.setDecisionPolicy",
      projectId: scope,
      expectedRevision: draft.revision,
      routes: draft.routes,
      repair: draft.repair,
    });
    if (!savedPolicy(graph.getState().maas, scope, draft)) return setFailed(true);
    cancel();
  };
  const shadow = (provider: Provider) => {
    const next = withRoutes(
      routes,
      changeMode("routing", "shadow", provider),
      changeMode("pr_review", "shadow", provider)
    );
    stage({ routes: next, repair: undefined });
  };
  return { maas, draft, failed, revision, routes, stage, cancel, save, shadow };
}

export type Policy = ReturnType<typeof usePolicy>;

export function useRepair(scope: string, policy: Policy) {
  const { maas, routes, draft, revision } = policy;
  const sessions = useSlice((s) => s.sessions);
  const streaming = useSlice((s) => s.streamingBySession);
  const global = routesFor(maas, "");
  const prMode = (
    routes.find((r) => r.scenario === "pr_review") ?? global.find((r) => r.scenario === "pr_review")
  )?.mode;
  const eligible = watchedHeads(sessions, scope).filter((head) => !streaming[head.sessionId]);
  const grants = (maas.repairGrants ?? []).filter((grant) =>
    sessions.some((s) => s.id === grant.sessionId && s.projectId === scope)
  );
  const stale =
    draft &&
    (revision !== draft.revision ||
      (draft.repair && !eligible.some((head) => repairId(head) === repairId(draft.repair))));
  return { stale, global, grants, eligible, prMode };
}
