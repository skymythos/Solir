import { BrowserAnnotationTray } from "./BrowserAnnotationTray";
import { useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Code2, MessageSquarePlus, RotateCw, X } from "lucide-react";
import type { BrowserPartitionMode, BrowserSlotTab } from "@solir/stave";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { BrowserOverflowMenu, nextPartitionMode } from "./BrowserOverflowMenu";

function resolveAnnotateBtnClass(active: boolean): string {
  if (active) return "bg-foreground text-background";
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
        <MessageSquarePlus className="size-3.5" />
        {annotationCount > 0 && <span className="font-mono text-[10px]">{annotationCount}</span>}
      </button>
      {activeMode === "user" && (
        <button
          type="button"
          disabled={!activeTabId}
          data-testid="solir-browser-devtools-btn"
          aria-label={t("browser.devToolsAria")}
          title={t("browser.devToolsAria")}
          onClick={() => void dispatch({ kind: "browser.toggleDevTools", tabId: activeTabId })}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Code2 className="size-3.5" />
        </button>
      )}
      {activeTabId && (
        <>
          <BrowserOverflowMenu activeMode={activeMode} onToggleMode={onToggleMode} />
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("browser.closeTabAria")}
            title={t("browser.closeTabAria")}
            onClick={() => void dispatch({ kind: "browser.closeTab", tabId: activeTabId })}
          >
            <X className="size-3.5" />
          </Button>
        </>
      )}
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
  annotationMode,
  annotationCount,
}: {
  activeTab: BrowserSlotTab | null;
  preferredMode: BrowserPartitionMode;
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

  const openInOtherPartition = () => {
    if (!activeTab) return;
    void dispatch({
      kind: "browser.openTab",
      url: activeTab.url,
      mode: nextPartitionMode(activeTab.mode),
    });
  };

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

  if (annotationMode)
    return (
      <div className="flex h-[41px] items-center border-b border-border/75 bg-card px-2.5">
        <BrowserAnnotationTray />
      </div>
    );
  return (
    <div className="border-b border-border/75 bg-card px-2.5 py-1.5">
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
          onToggleMode={openInOtherPartition}
          annotationMode={annotationMode}
          annotationCount={annotationCount}
        />
      </form>
    </div>
  );
}
