import {
  BookOpen,
  MessageSquare,
  PencilLine,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
} from "lucide-react";
import type { ConversationAccess } from "@solir/stave";
import { useI18n } from "../../i18n";

export type Choice = ConversationAccess["value"];
export const permissionIcons = {
  read: BookOpen,
  write: PencilLine,
  discuss: MessageSquare,
  full: ShieldAlert,
  auto: ShieldCheck,
  ask: ShieldQuestion,
};
export const permissionLabels = {
  ask: "perm.ask",
  auto: "perm.auto",
  full: "perm.full",
  read: "perm.plan",
  write: "thread.write",
  discuss: "thread.discuss",
} as const;
const notes = {
  ask: "perm.askNote",
  auto: "perm.autoNote",
  full: "perm.fullNote",
  read: "thread.readHint",
  write: "thread.writeHint",
  discuss: "thread.discussHint",
} as const;

function focusButton(button: HTMLButtonElement | null) {
  button?.focus({ preventScroll: true });
}

function FullAccessConfirmation({
  scope,
  onCancel,
  onConfirm,
}: {
  readonly scope: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <div role="alert" className="space-y-3 rounded-lg border border-[var(--warn)]/30 p-3 text-xs">
      <div className="flex gap-2">
        <ShieldAlert className="size-4 shrink-0 text-[var(--warn)]" />
        <span className="min-w-0 break-words">{t("perm.danger", { scope })}</span>
      </div>
      <div className="flex justify-end gap-3">
        <button type="button" ref={focusButton} onClick={onCancel} className="cursor-pointer">
          {t("newProject.cancel")}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className="cursor-pointer rounded-md bg-foreground px-3 py-1.5 text-background"
        >
          {t("perm.confirm")}
        </button>
      </div>
    </div>
  );
}

const agentChoices = ["ask", "auto", "full"] as const;
const choices = {
  draft: ["discuss", "read", "write"],
  project: ["discuss", "read", ...agentChoices],
  chat: agentChoices,
  workspace: ["auto", "full"],
} as const;

function visibleChoices(context: keyof typeof choices, value: Choice): readonly Choice[] {
  if (context !== "workspace" || value === "auto" || value === "full") return choices[context];
  return [value, ...choices.workspace];
}

function AgentModeButtons({
  value,
  focus,
  context,
  choose,
}: {
  readonly value: Choice;
  readonly focus: Choice;
  readonly context: keyof typeof choices;
  readonly choose: (mode: Choice) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="grid">
      {visibleChoices(context, value).map((mode) => {
        const Icon = permissionIcons[mode];
        return (
          <button
            key={mode}
            ref={(focus === mode && focusButton) || undefined}
            type="button"
            data-testid={"toolbar-" + mode}
            aria-pressed={value === mode}
            onClick={() => choose(mode)}
            className="grid cursor-pointer grid-cols-[1.25rem_1fr_auto] items-center gap-x-2 gap-y-0.5 rounded-md px-2.5 py-2.5 text-left hover:bg-secondary"
          >
            <Icon className="row-span-2 size-4" />
            <span className="col-start-2 font-medium">{t(permissionLabels[mode])}</span>
            {value === mode && (
              <span
                aria-hidden
                className="col-start-3 row-span-2 size-2 rounded-full bg-emerald-500"
              />
            )}
            <span className="col-start-2 text-xs text-muted-foreground">{t(notes[mode])}</span>
          </button>
        );
      })}
    </div>
  );
}

export type PermissionProps = ConversationAccess & { readonly busy: boolean };

export function PermissionPanel({
  options,
  panel,
  choose,
  cancel,
}: {
  readonly options: PermissionProps;
  readonly panel: Choice | "confirm";
  readonly choose: (value: Choice) => void;
  readonly cancel: () => void;
}) {
  const { t } = useI18n();
  const { binding, context, value } = options;
  if (panel === "confirm") {
    if (!binding) return null;
    return (
      <FullAccessConfirmation
        scope={binding.scope}
        onCancel={cancel}
        onConfirm={() => choose("full")}
      />
    );
  }
  return (
    <>
      <AgentModeButtons context={context} value={value} focus={panel} choose={choose} />
      {binding && (
        <p className="mt-1 border-t px-2 pt-2 pb-1 text-xs text-muted-foreground">
          {t("perm.scope")}
        </p>
      )}
    </>
  );
}
