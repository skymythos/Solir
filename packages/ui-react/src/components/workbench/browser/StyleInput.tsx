import { browserLimits } from "@solir/stave";
import { type ReactNode, useState, type PointerEvent } from "react";
import { Link2, Unlink2, RotateCcw } from "lucide-react";
import type { StyleKey, StyleLength, StyleColor } from "@solir/stave";
import { useI18n } from "../../../i18n";
import type { AdjustProps } from "./useBrowserStyle";
import { ToolButton } from "../../ui/ToolChrome";
import { cn } from "../../../lib/utils";

const hexColorWithAlphaLength = 9;

const hexColorLength = 7;

type FieldProps = AdjustProps & { field: StyleKey; label: string };
export const fieldClass =
  "flex h-7 min-w-0 items-center gap-1 rounded-md border border-transparent bg-foreground/[.05] px-2 text-xs text-foreground focus-within:border-ring/60";
export function Field({ model, field, label, children }: FieldProps & { children: ReactNode }) {
  const { t } = useI18n();
  if (!model.supports(field)) return null;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <span className="truncate text-muted-foreground" title={label}>
          {label}
        </span>
        {model.changed(field) && (
          <ToolButton
            label={t("adjust.reset", { property: label })}
            className="size-4 text-primary [&_svg]:size-3"
            onClick={() => model.reset(field)}
          >
            <RotateCcw />
          </ToolButton>
        )}
      </div>
      <div className="w-[52%] min-w-0">{children}</div>
    </div>
  );
}

export function Choice({ options, ...props }: FieldProps & { options: readonly string[][] }) {
  const { model, field, label } = props;
  return (
    <Field {...props}>
      <select
        className={cn(fieldClass, "w-full cursor-pointer appearance-auto outline-none")}
        value={model.value(field)}
        aria-label={label}
        onChange={(e) => model.set({ [field]: e.target.value })}
      >
        {options.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function LinkValues({
  label,
  active,
  run,
}: {
  label: string;
  active: boolean;
  run: () => void;
}) {
  const { t } = useI18n();
  let title = t("adjust.link", { property: label });
  if (active) title = t("adjust.unlink", { property: label });
  return (
    <ToolButton label={title} active={active} onClick={run} className="size-5 [&_svg]:size-3.5">
      {active && <Link2 />}
      {!active && <Unlink2 />}
    </ToolButton>
  );
}

export function ColorField({
  field,
  label,
  model,
}: AdjustProps & { field: StyleColor; label: string }) {
  const { t } = useI18n();
  const value = model.value(field);
  const [custom, type] = useState<string>();
  const commit = () => {
    if (custom && /^#?[a-f\d]{6}(?:[a-f\d]{2})?$/i.test(custom)) {
      model.set({ [field]: "#" + custom.replace(/^#/, "").toLowerCase() });
    }
    type(undefined);
  };
  return (
    <Field model={model} label={label} field={field}>
      <div className={fieldClass}>
        <span
          className="relative size-4 shrink-0 rounded-full border border-border/80"
          style={{ backgroundColor: value }}
        >
          <input
            aria-label={t("adjust.choose", { property: label })}
            type="color"
            value={value.slice(0, hexColorLength)}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
            onChange={(e) => model.set({ [field]: e.target.value })}
          />
        </span>
        <input
          className="w-full min-w-0 font-mono text-[11px] outline-none"
          aria-label={label}
          maxLength={hexColorWithAlphaLength}
          value={custom ?? value.toUpperCase()}
          onChange={(e) => type(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      </div>
    </Field>
  );
}

interface NumericProps extends AdjustProps {
  field: StyleLength;
  label: string;
  run?: (n: number) => void;
}
export function pixels(n: number, key: StyleLength) {
  let min = 0;
  if (key.startsWith("margin")) min = -browserLimits.cssPixels;
  return String(Math.min(browserLimits.cssPixels, Math.max(min, Math.round(n * 100) / 100))) + "px";
}
function Numeric({ field, label, model, run }: NumericProps) {
  const { t } = useI18n();
  const [draft, write] = useState<string>();
  const [drag, start] = useState<{ x: number; value: number }>();
  const value = model.number(field);
  function change(n: number) {
    if (!Number.isFinite(n)) return;
    if (run) return run(n);
    model.set({ [field]: pixels(n, field) });
  }
  function down(event: PointerEvent<HTMLSpanElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    write(undefined);
    start({ x: event.clientX, value });
  }
  if (!model.supports(field)) return null;
  return (
    <div className={fieldClass}>
      <input
        type="number"
        step="any"
        className="w-full min-w-0 tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        aria-label={label}
        value={draft ?? value}
        onChange={(e) => {
          write(e.target.value);
          change(e.target.valueAsNumber);
        }}
        onBlur={() => write(undefined)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
          e.preventDefault();
          write(undefined);
          change(value + (1 - 2 * Number(e.key === "ArrowDown")) * (1 + 9 * Number(e.shiftKey)));
        }}
      />
      <span
        className="shrink-0 cursor-ew-resize touch-none whitespace-nowrap select-none text-[10px] text-muted-foreground"
        onPointerDown={down}
        onPointerMove={(e) => {
          if (drag) change(drag.value + Math.round(e.clientX - drag.x));
        }}
        onPointerCancel={() => {
          if (drag) change(drag.value);
        }}
        onLostPointerCapture={() => start(undefined)}
      >
        {t("adjust.units")}
      </span>
    </div>
  );
}
export function Length(props: NumericProps) {
  return (
    <Field {...props}>
      <Numeric {...props} />
    </Field>
  );
}
