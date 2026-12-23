import { TerminalSquare } from "lucide-react";
import type { ProjectConfigSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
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

  if (!UTILITY_STRIP_TABS.has(tabKind)) return null;

  const portCount = listeningPorts.length;
  const scriptCount = countConfiguredScripts(projectConfig);
  const hasContent = scriptCount + portCount > 0 || Boolean(activeProjectId);
  if (!hasContent) return null;
  const panels = (
    <div data-testid="solir-workbench-utility-content" className="space-y-2.5 px-2.5 py-2">
      <ProjectScriptsBar />
      <PortsPanel />
    </div>
  );

  return (
    <div data-testid="solir-workbench-utility-strip">
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid="solir-utility-strip-toggle"
            title={t("workbench.utilitiesLabel")}
            aria-label={t("workbench.utilitiesLabel")}
          >
            <TerminalSquare />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="solir-thin-scroll max-h-[75vh] w-[min(24rem,92vw)] overflow-auto p-0"
        >
          {panels}
        </PopoverContent>
      </Popover>
    </div>
  );
}
