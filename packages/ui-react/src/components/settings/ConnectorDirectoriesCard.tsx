import { FolderGit2, FolderPlus, Trash2 } from "lucide-react";
import type { ConnectorClusterProfileSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

export function ConnectorDirectoriesCard({ cluster }: { cluster: ConnectorClusterProfileSummary }) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold text-foreground">
            {t("connector.authorizedDirsTitle")}
          </h3>
          <p className="text-xs text-muted-foreground">{t("connector.authorizedDirsDesc")}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            void dispatch({ kind: "connector.pickDirectory", clusterId: cluster.clusterId })
          }
        >
          <FolderPlus className="mr-1.5 size-3.5" />
          {t("connector.addDirAction")}
        </Button>
      </div>

      {cluster.directories.length === 0 && (
        <div className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
          {t("connector.noDirsYet")}
        </div>
      )}

      {cluster.directories.length > 0 && (
        <div className="space-y-1.5">
          {cluster.directories.map((dir) => (
            <div
              key={dir.id || dir.path}
              className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-secondary/35 px-3 py-2"
            >
              <div className="flex min-w-0 items-center gap-2">
                <FolderGit2 className="size-4 shrink-0 text-primary/80" />
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-foreground">{dir.label}</div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">
                    {dir.path}
                  </div>
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t("connector.removeDirAction")}
                onClick={() =>
                  void dispatch({
                    kind: "connector.removeDirectory",
                    clusterId: cluster.clusterId,
                    directoryId: dir.id || dir.path,
                  })
                }
              >
                <Trash2 className="size-3.5 text-destructive" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
