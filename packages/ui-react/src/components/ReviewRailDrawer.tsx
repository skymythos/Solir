import type { ComponentType } from "react";
import {
  Bot,
  Code2,
  Cpu,
  FileDiff,
  Home,
  MessageSquare,
  Settings,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import type { PinnedDestinationId } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { ScrollArea, Separator } from "./ui/primitives";

const RAIL_ICONS: Readonly<
  Record<
    PinnedDestinationId,
    { readonly icon: ComponentType<{ className?: string }>; readonly labelKey: MessageKey }
  >
> = {
  home: { icon: Home, labelKey: "ade.destHome" },
  review: { icon: FileDiff, labelKey: "ade.destReview" },
  agents: { icon: Bot, labelKey: "ade.destAgents" },
  skills: { icon: Sparkles, labelKey: "ade.destSkills" },
  mcp: { icon: Cpu, labelKey: "ade.destMcp" },
  settings: { icon: Settings, labelKey: "ade.destSettings" },
};

function railBtnClass(isActive: boolean): string {
  if (isActive) {
    return "bg-accent text-foreground shadow-xs";
  }
  return "text-muted-foreground hover:bg-secondary/80 hover:text-foreground";
}

function ReviewIconRail() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const adeMode = useSlice((s) => s.adeMode);
  const pinnedDestinations = useSlice((s) => s.pinnedDestinations);
  const activeDestination = useSlice((s) => s.activeDestination);

  return (
    <div
      data-testid="solir-review-icon-rail"
      className="flex w-11 shrink-0 flex-col items-center gap-1.5 border-r border-border/80 bg-secondary/40 py-2.5"
    >
      <button
        type="button"
        aria-label={t("ade.modeChat")}
        title={t("ade.modeChat")}
        onClick={() => void dispatch({ kind: "ade.setMode", mode: "chat" })}
        className={cn(
          "inline-flex size-8 cursor-pointer items-center justify-center rounded-lg transition-colors",
          railBtnClass(adeMode === "chat")
        )}
      >
        <MessageSquare className="size-3.5" />
      </button>
      <button
        type="button"
        aria-label={t("ade.modeCode")}
        title={t("ade.modeCode")}
        onClick={() => void dispatch({ kind: "ade.setMode", mode: "code" })}
        className={cn(
          "inline-flex size-8 cursor-pointer items-center justify-center rounded-lg transition-colors",
          railBtnClass(adeMode === "code")
        )}
      >
        <Code2 className="size-3.5" />
      </button>
      <Separator className="my-1 w-6" />
      {pinnedDestinations.map((dest) => {
        const meta = RAIL_ICONS[dest];
        const Icon = meta.icon;
        return (
          <button
            key={dest}
            type="button"
            aria-label={t(meta.labelKey)}
            title={t(meta.labelKey)}
            onClick={() => void dispatch({ kind: "ade.selectDestination", destination: dest })}
            className={cn(
              "inline-flex size-8 cursor-pointer items-center justify-center rounded-lg transition-colors",
              railBtnClass(activeDestination === dest)
            )}
          >
            <Icon className="size-3.5" />
          </button>
        );
      })}
    </div>
  );
}

function ReviewDiffFilesList() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const diffs = useSlice((s) => s.diffs);
  const activeProjectId = useSlice((s) => s.activeProjectId);

  const openFileDiff = (filePath: string) => {
    void dispatch({
      kind: "workspaceTab.upsert",
      tab: {
        id: `diff:${filePath}`,
        kind: "diff",
        title: filePath,
        targetId: filePath,
        projectId: activeProjectId ?? undefined,
        order: 0,
        isPreview: true,
      },
      activate: true,
    });
    void dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
  };

  return (
    <section className="space-y-1.5">
      <div className="flex items-center justify-between px-1">
        <span className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          {t("review.changedFiles")}
        </span>
        <Badge variant="outline">{diffs.length}</Badge>
      </div>
      {diffs.length === 0 && (
        <p className="rounded-lg border border-dashed border-border px-2.5 py-2 text-[11px] text-muted-foreground">
          {t("review.noDiffs")}
        </p>
      )}
      <div className="space-y-1">
        {diffs.map((file) => (
          <button
            key={file.path}
            type="button"
            aria-label={t("review.openDiffAria")}
            onClick={() => openFileDiff(file.path)}
            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-secondary/80"
          >
            <span className="min-w-0 truncate font-mono text-[11.5px] text-foreground">
              {file.path}
            </span>
            <span className="shrink-0 font-mono text-[10px]">
              <span className="text-[var(--ok)]">+{file.added}</span>{" "}
              <span className="text-destructive">-{file.deleted}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function ReviewApprovalsQueue() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const approvalsById = useSlice((s) => s.approvalsById);
  const pending = Object.values(approvalsById).filter((item) => item.status === "pending");

  return (
    <section className="space-y-1.5">
      <div className="flex items-center justify-between px-1">
        <span className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          {t("review.pendingApprovals")}
        </span>
        <Badge variant="warn">{pending.length}</Badge>
      </div>
      {pending.length === 0 && (
        <p className="rounded-lg border border-dashed border-border px-2.5 py-2 text-[11px] text-muted-foreground">
          {t("review.noApprovals")}
        </p>
      )}
      <div className="space-y-1.5">
        {pending.map((ap) => (
          <div key={ap.id} className="space-y-1.5 rounded-xl border border-border bg-card/90 p-2.5">
            <div className="flex items-start justify-between gap-1.5">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                <ShieldAlert className="size-3.5 shrink-0 text-[var(--warn)]" />
                <span className="truncate">{ap.title}</span>
              </span>
              <Badge variant="warn">{ap.riskLevel}</Badge>
            </div>
            <div className="truncate font-mono text-[10.5px] text-muted-foreground">
              {ap.action}
            </div>
            <Button
              size="sm"
              className="h-6 w-full text-[11px]"
              onClick={() => void dispatch({ kind: "approval.openModal", approvalId: ap.id })}
            >
              {t("review.inspectApproval")}
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function ReviewRailDrawer({ inMobileSheet = false }: { inMobileSheet?: boolean }) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div
      data-testid="solir-review-rail-drawer"
      className="flex h-full w-full min-w-0 flex-col overflow-hidden"
    >
      {!inMobileSheet && (
        <div
          data-tauri-drag-region
          className="solir-macos-sidebar-drag-strip hidden h-12 shrink-0 select-none items-center justify-end px-2.5"
        />
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <ReviewIconRail />
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-border/80 px-3 py-2.5">
            <span className="text-xs font-semibold text-foreground">{t("review.title")}</span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("review.closeAria")}
              onClick={() => void dispatch({ kind: "ade.setReviewRailOpen", open: false })}
            >
              <X className="size-3.5" />
            </Button>
          </div>
          <ScrollArea className="flex-1 px-2.5 py-3">
            <div className="space-y-4">
              <ReviewApprovalsQueue />
              <ReviewDiffFilesList />
            </div>
          </ScrollArea>
        </div>
      </div>
    </div>
  );
}
