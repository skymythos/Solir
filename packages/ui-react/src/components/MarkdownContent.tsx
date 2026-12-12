import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { tokenizeMarkdownInline, type MarkdownInlineToken } from "../lib/markdownInline";
import {
  parseMarkdownBlocks,
  type MarkdownBlock,
  type MarkdownListItem,
  type TableAlign,
} from "../lib/markdownParser";
import { cn } from "../lib/utils";
import { MarkdownInlineLink } from "./MarkdownInlineLink";
import { InlineCodeOrThread, InlineTextWithThreads } from "./ThreadShortcutButton";

const MAX_INLINE_DEPTH = 3;

function renderToken(token: MarkdownInlineToken, key: number, depth: number): ReactNode {
  if (token.type === "text") return <InlineTextWithThreads key={key} text={token.text} />;
  if (token.type === "code") {
    return <InlineCodeOrThread key={key} code={token.code} />;
  }
  if (token.type === "strong") {
    return (
      <strong key={key} className="font-semibold text-foreground">
        <InlineText text={token.content} depth={depth + 1} />
      </strong>
    );
  }
  if (token.type === "del") {
    return (
      <del key={key} className="text-muted-foreground line-through">
        <InlineText text={token.content} depth={depth + 1} />
      </del>
    );
  }
  if (token.type === "em") {
    return (
      <em key={key}>
        <InlineText text={token.content} depth={depth + 1} />
      </em>
    );
  }
  return (
    <MarkdownInlineLink key={key} target={token.target}>
      <InlineText text={token.label} depth={depth + 1} />
    </MarkdownInlineLink>
  );
}

function InlineText({ text, depth = 0 }: { text: string; depth?: number }) {
  if (depth >= MAX_INLINE_DEPTH) return text;
  const tokens = tokenizeMarkdownInline(text);
  return <>{tokens.map((token, idx) => renderToken(token, idx, depth))}</>;
}

function CodeFenceCard({ lang, code }: { lang: string; code: string }) {
  const { t } = useTranslation("web");
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
  };

  return (
    <div className="my-2 w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-border bg-secondary/75">
      <div className="flex items-center justify-between border-b border-border/80 bg-secondary/90 px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="font-mono">{lang || "txt"}</span>
        <button
          type="button"
          onClick={handleCopy}
          onMouseLeave={() => setCopied(false)}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 hover:bg-card hover:text-foreground"
        >
          {copied ? <Check className="size-3 text-[var(--ok)]" /> : <Copy className="size-3" />}
          <span>{copied ? t("stream.copied") : t("stream.copy")}</span>
        </button>
      </div>
      <pre className="solir-thin-scroll w-full max-w-full overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

const ALIGN_CLASSES: Record<TableAlign, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

function MarkdownTableCard({
  headers,
  alignments,
  rows,
}: Extract<MarkdownBlock, { type: "table" }>) {
  return (
    <div className="solir-thin-scroll my-2.5 w-full min-w-0 max-w-full overflow-x-auto rounded-xl border border-border/80 bg-card/55">
      <table className="w-full border-collapse text-[13px] leading-relaxed">
        <thead>
          <tr className="border-b border-border bg-secondary/65">
            {headers.map((head, colIdx) => (
              <th
                key={colIdx}
                className={`px-3 py-2 font-sans text-[12px] font-semibold text-foreground ${ALIGN_CLASSES[alignments[colIdx] ?? "left"]}`}
              >
                <InlineText text={head} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {rows.map((row, rowIdx) => (
            <tr key={rowIdx} className="transition-colors hover:bg-secondary/35">
              {row.map((cell, colIdx) => (
                <td
                  key={colIdx}
                  className={`px-3 py-2 align-top text-foreground/95 ${ALIGN_CLASSES[alignments[colIdx] ?? "left"]}`}
                >
                  <InlineText text={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const HEADING_CLASSES: Record<number, string> = {
  1: "text-[18px]",
  2: "text-[16px]",
  3: "text-[14.5px]",
  4: "text-[13.5px]",
  5: "text-[13px]",
  6: "text-[12.5px] text-muted-foreground",
};

const INDENT_CLASSES: Record<number, string> = {
  0: "ml-0",
  1: "ml-4",
  2: "ml-8",
};

function getListClass(ordered: boolean, hasTasks: boolean): string {
  if (hasTasks) return "my-1.5 list-none space-y-1 pl-1 text-[14.5px] leading-[1.7]";
  if (ordered) return "my-1.5 list-decimal space-y-1 pl-5 text-[14.5px] leading-[1.7]";
  return "my-1.5 list-disc space-y-1 pl-5 text-[14.5px] leading-[1.7]";
}

function TaskCheckmark({ checked }: { checked: boolean | undefined }) {
  if (checked === undefined) return null;
  let toneCls = "border-border-strong bg-transparent";
  let mark = "";
  if (checked) {
    toneCls = "border-primary bg-primary text-primary-foreground";
    mark = "✓";
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "mt-1.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded border text-[10px]",
        toneCls
      )}
    >
      {mark}
    </span>
  );
}

function ListItemContent({ item }: { item: MarkdownListItem }) {
  const indentCls = INDENT_CLASSES[item.indent ?? 0] ?? "ml-0";
  let layoutCls = indentCls;
  if (item.checked !== undefined) {
    layoutCls = cn("flex items-start gap-2", indentCls);
  }
  return (
    <li className={layoutCls}>
      <TaskCheckmark checked={item.checked} />
      <span>
        <InlineText text={item.text} />
      </span>
    </li>
  );
}

function MarkdownListBlock({
  ordered,
  items,
}: {
  ordered: boolean;
  items: readonly MarkdownListItem[];
}) {
  const hasTasks = items.some((it) => it.checked !== undefined);
  const listCls = getListClass(ordered, hasTasks);
  if (ordered) {
    return (
      <ol className={listCls}>
        {items.map((item, i) => (
          <ListItemContent key={i} item={item} />
        ))}
      </ol>
    );
  }
  return (
    <ul className={listCls}>
      {items.map((item, i) => (
        <ListItemContent key={i} item={item} />
      ))}
    </ul>
  );
}

const BLOCK_RENDERERS: {
  [K in MarkdownBlock["type"]]: (
    blk: Extract<MarkdownBlock, { type: K }>,
    key: number
  ) => ReactNode;
} = {
  code: (blk, key) => <CodeFenceCard key={key} lang={blk.lang} code={blk.code} />,
  table: (blk, key) => <MarkdownTableCard key={key} {...blk} />,
  hr: (_blk, key) => <hr key={key} className="my-3 border-border" />,
  heading: (blk, key) => (
    <h3
      key={key}
      className={`mt-3 mb-1.5 font-sans font-semibold text-foreground ${HEADING_CLASSES[blk.level] ?? "text-[14.5px]"}`}
    >
      <InlineText text={blk.text} />
    </h3>
  ),
  quote: (blk, key) => (
    <blockquote
      key={key}
      className="my-2 border-l-2 border-primary/50 pl-3 text-[13.5px] text-muted-foreground"
    >
      {blk.lines.map((line, i) => (
        <div key={i}>
          <InlineText text={line} />
        </div>
      ))}
    </blockquote>
  ),
  list: (blk, key) => <MarkdownListBlock key={key} ordered={blk.ordered} items={blk.items} />,
  paragraph: (blk, key) => (
    <p
      key={key}
      className="my-1.5 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[14.5px] leading-[1.72] text-foreground"
    >
      <InlineText text={blk.text} />
    </p>
  ),
};

function renderMarkdownBlock(blk: MarkdownBlock, key: number): ReactNode {
  const renderer = BLOCK_RENDERERS[blk.type] as (b: MarkdownBlock, k: number) => ReactNode;
  return renderer(blk, key);
}

export function MarkdownContent({ content }: { content: string }) {
  const blocks = parseMarkdownBlocks(content);
  return (
    <div className="w-full min-w-0 max-w-full space-y-1 break-words [overflow-wrap:anywhere]">
      {blocks.map((blk, idx) => renderMarkdownBlock(blk, idx))}
    </div>
  );
}
