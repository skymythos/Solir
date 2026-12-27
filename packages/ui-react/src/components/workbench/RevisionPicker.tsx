import { commitWidth } from "@solir/protocol";
import { useCallback, useState } from "react";
import { ChevronLeft, GitBranch, GitCommitHorizontal, LoaderCircle } from "lucide-react";
import { useRepository, useWorkspaceRead } from "../../primitives/useWorkspaceRead";
import { useI18n } from "../../i18n";
import { ToolItem } from "../ui/ToolChrome";
import { RetryRead } from "./PathBrowser";
import type { Review } from "./useReview";

const isoDateLength = 10;

interface Props {
  m: Review;
  source: "branch" | "commit";
  back: () => void;
  close: () => void;
}
type Item = { value: string; name: string; detail: string };
const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
function matches(rows: Item[] | undefined, filter: string, source: Props["source"]) {
  const word = filter.trim().toLowerCase();
  const found = rows?.filter((row) =>
    [row.value, row.name, row.detail].join(" ").toLowerCase().includes(word)
  );
  if (source === "commit" && commitId.test(word) && !found?.length)
    return [{ value: word, name: word, detail: "" }];
  return found;
}
export function RevisionPicker({ source, m, back, close: closeMenu }: Props) {
  const { t } = useI18n();
  const [filter, set] = useState("");
  const { reader, key } = useRepository(m.options.repository ?? "");
  const read = useCallback(async (): Promise<Item[]> => {
    if (source === "branch")
      return (await reader.branches()).map((b) => ({
        value: b.name,
        name: b.name,
        detail: b.headSha.slice(0, commitWidth.standard),
      }));
    return (await reader.commits()).map((c) => ({
      value: c.sha,
      name: c.subject || c.shortSha,
      detail: [c.shortSha, c.author, c.authoredAt.slice(0, isoDateLength)]
        .filter(Boolean)
        .join(" · "),
    }));
  }, [source, reader]);
  const { mount, data, failed, retry } = useWorkspaceRead(key + source, read);
  const found = matches(data, filter, source);
  let heading = t("repo.commits");
  let none = t("repo.noCommits");
  let label = t("repo.findCommit");
  let Icon = GitCommitHorizontal;
  if (source === "branch") {
    heading = t("review.base");
    none = t("tool.miss");
    label = t("review.branchName");
    Icon = GitBranch;
  }
  return (
    <div ref={mount} className="w-72 max-w-[80vw]">
      <div className="sticky top-0 z-10 bg-popover pb-1">
        <ToolItem run={back} keepOpen icon={<ChevronLeft />}>
          {heading}
        </ToolItem>
        <input
          ref={focusFilter}
          aria-label={label}
          placeholder={label}
          value={filter}
          onChange={(event) => set(event.currentTarget.value)}
          className="mx-1 my-1 h-7 w-[calc(100%-8px)] rounded-md bg-secondary px-2 text-xs outline-ring"
          onKeyDown={(event) => {
            if (event.key !== "Escape") event.stopPropagation();
            if (event.key !== "Enter" || event.nativeEvent.isComposing || !found?.[0]) return;
            event.preventDefault();
            m.changeSource(source, found[0].value);
            closeMenu();
          }}
        />
      </div>
      {failed && <RetryRead retry={retry} />}
      {!failed && !data && <LoaderCircle className="m-2 size-4 animate-spin" />}
      {found?.map((item) => (
        <ToolItem
          key={item.value}
          checked={m.source === source && m.options.base === item.value}
          run={() => m.changeSource(source, item.value)}
          icon={<Icon />}
        >
          <span className="block max-w-52 truncate" title={item.name}>
            {item.name}
          </span>
          <span className="block max-w-52 truncate text-[11px] text-muted-foreground">
            {item.detail}
          </span>
        </ToolItem>
      ))}
      {found?.length === 0 && <p className="p-2 text-xs text-muted-foreground">{none}</p>}
    </div>
  );
}

function focusFilter(node: HTMLInputElement | null) {
  node?.focus({ preventScroll: true });
}
