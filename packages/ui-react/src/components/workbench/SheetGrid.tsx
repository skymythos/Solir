import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type ClipboardEvent,
  type ReactNode,
} from "react";
import { Redo2, Undo2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { columnName, type Address } from "../../primitives/tableOperations";
import { cn } from "../../lib/utils";
import { ToolButton } from "../ui/ToolChrome";
import { documentKey, type DocumentEdits } from "./useDocumentEdits";

const rowWindow = 70;
const columnWindow = 24;

type Props = {
  readonly at: Address;
  readonly select: (at: Address) => void;
  readonly height: number;
  readonly width: number;
  readonly value: (at: Address) => string;
  readonly write: (at: Address, value: string, paste: boolean) => void;
  readonly locked?: (at: Address) => boolean;
  readonly edits: DocumentEdits;
  readonly children?: ReactNode;
};
const rowHeight = 29;
function cellName({ row, column }: Address) {
  return columnName(column) + (row + 1);
}
function move(at: Address, e: KeyboardEvent) {
  if (e.altKey || e.nativeEvent.isComposing) return;
  const step = (e.shiftKey && -1) || 1;
  if (e.key === "Tab") return { ...at, column: at.column + step };
  if (e.key === "Enter" && !e.shiftKey) return { ...at, row: at.row + 1 };
  if (e.key === "ArrowDown") return { ...at, row: at.row + 1 };
  if (e.key === "ArrowUp") return { ...at, row: at.row - 1 };
  return undefined;
}
function CellEditor({
  at,
  value,
  locked,
  write,
  select,
  width,
  height,
  focus,
}: Props & { focus: (el: HTMLTextAreaElement | null) => void }) {
  const { t } = useI18n();
  const readonly = locked?.(at);
  function paste(e: ClipboardEvent) {
    const data = e.clipboardData.getData("text/plain");
    if (!data.includes("\t") || readonly) return;
    e.preventDefault();
    write(at, data, true);
  }
  return (
    <textarea
      ref={focus}
      aria-label={t("sheet.cell", { cell: cellName(at) })}
      readOnly={readonly}
      rows={1}
      wrap="off"
      title={value(at)}
      onKeyDown={(e) => {
        const next = move(at, e);
        if (!next) return;
        if (e.key === "Enter") e.preventDefault();
        if (next.row < 0 || next.row >= height || next.column < 0 || next.column >= width) return;
        e.preventDefault();
        select(next);
      }}
      onPaste={paste}
      value={value(at)}
      onChange={(e) => write(at, e.target.value, false)}
      className="absolute inset-0 size-full resize-none overflow-hidden bg-card px-2 py-1.5 ring-2 ring-primary outline-none read-only:bg-muted"
    />
  );
}
function SheetBar(props: Props) {
  const { t } = useI18n();
  const { edits, at, children, value, locked, write } = props;
  return (
    <>
      <div className="flex flex-wrap items-center gap-0.5 border-b border-border px-1.5 py-1">
        <ToolButton label={t("viewer.undo")} disabled={!edits.canUndo} onClick={edits.undo}>
          <Undo2 />
        </ToolButton>
        <ToolButton label={t("viewer.redo")} disabled={!edits.canRedo} onClick={edits.redo}>
          <Redo2 />
        </ToolButton>
        {children}
        <span className="ml-auto px-1 text-[11px] text-muted-foreground">
          {t("sheet.dimensions", { rows: props.height, cols: props.width })}
        </span>
      </div>
      <div className="flex items-center gap-1.5 border-b border-border py-1 text-xs">
        <span className="w-14 shrink-0 border-r border-border text-center font-mono">
          {cellName(at)}
        </span>
        <input
          aria-label={t("sheet.cellValue")}
          value={value(at)}
          readOnly={locked?.(at)}
          onChange={(e) => write(at, e.target.value, false)}
          className="min-w-0 flex-1 bg-transparent px-2 outline-none read-only:text-muted-foreground"
        />
      </div>
      {edits.failure && (
        <p role="alert" className="p-2 text-xs text-destructive">
          {t("sheet.cannotChange")}
        </p>
      )}
    </>
  );
}
export function SheetGrid(props: Props) {
  const { at, width, height, value, edits } = props;
  const area = useRef<HTMLDivElement>(null);
  const { focus, takeFocus } = useCellFocus();
  const [scroll, watch] = useState({ top: 0, left: 0 });
  const start = Math.max(0, Math.floor(scroll.top / rowHeight) - 5);
  const top = Math.min(start, Math.max(0, height - 40));
  const first = Math.min(Math.max(0, Math.floor(scroll.left / 144) - 2), Math.max(0, width - 16));
  const rows = Array.from({ length: Math.min(height - top, rowWindow) }, (_, i) => top + i);
  const columns = Array.from(
    { length: Math.min(width - first, columnWindow) },
    (_, i) => i + first
  );
  function choose(next: Address) {
    takeFocus();
    props.select(next);
    scrollToCell(area.current, next);
  }
  return (
    <div
      data-sheet=""
      onBlurCapture={edits.endGroup}
      onPasteCapture={edits.endGroup}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDownCapture={(e) => documentKey(e, edits)}
    >
      <SheetBar {...props} />
      <div
        ref={area}
        className="solir-thin-scroll min-h-0 flex-1 overflow-auto text-xs"
        onScroll={(e) =>
          watch({ left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop })
        }
      >
        <div
          className="relative"
          style={{ width: width * 144 + 44, height: (height + 1) * rowHeight }}
        >
          <div className="sticky top-0 z-20 flex h-[29px] border-b border-border bg-secondary text-muted-foreground">
            {columns.map((i) => (
              <span
                key={i}
                className="absolute grid h-full w-36 place-items-center border-r border-border font-medium"
                style={{ left: 44 + i * 144 }}
              >
                {columnName(i)}
              </span>
            ))}
            <span className="sticky left-0 w-11 border-r border-border bg-secondary" />
          </div>
          {rows.map((row) => (
            <div
              key={row}
              className="absolute flex h-[29px] w-full border-b border-border/80"
              style={{ top: (row + 1) * rowHeight }}
            >
              <span className="sticky left-0 z-10 grid w-11 place-items-center border-r border-border bg-secondary font-mono tabular-nums text-muted-foreground">
                {row + 1}
              </span>
              {columns.map((column) => {
                const current = { column, row };
                const active = at.row === row && at.column === column;
                return (
                  <div
                    key={column}
                    className={cn(
                      "absolute h-full w-36 border-r border-border/80",
                      row === 0 && "font-semibold",
                      active && "z-10"
                    )}
                    style={{ left: 44 + column * 144 }}
                  >
                    {active && <CellEditor {...props} select={choose} focus={focus} />}
                    {!active && (
                      <button
                        type="button"
                        onClick={() => choose(current)}
                        title={value(current)}
                        aria-label={cellName(current)}
                        className="block size-full truncate px-2 text-left hover:bg-secondary/50"
                      >
                        {value(current)}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function scrollToCell(parent: HTMLDivElement | null, next: Address) {
  if (!parent) return;
  const left = next.column * 144,
    offset = next.row * rowHeight;
  parent.scrollLeft = Math.max(left + 188 - parent.clientWidth, Math.min(left, parent.scrollLeft));
  parent.scrollTop = Math.max(
    offset + rowHeight * 2 - parent.clientHeight,
    Math.min(offset, parent.scrollTop)
  );
}

function useCellFocus() {
  const takeFocus = useRef(false);
  const focus = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el || !takeFocus.current) return;
    takeFocus.current = false;
    el.focus({ preventScroll: true });
    el.select();
  }, []);
  return {
    focus,
    takeFocus: () => {
      takeFocus.current = true;
    },
  };
}
