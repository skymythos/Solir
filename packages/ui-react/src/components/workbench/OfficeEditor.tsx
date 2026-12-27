import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Redo2, Undo2 } from "lucide-react";
import type { OfficeDocument, DocumentSection, DocumentValue } from "@solir/protocol";
import { changeDocument, documentValues } from "@solir/stave";
import { cn } from "../../lib/utils";
import { useI18n } from "../../i18n";
import { ToolButton } from "../ui/ToolChrome";
import { documentKey, useDocumentEdits, type DocumentEdits } from "./useDocumentEdits";
import type { FileViewer } from "./useFileViewer";
import { SheetGrid } from "./SheetGrid";
import type { Address } from "../../primitives/tableOperations";

type Props = {
  section: DocumentSection;
  edits: DocumentEdits;
  values: readonly string[];
  canEdit: boolean;
  change: (index: number, value: string) => void;
};
const paragraphsPerPage = 100;

export function OfficeEditor({ m, model }: { m: FileViewer; model: OfficeDocument }) {
  const { t } = useI18n();
  const [active, show] = useState(0);
  const edits = useDocumentEdits(m.text, m.change);
  const contents = useMemo(() => documentValues(model, m.text), [model, m.text]);
  const section = model.sections[active];
  const values = contents?.[active];
  if (!contents || !section || !values) return <p role="alert">{t("sheet.unsupported")}</p>;
  const props: Props = {
    section,
    values,
    edits,
    canEdit: m.canEdit,
    change: (index, text) => {
      const field = section.values[index];
      if (!m.canEdit || !field || field.locked) return;
      edits.change(changeDocument(contents, active, index, text), active + "." + index);
    },
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {model.spreadsheet && <Workbook key={active} {...props} />}
      {!model.spreadsheet && <Document {...props} />}
      {model.spreadsheet && (
        <nav className="solir-thin-scroll flex gap-1 overflow-x-auto border-t border-border p-1">
          {model.sections.map((sheet, index) => (
            <button
              type="button"
              key={index}
              aria-pressed={active === index}
              onClick={() => show(index)}
              className="max-w-64 shrink-0 truncate rounded-lg px-3 py-1 text-xs text-muted-foreground hover:bg-secondary aria-pressed:bg-secondary aria-pressed:text-foreground"
            >
              {sheet.name || t("sheet.sheet", { index: index + 1 })}
            </button>
          ))}
        </nav>
      )}
      <div className="border-t border-border px-3 py-1 text-[11px] text-muted-foreground">
        {t("sheet.protected")}
      </div>
    </div>
  );
}

function sheetIndex(section: DocumentSection) {
  const positions = new Map<string, number>();
  let height = 1,
    width = 1;
  for (const [index, item] of section.values.entries()) {
    height = Math.max(height, item.row + 1);
    width = Math.max(width, item.column + 1);
    positions.set(item.row + "." + item.column, index);
  }
  const find = ({ row, column }: Address) => positions.get(row + "." + column) ?? -1;
  return { height, width, find };
}
function Workbook({ section, edits, values, canEdit, change }: Props) {
  const { t } = useI18n();
  const [at, select] = useState<Address>({ row: 0, column: 0 });
  const { height, width, find } = useMemo(() => sheetIndex(section), [section]);
  const entry = section.values[find(at)];
  const value = (address: Address) => values[find(address)] ?? "";
  const locked = (address: Address) => !canEdit || (section.values[find(address)]?.locked ?? true);
  const write = (cell: Address, text: string, paste: boolean) => {
    if (paste) return edits.change(undefined);
    change(find(cell), text);
  };
  return (
    <SheetGrid {...{ height, width, at, select, value, locked, write, edits }}>
      {entry?.style === "formula" && (
        <span className="text-xs text-muted-foreground">{t("sheet.formula")}</span>
      )}
      {entry?.style !== "formula" && locked(at) && (
        <span className="text-xs text-muted-foreground">{t("sheet.readonly")}</span>
      )}
      {entry?.style === "number" && value(at) && !Number.isFinite(Number(value(at))) && (
        <span role="alert" className="text-xs text-destructive">
          {t("sheet.numeric")}
        </span>
      )}
    </SheetGrid>
  );
}
type Paragraph = ReadonlyArray<{ field: DocumentValue; index: number }>;
function paragraphsFor(section: DocumentSection) {
  const groups = new Map<number, { field: DocumentValue; index: number }[]>();
  for (const [index, field] of section.values.entries()) {
    const row = groups.get(field.row) ?? [];
    row.push({ field, index });
    groups.set(field.row, row);
  }
  return [...groups.values()];
}
function WordLine({ runs, model }: { runs: Paragraph; model: Props }) {
  const { t } = useI18n();
  return (
    <div className="mb-2 flex flex-wrap items-baseline gap-x-px leading-7">
      {runs.map(({ field, index }) => {
        const tokens = field.style.split(" ");
        return (
          <textarea
            key={index}
            className={cn(
              "field-sizing-content max-w-full min-w-4 resize-none rounded-sm bg-transparent px-px outline-none focus:ring-1 focus:ring-ring read-only:cursor-text",
              tokens.includes("bold") && "font-semibold",
              tokens.includes("italic") && "italic",
              (tokens.includes("title") || tokens.includes("heading1")) &&
                "my-2 text-2xl font-semibold",
              tokens.includes("heading2") && "my-1.5 text-xl font-semibold",
              tokens.includes("heading3") && "my-1 text-lg font-medium",
              tokens.includes("subtitle") && "text-muted-foreground"
            )}
            rows={1}
            aria-label={t("sheet.text", { index: field.row + 1 }) + " · " + (field.column + 1)}
            value={model.values[index] ?? ""}
            onChange={(e) => model.change(index, e.target.value)}
            readOnly={!model.canEdit || field.locked}
          />
        );
      })}
    </div>
  );
}
function Document(props: Props) {
  const { t } = useI18n();
  const [page, show] = useState(0);
  const { edits, section } = props;
  const rows = useMemo(() => paragraphsFor(section), [section]);
  const pages = Math.ceil(rows.length / paragraphsPerPage);
  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1 text-xs text-muted-foreground">
        <ToolButton label={t("viewer.undo")} disabled={!edits.canUndo} onClick={edits.undo}>
          <Undo2 />
        </ToolButton>
        <ToolButton label={t("viewer.redo")} disabled={!edits.canRedo} onClick={edits.redo}>
          <Redo2 />
        </ToolButton>
        <span className="ml-auto">{t("sheet.paragraphs", { count: rows.length })}</span>
        {pages > 1 && (
          <>
            <ToolButton label={t("sheet.prev")} disabled={!page} onClick={() => show(page - 1)}>
              <ChevronLeft />
            </ToolButton>
            <span>
              {page + 1}/{pages}
            </span>
            <ToolButton
              label={t("sheet.next")}
              disabled={page + 1 >= pages}
              onClick={() => show(page + 1)}
            >
              <ChevronRight />
            </ToolButton>
          </>
        )}
      </div>
      <div
        key={page}
        onBlurCapture={edits.endGroup}
        onPasteCapture={edits.endGroup}
        onKeyDownCapture={(e) => documentKey(e, edits)}
        className="solir-thin-scroll min-h-0 flex-1 overflow-auto bg-secondary/50 p-4"
      >
        <article
          aria-label={t("sheet.doc")}
          className="mx-auto min-h-full max-w-3xl rounded-sm border border-border bg-card px-[8%] py-[9%] font-serif text-sm text-card-foreground shadow-sm"
        >
          {rows
            .slice(page * paragraphsPerPage, page * paragraphsPerPage + paragraphsPerPage)
            .map((runs, index) => (
              <WordLine key={index} runs={runs} model={props} />
            ))}
        </article>
      </div>
    </>
  );
}
