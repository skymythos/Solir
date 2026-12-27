import { useCallback } from "react";
import { FolderOpen, LoaderCircle, LockKeyhole } from "lucide-react";
import { currentSources, type WorkspaceTabDescriptor } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useWorkspaceRead, useRepository } from "../../primitives/useWorkspaceRead";
import { ToolBar, ToolButton } from "../ui/ToolChrome";
import { SavedContent } from "./TurnFileView";
import { FolderList, PathBrowser, GitHubSource, RetryRead } from "./PathBrowser";
import { RootPicker, openLinked } from "./RootPicker";

function parseTarget(target: string) {
  try {
    const parts: unknown = JSON.parse(target);
    if (!Array.isArray(parts) || parts.length !== 3) return;
    const [root, path, line] = parts as unknown[];
    if (typeof root !== "string" || !/^[a-f0-9]{64}$/.test(root) || typeof path !== "string")
      return;
    return linkedTarget(root, path, line);
  } catch {
    return;
  }
}
function linkedTarget(root: string, path: string, line: unknown) {
  if (line === null) return { root, path };
  if (typeof line === "number" && Number.isSafeInteger(line) && line > 0)
    return { root, path, line };
}
function LinkedDocument({ root, path, line }: { root: string; path: string; line?: number }) {
  const { t } = useI18n();
  const { reader, key } = useRepository(root);
  const read = useCallback(() => reader.read(path, line), [reader, path, line]);
  const { mount, data, failed, retry } = useWorkspaceRead(JSON.stringify([key, path, line]), read);
  return (
    <div className="flex min-h-0 flex-1 flex-col" ref={mount}>
      {failed && <RetryRead retry={retry} />}
      {!failed && !data && (
        <LoaderCircle aria-label={t("files.loading")} className="m-auto size-4 animate-spin" />
      )}
      {data && <SavedContent file={data} retry={retry} linked />}
    </div>
  );
}

export function LinkedFiles({ tab }: { tab: WorkspaceTabDescriptor }) {
  const { t } = useI18n();
  const sources = useSlice(currentSources);
  const target = parseTarget(tab.targetId ?? "");
  const match = sources?.roots.slice(1).find((row) => row.key === target?.root);
  if (!target || (sources?.status === "ready" && !match))
    return (
      <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
        <RootPicker />
        {t("repo.missing")}
      </div>
    );
  return <SourceView target={target} name={match?.name ?? t("repo.readonly")} />;
}
function SourceView({
  target,
  name,
}: {
  target: NonNullable<ReturnType<typeof parseTarget>>;
  name: string;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const { root, path } = target;
  function open(next: string) {
    openLinked(dispatch, root, name, { path: next });
  }
  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <ToolBar>
        <RootPicker root={root} />
        {path && (
          <ToolButton label={t("repo.root")} onClick={() => open("")}>
            <FolderOpen />
          </ToolButton>
        )}
        {path && <PathBrowser root={root} path={path} open={open} />}
        {!path && <span className="min-w-0 flex-1 truncate">{name}</span>}
        <LockKeyhole
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-label={t("repo.readonly")}
        />
        {path && <GitHubSource root={root} path={path} />}
      </ToolBar>
      {path && <LinkedDocument {...target} />}
      {!path && <FolderList root={root} path="" open={open} />}
    </div>
  );
}
