import { Cloud, FolderGit2, MessageSquare, Plus, RefreshCw, Settings2 } from "lucide-react";
import type {
  ConnectorConnectionStateName,
  SessionSummary,
  WorkspaceProject,
} from "@solir/protocol";
import { activeConnectorCluster } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";

const STATE_DOT_VAR: Readonly<Record<ConnectorConnectionStateName, string>> = {
  online: "var(--ok)",
  connecting: "var(--warn)",
  offline: "var(--muted-foreground)",
  unpaired: "var(--muted-foreground)",
  disabled_workstation: "var(--destructive)",
  auth_error: "var(--destructive)",
};

const STATE_KEY: Readonly<Record<ConnectorConnectionStateName, MessageKey>> = {
  online: "connector.stateOnline",
  connecting: "connector.stateConnecting",
  offline: "connector.stateOffline",
  unpaired: "connector.stateUnpaired",
  disabled_workstation: "connector.stateWorkstation",
  auth_error: "connector.stateAuthError",
};

function rowStyle(active: boolean): string {
  if (active) return "bg-foreground/[0.08] font-medium text-foreground";
  return "text-foreground/75 hover:bg-foreground/[0.05] hover:text-foreground";
}

function RemoteProjectRow({
  proj,
  threads,
  activeSessionId,
}: {
  proj: WorkspaceProject;
  threads: readonly SessionSummary[];
  activeSessionId: string;
}) {
  const dispatch = useDispatch();
  return (
    <div className="space-y-0.5">
      <button
        type="button"
        onClick={() => void dispatch({ kind: "project.select", projectId: proj.id })}
        className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[8px] px-2 text-left text-[12.5px] text-foreground/85 transition-colors hover:bg-foreground/[0.05]"
      >
        <FolderGit2 className="size-3.5 shrink-0 text-primary/80" />
        <span className="truncate font-medium">{proj.name}</span>
      </button>
      {threads.length > 0 && (
        <div className="ml-3 space-y-0.5 border-l border-border/70 pl-2">
          {threads.map((th) => (
            <button
              key={th.id}
              type="button"
              onClick={() => void dispatch({ kind: "session.select", sessionId: th.id })}
              className={cn(
                "flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-left text-[12px] transition-colors",
                rowStyle(th.id === activeSessionId)
              )}
            >
              <span className="truncate">{th.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function UnpairedRemotePrompt() {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <section aria-label={t("connector.remoteSectionTitle")} className="space-y-1.5">
      <div className="flex items-center justify-between pr-1 pl-2.5">
        <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground/80">
          <Cloud className="size-3" />
          <span>{t("connector.remoteSectionTitle")}</span>
        </span>
      </div>
      <button
        type="button"
        onClick={() => void dispatch({ kind: "connector.setQuickPairModal", open: true })}
        className="flex w-full cursor-pointer items-center gap-2 rounded-[9px] border border-dashed border-border/80 px-2.5 py-2 text-left text-[12px] text-muted-foreground transition-colors hover:border-primary/40 hover:bg-foreground/[0.04] hover:text-foreground"
      >
        <Plus className="size-3.5 shrink-0 text-primary" />
        <span className="truncate">{t("connector.pairCluster")}</span>
      </button>
    </section>
  );
}

function RemoteSectionHeader({
  clusterId,
  label,
  state,
  loading,
}: {
  clusterId: string;
  label: string;
  state: ConnectorConnectionStateName;
  loading: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="flex items-center justify-between gap-1 pr-1 pl-2.5">
      <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground/80">
        <span
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: STATE_DOT_VAR[state] }}
        />
        <span className="truncate">
          {t("connector.cloud")} · {label}
        </span>
      </span>
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          aria-label={t("connector.refreshAction")}
          title={t("connector.refreshAction")}
          onClick={() =>
            void dispatch({
              kind: "connector.refreshRemote",
              clusterId,
              page: 1,
            })
          }
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground/55 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <RefreshCw className={cn("size-3", loading && "animate-spin")} />
        </button>
        <button
          type="button"
          aria-label={t("connector.newRemoteChat")}
          title={t("connector.newRemoteChat")}
          onClick={() =>
            void dispatch({
              kind: "session.create",
              title: t("connector.newRemoteChat"),
              executionEnv: "remote",
              clusterId,
            })
          }
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground/55 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <Plus className="size-3.5" />
        </button>
        <button
          type="button"
          aria-label={t("connector.openSettings")}
          title={t("connector.openSettings")}
          onClick={() => void dispatch({ kind: "nav.setSettingsSection", section: "connector" })}
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-foreground/55 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <Settings2 className="size-3" />
        </button>
      </div>
    </div>
  );
}

export function SidebarRemoteSection({ query }: { query: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const cluster = useSlice(activeConnectorCluster);
  const profilesCount = useSlice((s) => s.connector.profiles.length);
  const sessions = useSlice((s) => s.sessions);
  const projects = useSlice((s) => s.projects);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const loading = useSlice((s) => s.connectorRemoteLoading);
  const hasMore = useSlice((s) => s.connectorRemoteHasMore);
  const page = useSlice((s) => s.connectorRemotePage);

  if (profilesCount === 0 || !cluster) {
    return <UnpairedRemotePrompt />;
  }

  const remoteProjects = projects.filter(
    (p) =>
      !p.archived &&
      p.executionEnv === "remote" &&
      p.clusterId === cluster.clusterId &&
      (!query || p.name.toLowerCase().includes(query))
  );
  const remoteSessions = sessions.filter(
    (s) =>
      !s.archived &&
      s.executionEnv === "remote" &&
      s.clusterId === cluster.clusterId &&
      (!query || s.title.toLowerCase().includes(query))
  );
  const standaloneChats = remoteSessions.filter((s) => !s.projectId);

  return (
    <section aria-label={t("connector.remoteSectionTitle")} className="space-y-1.5">
      <RemoteSectionHeader
        clusterId={cluster.clusterId}
        label={cluster.label}
        state={cluster.state}
        loading={loading}
      />

      {cluster.state !== "online" && (
        <div className="mx-2 rounded-md bg-secondary/70 px-2 py-1 text-[10.5px] text-muted-foreground">
          {t(STATE_KEY[cluster.state])}
        </div>
      )}

      {remoteProjects.map((proj) => (
        <RemoteProjectRow
          key={proj.id}
          proj={proj}
          threads={remoteSessions.filter((s) => s.projectId === proj.id)}
          activeSessionId={activeSessionId}
        />
      ))}

      <div className="space-y-0.5">
        {standaloneChats.map((sess) => (
          <button
            key={sess.id}
            type="button"
            onClick={() => void dispatch({ kind: "session.select", sessionId: sess.id })}
            className={cn(
              "flex h-8 w-full cursor-pointer items-center gap-2 rounded-[9px] px-2.5 text-left text-[12.5px] transition-colors",
              rowStyle(sess.id === activeSessionId)
            )}
          >
            <MessageSquare className="size-3.5 shrink-0 opacity-65" />
            <span className="truncate">{sess.title}</span>
          </button>
        ))}
      </div>

      {remoteProjects.length === 0 && standaloneChats.length === 0 && (
        <div className="px-2.5 py-1 text-[11.5px] text-muted-foreground/75">
          {t("connector.noRemoteSessions")}
        </div>
      )}

      {hasMore && (
        <button
          type="button"
          onClick={() =>
            void dispatch({
              kind: "connector.refreshRemote",
              clusterId: cluster.clusterId,
              page: page + 1,
            })
          }
          className="w-full cursor-pointer rounded-md px-2 py-1 text-center text-[11px] font-medium text-primary hover:bg-foreground/[0.05]"
        >
          {t("connector.loadMore")}
        </button>
      )}
    </section>
  );
}
