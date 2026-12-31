import {
  coordinationFields,
  coordinationMinimum,
  type CoordinationField,
  type CoordinationOverrides,
  type StaveState,
} from "@solir/stave";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";

export type LimitDraft = Partial<Record<CoordinationField, string>>;
type Snapshot = NonNullable<StaveState["coordinationSettings"]>;

const limitLabels: Record<CoordinationField, (t: TranslateFn) => string> = {
  suggestions: (t) => t("coordination.suggestions"),
  starts: (t) => t("coordination.starts"),
  concurrency: (t) => t("coordination.concurrency"),
  waves: (t) => t("coordination.waves"),
  repairs: (t) => t("coordination.repairs"),
};

function settingSource(t: TranslateFn, projectId: string, inherited: boolean) {
  if (!inherited && projectId) return t("coordination.project");
  if (inherited && !projectId) return t("coordination.builtIn");
  return t("coordination.global");
}

function validValue(text: string, minimum: number, maximum: number) {
  if (!text) return true;
  return /^\d+$/.test(text) && Number(text) >= minimum && Number(text) <= maximum;
}

function describeLimit(snapshot: Snapshot, draft: LimitDraft, field: CoordinationField) {
  const saved = snapshot.overrides?.[field];
  const text = draft[field] ?? saved?.toString() ?? "";
  const minimum = coordinationMinimum(field);
  const maximum = snapshot.ceiling[field];
  const inherited = snapshot.inherited[field];
  const valid = validValue(text, minimum, maximum);
  const next = Number(text || inherited);
  const dirty = (saved === undefined) !== (text === "") || (!!text && saved !== next);
  return { field, text, valid, dirty, next, inherited, minimum, maximum, saved };
}

type Limit = ReturnType<typeof describeLimit>;

function editDraft(draft: LimitDraft, limit: Limit, value: string) {
  const next = { ...draft, [limit.field]: value };
  if (value === (limit.saved?.toString() ?? "")) delete next[limit.field];
  return next;
}

function LimitRow({
  limit,
  snapshot,
  edit,
}: {
  readonly limit: Limit;
  readonly snapshot: Snapshot;
  readonly edit: (value: string) => void;
}) {
  const { t } = useI18n();
  const { field, text, valid, dirty, inherited, minimum, maximum, saved } = limit;
  const label = limitLabels[field](t);
  const current = settingSource(t, snapshot.projectId, saved === undefined);
  const source = settingSource(t, snapshot.projectId, text === "");
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
      <div className="min-w-40 flex-1 space-y-1">
        <label htmlFor={`coordination-${field}`} className="block text-[13px] font-medium">
          {label}
        </label>
        <div className="text-xs text-muted-foreground tabular-nums">
          {t("coordination.current", {
            source: current,
            value: snapshot.effective[field],
          })}
          {valid && dirty && (
            <span className="ml-2 font-medium text-foreground">
              {t("coordination.preview", { source, value: limit.next })}
            </span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Input
          id={`coordination-${field}`}
          inputMode="numeric"
          autoComplete="off"
          className="w-16 text-right tabular-nums"
          aria-invalid={!valid}
          aria-description={t("coordination.range", { minimum, maximum })}
          placeholder={String(inherited)}
          value={text}
          onChange={(event) => edit(event.target.value)}
        />
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!text}
          aria-label={t("coordination.resetField", { label })}
          onClick={() => edit("")}
        >
          {t("coordination.reset")}
        </Button>
      </div>
      {!valid && (
        <span role="alert" className="basis-full text-xs text-destructive">
          {t("coordination.range", { minimum, maximum })}
        </span>
      )}
    </div>
  );
}

function overrides(limits: readonly Limit[]): CoordinationOverrides {
  const values: Partial<Record<CoordinationField, number>> = {};
  for (const limit of limits) {
    if (limit.text) values[limit.field] = limit.next;
  }
  return values;
}

function Capacity({
  snapshot,
  next,
}: {
  readonly snapshot: Snapshot;
  readonly next: CoordinationOverrides;
}) {
  const { t } = useI18n();
  const { inherited, active, wavesUsed, repairsUsed } = snapshot;
  const concurrency = next.concurrency ?? inherited.concurrency;
  const available = Math.max(0, concurrency - active);
  const starts = Math.min(
    available,
    next.starts ?? inherited.starts,
    next.suggestions ?? inherited.suggestions
  );
  if (!snapshot.projectId) return null;
  return (
    <output className="block text-xs leading-5 text-muted-foreground tabular-nums">
      {t("coordination.usage", { active, wavesUsed, repairsUsed })}
      <span className="block">{t("coordination.capacity", { available, starts })}</span>
    </output>
  );
}

export function CoordinationLimits({
  snapshot,
  draft,
  change,
  disabled,
}: {
  readonly snapshot: Snapshot;
  readonly draft: LimitDraft;
  readonly change: (next: LimitDraft) => void;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const limits = coordinationFields.map((field) => describeLimit(snapshot, draft, field));
  const valid = limits.every((item) => item.valid);
  const canSave = !disabled && valid && limits.some((item) => item.dirty);
  function save() {
    if (!canSave) return;
    void dispatch({
      kind: "project.coordinationSave",
      projectId: snapshot.projectId,
      expectedRevision: snapshot.revision,
      overrides: overrides(limits),
    });
  }
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="space-y-1">
        <h3 className="text-[13px] font-semibold">{t("coordination.limits")}</h3>
        <p className="text-xs leading-5 text-muted-foreground">{t("coordination.description")}</p>
      </div>
      <fieldset
        disabled={disabled}
        className="min-w-0 divide-y divide-border rounded-xl border border-border/80"
      >
        <legend className="sr-only">{t("coordination.limits")}</legend>
        {limits.map((limit) => (
          <LimitRow
            key={limit.field}
            limit={limit}
            snapshot={snapshot}
            edit={(value) => change(editDraft(draft, limit, value))}
          />
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {valid && <Capacity snapshot={snapshot} next={overrides(limits)} />}
        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled || !Object.keys(draft).length}
            onClick={() => change({})}
          >
            {t("coordination.discard")}
          </Button>
          <Button type="submit" size="sm" disabled={!canSave}>
            {t("coordination.save")}
          </Button>
        </div>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">{t("coordination.repairHint")}</p>
    </form>
  );
}
