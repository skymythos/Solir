import { useState } from "react";
import { ChevronDown, ChevronRight, Radio, TerminalSquare } from "lucide-react";
import type { ProjectConfigSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { PortsPanel } from "./PortsPanel";
import { ProjectScriptsBar } from "./ProjectScriptsBar";

const UTILITY_STRIP_TABS: ReadonlySet<string> = new Set(["terminal", "files", "diff"]);

function countConfiguredScripts(config: ProjectConfigSummary | null): number {
  if (!config || !config.found) return 0;
  return config.setupScripts.length + config.archiveScripts.length + config.namedScripts.length;
}

export function WorkbenchUtilityStrip({ tabKind }: { readonly tabKind: string }) {
  const { t } = useI18n();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const listeningPorts = useSlice((s) => s.listeningPorts);
  const projectConfig = useSlice((s) => s.projectConfig);
  const [expanded, setExpanded] = useState(false);

  if (!UTILITY_STRIP_TABS.has(tabKind)) return null;

  const portCount = listeningPorts.length;
  const scriptCount = countConfiguredScripts(projectConfig);
  const hasContent = portCount > 0 || scriptCount > 0 || Boolean(activeProjectId);
  if (!hasContent) return null;

  return (
    <div
      data-testid="solir-workbench-utility-strip"
      className="mb-2 shrink-0 overflow-hidden rounded-xl border border-border bg-card/85"
    >
      <button
        type="button"
        data-testid="solir-utility-strip-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          {expanded && <ChevronDown className="size-3" />}
          {!expanded && <ChevronRight className="size-3" />}
          <span>{t("workbench.utilitiesLabel")}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          {scriptCount > 0 && (
            <Badge variant="secondary" className="gap-1 px-1.5 py-0 text-[10px]">
              <TerminalSquare className="size-2.5" />
              <span>{t("workbench.utilitiesScriptsCount", { count: scriptCount })}</span>
            </Badge>
          )}
          {portCount > 0 && (
            <Badge variant="ok" className="gap-1 px-1.5 py-0 text-[10px]">
              <Radio className="size-2.5" />
              <span>{t("workbench.utilitiesPortsCount", { count: portCount })}</span>
            </Badge>
          )}
        </span>
      </button>

      {expanded && (
        <div
          data-testid="solir-workbench-utility-content"
          className="space-y-2.5 border-t border-border bg-secondary/20 px-2.5 py-2"
        >
          <ProjectScriptsBar />
          <PortsPanel />
        </div>
      )}
    </div>
  );
}
