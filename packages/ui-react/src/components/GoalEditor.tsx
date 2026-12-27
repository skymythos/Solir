import { useState } from "react";
import { Target } from "lucide-react";
import type { StaveState } from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";

const maximumTokenBudget = 10000000;
const maximumObjectiveCharacters = 12000;

function validGoal(objective: string, budget: number, tooLong: boolean) {
  return (
    !tooLong &&
    Boolean(objective.trim()) &&
    Number.isSafeInteger(budget) &&
    budget > 0 &&
    budget <= maximumTokenBudget
  );
}
function useGoalEditor(sheet: GoalSheet) {
  const dispatch = useDispatch();
  const [objective, setObjective] = useState(sheet.objective);
  const [raw, setBudget] = useState(String(sheet.budgetTokens));
  const busy = useSlice((s) => s.goalBusy);
  const version = useSlice(
    (s) => s.sessions.find((x) => x.id === s.activeSessionId)?.goalVersion ?? 0
  );
  const mode = sheet.mode;
  const budget = Number(raw);
  const changed = sheet.version !== version;
  const editable = mode !== "resume" && mode !== "clear";
  const tooLong = Array.from(objective).length > maximumObjectiveCharacters;
  const invalid = editable && !validGoal(objective, budget, tooLong);
  const cancel = () => void dispatch({ kind: "session.goal", action: "cancel" });
  const submit = () => {
    if (busy || changed || invalid) return;
    void dispatch({ kind: "session.goal", action: mode, version, objective, budget });
  };

  return {
    mode,
    objective,
    setObjective,
    raw,
    setBudget,
    editable,
    changed,
    busy,
    disabled: busy || changed || invalid,
    cancel,
    submit,
    tooLong,
  };
}
type GoalSheet = NonNullable<StaveState["goalSheet"]>;
const sheets = {
  set: ["goal.set", "goal.explain", "goal.set"],
  edit: ["goal.edit", "goal.saveInfo", "goal.save"],
  replace: ["goal.replaceAsk", "goal.replaceInfo", "goal.replace"],
  clear: ["goal.clearAsk", "goal.clearInfo", "goal.clear"],
  resume: ["goal.resumeAsk", "goal.explain", "goal.resume"],
} as const;

export function GoalEditor({ sheet }: { readonly sheet: GoalSheet }) {
  const { t } = useI18n();
  const model = useGoalEditor(sheet);
  const { busy, mode, cancel, submit, disabled } = model;
  const labels = sheets[mode];
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) cancel();
      }}
    >
      <DialogContent
        showClose={false}
        data-testid="solir-goal-editor"
        className="max-w-md rounded-2xl"
      >
        <DialogTitle className="flex items-center gap-2">
          <Target className="size-4" />
          {t(labels[0])}
        </DialogTitle>
        <p className="text-[13px] leading-relaxed text-muted-foreground">{t(labels[1])}</p>
        <Objective model={model} />
        <GoalAlert model={model} sheet={sheet} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={cancel}>
            {mode === "resume" && t("goal.keep")}
            {mode !== "resume" && t("goal.cancel")}
          </Button>
          <Button disabled={disabled} onClick={submit}>
            {busy && t("goal.continuing")}
            {!busy && t(labels[2])}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Objective({ model }: { model: ReturnType<typeof useGoalEditor> }) {
  const { t } = useI18n();
  const count = useSlice((s) => s.composerAttachments.length);
  const { mode, objective, setObjective, raw, setBudget, editable, busy, submit } = model;
  return (
    <>
      {" "}
      {editable && (
        <>
          <textarea
            value={objective}
            placeholder={t("goal.intro")}
            aria-label={t("goal.title")}
            maxLength={maximumObjectiveCharacters}
            disabled={busy}
            className="min-h-28 resize-y rounded-xl border border-border bg-background p-3 text-sm outline-none focus:border-foreground/40"
            onChange={(e) => setObjective(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing)
                submit();
            }}
          />
          <label className="flex items-center justify-between text-[13px]">
            {t("goal.budget")}
            <input
              className="w-32 rounded-lg bg-secondary px-2 py-1.5 text-right tabular-nums"
              type="number"
              min={1}
              max={maximumTokenBudget}
              value={raw}
              onChange={(e) => setBudget(e.target.value)}
              disabled={busy}
            />
          </label>
          {count > 0 && mode !== "edit" && (
            <p className="text-xs text-muted-foreground">{t("goal.attachment", { count })}</p>
          )}
        </>
      )}
      {!editable && (
        <p className="max-h-40 overflow-y-auto rounded-xl bg-secondary/60 p-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
          {objective}
        </p>
      )}
    </>
  );
}
function GoalAlert({
  model,
  sheet,
}: {
  model: ReturnType<typeof useGoalEditor>;
  sheet: GoalSheet;
}) {
  const { t } = useI18n();
  const { changed, tooLong } = model;
  return (
    <>
      {" "}
      {tooLong && (
        <p role="alert" className="text-xs text-destructive">
          {t("goal.tooLong")}
        </p>
      )}
      {changed && (
        <p role="alert" className="text-xs text-destructive">
          {t("goal.changed")}
        </p>
      )}
      {sheet.failed && !changed && (
        <p role="alert" className="text-xs text-destructive">
          {t("goal.failed")}
        </p>
      )}
    </>
  );
}
