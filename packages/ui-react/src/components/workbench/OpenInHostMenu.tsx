import type { ComponentType, ReactNode } from "react";
import { ChevronDown, Code2, ExternalLink, FolderOpen, RefreshCw, Terminal } from "lucide-react";
import type { StaveState } from "@solir/stave";
import { useI18n, type MessageKey } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

type IconComponent = ComponentType<{ className?: string }>;
type HostAppItem = StaveState["hostApps"][number];

const CATEGORY_ICON: Readonly<Record<string, IconComponent>> = {
  editor: Code2,
  terminal: Terminal,
  file_manager: FolderOpen,
  files: FolderOpen,
};

const CATEGORY_LABEL_KEY: Readonly<Record<string, MessageKey>> = {
  editor: "hostApps.categoryEditor",
  terminal: "hostApps.categoryTerminal",
  file_manager: "hostApps.categoryFileManager",
  files: "hostApps.categoryFileManager",
};

export interface OpenInHostMenuProps {
  readonly targetPath: string;
  readonly compact?: boolean;
  readonly viewerOptions?: ReactNode;
  readonly testId?: string;
  readonly className?: string;
}

function triggerClass(compact: boolean): string {
  if (compact) return "size-7 border-none bg-transparent p-0 shadow-none hover:bg-accent";
  return "h-7 gap-1 px-2.5 text-xs";
}

function iconClass(compact: boolean): string {
  if (compact) return "size-3.5";
  return "size-3.5";
}

function HostAppMenuItem({
  app,
  onSelect,
}: {
  readonly app: HostAppItem;
  readonly onSelect: (appId: string) => void;
}) {
  const { t } = useI18n();
  const Icon = CATEGORY_ICON[app.category] ?? ExternalLink;
  const categoryKey = CATEGORY_LABEL_KEY[app.category];

  return (
    <DropdownMenuItem
      data-testid={`solir-open-in-app-${app.id}`}
      onSelect={() => onSelect(app.id)}
      className="justify-between text-xs"
    >
      <span className="inline-flex min-w-0 items-center gap-2">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate font-medium text-foreground">{app.name}</span>
      </span>
      {categoryKey && (
        <span className="shrink-0 text-[10.5px] text-muted-foreground">{t(categoryKey)}</span>
      )}
    </DropdownMenuItem>
  );
}

export function OpenInHostMenu({
  targetPath,
  viewerOptions,
  compact = false,
  testId = "solir-open-in-host-trigger",
  className,
}: OpenInHostMenuProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const hostApps = useSlice((s) => s.hostApps);

  const granted = useSlice((s) => s.hostAppsDiscoveryGranted);
  const trimmedPath = targetPath.trim();
  const handleOpenChange = (open: boolean) => {
    if (open && trimmedPath && hostApps.length === 0 && (!viewerOptions || granted)) {
      void dispatch({ kind: "tools.detectHostApps" });
    }
  };

  return (
    <DropdownMenu onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!trimmedPath && !viewerOptions}
          data-testid={testId}
          aria-label={t("hostApps.openInAria")}
          title={t("hostApps.openInAria")}
          className={cn(triggerClass(compact), className)}
        >
          <FolderOpen className={iconClass(compact)} />
          {!compact && (
            <>
              <span>{t("hostApps.openIn")}</span>
              <ChevronDown className="size-3 opacity-70" />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        data-testid="solir-open-in-host-menu"
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-52 max-w-[min(22rem,95vw)] overflow-y-auto"
      >
        {viewerOptions}
        {trimmedPath && <HostActions trimmedPath={trimmedPath} grouped={Boolean(viewerOptions)} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function HostActions({ trimmedPath, grouped }: { trimmedPath: string; grouped: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const hostApps = useSlice((s) => s.hostApps);
  const discoveryGranted = useSlice((s) => s.hostAppsDiscoveryGranted);
  const installedApps = hostApps.filter((app) => app.installed);
  const hasInstalledFinder = installedApps.some((app) => app.id === "finder");

  const openInApp = (appId?: string) => {
    if (!trimmedPath) return;
    if (appId) {
      void dispatch({ kind: "workspace.openInHost", path: trimmedPath, app: appId });
      return;
    }
    void dispatch({ kind: "workspace.openInHost", path: trimmedPath });
  };

  return (
    <>
      {grouped && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t("extension.otherApp")}</DropdownMenuLabel>
        </>
      )}
      {installedApps.length > 0 && (
        <>
          {!grouped && <DropdownMenuLabel>{t("hostApps.installedHeading")}</DropdownMenuLabel>}
          {installedApps.map((app) => (
            <HostAppMenuItem key={app.id} app={app} onSelect={openInApp} />
          ))}
          <DropdownMenuSeparator />
        </>
      )}
      {!hasInstalledFinder && (
        <DropdownMenuItem
          data-testid="solir-open-in-default"
          onSelect={() => openInApp()}
          className="text-xs"
        >
          <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
          <span>{t("hostApps.openInFinder")}</span>
        </DropdownMenuItem>
      )}
      {installedApps.length === 0 && !discoveryGranted && (
        <p className="px-2 py-1.5 text-[11px] leading-snug text-muted-foreground">
          {t("hostApps.discoveryHint")}
        </p>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        data-testid="solir-open-in-refresh"
        onSelect={() => void dispatch({ kind: "tools.detectHostApps" })}
        className="text-xs text-muted-foreground"
      >
        <RefreshCw className="size-3 shrink-0" />
        <span>{t("hostApps.refreshApps")}</span>
      </DropdownMenuItem>
    </>
  );
}
