import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import type { AgentPermission } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useSlice, useDispatch } from "../primitives/StaveContext";
import { resolveCliDisplayName } from "./CliBrandIcon";
export const choices = ["ask", "auto", "full"] as const;
export const permissionLabels = { ask: "perm.ask", auto: "perm.auto", full: "perm.full" } as const;
export const notes = { ask: "perm.askNote", auto: "perm.autoNote", full: "perm.fullNote" } as const;

export function usePermission(toolId: string, sessionId?: string) {
  const dispatch = useDispatch();
  const policy = useSlice((s) => s.guardianPolicy);
  const strict = useSlice((s) => s.permissionMode === "strict");
  const [pending, setPending] = useState(false);
  const saved = policy.agentModes?.[toolId];
  const override = policy.agentModes?.[toolId + ":" + sessionId];
  const disabled = pending || strict || !saved;
  async function save(mode: AgentPermission | "inherit") {
    if (disabled) return;
    setPending(true);
    try {
      await dispatch({
        kind: "governance.setAgentPermission",
        toolId,
        sessionId,
        mode,
        confirmFull: mode === "full",
        revision: policy.revision ?? 0,
      });
    } finally {
      setPending(false);
    }
  }
  return { mode: saved ?? "ask", override, disabled, strict, save };
}

export function FullAccessConfirmation({
  id,
  disabled,
  onCancel,
  onConfirm,
  visible,
}: {
  readonly id: string;
  readonly disabled: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly visible: boolean;
}) {
  const { t } = useI18n();
  if (!visible) return null;
  return (
    <div
      role="alert"
      className="mt-1.5 space-y-3 rounded-lg border border-[var(--warn)]/30 p-3 text-xs"
    >
      <div className="flex gap-2">
        <ShieldAlert className="size-4 shrink-0 text-[var(--warn)]" />
        {t("perm.danger", { agent: resolveCliDisplayName(id) })}
      </div>
      <div className="flex justify-end gap-3">
        <button type="button" onClick={onCancel} className="cursor-pointer">
          {t("newProject.cancel")}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onConfirm}
          className="cursor-pointer rounded-md bg-foreground px-3 py-1.5 text-background"
        >
          {t("perm.confirm")}
        </button>
      </div>
    </div>
  );
}

export function AgentModeButtons({
  value,
  disabled,
  choose,
}: {
  readonly value: AgentPermission;
  readonly disabled: boolean;
  readonly choose: (mode: AgentPermission) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-3 gap-1 rounded-lg bg-secondary p-1">
      {choices.map((mode) => (
        <button
          key={mode}
          type="button"
          data-testid={"toolbar-" + mode}
          disabled={disabled}
          aria-pressed={value === mode}
          onClick={() => choose(mode)}
          title={t(notes[mode])}
          className="cursor-pointer rounded-md px-1 py-1.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-sm disabled:cursor-default"
        >
          {t(permissionLabels[mode])}
        </button>
      ))}
    </div>
  );
}
