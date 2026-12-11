import { useState, type FormEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Cookie,
  Crosshair,
  Globe,
  Plus,
  RotateCw,
  Shield,
  X,
} from "lucide-react";
import type { BrowserPartitionMode, BrowserSlotTab } from "@solir/stave";
import { useI18n, type TranslateFn } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

function resolveModeLabel(mode: BrowserPartitionMode, t: TranslateFn): string {
  if (mode === "sandbox_preview") return t("browser.modePreview");
  return t("browser.modeUser");
}

function resolveTabPillClass(isActive: boolean): string {
  if (isActive) return "bg-secondary text-foreground";
  return "bg-transparent text-muted-foreground hover:bg-secondary/60 hover:text-foreground";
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
  if (active) return "bg-foreground text-background";
  return "text-muted-foreground hover:bg-secondary hover:text-foreground";
}

function resolveModeBtnClass(mode: BrowserPartitionMode): string {
  if (mode === "sandbox_preview") return "text-[var(--warn)] hover:bg-secondary";
  return "text-muted-foreground hover:bg-secondary hover:text-foreground";
}

function BrowserAddressActions(props: {
  activeTabId?: string;
  activeMode: BrowserPartitionMode;
  onToggleMode: () => void;
  annotationMode: boolean;
  annotationCount: number;
}) {
  const { activeTabId, activeMode, onToggleMode, annotationMode, annotationCount } = props;
  const dispatch = useDispatch();
  const { t } = useI18n();
  const isPreview = activeMode === "sandbox_preview";

  return (
    <div className="flex shrink-0 items-center gap-0.5">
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
          "inline-flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
          resolveAnnotateBtnClass(annotationMode)
        )}
      >
        <Crosshair className="size-3.5" />
        {annotationCount > 0 && <span className="font-mono text-[10px]">{annotationCount}</span>}
      </button>
      <button
        type="button"
        aria-label={t("browser.cookiesButtonAria")}
        title={t("browser.cookiesButtonAria")}
        onClick={() => void dispatch({ kind: "browser.setCookieDialogOpen", open: true })}
        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
      >
        <Cookie className="size-3.5" />
      </button>
      <button
        type="button"
        aria-label={t("browser.modeSwitchAria")}
        title={resolveModeLabel(activeMode, t)}
        onClick={onToggleMode}
        className={cn(
          "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors",
          resolveModeBtnClass(activeMode)
        )}
      >
        {isPreview && <Shield className="size-3.5" />}
        {!isPreview && <Globe className="size-3.5" />}
      </button>
    </div>
  );
}

function BrowserNavButtons({ activeTab }: { activeTab: BrowserSlotTab | null }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const tabId = activeTab?.tabId;
  const navBtn =
    "inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35";

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        disabled={!activeTab?.canGoBack}
        aria-label={t("browser.backAria")}
        onClick={() => void dispatch({ kind: "browser.goBack", tabId })}
        className={navBtn}
      >
        <ArrowLeft className="size-3.5" />
      </button>
      <button
        type="button"
        disabled={!activeTab?.canGoForward}
        aria-label={t("browser.forwardAria")}
        onClick={() => void dispatch({ kind: "browser.goForward", tabId })}
        className={navBtn}
      >
        <ArrowRight className="size-3.5" />
      </button>
      <button
        type="button"
        disabled={!activeTab}
        aria-label={t("browser.reloadAria")}
        onClick={() => void dispatch({ kind: "browser.reload", tabId })}
        className={navBtn}
      >
        <RotateCw className="size-3.5" />
      </button>
    </div>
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
    <div className="border-b border-border/75 bg-background px-2.5 py-1.5">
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
          className="mx-1 h-7 min-w-0 flex-1 rounded-full bg-secondary px-3 text-[12px] text-foreground placeholder:text-muted-foreground outline-none focus:ring-1 focus:ring-ring"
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
