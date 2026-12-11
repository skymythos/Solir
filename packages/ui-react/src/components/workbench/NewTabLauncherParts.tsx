import { useTranslation } from "react-i18next";
import {
  FileCode2,
  FileDiff,
  GitBranch,
  Globe,
  MessageSquare,
  MoreHorizontal,
  Radio,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import type { WorkspaceFileNode } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

interface LaunchCardProps {
  readonly testId: string;
  readonly label: string;
  readonly badge?: number;
  readonly icon: typeof Terminal;
  readonly onClick: () => void;
}

function LaunchCard({ testId, label, badge, icon: Icon, onClick }: LaunchCardProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="group flex h-[88px] cursor-pointer flex-col justify-between rounded-2xl border border-border/65 bg-secondary/65 p-3.5 text-left transition-colors hover:border-border-strong hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex w-full items-center justify-between">
        <Icon className="size-4 text-foreground/80 transition-colors group-hover:text-foreground" />
        {Boolean(badge && badge > 0) && (
          <span className="rounded-full bg-background/85 px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
            {badge}
          </span>
        )}
      </div>
      <span className="truncate text-[13px] font-medium text-foreground">{label}</span>
    </button>
  );
}

export function NewTabFileSuggestions({
  matchingFiles,
  onOpenFile,
}: {
  matchingFiles: readonly WorkspaceFileNode[];
  onOpenFile: (path: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="mt-2.5 rounded-xl border border-border/80 bg-background/85 p-1.5 shadow-xs">
      {matchingFiles.length === 0 && (
        <div className="px-2.5 py-2 text-xs text-muted-foreground">
          {t("workbench.noMatchingFiles")}
        </div>
      )}
      {matchingFiles.map((file) => (
        <button
          key={file.path}
          type="button"
          onClick={() => onOpenFile(file.path)}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-secondary"
        >
          <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">{file.path}</span>
        </button>
      ))}
    </div>
  );
}

function NewTabMoreToolsMenu({
  onSelectTool,
}: {
  onSelectTool: (kind: string, title: string) => void;
}) {
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("workbench.moreToolsAria")}
          title={t("workbench.moreToolsAria")}
        >
          <MoreHorizontal className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onSelect={() => onSelectTool("tasks", tNat("native:workbench.tabApprovals"))}
        >
          <ShieldAlert className="size-3.5 text-muted-foreground" />
          <span>{tNat("native:workbench.tabApprovals")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onSelectTool("threads", t("tabs.threads"))}>
          <GitBranch className="size-3.5 text-muted-foreground" />
          <span>{t("tabs.threads")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onSelectTool("sidechat", t("tabs.sideChat"))}>
          <MessageSquare className="size-3.5 text-muted-foreground" />
          <span>{t("tabs.sideChat")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onSelectTool("p2p", tNat("native:workbench.tabP2p"))}>
          <Radio className="size-3.5 text-muted-foreground" />
          <span>{tNat("native:workbench.tabP2p")}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function NewTabLaunchSection({
  supportsDesktop,
  diffsCount,
  onOpenTerminal,
  onOpenFiles,
  onOpenDiff,
  onOpenBrowser,
  onSelectTool,
}: {
  supportsDesktop: boolean;
  diffsCount: number;
  onOpenTerminal: () => void;
  onOpenFiles: () => void;
  onOpenDiff: () => void;
  onOpenBrowser: () => void;
  onSelectTool: (kind: string, title: string) => void;
}) {
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  return (
    <div className="mt-7">
      <div className="mb-2.5 flex items-center justify-between px-0.5">
        <span className="text-xs font-medium text-muted-foreground">
          {t("workbench.openSection")}
        </span>
        <NewTabMoreToolsMenu onSelectTool={onSelectTool} />
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {supportsDesktop && (
          <LaunchCard
            testId="solir-newtab-open-terminal"
            label={t("tabs.terminal")}
            icon={Terminal}
            onClick={onOpenTerminal}
          />
        )}
        <LaunchCard
          testId="solir-newtab-open-files"
          label={tNat("native:workbench.tabFiles")}
          icon={FileCode2}
          onClick={onOpenFiles}
        />
        <LaunchCard
          testId="solir-newtab-open-diff"
          label={tNat("native:workbench.tabDiff")}
          badge={diffsCount}
          icon={FileDiff}
          onClick={onOpenDiff}
        />
        {supportsDesktop && (
          <LaunchCard
            testId="solir-newtab-open-browser"
            label={t("tabs.browser")}
            icon={Globe}
            onClick={onOpenBrowser}
          />
        )}
      </div>
    </div>
  );
}
