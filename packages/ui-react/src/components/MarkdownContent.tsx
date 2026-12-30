import { Check } from "lucide-react";
import { useId, type ReactNode } from "react";
import { tokenizeMarkdownInline, type MarkdownInlineToken } from "../lib/markdownInline";
import {
  parseDiagramFenceKind,
  parseMarkdownBlocks,
  type MarkdownBlock,
  type MarkdownListItem,
  type TableAlign,
} from "../lib/markdownParser";
import { cn } from "../lib/utils";
import { CodeFenceCard } from "./ui/MarkdownCodeFence";
import { MarkdownDiagramCard } from "./ui/MarkdownDiagramCard";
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
    <MarkdownInlineLink key={key} target={token.target} label={token.label}>
      <InlineText text={token.label} depth={depth + 1} />
    </MarkdownInlineLink>
  );
}

function InlineText({ text, depth = 0 }: { text: string; depth?: number }) {
  if (depth >= MAX_INLINE_DEPTH) return text;
  const tokens = tokenizeMarkdownInline(text);
  return <>{tokens.map((token, idx) => renderToken(token, idx, depth))}</>;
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
      <table className="w-full border-collapse text-[13px] leading-relaxed tabular-nums">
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

const HEADING_TAGS: Record<number, "h1" | "h2" | "h3" | "h4" | "h5" | "h6"> = {
  1: "h1",
  2: "h2",
  3: "h3",
  4: "h4",
  5: "h5",
  6: "h6",
};

const HEADING_CLASSES: Record<number, string> = {
  1: "mt-5 mb-2 text-[20px] font-bold",
  2: "mt-4 mb-2 text-[18px] font-semibold",
  3: "mt-4 mb-1.5 text-[16px] font-semibold",
  4: "mt-3 mb-1.5 text-[15px] font-semibold",
  5: "mt-3 mb-1 text-[14px] font-semibold",
  6: "mt-3 mb-1 text-[13px] font-medium text-muted-foreground",
};

const INDENT_CLASSES: Record<number, string> = {
  0: "ml-0",
  1: "ml-4",
  2: "ml-8",
};

function getListClass(ordered: boolean, hasTasks: boolean): string {
  if (hasTasks) return "my-1.5 list-none space-y-1 pl-1 text-[15px] leading-[1.65]";
  if (ordered) return "my-1.5 list-decimal space-y-1 pl-5 text-[15px] leading-[1.65]";
  return "my-1.5 list-disc space-y-1 pl-5 text-[15px] leading-[1.65]";
}

function TaskCheckmark({ checked, labelId }: { checked: boolean | undefined; labelId: string }) {
  if (checked === undefined) return null;
  let toneCls = "border-border-strong bg-transparent";

  if (checked) {
    toneCls = "border-primary bg-primary text-primary-foreground";
  }
  return (
    <span
      className={cn(
        "mt-1.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded border text-[10px]",
        toneCls
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled
        aria-labelledby={labelId}
        className="sr-only"
      />
      {checked && <Check aria-hidden="true" className="size-3" />}
    </span>
  );
}

function ListItemContent({ item }: { item: MarkdownListItem }) {
  const labelId = useId();
  const indentCls = INDENT_CLASSES[item.indent ?? 0] ?? "ml-0";
  let layoutCls = indentCls;
  if (item.checked !== undefined) {
    layoutCls = cn("flex items-start gap-2", indentCls);
  }
  return (
    <li className={layoutCls}>
      <TaskCheckmark checked={item.checked} labelId={labelId} />
      <span id={labelId} className="min-w-0 [overflow-wrap:anywhere]">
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
  code: (blk, key) => {
    const diagramKind = parseDiagramFenceKind(blk.lang);
    if (diagramKind && blk.closed) {
      return <MarkdownDiagramCard key={key} kind={diagramKind} lang={blk.lang} code={blk.code} />;
    }
    return <CodeFenceCard key={key} lang={blk.lang} code={blk.code} />;
  },
  table: (blk, key) => <MarkdownTableCard key={key} {...blk} />,
  hr: (_blk, key) => <hr key={key} className="my-3 border-border" />,
  heading: (blk, key) => {
    const Heading = HEADING_TAGS[blk.level] ?? "h3";
    return (
      <Heading
        key={key}
        className={cn(
          "font-sans leading-snug text-foreground [overflow-wrap:anywhere] first:mt-0",
          HEADING_CLASSES[blk.level] ?? HEADING_CLASSES[3]
        )}
      >
        <InlineText text={blk.text} />
      </Heading>
    );
  },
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
      className="my-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[15px] leading-[1.65] text-foreground"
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
    <div className="w-full min-w-0 max-w-full break-words [&>:first-child]:mt-0 [&>:last-child]:mb-0 [overflow-wrap:anywhere]">
      {blocks.map((blk, idx) => renderMarkdownBlock(blk, idx))}
    </div>
  );
}
