import type { WorkspaceTabDescriptor } from "@solir/protocol";
import { WORKSPACE_NEW_TAB_KIND } from "@solir/stave";
import {
  Button,
  WorkbenchTabBody,
  useDispatch,
  useI18n,
  useSlice,
  type MessageKey,
  type TranslateFn,
} from "@solir/ui-react";

interface DetachedDelightBridge {
  readonly restoreTab?: (tabId: string) => Promise<boolean> | unknown;
}

interface DetachedWindowHost {
  readonly solirElectron?: { readonly desktopDelight?: DetachedDelightBridge };
  readonly solirElectronBridge?: { readonly desktopDelight?: DetachedDelightBridge };
}

const TAB_KIND_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  [WORKSPACE_NEW_TAB_KIND]: "tabs.newTab",
  diff: "tabs.diff",
  files: "tabs.files",
  tasks: "workbench.approvals",
  p2p: "workbench.p2p",
  terminal: "tabs.terminal",
  browser: "tabs.browser",
  threads: "tabs.threads",
  sidechat: "tabs.sideChat",
};

function normalizeDetachedKind(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (clean === "file") return "files";
  if (clean) return clean;
  return "diff";
}

function resolveRestoreTabFn(): DetachedDelightBridge["restoreTab"] {
  if (typeof window === "undefined") return undefined;
  const host = window as unknown as DetachedWindowHost;
  if (typeof host.solirElectron?.desktopDelight?.restoreTab === "function") {
    return host.solirElectron.desktopDelight.restoreTab;
  }
  if (typeof host.solirElectronBridge?.desktopDelight?.restoreTab === "function") {
    return host.solirElectronBridge.desktopDelight.restoreTab;
  }
  return undefined;
}

function resolveDetachedTab(
  tabs: readonly WorkspaceTabDescriptor[],
  closedTabs: readonly WorkspaceTabDescriptor[],
  tabId: string,
  fallbackKind: string
): WorkspaceTabDescriptor {
  const existing = tabs.find((item) => item.id === tabId);
  if (existing) {
    return { ...existing, kind: normalizeDetachedKind(existing.kind) };
  }
  const closed = closedTabs.find((item) => item.id === tabId);
  if (closed) {
    return { ...closed, kind: normalizeDetachedKind(closed.kind) };
  }
  return {
    id: tabId,
    kind: normalizeDetachedKind(fallbackKind),
    title: "",
    order: 0,
    isPreview: false,
  };
}

function resolveDetachedTitle(
  tab: WorkspaceTabDescriptor,
  activeBrowserTitle: string | undefined,
  t: TranslateFn
): string {
  if (tab.kind === "browser" && activeBrowserTitle) return activeBrowserTitle;
  const trimmed = tab.title.trim();
  if (trimmed && trimmed.toLowerCase() !== tab.kind.toLowerCase()) return trimmed;
  const key = TAB_KIND_LABEL_KEYS[tab.kind];
  if (key) return t(key);
  return trimmed || tab.kind;
}

function resolveBodyPaddingClass(kind: string): string {
  if (kind === "browser" || kind === WORKSPACE_NEW_TAB_KIND) return "p-0";
  return "p-2.5";
}

export interface DetachedTabViewProps {
  readonly tabId: string;
  readonly kind: string;
}

export function DetachedTabView({ tabId, kind }: DetachedTabViewProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const workspaceTabs = useSlice((s) => s.workspaceTabs);
  const closedTabUndoStack = useSlice((s) => s.closedTabUndoStack);
  const supportsDesktopSlots = useSlice((s) => s.capabilities.supportsLocalPty);
  const activeBrowserTitle = useSlice((s) => {
    const active = s.browserTabs.find((item) => item.tabId === s.activeBrowserTabId);
    return active?.title || active?.url;
  });

  const tab = resolveDetachedTab(workspaceTabs, closedTabUndoStack, tabId, kind);
  const title = resolveDetachedTitle(tab, activeBrowserTitle, t);

  const handleRedock = () => {
    const restoreTab = resolveRestoreTabFn();
    if (restoreTab) {
      void Promise.resolve(restoreTab(tab.id));
    }
    void dispatch({ kind: "window.restoreTab", tabId: tab.id });
  };

  return (
    <section
      data-testid="solir-detached-tab-view"
      data-tab-id={tab.id}
      data-tab-kind={tab.kind}
      aria-label={title}
      className="flex h-screen w-screen min-w-0 flex-col overflow-hidden bg-card text-foreground"
    >
      <header
        data-testid="solir-detached-tab-header"
        data-tauri-drag-region
        className="solir-macos-drag-strip flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/75 bg-card/95 pl-20 pr-3"
      >
        <span
          data-testid="solir-detached-tab-title"
          className="min-w-0 truncate text-xs font-semibold text-foreground"
        >
          {title}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="solir-detached-redock-btn"
          onClick={handleRedock}
          className="h-6 shrink-0 px-2.5 text-[11px]"
        >
          {t("workbench.redockTab")}
        </Button>
      </header>
      <div
        className={`flex min-h-0 flex-1 flex-col overflow-hidden ${resolveBodyPaddingClass(tab.kind)}`}
      >
        <WorkbenchTabBody
          tab={tab}
          supportsDesktopSlots={supportsDesktopSlots}
          onCloseSideChat={handleRedock}
        />
      </div>
    </section>
  );
}
