import { useCallback, useState } from "react";
import { Bot, Globe, ShieldAlert } from "lucide-react";
import { isBoundResource, type BrowserPartitionMode } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { BrowserAnnotationEditor } from "./BrowserAnnotationTray";
import { BrowserCookieDialog } from "./BrowserCookieDialog";
import { BrowserAddressBar } from "./BrowserSlotToolbar";

function BrowserEmptyState({
  mode,
  onChange,
}: {
  mode: BrowserPartitionMode;
  onChange: (mode: BrowserPartitionMode) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3.5 bg-card p-6 text-center">
      <Globe className="size-7 text-foreground/25" />
      <div className="space-y-1">
        <div className="text-[13.5px] font-medium text-foreground">{t("browser.emptyTitle")}</div>
        <p className="max-w-xs text-[12px] leading-relaxed text-muted-foreground">
          {t("browser.emptyDesc")}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          size="sm"
          variant="outline"
          aria-pressed={mode === "user"}
          onClick={() => onChange("user")}
          className="aria-pressed:bg-secondary"
        >
          {t("browser.modeUser")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={mode === "sandbox_preview"}
          onClick={() => onChange("sandbox_preview")}
          className="aria-pressed:bg-secondary"
        >
          {t("browser.modePreview")}
        </Button>
      </div>
    </div>
  );
}

function BrowserViewportSlot({ snapshotDataUrl }: { snapshotDataUrl?: string | null }) {
  const dispatch = useDispatch();

  const attachSlot = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      let lastBoundsKey = "";
      const reportBounds = () => {
        const rect = el.getBoundingClientRect();
        const nextBounds = {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
        const key = `${nextBounds.x}:${nextBounds.y}:${nextBounds.width}:${nextBounds.height}`;
        if (key === lastBoundsKey) return;
        lastBoundsKey = key;
        void dispatch({ kind: "browser.setBounds", bounds: nextBounds });
      };
      reportBounds();
      let observer: ResizeObserver | null = null;
      if (typeof ResizeObserver === "function") {
        observer = new ResizeObserver(reportBounds);
        observer.observe(el);
      }
      window.addEventListener("resize", reportBounds, { passive: true });
      return () => {
        observer?.disconnect();
        window.removeEventListener("resize", reportBounds);
        void dispatch({
          kind: "browser.setBounds",
          bounds: { x: 0, y: 0, width: 0, height: 0 },
        });
      };
    },
    [dispatch]
  );

  return (
    <div
      ref={attachSlot}
      data-testid="solir-browser-viewport-slot"
      className="relative flex min-h-[220px] flex-1 items-center justify-center overflow-hidden bg-card text-[11px] text-muted-foreground"
    >
      {snapshotDataUrl && (
        <img
          src={snapshotDataUrl}
          alt=""
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-top"
        />
      )}
      <BrowserAnnotationEditor />
    </div>
  );
}

function BrowserSlotNotices({
  showAgentBanner,
  blockedReason,
}: {
  showAgentBanner: boolean;
  blockedReason?: string;
}) {
  const { t } = useI18n();

  return (
    <>
      {showAgentBanner && (
        <output
          data-testid="solir-browser-agent-banner"
          className="flex items-center gap-2 rounded-lg border border-[var(--warn)]/40 bg-[color-mix(in_srgb,var(--warn)_14%,transparent)] px-2.5 py-1.5 text-[11px] text-[var(--warn)]"
        >
          <Bot className="size-3.5 shrink-0" />
          <Badge variant="warn">{t("browser.agentActiveBadge")}</Badge>
          <span className="min-w-0 truncate">{t("browser.agentActiveBanner")}</span>
        </output>
      )}
      {blockedReason && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive"
        >
          <ShieldAlert className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{blockedReason}</span>
        </div>
      )}
    </>
  );
}

export function EmbeddedBrowserSlotView() {
  const { t } = useI18n();
  const browserAvailable = useSlice((s) => s.browserAvailable);
  const activeBrowserTabId = useSlice((s) => s.activeBrowserTabId);
  const activeTab = useSlice((s) => {
    const id = s.activeBrowserTabId;
    if (!id || !isBoundResource(s, "browser", id)) return null;
    return s.browserTabs.find((tab) => tab.tabId === id) ?? null;
  });
  const browserAnnotationMode = useSlice((s) => s.browserAnnotationMode);
  const browserAnnotations = useSlice((s) => s.browserAnnotations);
  const [preferredMode, setPreferredMode] = useState<BrowserPartitionMode>("sandbox_preview");

  if (!browserAvailable) {
    return (
      <div className="flex h-full items-center justify-center rounded-xl border border-border bg-card p-4 text-center text-xs text-muted-foreground">
        {t("browser.unavailable")}
      </div>
    );
  }

  if (activeBrowserTabId && !activeTab)
    return <output className="m-auto text-sm text-muted-foreground">{t("browser.expired")}</output>;
  const showAgentBanner = Boolean(activeTab && activeTab.agentActive);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-card">
      {activeTab?.suspended && <Badge variant="outline">{t("browser.suspendedBadge")}</Badge>}
      <BrowserAddressBar
        activeTab={activeTab}
        preferredMode={preferredMode}
        annotationMode={browserAnnotationMode}
        annotationCount={browserAnnotations.length}
      />

      <BrowserSlotNotices
        showAgentBanner={showAgentBanner}
        blockedReason={activeTab?.blockedReason}
      />

      {!activeTab && <BrowserEmptyState mode={preferredMode} onChange={setPreferredMode} />}
      {activeTab && <BrowserViewportSlot snapshotDataUrl={activeTab.snapshotDataUrl} />}
      <BrowserCookieDialog />
    </div>
  );
}
