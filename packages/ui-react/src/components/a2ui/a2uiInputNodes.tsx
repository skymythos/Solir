import type { ReactNode } from "react";
import { isPlainRecord } from "@solir/stave";
import { cn } from "../../lib/utils";
import { Input, Textarea } from "../ui/primitives";
import {
  dispatchBoundValue,
  resolveBooleanProp,
  resolveBoundPath,
  resolveNumberProp,
  resolveStringListProp,
  resolveStringProp,
  type A2uiNodeRenderer,
  type A2uiRenderContext,
} from "./a2uiHelpers";

function renderTextFieldControl(
  variant: string,
  value: string,
  placeholder: string,
  onChange: (next: string) => void
) {
  if (variant === "longText") {
    return (
      <Textarea
        value={value}
        placeholder={placeholder}
        rows={3}
        onChange={(e) => onChange(e.target.value)}
        className="text-xs"
      />
    );
  }
  let inputType = "text";
  if (variant === "number") inputType = "number";
  return (
    <Input
      type={inputType}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className="h-8 text-xs"
    />
  );
}

function InputLabel({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs">
      {label && <span className="font-medium text-muted-foreground">{label}</span>}
      {children}
    </label>
  );
}

export const renderTextField: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const variant = resolveStringProp(ctx, node.props.variant, scopePath) || "shortText";
  if (variant === "obscured") {
    return (
      <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
        {ctx.t("a2ui.obscuredBlocked")}
      </div>
    );
  }
  const label = resolveStringProp(ctx, node.props.label, scopePath);
  const placeholder = resolveStringProp(ctx, node.props.placeholder, scopePath);
  const value = resolveStringProp(ctx, node.props.value, scopePath);
  const boundPath = resolveBoundPath(node.props.value, scopePath);

  return (
    <InputLabel label={label}>
      {renderTextFieldControl(variant, value, placeholder, (next) =>
        dispatchBoundValue(ctx, boundPath, next)
      )}
    </InputLabel>
  );
};

export const renderCheckBox: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const label = resolveStringProp(ctx, node.props.label, scopePath);
  const checked = resolveBooleanProp(ctx, node.props.value, scopePath);
  const boundPath = resolveBoundPath(node.props.value, scopePath);

  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => dispatchBoundValue(ctx, boundPath, e.target.checked)}
        className="size-3.5 cursor-pointer accent-primary"
      />
      <span>{label}</span>
    </label>
  );
};

interface ParsedOption {
  readonly label: string;
  readonly value: string;
}

function extractPickerOptions(
  ctx: A2uiRenderContext,
  raw: unknown,
  scopePath?: string
): ParsedOption[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedOption[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item) || typeof item.value !== "string") continue;
    const label = resolveStringProp(ctx, item.label, scopePath) || item.value;
    out.push({ label, value: item.value });
  }
  return out;
}

function nextPickerSelection(
  current: readonly string[],
  optionValue: string,
  multiple: boolean
): readonly string[] {
  if (!multiple) return [optionValue];
  if (current.includes(optionValue)) {
    return current.filter((v) => v !== optionValue);
  }
  return [...current, optionValue];
}

function getChoiceButtonClass(selected: boolean): string {
  if (selected) {
    return "border-primary bg-primary/15 text-foreground font-medium";
  }
  return "border-border bg-secondary/50 text-muted-foreground hover:text-foreground";
}

export const renderChoicePicker: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const label = resolveStringProp(ctx, node.props.label, scopePath);
  const variant = resolveStringProp(ctx, node.props.variant, scopePath);
  const multiple = variant === "multipleSelection";
  const selectedList = resolveStringListProp(ctx, node.props.value, scopePath);
  const boundPath = resolveBoundPath(node.props.value, scopePath);
  const options = extractPickerOptions(ctx, node.props.options, scopePath);

  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-xs">
      {label && <span className="font-medium text-muted-foreground">{label}</span>}
      <div className="flex flex-wrap gap-1.5">
        {options.map((opt) => {
          const isSelected = selectedList.includes(opt.value);
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() =>
                dispatchBoundValue(
                  ctx,
                  boundPath,
                  nextPickerSelection(selectedList, opt.value, multiple)
                )
              }
              className={cn(
                "cursor-pointer rounded-lg border px-2.5 py-1 text-xs transition-colors",
                getChoiceButtonClass(isSelected)
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const renderSlider: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const label = resolveStringProp(ctx, node.props.label, scopePath);
  const min = resolveNumberProp(ctx, node.props.min, 0, scopePath);
  const max = resolveNumberProp(ctx, node.props.max, 100, scopePath);
  const val = resolveNumberProp(ctx, node.props.value, min, scopePath);
  const boundPath = resolveBoundPath(node.props.value, scopePath);
  const inputId = `${ctx.blockId}-${node.id}`;

  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="font-medium text-muted-foreground">
          {label}
        </label>
        <span className="font-mono text-foreground tabular-nums">{val}</span>
      </div>
      <input
        id={inputId}
        type="range"
        min={min}
        max={max}
        value={val}
        onChange={(e) => dispatchBoundValue(ctx, boundPath, Number(e.target.value))}
        className="w-full cursor-pointer accent-primary"
      />
    </div>
  );
};

function resolveDateTimeInputType(enableDate: boolean, enableTime: boolean): string {
  if (enableDate && enableTime) return "datetime-local";
  if (enableTime) return "time";
  return "date";
}

export const renderDateTimeInput: A2uiNodeRenderer = (node, ctx, _depth, scopePath) => {
  const label = resolveStringProp(ctx, node.props.label, scopePath);
  const enableDate = node.props.enableDate !== false;
  const enableTime = Boolean(node.props.enableTime);
  const value = resolveStringProp(ctx, node.props.value, scopePath);
  const boundPath = resolveBoundPath(node.props.value, scopePath);

  return (
    <InputLabel label={label}>
      <Input
        type={resolveDateTimeInputType(enableDate, enableTime)}
        value={value}
        onChange={(e) => dispatchBoundValue(ctx, boundPath, e.target.value)}
        className="h-8 text-xs"
      />
    </InputLabel>
  );
};
