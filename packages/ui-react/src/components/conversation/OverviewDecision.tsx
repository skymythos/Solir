import { ShieldQuestion } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import {
  activityRun,
  currentAssignment,
  projectThreads,
  currentSessionApproval,
  projectChild,
  type ProjectThread,
  type StaveState,
} from "@solir/stave";
import { useI18n } from "../../i18n";
import { resolveCliDisplayName } from "../../lib/runtimeOptions";
import { useNativeComponentRegistered } from "../../primitives/NativeComponentRegistry";
import { useSlice } from "../../primitives/StaveContext";
import { approvalBranch } from "../portal/ThreadApproval";

function overviewRequest(state: StaveState, row: ProjectThread) {
  if (state.activeTab !== "chat" || !state.summaryOpen || state.activeApprovalModalId) return;
  if (state.projectThreads.pane !== "threads") return;
  const selected = state.projectThreads.selectedId;
  if (selected && currentAssignment(projectThreads(state), selected)) return;
  const child = row.child;
  if (row.status !== "waiting_approval" || !child || projectChild(state, child.id) !== child)
    return;
  const run = activityRun(row.activity);
  return Object.values(state.approvalsById).find((item) =>
    currentSessionApproval(child, item, run)
  );
}

function locationLabel(project: WorkspaceProject, child: SessionSummary, branch?: string) {
  const direct =
    !child.worktreePath &&
    child.worktreeMode !== "worktree" &&
    (!child.workspaceId || child.workspaceId === project.mainSessionId);
  return [project.name, branch || (direct && project.branch)].filter(Boolean).join(" · ");
}

export function OverviewDecision({ row }: { readonly row: ProjectThread }) {
  const { t } = useI18n();
  const native = useNativeComponentRegistered("solir.security-modal");
  const item = useSlice((s) => overviewRequest(s, row));
  const project = useSlice((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const branch = useSlice((s) => approvalBranch(s.sessions, row.child));
  const runtime = useSlice((s) => s.clis.find((cli) => cli.id === row.child?.cli));
  if (native || !item?.id || !project || !row.child) return null;
  const agent = resolveCliDisplayName(row.child.cli, runtime?.name);
  const title = t("threads.allowAction", { agent });
  const location = locationLabel(project, row.child, branch);
  return (
    <section
      aria-label={title}
      data-testid="overview-decision"
      className="mx-2 mb-4 min-w-0 rounded-xl border border-border bg-card p-3.5 text-[13px]"
    >
      <div className="flex items-center gap-2 font-medium wrap-anywhere">
        <ShieldQuestion className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        {title}
      </div>
      <div
        key={item.id}
        data-solir-approval={item.id}
        data-testid="solir-portal-approval-card"
        data-layout="overview"
        className="mt-3 min-w-0"
      >
        <div className="rounded-lg bg-foreground/[0.04] px-3 py-2 font-mono whitespace-pre-wrap wrap-anywhere">
          {item.action}
          {item.impactScope && item.impactScope !== item.action && (
            <div className="text-xs text-muted-foreground">{item.impactScope}</div>
          )}
        </div>
        <span
          slot="location"
          title={location}
          className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
        >
          {location}
        </span>
      </div>
    </section>
  );
}
