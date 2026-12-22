import { useState } from "react";
import { ChevronDown, ShieldCheck, Settings2 } from "lucide-react";
import type { AgentPermission } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useSlice, useDispatch } from "../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "./CliBrandIcon";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Select, SelectContent, SelectTrigger, SelectItem, SelectValue } from "./ui/select";
import { cn } from "../lib/utils";
import { Switch } from "./ui/primitives";
import {
  choices,
  notes,
  permissionLabels,
  usePermission,
  FullAccessConfirmation,
  AgentModeButtons,
} from "./AgentPermissionControls";
export { permissionLabels };

function PermissionSetting({ id }: { readonly id: string }) {
  const { t } = useI18n();
  const { mode, disabled, save } = usePermission(id);
  const [confirm, setConfirm] = useState(false);
  function change(value: string) {
    if (value === "full") {
      setConfirm(true);
      return;
    }
    if (value === "auto" || value === "ask") void save(value);
  }
  return (
    <div className="px-4 py-3.5">
      <div className="flex items-center gap-3">
        <CliBrandIcon cliId={id} className="size-5 shrink-0" />
        <span className="min-w-0 flex-1 text-[13px] font-medium">{resolveCliDisplayName(id)}</span>
        <Select value={mode} onValueChange={change} disabled={disabled || confirm}>
          <SelectTrigger
            className="h-8 min-w-28"
            aria-label={resolveCliDisplayName(id)}
            data-testid={"default-" + id}
          >
            <SelectValue>
              <span
                className={cn("flex items-center gap-1.5", mode === "full" && "text-[var(--warn)]")}
              >
                {t(permissionLabels[mode])}
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="end" className="min-w-64">
            {choices.map((m) => (
              <SelectItem key={m} value={m} data-testid={"choice-" + m}>
                <div className="grid gap-0.5 py-1">
                  <span className="font-medium text-[13px]">{t(permissionLabels[m])}</span>
                  <span className="text-xs text-muted-foreground">{t(notes[m])}</span>
                </div>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <FullAccessConfirmation
        id={id}
        disabled={disabled}
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          void save("full");
        }}
        visible={confirm}
      />
    </div>
  );
}
export function AgentPermissions() {
  const { t } = useI18n();
  const strict = useSlice((s) => s.permissionMode === "strict");
  const revision = useSlice((s) => s.guardianPolicy.revision);
  return (
    <section className="space-y-3" data-testid="solir-agent-permissions">
      <div className="overflow-hidden rounded-2xl border border-border/75 bg-card divide-y divide-border/60">
        {["codex", "claude", "agy"].map((id) => (
          <PermissionSetting id={id} key={id + ":" + revision} />
        ))}
      </div>
      <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
        <ShieldCheck className="size-3.5 shrink-0" />
        {t("perm.boundary")}
      </p>
      {strict && <p className="text-xs">{t("audit.redlineGuarantee")}</p>}
    </section>
  );
}

export function ConversationPermission() {
  const id = useSlice((s) => s.selectedCli);
  const sessionId = useSlice((s) => s.activeSessionId);
  const readonly = useSlice((s) => s.composerMode === "read" || s.composerMode === "discuss");
  const session = useSlice((s) => s.sessions.find((row) => row.id === s.activeSessionId));
  const remote = useSlice(
    (s) => s.projects.find((p) => p.id === s.activeProjectId)?.executionEnv === "remote"
  );
  const revision = useSlice((s) => s.guardianPolicy.revision);
  const strict = useSlice((s) => s.permissionMode === "strict");
  if (remote || !session || session.cli !== id) return null;
  const locked = strict || session.permissionMode === "strict";
  return (
    <PermissionMenu
      key={JSON.stringify([id, sessionId, revision, locked])}
      id={id}
      sessionId={sessionId}
      locked={locked}
      readonly={readonly}
    />
  );
}

function PermissionMenu({
  id,
  sessionId,
  locked,
  readonly,
}: {
  readonly id: string;
  readonly sessionId: string;
  readonly locked: boolean;
  readonly readonly: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const agent = usePermission(id);
  const local = usePermission(id, sessionId);
  const blocked = locked || agent.disabled || local.disabled;
  function toggle(next: boolean) {
    setConfirm(false);
    setOpen(next);
  }
  function choose(mode: AgentPermission) {
    if (mode === agent.mode || blocked) return;
    if (mode === "full" && !confirm) {
      setConfirm(true);
      return;
    }
    toggle(false);
    void agent.save(mode);
  }
  function restrict() {
    toggle(false);
    if (local.override) return void local.save("inherit");
    void local.save("ask");
  }
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PermissionTrigger locked={locked} mode={agent.mode} override={local.override} />
      <PopoverContent align="start" className="w-80 p-2 text-[13px]">
        <div className="flex items-center gap-2 px-2 py-1.5 font-medium">
          <CliBrandIcon cliId={id} className="size-4 shrink-0" />
          {t("perm.agentDefault", { agent: resolveCliDisplayName(id) })}
          <button
            type="button"
            onClick={() => {
              toggle(false);
              void dispatch({ kind: "nav.setSettingsSection", section: "audit" });
            }}
            data-testid="manage-defaults"
            aria-label={t("perm.reset")}
            title={t("perm.reset")}
            className="ml-auto cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-secondary"
          >
            <Settings2 className="size-4" />
          </button>
        </div>
        <p className="px-2 pb-2 text-xs text-muted-foreground">{t("perm.scope")}</p>
        <AgentModeButtons value={agent.mode} disabled={blocked || confirm} choose={choose} />
        <FullAccessConfirmation
          visible={confirm}
          id={id}
          disabled={blocked}
          onCancel={() => setConfirm(false)}
          onConfirm={() => choose("full")}
        />
        <div className="mt-2 border-t border-border pt-1">
          <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md p-2 hover:bg-secondary has-disabled:opacity-60">
            {t("perm.askHere")}
            <Switch
              className="data-[state=unchecked]:bg-foreground/25"
              checked={Boolean(local.override)}
              aria-label={t("perm.askHere")}
              disabled={blocked || confirm}
              onCheckedChange={restrict}
              data-testid="ask-here"
            />
          </label>
          {locked && (
            <p className="px-2 pb-1 text-xs text-muted-foreground">{t("audit.redlineGuarantee")}</p>
          )}
          {readonly && (
            <p className="px-2 pb-1 text-xs text-muted-foreground">{t("perm.override")}</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
function PermissionTrigger({
  locked,
  mode,
  override,
}: {
  readonly locked: boolean;
  readonly mode: AgentPermission;
  readonly override: AgentPermission | undefined;
}) {
  const { t } = useI18n();
  return (
    <PopoverTrigger asChild>
      <button
        type="button"
        aria-label={t("perm.title")}
        data-testid="session-policy"
        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-secondary"
      >
        <ShieldCheck className="size-3.5" />
        {locked && t("perm.ask")}
        {!locked && t(permissionLabels[override ?? mode])}
        {override && <span className="hidden text-[11px] sm:inline">· {t("perm.here")}</span>}
        <ChevronDown className="size-3" />
      </button>
    </PopoverTrigger>
  );
}
