import { useState } from "react";
import { Bot, Globe, ShieldAlert } from "lucide-react";
import type { BrowserPartitionMode, BrowserSlotTab } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { BrowserAnnotationTray } from "./BrowserAnnotationTray";
import { BrowserCookieDialog } from "./BrowserCookieDialog";
import { BrowserAddressBar, BrowserTabStrip, resolveNextPartitionMode } from "./BrowserSlotToolbar";

function BrowserEmptyState() {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3.5 bg-background p-6 text-center">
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
          onClick={() =>
            void dispatch({
              kind: "browser.openTab",
              url: "https://example.com",
              mode: "user",
            })
          }
        >
          {t("browser.openUserTab")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void dispatch({
              kind: "browser.openTab",
              url: "https://example.com",
              mode: "sandbox_preview",
            })
          }
        >
          {t("browser.openPreviewTab")}
        </Button>
      </div>
    </div>
  );
}

function BrowserViewportSlot() {
  const dispatch = useDispatch();
  const { t } = useI18n();

  const attachSlot = (el: HTMLDivElement | null) => {
    if (!el) return;
    let lastBoundsKey = "";
    const reportBounds = () => {
      const rect = el.getBoundingClientRect();
      const rootEl = el.ownerDocument.getElementById("root");
      let originX = 0;
      let originY = 0;
      if (rootEl) {
        const rootRect = rootEl.getBoundingClientRect();
        originX = rootRect.x;
        originY = rootRect.y;
      }
      const nextBounds = {
        x: Math.round(rect.x - originX),
        y: Math.round(rect.y - originY),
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
    const rootEl = el.ownerDocument.getElementById("root");
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(reportBounds);
      observer.observe(el);
      if (rootEl) observer.observe(rootEl);
    }
    window.addEventListener("resize", reportBounds, { passive: true });
    window.addEventListener("solir:detail-bounds", reportBounds, { passive: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", reportBounds);
      window.removeEventListener("solir:detail-bounds", reportBounds);
      void dispatch({
        kind: "browser.setBounds",
        bounds: { x: 0, y: 0, width: 0, height: 0 },
      });
    };
  };

  return (
    <div
      ref={attachSlot}
      data-testid="solir-browser-viewport-slot"
      className="flex min-h-[220px] flex-1 items-center justify-center bg-background text-[11px] text-muted-foreground"
    >
      <span>{t("browser.viewportHint")}</span>
    </div>
  );
}

function resolveActiveBrowserTab(
  tabs: readonly BrowserSlotTab[],
  activeTabId: string | null
): BrowserSlotTab | null {
  const match = tabs.find((tab) => tab.tabId === activeTabId);
  if (match) return match;
  return tabs[0] ?? null;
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
  const browserTabs = useSlice((s) => s.browserTabs);
  const activeBrowserTabId = useSlice((s) => s.activeBrowserTabId);
  const browserAgentActive = useSlice((s) => s.browserAgentActive);
  const browserAnnotationMode = useSlice((s) => s.browserAnnotationMode);
  const browserAnnotations = useSlice((s) => s.browserAnnotations);
  const [preferredMode, setPreferredMode] = useState<BrowserPartitionMode>("user");

  if (!browserAvailable) {
    return (
      <div className="flex h-full items-center justify-center rounded-xl border border-border bg-card p-4 text-center text-xs text-muted-foreground">
        {t("browser.unavailable")}
      </div>
    );
  }

  const activeTab = resolveActiveBrowserTab(browserTabs, activeBrowserTabId);
  const showAgentBanner = browserAgentActive || Boolean(activeTab?.agentActive);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      {browserTabs.length > 1 && (
        <div className="border-b border-border/75 px-2.5 py-1.5">
          <BrowserTabStrip
            tabs={browserTabs}
            activeTabId={activeTab?.tabId ?? null}
            preferredMode={preferredMode}
          />
        </div>
      )}

      <BrowserAddressBar
        activeTab={activeTab}
        preferredMode={preferredMode}
        onToggleMode={() => setPreferredMode((prev) => resolveNextPartitionMode(prev))}
        annotationMode={browserAnnotationMode}
        annotationCount={browserAnnotations.length}
      />

      <BrowserSlotNotices
        showAgentBanner={showAgentBanner}
        blockedReason={activeTab?.blockedReason}
      />

      {!activeTab && <BrowserEmptyState />}
      {activeTab && <BrowserViewportSlot />}
      <BrowserAnnotationTray />
      <BrowserCookieDialog />
    </div>
  );
}
