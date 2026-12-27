import { useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  browserLimits,
  FONT_FAMILIES,
  FLEX_DIRECTIONS,
  DISTRIBUTIONS,
  ALIGNMENTS,
  type StyleLength,
} from "@solir/stave";
import { useI18n } from "../../../i18n";
import type { AdjustProps } from "./useBrowserStyle";
import { Field, ColorField, Length, LinkValues, Choice, pixels, fieldClass } from "./StyleInput";

function labels(options: readonly string[], titles: string[]) {
  return options.map((key, i) => [key, titles[i] ?? key]);
}

function FontControls({ model }: AdjustProps) {
  const { t } = useI18n();
  const fonts = labels(FONT_FAMILIES, [
    t("adjust.system"),
    t("adjust.sans"),
    t("adjust.serif"),
    t("adjust.mono"),
    t("adjust.round"),
  ]);
  const weights = Array.from({ length: 9 }, (_, i) => [
    String((i + 1) * 100),
    String((i + 1) * 100),
  ]);
  return (
    <>
      <Field model={model} field="text" label={t("adjust.text")}>
        <input
          maxLength={browserLimits.styleText}
          className={fieldClass + " w-full outline-none"}
          value={model.value("text")}
          aria-label={t("adjust.text")}
          onChange={(event) => model.set({ text: event.target.value })}
        />
      </Field>
      <ColorField field="color" label={t("adjust.color")} model={model} />
      <ColorField field="backgroundColor" label={t("adjust.background")} model={model} />
      <Choice field="fontFamily" label={t("adjust.font")} model={model} options={fonts} />
      <Length field="fontSize" label={t("adjust.size")} model={model} />
      <Choice field="fontWeight" label={t("adjust.weight")} model={model} options={weights} />
    </>
  );
}

function Dimensions({ model }: AdjustProps) {
  const { t } = useI18n();
  const [ratio, link] = useState<number>();
  const width = model.number("width"),
    height = model.number("height");
  function updateRatio() {
    if (ratio) return link(undefined);
    link(width / height);
  }
  function resize(field: "width" | "height", next: number) {
    if (!ratio) return model.set({ [field]: pixels(next, field) });
    if (field === "width")
      return model.set({ width: pixels(next, "width"), height: pixels(next / ratio, "height") });
    model.set({ width: pixels(next * ratio, "width"), height: pixels(next, "height") });
  }
  if (!model.supports("width") && !model.supports("height")) return null;
  return (
    <div className="relative grid gap-1.5 border-y border-border/60 py-2">
      <Length model={model} label={t("page.width")} field="width" run={(n) => resize("width", n)} />
      <Length
        model={model}
        label={t("page.height")}
        field="height"
        run={(n) => resize("height", n)}
      />
      {Boolean(ratio || width * height) && (
        <div className="absolute start-[calc(48%_-_26px)] top-1/2 -translate-y-1/2">
          <LinkValues active={!!ratio} run={updateRatio} label={t("adjust.ratio")} />
        </div>
      )}
    </div>
  );
}

function FlexControls({ model }: AdjustProps) {
  const { t } = useI18n();
  if (!model.supports("flexDirection")) return null;
  const direction = labels(FLEX_DIRECTIONS, [
    t("adjust.horizontal"),
    t("adjust.horizontalReverse"),
    t("adjust.vertical"),
    t("adjust.verticalReverse"),
  ]);
  const alignment = [t("adjust.start"), t("adjust.center"), t("adjust.end")];
  const distribute = labels(DISTRIBUTIONS, [
    ...alignment,
    t("adjust.between"),
    t("adjust.around"),
    t("adjust.evenly"),
  ]);
  const align = labels(ALIGNMENTS, [...alignment, t("adjust.stretch"), t("adjust.baseline")]);
  return (
    <>
      <Choice
        field="flexDirection"
        label={t("adjust.direction")}
        options={direction}
        model={model}
      />
      <Choice
        field="justifyContent"
        label={t("adjust.justify")}
        options={distribute}
        model={model}
      />
      <Choice field="alignItems" label={t("adjust.align")} options={align} model={model} />
      <SpacingPair
        title={t("adjust.gap")}
        model={model}
        fields={["columnGap", "rowGap"]}
        names={[t("adjust.horizontal"), t("adjust.vertical")]}
      />
    </>
  );
}

interface PairProps extends AdjustProps {
  title: string;
  fields: readonly [StyleLength, StyleLength];
  names: [string, string];
}

function SpacingPair({ model, title, fields, names }: PairProps) {
  const [a, b] = fields;
  const [linked, link] = useState(model.number(a) === model.number(b));
  function update(field: StyleLength, n: number) {
    if (linked && model.supports(a) && model.supports(b))
      return model.set({ [a]: pixels(n, a), [b]: pixels(n, b) });
    model.set({ [field]: pixels(n, field) });
  }
  return (
    <div className="relative grid gap-1.5">
      {fields.map((field, i) => (
        <Length
          key={field}
          field={field}
          model={model}
          label={names[i] ?? title}
          run={(n) => update(field, n)}
        />
      ))}
      {model.supports(a) && model.supports(b) && (
        <div className="absolute start-[calc(48%_-_26px)] top-1/2 -translate-y-1/2">
          <LinkValues label={title} active={linked} run={() => link(!linked)} />
        </div>
      )}
    </div>
  );
}

const spacing = {
  padding: [
    ["paddingTop", "paddingBottom"],
    ["paddingLeft", "paddingRight"],
  ],
  margin: [
    ["marginTop", "marginBottom"],
    ["marginLeft", "marginRight"],
  ],
} as const;

function Spacing({ model, kind }: AdjustProps & { kind: keyof typeof spacing }) {
  const { t } = useI18n();
  const [vertical, horizontal] = spacing[kind];
  if (!spacing[kind].flat().some((key) => model.supports(key))) return null;
  let title = t("adjust.padding");
  if (kind === "margin") title = t("adjust.margin");
  const names = (a: string, b: string): [string, string] => [title + " · " + a, title + " · " + b];
  return (
    <details className="group/spacing border-t border-border/60 pt-1">
      <summary className="flex h-7 cursor-pointer list-none items-center justify-between text-xs [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronRight className="size-3.5 text-muted-foreground group-open/spacing:rotate-90" />
      </summary>
      <div className="mt-1 grid gap-1.5">
        <SpacingPair
          model={model}
          title={title + " · " + t("adjust.vertical")}
          fields={vertical}
          names={names(t("adjust.top"), t("adjust.bottom"))}
        />
        <SpacingPair
          model={model}
          title={title + " · " + t("adjust.horizontal")}
          fields={horizontal}
          names={names(t("adjust.left"), t("adjust.right"))}
        />
      </div>
    </details>
  );
}

export function BrowserStyleControls({ model }: AdjustProps) {
  const { t } = useI18n();
  return (
    <div className="solir-thin-scroll grid min-h-0 shrink gap-1.5 overflow-y-auto overscroll-contain px-1.5 pb-1 text-xs">
      <FontControls model={model} />
      <Dimensions model={model} />
      <Length model={model} field="borderRadius" label={t("adjust.radius")} />
      <Length model={model} field="borderWidth" label={t("adjust.stroke")} />
      <ColorField model={model} field="borderColor" label={t("adjust.border")} />
      <FlexControls model={model} />
      <Spacing model={model} kind="padding" />
      <Spacing model={model} kind="margin" />
    </div>
  );
}
