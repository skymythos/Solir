import { Folder, Plus, RefreshCw, Settings2 } from "lucide-react";
import type {
  ConnectorConnectionStateName,
  SessionSummary,
  WorkspaceProject,
} from "@solir/protocol";
import type { SidebarProjectGroup } from "../../lib/sidebarGroups";
import { SidebarSessionRow } from "./SidebarSessionRow";
import { activeConnectorCluster } from "@solir/stave";
import { useI18n, type MessageKey } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";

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

function RemoteProjectRow({
  proj,
  threads,
  pending,
}: {
  proj: WorkspaceProject;
  threads: readonly SessionSummary[];
  pending: ReadonlySet<string>;
}) {
  const dispatch = useDispatch();
  return (
    <div className="space-y-0.5">
      <button
        type="button"
        onClick={() => void dispatch({ kind: "project.select", projectId: proj.id })}
        className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-foreground/85 transition-colors hover:bg-foreground/[0.05]"
      >
        <Folder className="size-4 shrink-0 text-foreground/70" />
        <span className="truncate font-medium">{proj.name}</span>
      </button>
      {threads.length > 0 && (
        <div>
          {threads.map((th) => (
            <SidebarSessionRow key={th.id} sess={th} source="remote" pending={pending.has(th.id)} />
          ))}
        </div>
      )}
    </div>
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

export function SidebarRemoteSection({
  groups,
  standaloneChats,
  pending,
}: {
  groups: readonly SidebarProjectGroup[];
  standaloneChats: readonly SessionSummary[];
  pending: ReadonlySet<string>;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const cluster = useSlice(activeConnectorCluster);
  const loading = useSlice((s) => s.connectorRemoteLoading);
  const hasMore = useSlice((s) => s.connectorRemoteHasMore);
  const page = useSlice((s) => s.connectorRemotePage);

  if (!cluster) return null;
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

      {groups.map(({ project, sessions }) => (
        <RemoteProjectRow key={project.id} proj={project} threads={sessions} pending={pending} />
      ))}
      <div className="space-y-0.5">
        {standaloneChats.map((sess) => (
          <SidebarSessionRow
            key={sess.id}
            sess={sess}
            source="remote"
            pending={pending.has(sess.id)}
          />
        ))}
      </div>

      {groups.length === 0 && standaloneChats.length === 0 && (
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
