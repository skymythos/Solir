import { Code2, FolderGit2, Globe } from "lucide-react";
import type { ConnectorBrowserModeName, ConnectorClusterProfileSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";

function resolveBrowserModeButtonClass(active: boolean): string {
  if (active) {
    return "cursor-pointer whitespace-nowrap rounded-full bg-card px-3 py-1 text-xs leading-5 font-medium text-foreground shadow-xs ring-1 ring-black/[0.04] transition-[background-color,color,box-shadow] duration-150 dark:ring-white/[0.08]";
  }
  return "cursor-pointer whitespace-nowrap rounded-full px-3 py-1 text-xs leading-5 text-muted-foreground transition-[background-color,color] duration-150 hover:text-foreground";
}

export function ConnectorCapabilitiesCard({
  cluster,
}: {
  cluster: ConnectorClusterProfileSummary;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const browserMode: ConnectorBrowserModeName = cluster.capabilities?.browserMode ?? "isolated";
  const vscodeAvailable = cluster.capabilities?.desktopVscodeAvailable === true;

  const setBrowserMode = (mode: ConnectorBrowserModeName) => {
    void dispatch({ kind: "connector.setBrowserMode", clusterId: cluster.clusterId, mode });
  };

  let vscodeStatusLabel = t("connector.capabilitiesUnavailable");
  if (vscodeAvailable) {
    vscodeStatusLabel = t("connector.capabilitiesAvailable");
  }

  return (
    <div className="space-y-3 rounded-2xl border border-border/75 bg-card/85 p-4">
      <div className="space-y-0.5">
        <h3 className="text-sm font-semibold text-foreground">
          {t("connector.capabilitiesTitle")}
        </h3>
        <p className="text-xs text-muted-foreground">{t("connector.capabilitiesDesc")}</p>
      </div>

      <div className="divide-y divide-border/55 rounded-xl border border-border/75 bg-secondary/25">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <FolderGit2 className="size-4 text-primary/80" />
            <div>
              <div className="text-xs font-medium text-foreground">
                {t("connector.capabilitiesTunnelTitle")}
              </div>
              <div className="font-mono text-[11px] text-muted-foreground">
                {t("connector.capabilitiesTunnelDesc")}
              </div>
            </div>
          </div>
          <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[11px] text-foreground">
            {cluster.directories.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Code2 className="size-4 text-primary/80" />
            <div>
              <div className="text-xs font-medium text-foreground">
                {t("connector.capabilitiesIdeTitle")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t("connector.capabilitiesIdeDesc")}
              </div>
            </div>
          </div>
          <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground">
            {vscodeStatusLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Globe className="size-4 text-primary/80" />
            <div>
              <div className="text-xs font-medium text-foreground">
                {t("connector.capabilitiesBrowserTitle")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                {t("connector.capabilitiesBrowserDesc")}
              </div>
            </div>
          </div>
          <div className="inline-grid grid-cols-2 gap-0.5 rounded-full bg-foreground/[0.055] p-1">
            <button
              type="button"
              className={resolveBrowserModeButtonClass(browserMode === "isolated")}
              onClick={() => setBrowserMode("isolated")}
            >
              {t("connector.browserModeIsolated")}
            </button>
            <button
              type="button"
              className={resolveBrowserModeButtonClass(browserMode === "attach")}
              onClick={() => setBrowserMode("attach")}
            >
              {t("connector.browserModeAttach")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
