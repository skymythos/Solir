import { useState } from "react";
import { Archive } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { ArchiveCleanupDialog, type ArchiveCleanupScope } from "./ArchiveCleanupDialog";
import { ArchivedProjectRow, ArchivedSessionRow } from "./ArchiveItemRows";
import { ArchiveChatsToolbar, ArchiveFilterBar, type ArchiveFilter } from "./ArchiveSectionParts";
import { StorageCleanupCard } from "./StorageCleanupCard";

function ArchivedProjectsCard({
  archivedProjects,
}: {
  readonly archivedProjects: readonly WorkspaceProject[];
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="space-y-2 rounded-2xl border border-border bg-card p-4">
      <div className="text-xs font-medium text-foreground">
        {t("settings.archiveProjects")} ({archivedProjects.length})
      </div>
      {archivedProjects.length === 0 && (
        <p className="py-3 text-xs text-muted-foreground">{t("settings.archiveEmptyProjects")}</p>
      )}
      {archivedProjects.length > 0 && (
        <div className="space-y-2">
          {archivedProjects.map((proj) => (
            <ArchivedProjectRow
              key={proj.id}
              proj={proj}
              onOpen={() => void dispatch({ kind: "project.select", projectId: proj.id })}
              onRestore={() =>
                void dispatch({
                  kind: "project.setArchived",
                  projectId: proj.id,
                  archived: false,
                })
              }
              onDelete={() => void dispatch({ kind: "project.delete", projectId: proj.id })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ArchivedChatsCard({
  archivedSessions,
  selectedSet,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  onRequestCleanup,
}: {
  readonly archivedSessions: readonly SessionSummary[];
  readonly selectedSet: ReadonlySet<string>;
  readonly selectedIds: readonly string[];
  readonly onToggleSelect: (id: string) => void;
  readonly onToggleSelectAll: () => void;
  readonly onRequestCleanup: (scope: ArchiveCleanupScope) => void;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="space-y-2 rounded-2xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-medium text-foreground">
          {t("settings.archiveChats")} ({archivedSessions.length})
        </div>
        {archivedSessions.length > 0 && (
          <ArchiveChatsToolbar
            totalCount={archivedSessions.length}
            selectedCount={selectedIds.length}
            onToggleSelectAll={onToggleSelectAll}
            onRequestClearAll={() => onRequestCleanup({ mode: "all" })}
            onRequestDeleteSelected={() => onRequestCleanup({ mode: "selected", ids: selectedIds })}
          />
        )}
      </div>
      {archivedSessions.length === 0 && (
        <p className="py-3 text-xs text-muted-foreground">{t("settings.archiveEmptyChats")}</p>
      )}
      {archivedSessions.length > 0 && (
        <div className="space-y-2">
          {archivedSessions.map((sess) => (
            <ArchivedSessionRow
              key={sess.id}
              sess={sess}
              selected={selectedSet.has(sess.id)}
              onToggleSelect={() => onToggleSelect(sess.id)}
              onOpen={() => void dispatch({ kind: "session.select", sessionId: sess.id })}
              onRestore={() =>
                void dispatch({
                  kind: "session.setArchived",
                  sessionId: sess.id,
                  archived: false,
                })
              }
              onDelete={() => void dispatch({ kind: "session.delete", sessionId: sess.id })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function ArchiveSettingsSection() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const projects = useSlice((s) => s.projects);
  const sessions = useSlice((s) => s.sessions);
  const [filter, setFilter] = useState<ArchiveFilter>("all");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmScope, setConfirmScope] = useState<ArchiveCleanupScope | null>(null);

  const archivedProjects = projects.filter((p) => p.archived);
  const archivedSessions = sessions.filter((s) => s.archived);
  const activeSelectedIds = archivedSessions.filter((s) => selectedIds.has(s.id)).map((s) => s.id);
  const activeSelectedSet = new Set(activeSelectedIds);

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        return next;
      }
      next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    if (activeSelectedIds.length === archivedSessions.length) {
      setSelectedIds(new Set());
      return;
    }
    setSelectedIds(new Set(archivedSessions.map((s) => s.id)));
  };

  const handleConfirmCleanup = () => {
    if (!confirmScope) return;
    if (confirmScope.mode === "all") {
      void dispatch({ kind: "session.purgeArchived" });
    }
    if (confirmScope.mode === "selected") {
      void dispatch({ kind: "session.purgeArchived", sessionIds: confirmScope.ids });
    }
    setSelectedIds(new Set());
    setConfirmScope(null);
  };

  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Archive className="size-4 text-primary" />
          <h2 className="font-sans text-base font-semibold text-foreground">
            {t("settings.archiveTitle")}
          </h2>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("settings.archiveSubtitle")}
        </p>
      </div>

      <ArchiveFilterBar
        filter={filter}
        setFilter={setFilter}
        projCount={archivedProjects.length}
        sessCount={archivedSessions.length}
      />

      {filter !== "chats" && <ArchivedProjectsCard archivedProjects={archivedProjects} />}

      {filter !== "projects" && (
        <ArchivedChatsCard
          archivedSessions={archivedSessions}
          selectedSet={activeSelectedSet}
          selectedIds={activeSelectedIds}
          onToggleSelect={handleToggleSelect}
          onToggleSelectAll={handleToggleSelectAll}
          onRequestCleanup={setConfirmScope}
        />
      )}

      <ArchiveCleanupDialog
        scope={confirmScope}
        totalCount={archivedSessions.length}
        onCancel={() => setConfirmScope(null)}
        onConfirm={handleConfirmCleanup}
      />

      <StorageCleanupCard />
    </section>
  );
}
