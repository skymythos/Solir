import { normalizeBrowserUrl, type WorkspaceTabDescriptor } from "@solir/stave";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { useI18n } from "../../i18n";
import { useNativeComponentRegistered } from "../../primitives/NativeComponentRegistry";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { NewTabFileSuggestions, NewTabLaunchSection } from "./NewTabLauncherParts";
import { extractDomainTitle, looksLikeUrl, resolveFileTabTitle } from "./newTabHelpers";

export function WorkbenchNewTabView({ tab }: { tab: WorkspaceTabDescriptor }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const files = useSlice((s) => s.files);
  const diffsCount = useSlice((s) => s.diffs.length);
  const nativeBrowser = useNativeComponentRegistered("solir.browser");
  const supportsPty = useSlice((s) => s.ptyAvailable);
  const supportsBrowser = useSlice((s) => s.browserAvailable) || nativeBrowser;
  const [query, setQuery] = useState("");

  const replaceTab = (kind: string, title: string, targetId?: string, initialUrl?: string) => {
    void dispatch({
      kind: "workspaceTab.upsert",
      tab: {
        ...tab,
        kind,
        title,
        targetId,
        initialUrl,
        projectId: activeProjectId ?? tab.projectId,
        isPreview: false,
      },
      activate: true,
    });
  };

  const openTerminal = () => {
    replaceTab("terminal", t("tabs.terminal"));
    void dispatch({ kind: "pty.spawn", profile: "sandboxed" });
  };

  const openFiles = (filePath?: string) => {
    replaceTab("files", resolveFileTabTitle(filePath, tNat("native:workbench.tabFiles")), filePath);
  };

  const openBrowser = (rawUrl = "") => {
    const targetUrl = normalizeBrowserUrl(rawUrl);
    if (!targetUrl) return replaceTab("browser", t("tabs.browser"));
    if (nativeBrowser)
      return replaceTab("browser", extractDomainTitle(targetUrl), undefined, targetUrl);
    replaceTab("browser", extractDomainTitle(targetUrl));
    void dispatch({ kind: "browser.openTab", url: targetUrl, mode: "sandbox_preview" });
  };

  const trimmed = query.trim();
  const matchingFiles = files
    .filter((f) => f.kind === "file" && f.path.toLowerCase().includes(trimmed.toLowerCase()))
    .slice(0, 6);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!trimmed) return;
    if (supportsBrowser && looksLikeUrl(trimmed)) {
      openBrowser(trimmed);
      return;
    }
    openFiles(matchingFiles[0]?.path);
  };

  return (
    <div
      data-testid="solir-workbench-newtab"
      className="flex h-full w-full flex-col items-center overflow-y-auto px-5 py-6"
    >
      <div className="my-auto w-full max-w-[440px]">
        <form onSubmit={handleSubmit}>
          <div className="flex h-11 items-center gap-2.5 rounded-full border border-border bg-card px-4 shadow-[0_2px_10px_rgba(0,0,0,0.04)] transition-colors focus-within:border-border-strong">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label={t("workbench.omniboxPlaceholder")}
              placeholder={t("workbench.omniboxPlaceholder")}
              className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground outline-none"
            />
          </div>
        </form>

        {trimmed.length > 0 && !looksLikeUrl(trimmed) && (
          <NewTabFileSuggestions matchingFiles={matchingFiles} onOpenFile={openFiles} />
        )}

        <NewTabLaunchSection
          supportsPty={supportsPty}
          supportsBrowser={supportsBrowser}
          diffsCount={diffsCount}
          onOpenTerminal={openTerminal}
          onOpenFiles={() => openFiles()}
          onOpenDiff={() => replaceTab("diff", tNat("native:workbench.tabDiff"))}
          onOpenBrowser={() => openBrowser()}
          onSelectTool={replaceTab}
        />
      </div>
    </div>
  );
}
