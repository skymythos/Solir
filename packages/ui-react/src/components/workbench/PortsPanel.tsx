import { ExternalLink, Loader2, Radio, RefreshCw, Square } from "lucide-react";
import type { ListeningPortSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

function resolvePortUrl(entry: ListeningPortSummary): string {
  const url = entry.url.trim();
  if (url) return url;
  return `http://127.0.0.1:${entry.port}`;
}

function resolvePortAddress(url: string, port: number): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || port}`;
  } catch {
    return url;
  }
}

type PortRowProps = {
  entry: ListeningPortSummary;
  projectId: string | undefined;
};

function PortRow({ entry, projectId }: PortRowProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const url = resolvePortUrl(entry);
  const openLabel = `${t("ports.openInBrowser")} ${url}`;

  return (
    <div
      data-testid={`solir-port-row-${entry.port}`}
      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/85 px-2 py-1 text-[11px]"
    >
      <span className="font-mono select-text font-semibold text-foreground" title={url}>
        {resolvePortAddress(url, entry.port)}
      </span>
      <span className="max-w-[110px] truncate font-mono text-muted-foreground">
        {entry.command || entry.address}
      </span>
      {entry.ownedBySolir && (
        <Badge variant="outline" className="px-1 py-0 text-[9.5px]">
          {t("ports.solirOwned")}
        </Badge>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-testid={`solir-port-open-${entry.port}`}
        aria-label={openLabel}
        title={openLabel}
        onClick={() => void dispatch({ kind: "browser.openTab", url })}
        className="size-5"
      >
        <ExternalLink className="size-2.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={entry.ownedBySolir}
        data-testid={`solir-port-kill-${entry.port}`}
        aria-label={t("ports.killAria", { port: entry.port })}
        title={t("ports.killAria", { port: entry.port })}
        onClick={() =>
          void dispatch({
            kind: "ports.kill",
            pid: entry.pid,
            port: entry.port,
            projectId,
          })
        }
        className="size-5 text-destructive hover:text-destructive disabled:opacity-35"
      >
        <Square className="size-2.5" />
      </Button>
    </div>
  );
}

export function PortsPanel() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const ports = useSlice((s) => s.listeningPorts);
  const loading = useSlice((s) => s.portsLoading);

  const projectId = activeProjectId ?? undefined;

  return (
    <div data-testid="solir-ports-panel" className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
          <Radio className="size-3 text-primary" />
          <span>{t("ports.title")}</span>
          <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
            {ports.length}
          </Badge>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={loading}
          data-testid="solir-ports-refresh-btn"
          aria-label={t("ports.refreshAria")}
          title={t("ports.refreshAria")}
          onClick={() => void dispatch({ kind: "ports.list", projectId })}
          className="size-6"
        >
          {loading && <Loader2 className="size-3 animate-spin" />}
          {!loading && <RefreshCw className="size-3" />}
        </Button>
      </div>

      {ports.length === 0 && (
        <div className="text-[11px] text-muted-foreground">{t("ports.empty")}</div>
      )}

      {ports.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {ports.map((entry) => (
            <PortRow
              key={`${entry.pid}:${entry.address}:${entry.port}`}
              entry={entry}
              projectId={projectId}
            />
          ))}
        </div>
      )}
    </div>
  );
}
