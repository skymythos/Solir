import { useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Cookie, Crosshair, Globe, Plus, RotateCw, X } from "lucide-react";
import type { BrowserPartitionMode, BrowserSlotTab } from "@solir/stave";
import { useI18n, type TranslateFn } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";

function resolveModeLabel(mode: BrowserPartitionMode, t: TranslateFn): string {
  if (mode === "sandbox_preview") return t("browser.modePreview");
  return t("browser.modeUser");
}

function resolveModeVariant(mode: BrowserPartitionMode): BadgeProps["variant"] {
  if (mode === "sandbox_preview") return "warn";
  return "ok";
}

function resolveTabPillClass(isActive: boolean): string {
  if (isActive) return "border-border bg-card text-foreground shadow-xs";
  return "border-transparent bg-secondary/60 text-muted-foreground hover:text-foreground";
}

export function resolveNextPartitionMode(current: BrowserPartitionMode): BrowserPartitionMode {
  if (current === "user") return "sandbox_preview";
  return "user";
}

export function BrowserTabStrip({
  tabs,
  activeTabId,
  preferredMode,
}: {
  tabs: readonly BrowserSlotTab[];
  activeTabId: string | null;
  preferredMode: BrowserPartitionMode;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {tabs.map((tab) => {
        const isActive = tab.tabId === activeTabId;
        return (
          <div
            key={tab.tabId}
            className={cn(
              "inline-flex max-w-[180px] items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors",
              resolveTabPillClass(isActive)
            )}
          >
            <button
              type="button"
              onClick={() => void dispatch({ kind: "browser.activateTab", tabId: tab.tabId })}
              className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-1 truncate"
            >
              <Globe className="size-3 shrink-0" />
              <span className="truncate">{tab.title || tab.url}</span>
            </button>
            {tab.suspended && <Badge variant="outline">{t("browser.suspendedBadge")}</Badge>}
            <button
              type="button"
              aria-label={t("browser.closeTabAria")}
              onClick={() => void dispatch({ kind: "browser.closeTab", tabId: tab.tabId })}
              className="inline-flex shrink-0 cursor-pointer items-center rounded p-0.5 hover:bg-background/60"
            >
              <X className="size-3" />
            </button>
          </div>
        );
      })}
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          void dispatch({
            kind: "browser.openTab",
            url: "https://example.com",
            mode: preferredMode,
          })
        }
        className="h-7 gap-1 px-2 text-[11px]"
      >
        <Plus className="size-3" />
        <span>{t("browser.newTab")}</span>
      </Button>
    </div>
  );
}

function resolveAnnotateBtnClass(active: boolean): string {
  if (active) return "border-foreground bg-foreground text-background";
  return "border-border bg-card text-foreground hover:bg-secondary";
}

function BrowserAddressActions({
  activeTabId,
  activeMode,
  onToggleMode,
  annotationMode,
  annotationCount,
}: {
  activeTabId?: string;
  activeMode: BrowserPartitionMode;
  onToggleMode: () => void;
  annotationMode: boolean;
  annotationCount: number;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <>
      <button
        type="button"
        disabled={!activeTabId}
        aria-label={t("browser.annotateToggleAria")}
        aria-pressed={annotationMode}
        title={t("browser.annotateToggleAria")}
        onClick={() =>
          void dispatch({
            kind: "browser.setAnnotationMode",
            tabId: activeTabId,
            enabled: !annotationMode,
          })
        }
        className={cn(
          "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45",
          resolveAnnotateBtnClass(annotationMode)
        )}
      >
        <Crosshair className="size-3" />
        <span>{t("browser.annotateToggle")}</span>
        {annotationCount > 0 && (
          <span className="rounded-full bg-current/15 px-1 font-mono text-[10px]">
            {annotationCount}
          </span>
        )}
      </button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-label={t("browser.cookiesButtonAria")}
        title={t("browser.cookiesButtonAria")}
        onClick={() => void dispatch({ kind: "browser.setCookieDialogOpen", open: true })}
        className="h-7 shrink-0 gap-1 px-2 text-[11px]"
      >
        <Cookie className="size-3" />
        <span>{t("browser.cookiesButton")}</span>
      </Button>
      <button
        type="button"
        aria-label={t("browser.modeSwitchAria")}
        title={resolveModeLabel(resolveNextPartitionMode(activeMode), t)}
        onClick={onToggleMode}
        className="shrink-0 cursor-pointer"
      >
        <Badge variant={resolveModeVariant(activeMode)}>{resolveModeLabel(activeMode, t)}</Badge>
      </button>
    </>
  );
}

function BrowserNavButtons({ activeTab }: { activeTab: BrowserSlotTab | null }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const tabId = activeTab?.tabId;

  return (
    <>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={!activeTab?.canGoBack}
        aria-label={t("browser.backAria")}
        onClick={() => void dispatch({ kind: "browser.goBack", tabId })}
      >
        <ArrowLeft className="size-3.5" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={!activeTab?.canGoForward}
        aria-label={t("browser.forwardAria")}
        onClick={() => void dispatch({ kind: "browser.goForward", tabId })}
      >
        <ArrowRight className="size-3.5" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={!activeTab}
        aria-label={t("browser.reloadAria")}
        onClick={() => void dispatch({ kind: "browser.reload", tabId })}
      >
        <RotateCw className="size-3.5" />
      </Button>
    </>
  );
}

export function BrowserAddressBar({
  activeTab,
  preferredMode,
  onToggleMode,
  annotationMode,
  annotationCount,
}: {
  activeTab: BrowserSlotTab | null;
  preferredMode: BrowserPartitionMode;
  onToggleMode: () => void;
  annotationMode: boolean;
  annotationCount: number;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [draftUrl, setDraftUrl] = useState(activeTab?.url ?? "");
  const [editing, setEditing] = useState(false);

  const currentUrl = activeTab?.url ?? "";
  let displayedUrl = currentUrl;
  if (editing) displayedUrl = draftUrl;
  const activeMode = activeTab?.mode ?? preferredMode;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const targetUrl = displayedUrl.trim();
    if (!targetUrl) return;
    setEditing(false);
    if (!activeTab) {
      void dispatch({ kind: "browser.openTab", url: targetUrl, mode: preferredMode });
      return;
    }
    void dispatch({ kind: "browser.navigate", tabId: activeTab.tabId, url: targetUrl });
  };

  return (
    <div className="space-y-1.5">
      <form onSubmit={handleSubmit} className="flex items-center gap-1">
        <BrowserNavButtons activeTab={activeTab} />
        <input
          type="text"
          value={displayedUrl}
          aria-label={t("browser.urlInputAria")}
          placeholder={t("browser.urlPlaceholder")}
          onFocus={() => {
            setDraftUrl(currentUrl);
            setEditing(true);
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setDraftUrl(e.target.value)}
          className="h-7 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 font-mono text-[11px] text-foreground outline-none focus:border-ring"
        />
        <BrowserAddressActions
          activeTabId={activeTab?.tabId}
          activeMode={activeMode}
          onToggleMode={onToggleMode}
          annotationMode={annotationMode}
          annotationCount={annotationCount}
        />
      </form>
    </div>
  );
}
