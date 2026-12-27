import { BrowserComposer } from "./BrowserComposer";
import { BrowserManagement, ProfileNotice } from "./BrowserManagement";
import { useCallback, useRef, useState } from "react";
import { Bot, Globe, ShieldAlert } from "lucide-react";
import { isBoundResource, type BrowserPartitionMode } from "@solir/stave";
import { useI18n } from "../../../i18n";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { BrowserFailurePage } from "./BrowserFailurePage";
import { BrowserAnnotationEditor } from "./BrowserAnnotationTray";
import { BrowserCookieDialog } from "./BrowserCookieDialog";
import { BookmarkDialog } from "./BookmarkDialog";
import { BookmarkBar } from "./BookmarkBar";
import { BrowserLibrary } from "./BrowserLibrary";
import { BrowserAnnotationTools } from "./BrowserAnnotationTools";
import { DeviceHandles } from "./DeviceHandles";
import { useTabMenu } from "../../ui/useTabMenu";
import { DeviceToolbar } from "./DeviceToolbar";
import { useBrowserSurface, type BrowserSurface, type BrowserProps } from "./useBrowserSurface";
import { BrowserAddressBar, BrowserFind } from "./BrowserSlotToolbar";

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

function annotationScale(m: BrowserSurface) {
  const { enabled, frame } = m.device;
  return ((enabled && frame.scale) || 1) * (m.tab?.zoom ?? 1);
}

function BrowserViewportSlot({ m }: { m: BrowserSurface }) {
  const { device } = m;
  const { enabled, frame, measure } = device;
  const scale = useRef<number | undefined>((enabled && frame.scale) || undefined);
  const menu = useTabMenu();
  let style;
  if (enabled) style = { width: frame.width, height: frame.height };
  const snapshotDataUrl = m.tab?.snapshotDataUrl;
  const report = useRef<(() => void) | null>(null);
  const dispatch = useDispatch();

  const attachSlot = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      let lastBoundsKey = "";
      const reportBounds = () => {
        const rect = el.getBoundingClientRect();
        const nextBounds = {
          scale: scale.current,
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
        const key = `${nextBounds.x}:${nextBounds.y}:${nextBounds.width}:${nextBounds.height}:${nextBounds.scale}`;
        if (key === lastBoundsKey) return;
        lastBoundsKey = key;
        void dispatch({ kind: "browser.setBounds", bounds: nextBounds });
      };
      const update = () => {
        if (el.parentElement) {
          const { clientWidth: width, clientHeight: height } = el.parentElement;
          measure((current) => {
            if (current.width === width && current.height === height) return current;
            return { width, height };
          });
        }
        reportBounds();
      };
      report.current = reportBounds;
      let observer: ResizeObserver | null = null;
      if (typeof ResizeObserver === "function") {
        observer = new ResizeObserver(update);
        observer.observe(el);
        if (el.parentElement) observer.observe(el.parentElement);
      }
      update();
      window.addEventListener("resize", update, { passive: true });
      return () => {
        report.current = null;
        observer?.disconnect();
        window.removeEventListener("resize", update);
        void dispatch({
          kind: "browser.setBounds",
          bounds: { x: 0, y: 0, width: 0, height: 0 },
        });
      };
    },
    [dispatch, measure]
  );

  return (
    <div
      ref={(el) => {
        if (!el) return;
        scale.current = (enabled && frame.scale) || undefined;
        report.current?.();
      }}
      className="relative flex min-h-0 flex-1 items-start justify-center overflow-hidden bg-secondary/60"
    >
      <div
        ref={attachSlot}
        style={style}
        data-testid="solir-browser-viewport-slot"
        className="relative h-full min-h-0 w-full bg-card"
      >
        {snapshotDataUrl && (
          <img
            src={snapshotDataUrl}
            alt=""
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-top"
          />
        )}
        {m.tab?.failure && <BrowserFailurePage failure={m.tab.failure} retry={m.reload} />}
        <BrowserAnnotationEditor scale={annotationScale(m)} />
        <DeviceHandles device={device} />
        {device.dragging && <div ref={menu.ref} aria-hidden="true" className="absolute inset-0" />}
      </div>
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
  const workspaceTab = useSlice((s) => s.activeWorkspaceTabId);

  if (!browserAvailable) {
    return (
      <div className="flex h-full items-center justify-center rounded-xl border border-border bg-card p-4 text-center text-xs text-muted-foreground">
        {t("browser.unavailable")}
      </div>
    );
  }

  if (activeBrowserTabId && !activeTab)
    return <output className="m-auto text-sm text-muted-foreground">{t("browser.expired")}</output>;
  return <BrowserContent key={activeTab?.tabId ?? workspaceTab} tab={activeTab} />;
}

function BrowserContent({ tab }: Pick<BrowserProps, "tab">) {
  const [preferred, setPreferred] = useState<BrowserPartitionMode>("sandbox_preview");
  const m = useBrowserSurface({ tab, preferred });
  return (
    <div
      ref={m.attach}
      className="@container relative flex h-full min-h-0 flex-col overflow-hidden bg-background"
    >
      <BrowserHeader m={m} />
      <ProfileNotice m={m} />
      {m.panel && <BrowserPanel m={m} />}
      {!m.panel && (
        <>
          <DeviceToolbar m={m} />
          <BrowserFind m={m} />
          {!tab && <BrowserEmptyState mode={preferred} onChange={setPreferred} />}
          {tab && <BrowserViewportSlot m={m} />}
        </>
      )}
      <BrowserComposer m={m} />
      <BrowserCookieDialog />
      <BookmarkDialog m={m} />
    </div>
  );
}

function BrowserPanel({ m }: { m: BrowserSurface }) {
  if (m.panel === "history" || m.panel === "bookmarks")
    return <BrowserLibrary key={m.panel + m.folder} m={m} />;
  return <BrowserManagement key={m.panel} m={m} />;
}
function BrowserHeader({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const tab = m.tab;
  return (
    <>
      {tab?.suspended && <Badge variant="outline">{t("browser.suspendedBadge")}</Badge>}
      {!m.annotation && (
        <>
          <BrowserAddressBar m={m} />
          <BookmarkBar m={m} />
        </>
      )}
      {m.annotation && <BrowserAnnotationTools m={m} />}
      <BrowserSlotNotices showAgentBanner={!!tab?.agentActive} blockedReason={tab?.blockedReason} />
    </>
  );
}
