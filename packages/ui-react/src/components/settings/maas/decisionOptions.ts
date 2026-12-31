import {
  turnStatus,
  type MaasStateSnapshot,
  type MaasDecisionRoute,
  type MaasRepairGrant,
  type SessionSummary,
} from "@solir/protocol";
import { decisionServices as services, isLocalSession } from "@solir/stave";

export function decisionProviders(maas: MaasStateSnapshot) {
  return maas.providers.flatMap(({ id, name, baseUrl, enabled, hasApiKey }) => {
    if (!enabled) return [];
    const url = baseUrl.replace(/\/$/, "");
    const service = services.find(
      (item) => url === item.origin || url === item.origin + item.version
    );
    if (!service) return [];
    return [{ id, name, service, ready: !!hasApiKey }];
  });
}

export type Provider = ReturnType<typeof decisionProviders>[number];
export type Route = Readonly<MaasDecisionRoute>;
export interface Draft {
  revision: number;
  routes: readonly Route[];
  repair?: Readonly<MaasRepairGrant>;
}

export function routesFor(maas: MaasStateSnapshot, scope: string) {
  return maas.decisionPolicies?.find((item) => item.projectId === scope)?.routes ?? [];
}

export function changeMode(scenario: string, mode: string, provider?: Provider): Route {
  if (mode === "off") return { scenario, mode, providerId: "", model: "" };
  return {
    scenario,
    mode,
    providerId: provider?.id ?? "",
    model: provider?.service.models[0] ?? "",
  };
}

export function withRoutes(routes: readonly Route[], ...changes: Route[]) {
  return [
    ...routes.filter((route) => !changes.some((item) => item.scenario === route.scenario)),
    ...changes.filter((route) => route.mode !== "inherit"),
  ];
}

const jev = /^jev-(latest|(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))$/;
export function validRoute(route: Route, providers: readonly Provider[]) {
  if (route.mode === "off") return !route.providerId && !route.model;
  const provider = providers.find((p) => p.id === route.providerId);
  if (!provider?.ready) return false;
  if (provider.service.id === "typesafe") return jev.test(route.model);
  return provider.service.models.includes(route.model);
}

export function savedPolicy(maas: MaasStateSnapshot, scope: string, draft: Draft) {
  if (maas.decisionRevision !== draft.revision + 1) return false;
  const current = routesFor(maas, scope);
  if (current.length !== draft.routes.length) return false;
  if (draft.repair && !maas.repairGrants?.some((g) => repairId(g) === repairId(draft.repair)))
    return false;
  return draft.routes.every(({ scenario, model, providerId, mode }) =>
    current.some(
      (r) =>
        r.scenario === scenario &&
        r.mode === mode &&
        r.model === model &&
        r.providerId === providerId
    )
  );
}

function isolated(sessions: readonly SessionSummary[], child: SessionSummary) {
  if (child.worktreeMode === "worktree") return !!child.worktreePath;
  if (child.worktreeMode !== "linked" || !child.workspaceId) return false;
  const parent = sessions.find((s) => s.id === child.parentSessionId);
  if (!parent || (parent.workspaceId || parent.id) !== child.workspaceId) return false;
  return isolatedRoot(
    sessions.find((s) => s.id === child.workspaceId),
    child
  );
}

function isolatedRoot(owner: SessionSummary | undefined, child: SessionSummary) {
  return (
    owner &&
    isLocalSession(owner) &&
    !owner.clusterId &&
    owner.projectId === child.projectId &&
    owner.worktreeMode === "worktree" &&
    !!owner.worktreePath
  );
}

function eligible(child: SessionSummary, projectId: string) {
  return (
    child.projectId === projectId &&
    child.parentSessionId &&
    isLocalSession(child) &&
    !child.sideChat &&
    !child.clusterId &&
    !child.remoteWorkspaceId &&
    !child.pendingApproval
  );
}

export function watchedHeads(sessions: readonly SessionSummary[], projectId: string) {
  if (!projectId) return [];
  return sessions
    .filter((session) => eligible(session, projectId) && isolated(sessions, session))
    .flatMap((child) => {
      const run = child.latestRun;
      if (!run?.runId || run.sessionId !== child.id || run.status !== turnStatus.done) return [];
      const urls = new Set(child.boundPrUrls);
      return (child.threadPullRequests ?? [])
        .filter(
          (pr) => pr.runId === run.runId && pr.headSha && urls.has(pr.url) && pr.repairOpen === true
        )
        .map(({ url, headSha }) => ({ sessionId: child.id, url, headSha }));
    });
}

export function repairId(grant?: MaasRepairGrant) {
  if (!grant) return "";
  return JSON.stringify([grant.sessionId, grant.url, grant.headSha]);
}
