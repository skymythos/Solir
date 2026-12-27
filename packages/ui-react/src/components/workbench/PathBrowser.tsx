import { useBrowserLink } from "../../primitives/useBrowserLink";
import { useCallback, useState } from "react";
import { ChevronRight, File, Folder, FolderUp, Github, LoaderCircle, Search } from "lucide-react";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { useRepository, useWorkspaceRead } from "../../primitives/useWorkspaceRead";
import { useI18n } from "../../i18n";
import { Popover, PopoverTrigger, PopoverContent } from "../ui/popover";
import { ToolButton } from "../ui/ToolChrome";

type Props = { root?: string; path: string; open?: (path: string) => void };
function parent(path: string) {
  return path.split("/").slice(0, -1).join("/");
}
export function RetryRead({ retry }: { retry: () => void }) {
  const { t } = useI18n();
  return (
    <div
      role="alert"
      className="m-auto flex items-center justify-center gap-2 p-4 text-xs text-muted-foreground"
    >
      {t("repo.error")}
      <button type="button" className="cursor-pointer text-foreground underline" onClick={retry}>
        {t("repo.retry")}
      </button>
    </div>
  );
}

const row =
  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start text-xs hover:bg-accent focus-visible:bg-accent focus-visible:outline-none";
export function FolderList({
  root = "",
  path,
  open,
  selected,
}: {
  root?: string;
  path: string;
  open: (path: string) => void;
  selected?: string;
}) {
  const { t } = useI18n();
  const [dir, setDir] = useState(path);
  const [query, search] = useState("");
  const { reader, key } = useRepository(root);
  const read = useCallback(() => reader.list(dir), [reader, dir]);
  const { data, failed, mount, retry } = useWorkspaceRead(JSON.stringify([key, dir]), read);
  const items = data?.files.filter((file) =>
    file.name.toLowerCase().includes(query.trim().toLowerCase())
  );
  function browse(next: string) {
    setDir(next);
    search("");
  }
  return (
    <div ref={mount} className="flex min-h-0 flex-1 flex-col gap-1 p-1 text-xs">
      <div className="flex items-center gap-1 px-1">
        <ToolButton label={t("repo.up")} disabled={!dir} onClick={() => browse(parent(dir))}>
          <FolderUp />
        </ToolButton>
        <span className="truncate font-medium" title={dir}>
          {dir || t("repo.root")}
        </span>
      </div>
      <label className="mx-1 flex items-center gap-2 rounded-md border border-border px-2 text-muted-foreground">
        <Search size={14} />
        <input
          className="h-7 min-w-0 flex-1 text-foreground outline-none"
          aria-label={t("repo.directory")}
          placeholder={t("repo.directory")}
          value={query}
          onChange={(e) => search(e.currentTarget.value)}
        />
      </label>
      <div className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto">
        {failed && <RetryRead retry={retry} />}
        {!failed && !data && (
          <LoaderCircle aria-label={t("files.loading")} className="m-2 size-4 animate-spin" />
        )}
        {items?.map((file) => {
          let Icon = File;
          if (file.isDir) Icon = Folder;
          return (
            <button
              type="button"
              key={file.path}
              className={row + " aria-current:bg-accent"}
              aria-current={file.path === selected}
              title={file.path}
              onClick={() => {
                if (file.isDir) return browse(file.path);
                open(file.path);
              }}
            >
              <Icon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{file.name}</span>
              {file.isDir && (
                <ChevronRight className="ms-auto size-3.5 shrink-0 text-muted-foreground" />
              )}
            </button>
          );
        })}
        <FolderHint count={items?.length} filtered={!!query} truncated={data?.truncated} />
      </div>
    </div>
  );
}

export function PathBrowser({ root, path, open }: Props) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [selected, set] = useState(-1);
  const parts = path.split("/");
  const choose = (target: string) => {
    set(-1);
    if (open) return open(target);
    void dispatch({ kind: "project.readFile", path: target });
  };
  return (
    <nav
      aria-label={t("repo.path")}
      title={path}
      className="flex min-w-0 flex-1 items-center overflow-hidden text-xs"
      dir="ltr"
    >
      {parts.map((name, index) => {
        const dir = parts.slice(0, index).join("/");
        const full = parts.slice(0, index + 1).join("/");
        let cls = "min-w-0 shrink-[8] text-muted-foreground";
        if (index === parts.length - 1) cls = "min-w-8 shrink text-foreground font-medium";
        return (
          <Popover
            key={full}
            open={selected === index}
            onOpenChange={(value) => {
              if (value) return set(index);
              set(-1);
            }}
          >
            {index > 0 && <ChevronRight className="size-3 shrink-0 text-muted-foreground/70" />}
            <PopoverTrigger asChild>
              <button
                type="button"
                title={full}
                className={cls + " cursor-pointer truncate rounded px-1 py-1 hover:bg-accent"}
              >
                {name}
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="flex max-h-[min(400px,70vh)] w-72 max-w-[90vw] flex-col p-0"
            >
              <FolderList root={root} path={dir} selected={full} open={choose} />
            </PopoverContent>
          </Popover>
        );
      })}
    </nav>
  );
}

export function GitHubSource({
  root = "",
  path,
  line,
}: Props & { line?: () => number | undefined }) {
  const { t } = useI18n();
  const isRepo = useSlice((s) => s.projects.find((p) => p.id === s.activeProjectId)?.isGitRepo);
  const openBrowser = useBrowserLink();
  const { reader } = useRepository(root);
  const [busy, start] = useState(false);
  const [error, fail] = useState<"repo.noGithub" | "repo.openFailed">();
  if (!root && !isRepo) return null;
  async function open() {
    if (busy) return;
    start(true);
    try {
      const url = await reader.github(path, line?.());
      if (!(await openBrowser(url))) fail("repo.openFailed");
    } catch {
      fail("repo.noGithub");
    } finally {
      start(false);
    }
  }
  return (
    <Popover
      open={!!error}
      onOpenChange={(value) => {
        if (!value) fail(undefined);
      }}
    >
      <PopoverTrigger asChild>
        <ToolButton label={t("repo.github")} disabled={busy} onClick={() => void open()}>
          {busy && <LoaderCircle className="animate-spin" />}
          {!busy && <Github />}
        </ToolButton>
      </PopoverTrigger>
      <PopoverContent role="alert" className="max-w-[90vw] p-3 text-xs">
        {error && t(error)}
      </PopoverContent>
    </Popover>
  );
}

function FolderHint({
  count,
  filtered,
  truncated,
}: {
  count?: number;
  filtered: boolean;
  truncated?: boolean;
}) {
  const { t } = useI18n();
  if (truncated) return <p className="p-2 text-muted-foreground">{t("repo.more")}</p>;
  if (count !== 0) return null;
  return (
    <p className="p-3 text-muted-foreground">{(filtered && t("tool.miss")) || t("repo.empty")}</p>
  );
}
