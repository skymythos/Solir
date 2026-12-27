import { useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useI18n } from "../../i18n";
import { Button } from "../ui/button";

interface Field {
  readonly key: string;
  readonly value: string;
  readonly offset: number;
}

const visibleNodeBatch = 100;

function quotedEnd(text: string, at: number) {
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === '"') return i + 1;
    if (text[i] === "\\") i++;
  }
  return text.length;
}

function fieldEnd(text: string, start: number) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (char === '"') i = quotedEnd(text, i) - 1;
    if (char === "[" || char === "{") depth++;
    if (char === "]" || char === "}") depth--;
    if (depth < 0 || (depth === 0 && char === ",")) return i;
  }
  return text.length;
}

function childFields(raw: string, max: number) {
  const object = raw.startsWith("{");
  const items: Field[] = [];
  let offset = 1;
  while (offset < raw.length - 1 && items.length < max + 1) {
    const end = fieldEnd(raw, offset);
    const field = raw.slice(offset, end).trim();
    if (!field) break;
    let value = field;
    let key = String(items.length);
    if (object) {
      const endKey = quotedEnd(field, 0);
      key = field.slice(0, endKey);
      value = field.slice(field.indexOf(":", endKey) + 1).trim();
    }
    items.push({ key, value, offset });
    offset = end + 1;
  }
  return items;
}

function Children({ value }: { value: string }) {
  const { t } = useI18n();
  const [max, setMax] = useState(visibleNodeBatch);
  const fields = useMemo(() => childFields(value, max), [value, max]);
  return (
    <div className="ms-2 border-s border-border ps-3">
      {fields.slice(0, max).map((item) => (
        <TreeValue key={item.offset} label={item.key} value={item.value} />
      ))}
      {fields.length > max && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setMax((n) => n + visibleNodeBatch)}
        >
          {t("extension.more")}
        </Button>
      )}
    </div>
  );
}

function brackets(value: string, expanded: boolean) {
  if (expanded) return value[0];
  if (value.startsWith("[")) return "[…]";
  return "{…}";
}

function TreeValue({ label, value }: { label?: string; value: string }) {
  const [expanded, setExpanded] = useState(!label);
  const prefix = label && (
    <span className="text-foreground">
      {label}
      {": "}
    </span>
  );
  if ((!value.startsWith("{") && !value.startsWith("[")) || /^\[\s*\]$|^\{\s*\}$/.test(value))
    return (
      <div className="ps-5 whitespace-pre-wrap">
        {prefix}
        <span className="text-muted-foreground">{value}</span>
      </div>
    );
  return (
    <>
      <button
        type="button"
        className="flex max-w-full cursor-pointer items-start rounded px-0.5 text-start whitespace-pre-wrap hover:bg-secondary"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronRight
          className="me-1 mt-1 size-3.5 shrink-0 text-muted-foreground data-[open=true]:rotate-90"
          data-open={expanded}
        />
        <span>
          {prefix}
          {brackets(value, expanded)}
        </span>
      </button>
      {expanded && (
        <>
          <Children value={value} />
          <div className="ps-5">{value.at(-1)}</div>
        </>
      )}
    </>
  );
}

export function ViewerTree({ content }: { content: string }) {
  return (
    <div
      className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-xs leading-[22px] wrap-anywhere select-text"
      data-testid="solir-extension-tree"
    >
      <TreeValue value={content.trim()} />
    </div>
  );
}
