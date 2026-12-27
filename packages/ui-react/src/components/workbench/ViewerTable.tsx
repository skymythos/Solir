import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useI18n } from "../../i18n";
import { ToolButton } from "../ui/ToolChrome";

const pageSize = 50;
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
type Order = { column: number; direction: "ascending" | "descending" };
type Row = { cells: string[]; id: number };

function readRows(content: string) {
  const table: unknown = JSON.parse(content);
  if (!Array.isArray(table) || !table.every(isStringRow)) return { headers: [], rows: [] };
  const [headers = [], ...body] = table;
  return { headers, rows: body.map((cells, id) => ({ cells, id })) };
}

function isStringRow(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function visibleRows(rows: Row[], query: string, order?: Order) {
  const q = query.toLowerCase();
  let items = rows;
  if (q) items = items.filter((r) => r.cells.some((cell) => cell.toLowerCase().includes(q)));
  if (!order) return items;
  const { column, direction } = order;
  let step = 1;
  if (direction === "descending") step = -1;
  return items.toSorted(
    (a, b) => step * natural.compare(a.cells[column] ?? "", b.cells[column] ?? "")
  );
}

function cycleOrder(order: Order | undefined, column: number): Order | undefined {
  if (order?.column !== column) return { column, direction: "ascending" };
  if (order.direction === "ascending") return { column, direction: "descending" };
  return;
}

function columnOrder(order: Order | undefined, index: number) {
  if (order?.column === index) return order.direction;
  return "none";
}

function Column({
  name,
  index,
  order,
  sort,
}: {
  name: string;
  index: number;
  order?: Order;
  sort: (index: number) => void;
}) {
  const { t } = useI18n();
  const direction = columnOrder(order, index);
  return (
    <th
      scope="col"
      aria-sort={direction}
      className="sticky top-0 border-e border-b border-border bg-secondary text-start font-medium"
    >
      <button
        type="button"
        className="flex w-full cursor-pointer items-center gap-1.5 px-3 py-2 hover:bg-foreground/5"
        onClick={() => sort(index)}
      >
        <span className="max-w-80 truncate" title={name}>
          {name || t("extension.column", { count: index + 1 })}
        </span>
        {direction === "ascending" && <ArrowUp className="size-3" />}
        {direction === "descending" && <ArrowDown className="size-3" />}
      </button>
    </th>
  );
}

function Page({ model }: { model: ReturnType<typeof useRows> }) {
  const { t } = useI18n();
  const { rows, start, page, setPage } = model;
  return (
    <div className="flex shrink-0 items-center gap-0.5 tabular-nums">
      {rows.length > pageSize && (
        <ToolButton
          label={t("extension.previous")}
          disabled={page === 0}
          onClick={() => setPage(page - 1)}
        >
          <ChevronLeft />
        </ToolButton>
      )}
      <output>
        {rows.length > pageSize && (
          <span>
            {start + 1}
            {"–"}
            {Math.min(rows.length, start + pageSize)}
            {" / "}
          </span>
        )}
        {t("extension.records", { count: rows.length })}
      </output>
      {rows.length > pageSize && (
        <ToolButton
          label={t("extension.next")}
          disabled={start + pageSize >= rows.length}
          onClick={() => setPage(page + 1)}
        >
          <ChevronRight />
        </ToolButton>
      )}
    </div>
  );
}

function useRows(content: string) {
  const [page, setPage] = useState(0);
  const [order, setOrder] = useState<Order>();
  const [query, setQuery] = useState("");
  const data = useMemo(() => readRows(content), [content]);
  const rows = useMemo(() => visibleRows(data.rows, query, order), [data, query, order]);
  function filter(next: string) {
    setQuery(next);
    setPage(0);
  }
  function sort(column: number) {
    setOrder(cycleOrder(order, column));
    setPage(0);
  }
  return {
    rows,
    headers: data.headers,
    order,
    page,
    start: page * pageSize,
    query,
    filter,
    sort,
    setPage,
  };
}

export function ViewerTable({ content }: { content: string }) {
  const { t } = useI18n();
  const model = useRows(content);
  const { rows, headers, order, start, query, filter, sort } = model;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden text-xs"
      data-testid="solir-extension-table"
    >
      <div className="flex min-h-9 items-center gap-2 border-b border-border px-3 text-muted-foreground">
        <Search className="size-3.5 shrink-0" />
        <input
          type="search"
          aria-label={t("extension.filter")}
          placeholder={t("extension.filter")}
          value={query}
          onChange={(e) => filter(e.currentTarget.value)}
          className="min-w-0 flex-1 bg-transparent py-1 text-foreground outline-none"
        />
        <Page model={model} />
      </div>
      <div className="min-h-0 flex-1 overflow-auto select-text">
        <table className="w-full border-separate border-spacing-0 tabular-nums">
          <thead>
            <tr>
              {headers.map((name, i) => (
                <Column key={i} index={i} name={name} order={order} sort={sort} />
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(start, start + pageSize).map(({ cells, id }) => (
              <tr key={id} className="hover:bg-secondary/60">
                {cells.map((cell, i) => (
                  <td
                    key={i}
                    className="max-w-80 min-w-20 border-e border-b border-border/70 px-3 py-1.5 align-top wrap-anywhere whitespace-pre-wrap"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <p className="p-4 text-center text-muted-foreground">{t("extension.empty")}</p>
        )}
      </div>
    </div>
  );
}
