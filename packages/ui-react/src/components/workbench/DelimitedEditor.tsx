import { useMemo, useState } from "react";
import { ArrowDownAZ, ArrowUpZA, Columns2, Rows2 } from "lucide-react";
import { readTable } from "../../primitives/csvParser";
import {
  tableChange,
  tableStructure,
  type TableOperation,
  type Address,
} from "../../primitives/tableOperations";
import { useI18n } from "../../i18n";
import type { FileViewer } from "./useFileViewer";
import { ToolButton, ToolMenu, ToolItem } from "../ui/ToolChrome";
import { SheetGrid } from "./SheetGrid";
import { useDocumentEdits } from "./useDocumentEdits";

const delimiters = { csv: ",", tsv: "\t" };
const operations = { addRow: Rows2, addColumn: Columns2, sortUp: ArrowDownAZ, sortDown: ArrowUpZA };
const sheetLabels = {
  addRow: "sheet.addRow",
  deleteRow: "sheet.deleteRow",
  addColumn: "sheet.addColumn",
  deleteColumn: "sheet.deleteColumn",
  duplicateRow: "sheet.duplicateRow",
  duplicateColumn: "sheet.duplicateColumn",
  sortUp: "sheet.sortUp",
  sortDown: "sheet.sortDown",
} as const;
const actions = ["duplicateRow", "duplicateColumn", "deleteRow", "deleteColumn"] as const;

export function DelimitedEditor({
  m,
  kind,
}: {
  readonly m: FileViewer;
  readonly kind: keyof typeof delimiters;
}) {
  const { t } = useI18n();
  const data = useMemo(() => readTable(m.text, delimiters[kind]), [kind, m.text]);
  const [selected, select] = useState<Address>({ row: 0, column: 0 });
  const edits = useDocumentEdits(m.text, m.change);
  if (!data.valid)
    return <p className="m-auto p-3 text-xs text-muted-foreground">{t("sheet.invalid")}</p>;
  const height = Math.max(1, data.records.length);
  const at = {
    row: Math.min(selected.row, height - 1),
    column: Math.min(selected.column, data.width - 1),
  };
  const run = (op: TableOperation) => edits.change(tableStructure(data, at, op));
  return (
    <div data-testid="solir-csv-preview" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <SheetGrid
        at={at}
        select={select}
        height={height}
        width={data.width}
        value={(p) => data.records[p.row]?.cells[p.column]?.value ?? ""}
        edits={edits}
        write={(p, text, paste) =>
          edits.change(tableChange(data, p, text, paste), (!paste && p.row + "." + p.column) || "")
        }
      >
        {(Object.keys(operations) as (keyof typeof operations)[]).map((key) => {
          const Icon = operations[key];
          return (
            <ToolButton key={key} label={t(sheetLabels[key])} onClick={() => run(key)}>
              <Icon />
            </ToolButton>
          );
        })}
        <ToolMenu label={t("sheet.more")}>
          {actions.map((key) => (
            <ToolItem key={key} run={() => run(key)}>
              {t(sheetLabels[key])}
            </ToolItem>
          ))}
        </ToolMenu>
      </SheetGrid>
    </div>
  );
}
