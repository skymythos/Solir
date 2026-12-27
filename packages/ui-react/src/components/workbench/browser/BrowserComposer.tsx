import { MAX_REFERENCES } from "@solir/stave";
import { Globe, X } from "lucide-react";
import { useI18n } from "../../../i18n";
import { useSlice, useStaveGraph } from "../../../primitives/StaveContext";
import { useBrowserLayers } from "../../../primitives/useBrowserLayers";
import { ComposerDock } from "../../ComposerDock";
import { browserRefs } from "../../composerMentionItems";
import { ToolButton } from "../../ui/ToolChrome";
import { floatingBrowser } from "../../../lib/floatingBrowser";
import type { BrowserSurface } from "./useBrowserSurface";

function PageReference({ tabId }: { tabId: string }) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const id = "browser:" + tabId;
  const url = useSlice((s) => browserRefs(s).find((item) => item.id === id)?.detail);
  const references = useSlice((s) => s.composerReferences);
  if (!url || references.some((item) => item.id === id)) return null;
  function include() {
    const s = graph.getState();
    if (!floatingBrowser(s) || s.activeBrowserTabId !== tabId) return;
    const item = browserRefs(s).find((entry) => entry.id === id && entry.detail === url)?.reference;
    if (!item || s.composerReferences.some((entry) => entry.id === id)) return;
    void graph.dispatcher.dispatch({
      kind: "composer.references",
      viewKey: s.sessionViewKey,
      nonce: s.composerDraftNonce,
      references: [...s.composerReferences, item],
    });
  }
  return (
    <button
      type="button"
      title={url}
      disabled={references.length >= MAX_REFERENCES}
      onClick={include}
      className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/60 bg-card px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
    >
      <Globe className="size-3.5 shrink-0" />
      <span className="shrink-0">{t("webHost.linkPage")}</span>
      <span className="truncate" dir="ltr">
        {url}
      </span>
    </button>
  );
}

export function BrowserComposer({ m }: { m: BrowserSurface }) {
  const inBrowser = useSlice(floatingBrowser);
  const { t } = useI18n();
  const attach = useBrowserLayers();
  if (!inBrowser || !m.tab) return null;
  return (
    <div
      data-testid="browser-composer"
      ref={attach}
      className="relative shrink-0 bg-gradient-to-b from-secondary/25 to-background px-2 pb-1"
    >
      <div className="solir-thread-column flex items-center gap-2 py-1">
        <PageReference tabId={m.tab.tabId} />
        <ToolButton
          className="ms-auto"
          label={t("webHost.hideComposer")}
          onClick={() => m.adjust({ browserComposer: false })}
        >
          <X />
        </ToolButton>
      </div>
      <ComposerDock />
    </div>
  );
}
