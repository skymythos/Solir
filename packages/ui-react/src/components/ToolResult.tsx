import { useState } from "react";
import { Braces, Table2 } from "lucide-react";
import { useI18n, type TranslateFn } from "../i18n";
import { toolTable, toolResult, tableCell } from "../lib/toolResult";
import { CopyButton } from "./CopyButton";
import { Button } from "./ui/button";

function ResultText({ text }: { readonly text: string }) {
  return (
    <pre className="solir-thin-scroll max-h-56 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] px-3 pb-2.5 font-mono text-[11.5px] leading-relaxed">
      {text}
    </pre>
  );
}
function ResultTable({ data }: { readonly data: NonNullable<ReturnType<typeof toolTable>> }) {
  const { t } = useI18n();
  return (
    <>
      {data.prefix && <ResultText text={data.prefix} />}
      <div className="solir-thin-scroll max-h-60 overflow-auto">
        <table className="w-full text-left text-[11.5px]">
          <thead className="sticky top-0 bg-muted text-muted-foreground">
            <tr>
              {data.columns.map((key) => (
                <th className="max-w-56 truncate px-3 py-1.5 font-medium" key={key} title={key}>
                  {key}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row, index) => (
              <tr className="border-t border-border/50" key={index}>
                {data.columns.map((key) => (
                  <td
                    className="max-w-72 px-3 py-1.5 align-top whitespace-pre-wrap [overflow-wrap:anywhere]"
                    key={key}
                  >
                    {tableCell(row, key)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {data.truncated && (
          <p className="px-3 py-1.5 text-muted-foreground">
            {t("toolCard.rows", { count: data.rows.length })}
          </p>
        )}
      </div>
    </>
  );
}
function ViewToggle({
  title,
  raw,
  onToggle,
}: {
  readonly title: string;
  readonly raw: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      title={title}
      aria-label={title}
      onClick={onToggle}
    >
      {raw && <Table2 />}
      {!raw && <Braces />}
    </Button>
  );
}
function sectionTitle(p: { readonly input?: boolean; readonly cut: boolean }, t: TranslateFn) {
  if (p.input && p.cut) return t("toolCard.inputCut");
  if (p.input) return t("toolCard.input");
  if (p.cut) return t("toolCard.resultCut");
  return t("toolCard.result");
}
function copyLabel(input: boolean, t: TranslateFn) {
  if (input) return t("toolCard.copyInput");
  return t("toolCard.copyOutput");
}
function toggleName(raw: boolean, t: TranslateFn) {
  if (raw) return t("toolCard.table");
  return t("toolCard.raw");
}
function Section(p: { readonly text: string; readonly input?: boolean; readonly cut: boolean }) {
  const { t } = useI18n();
  const [raw, setRaw] = useState(false);
  if (!p.text) return null;
  const table = !p.input && toolTable(p.text);
  const title = sectionTitle(p, t);
  const hidden = !!p.input && p.cut;
  const showTable = table && !raw;
  const toggle = toggleName(raw, t);
  return (
    <section className="min-w-0 border-t border-border/55">
      <div className="flex items-center gap-1 pl-3 pr-1 py-0.5 text-[11.5px] text-muted-foreground">
        <h4 className="mr-auto font-medium">{title}</h4>
        {table && <ViewToggle title={toggle} raw={raw} onToggle={() => setRaw(!raw)} />}
        {!hidden && <CopyButton content={p.text} label={copyLabel(!!p.input, t)} />}
      </div>
      {showTable && <ResultTable data={table} />}
      {!showTable && !hidden && <ResultText text={p.text} />}
    </section>
  );
}
export function ToolResult({ content }: { readonly content: string }) {
  const { t } = useI18n();
  const data = toolResult(content);
  return (
    <div className="bg-secondary/20">
      <Section input text={data.input} cut={data.inputCut} />
      <Section text={data.output} cut={data.outputCut} />
      {!data.input && !data.output && (
        <p className="border-t border-border/55 px-3 py-2 text-muted-foreground">
          {t("toolCard.noOutput")}
        </p>
      )}
    </div>
  );
}
