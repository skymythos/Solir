import { Code2, FileJson2, Table2, Puzzle } from "lucide-react";
import { useI18n } from "../../i18n";
import { DropdownMenuLabel } from "../ui/dropdown-menu";
import { ToolItem } from "../ui/ToolChrome";
import { OpenInHostMenu } from "../OpenInHostMenu";
import type { FileViewer } from "./useFileViewer";

export function ViewerIcon({ extension, className }: { extension?: string; className?: string }) {
  if (extension === ".csv" || extension === ".tsv") return <Table2 className={className} />;
  if (extension && [".json", ".jsonl", ".ndjson"].includes(extension))
    return <FileJson2 className={className} />;
  return <Puzzle className={className} />;
}
function ViewerChoices({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  const { handlers, enabled, selected, builtin, choose } = m.extension;
  return (
    <>
      <DropdownMenuLabel>{t("extension.inApp")}</DropdownMenuLabel>
      <ToolItem checked={!selected} icon={<Code2 />} run={builtin} disabled={!enabled}>
        {t("extension.builtin")}
      </ToolItem>
      {handlers.map((h) => (
        <ToolItem
          key={h.key}
          checked={selected?.key === h.key}
          run={() => choose(h.key)}
          disabled={!enabled}
          icon={<ViewerIcon extension={h.extension} />}
        >
          <span className="block truncate" title={h.plugin}>
            {h.title}
          </span>
        </ToolItem>
      ))}
      {!enabled && m.dirty && (
        <p className="max-w-64 px-2 py-1 text-xs text-muted-foreground">
          {t("extension.saveFirst")}
        </p>
      )}
      {!enabled && !m.dirty && (
        <p className="max-w-64 px-2 py-1 text-xs text-muted-foreground">
          {t("extension.unavailable")}
        </p>
      )}
    </>
  );
}

export function FileViewerMenu({ m }: { m: FileViewer }) {
  if (!m.actions.canOpen && !m.extension.available) return null;
  const targetPath = (m.actions.canOpen && m.hostPath) || "";
  return (
    <OpenInHostMenu
      targetPath={targetPath}
      compact
      testId="solir-file-open-in-host-btn"
      viewerOptions={m.extension.available && <ViewerChoices m={m} />}
    />
  );
}
