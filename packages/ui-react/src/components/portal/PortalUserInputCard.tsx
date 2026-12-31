import { useState, type FormEvent } from "react";
import type { PendingUserInputPrompt, UserInputQuestionItem } from "@solir/protocol";
import { HelpCircle } from "lucide-react";
import { useI18n, type TranslateFn } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

function optionButtonClass(selected: boolean): string {
  if (selected) return "border-primary bg-primary/10 text-foreground";
  return "border-border/80 bg-secondary/35 text-foreground hover:border-border-strong hover:bg-secondary/65";
}

function inputTypeForQuestion(maskInput: boolean): "password" | "text" {
  if (maskInput) return "password";
  return "text";
}

function inputPlaceholderForQuestion(maskInput: boolean, t: TranslateFn): string {
  if (maskInput) return t("portal.questionSecretPlaceholder");
  return t("portal.questionOtherPlaceholder");
}

function QuestionOptionsList({
  question,
  choices,
  onSelect,
}: {
  readonly question: UserInputQuestionItem;
  readonly choices: readonly string[];
  readonly onSelect: (label: string) => void;
}) {
  if (question.options.length === 0) return null;
  return (
    <div className="grid gap-1.5 sm:grid-cols-2">
      {question.options.map((opt) => {
        const selected = choices.includes(opt.label);
        return (
          <button
            key={opt.label}
            type="button"
            aria-pressed={selected}
            onClick={() => onSelect(opt.label)}
            className={cn(
              "flex cursor-pointer flex-col gap-0.5 rounded-xl border px-3 py-2 text-left transition-colors",
              optionButtonClass(selected)
            )}
          >
            <span className="text-xs font-medium">{opt.label}</span>
            {opt.description && (
              <span className="text-[11px] leading-snug text-muted-foreground">
                {opt.description}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

interface Answer {
  readonly choices: readonly string[];
  readonly other: string;
}

const emptyAnswer: Answer = { choices: [], other: "" };

function selectChoice(answer: Answer, label: string, multi: boolean): Answer {
  if (!multi) return { choices: [label], other: "" };
  const choices = new Set(answer.choices);
  if (!choices.delete(label)) choices.add(label);
  return { ...answer, choices: [...choices] };
}

function buildFinalAnswersMap(answers: ReadonlyMap<string, Answer>) {
  const entries: Array<[string, string[]]> = [];
  for (const [id, answer] of answers) {
    const values = [...answer.choices];
    const other = answer.other.trim();
    if (other && !values.includes(other)) values.push(other);
    if (values.length) entries.push([id, values]);
  }
  return Object.fromEntries(entries);
}

function resolvePrimaryLabel(isLast: boolean, t: TranslateFn): string {
  if (isLast) return t("portal.questionSubmit");
  return t("portal.questionNext");
}

function QuestionHeaderRow({
  header,
  stepIdx,
  total,
  t,
}: {
  readonly header: string;
  readonly stepIdx: number;
  readonly total: number;
  readonly t: TranslateFn;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <HelpCircle className="size-4 shrink-0 text-primary" />
        <span className="truncate text-xs font-semibold text-foreground">
          {header || t("portal.questionEyebrow")}
        </span>
      </div>
      {total > 1 && (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
          {t("portal.questionStep", { current: stepIdx + 1, total })}
        </span>
      )}
    </div>
  );
}

export function PortalUserInputCard({ prompt }: { readonly prompt: PendingUserInputPrompt }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [stepIdx, setStepIdx] = useState(0);
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer>>(() => new Map());

  const question = prompt.questions[stepIdx] ?? prompt.questions[0];
  if (!question) return null;
  const total = prompt.questions.length;
  const isLast = stepIdx >= total - 1;
  const current = answers.get(question.id) ?? emptyAnswer;
  const showFreeInput = question.allowOther || question.options.length === 0 || question.maskInput;

  const setAnswer = (answer: Answer) => {
    setAnswers((prev) => new Map(prev).set(question.id, answer));
  };

  const handleDismiss = () => {
    void dispatch({
      kind: "portal.respondUserInput",
      sessionId: prompt.sessionId,
      requestId: prompt.requestId,
      runId: prompt.runId,
      dismissed: true,
      answers: {},
    });
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!isLast) {
      setStepIdx((prev) => prev + 1);
      return;
    }
    void dispatch({
      kind: "portal.respondUserInput",
      sessionId: prompt.sessionId,
      requestId: prompt.requestId,
      runId: prompt.runId,
      dismissed: false,
      answers: buildFinalAnswersMap(answers),
    });
  };

  return (
    <section
      aria-label={t("portal.questionEyebrow")}
      data-testid="solir-portal-user-input-card"
      className="w-full rounded-2xl border border-primary/30 bg-card/95 p-3.5 shadow-sm"
    >
      <form onSubmit={handleSubmit} className="space-y-2.5">
        <QuestionHeaderRow header={question.header} stepIdx={stepIdx} total={total} t={t} />
        <p className="whitespace-pre-line break-words text-[13px] leading-snug text-foreground">
          {question.question}
        </p>
        {question.multiSelect && (
          <p className="text-xs text-muted-foreground">{t("portal.questionMultiSelect")}</p>
        )}
        <QuestionOptionsList
          question={question}
          choices={current.choices}
          onSelect={(label) => setAnswer(selectChoice(current, label, question.multiSelect))}
        />
        {showFreeInput && (
          <input
            type={inputTypeForQuestion(question.maskInput)}
            value={current.other}
            onChange={(e) => {
              const choices = (question.multiSelect && current.choices) || [];
              setAnswer({ choices, other: e.target.value });
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                handleDismiss();
              }
            }}
            placeholder={inputPlaceholderForQuestion(question.maskInput, t)}
            className="w-full rounded-xl border border-border bg-background/85 px-3 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-primary/60"
          />
        )}
        <div className="flex items-center justify-end gap-2 pt-0.5">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleDismiss}
            className="h-7 px-2.5 text-xs text-muted-foreground"
          >
            {t("portal.questionSkip")}
          </Button>
          <Button type="submit" size="sm" className="h-7 px-3 text-xs">
            {resolvePrimaryLabel(isLast, t)}
          </Button>
        </div>
      </form>
    </section>
  );
}
