import { useMemo, useState, type UIEvent } from "react";
import { useI18n } from "../i18n";
import { parseDelimitedGrid } from "./csvParser";

const maximumTableColumns = 256;

const ROW_HEIGHT_PX = 28;
const VISIBLE_WINDOW_ROWS = 48;
const OVERSCAN_ROWS = 10;

interface VisibleWindow {
  readonly startIdx: number;
  readonly endIdx: number;
  readonly topSpacerPx: number;
  readonly bottomSpacerPx: number;
}

function computeVisibleWindow(scrollTop: number, totalRows: number): VisibleWindow {
  const rawStart = Math.floor(scrollTop / ROW_HEIGHT_PX) - OVERSCAN_ROWS;
  const startIdx = Math.max(0, Math.min(rawStart, totalRows - VISIBLE_WINDOW_ROWS));
  const endIdx = Math.min(totalRows, startIdx + VISIBLE_WINDOW_ROWS + OVERSCAN_ROWS * 2);
  return {
    startIdx,
    endIdx,
    topSpacerPx: startIdx * ROW_HEIGHT_PX,
    bottomSpacerPx: Math.max(0, (totalRows - endIdx) * ROW_HEIGHT_PX),
  };
}

export function DelimitedTablePreview({
  content,
  delimiter,
}: {
  readonly content: string;
  readonly delimiter: string;
}) {
  const { t } = useI18n();
  const [scrollTop, setScrollTop] = useState(0);
  const grid = useMemo(() => parseDelimitedGrid(content, delimiter), [content, delimiter]);
  if (grid.columnCount > maximumTableColumns)
    return (
      <p className="m-auto p-4 text-center text-xs text-muted-foreground">
        {t("preview.tableLarge")}
      </p>
    );

  if (grid.headers.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
        {t("files.emptyFile")}
      </div>
    );
  }

  const windowSlice = computeVisibleWindow(scrollTop, grid.rows.length);
  const visibleRows = grid.rows.slice(windowSlice.startIdx, windowSlice.endIdx);
  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    setScrollTop(event.currentTarget.scrollTop);
  };

  return (
    <div data-testid="solir-csv-preview" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-border bg-secondary/40 px-3 py-1 font-mono text-[10.5px] text-muted-foreground">
        <span>
          {t("preview.tableDimensions", { rows: grid.totalRows, cols: grid.columnCount })}
        </span>
      </div>
      <div onScroll={handleScroll} className="solir-thin-scroll min-h-0 flex-1 overflow-auto pb-3">
        <table className="w-full border-collapse font-mono text-[11.5px]">
          <thead className="sticky top-0 z-10 bg-secondary/90">
            <tr className="border-b border-border">
              {grid.headers.map((head, colIdx) => (
                <th
                  key={colIdx}
                  title={head}
                  className="max-w-72 truncate border-r border-border/50 px-2.5 py-1.5 text-left font-semibold text-foreground last:border-r-0"
                >
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {windowSlice.topSpacerPx > 0 && (
              <tr aria-hidden="true">
                <td colSpan={grid.columnCount} style={{ height: windowSlice.topSpacerPx }}>
                  {"\u00A0"}
                </td>
              </tr>
            )}
            {visibleRows.map((row, offset) => {
              const rowIdx = windowSlice.startIdx + offset;
              return (
                <tr
                  key={rowIdx}
                  style={{ height: ROW_HEIGHT_PX }}
                  className="hover:bg-secondary/35"
                >
                  {grid.headers.map((_, colIdx) => (
                    <td
                      key={colIdx}
                      title={row[colIdx]}
                      className="max-w-72 truncate border-r border-border/40 px-2.5 py-1 text-foreground/90 last:border-r-0"
                    >
                      {row[colIdx]}
                    </td>
                  ))}
                </tr>
              );
            })}
            {windowSlice.bottomSpacerPx > 0 && (
              <tr aria-hidden="true">
                <td colSpan={grid.columnCount} style={{ height: windowSlice.bottomSpacerPx }}>
                  {"\u00A0"}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
