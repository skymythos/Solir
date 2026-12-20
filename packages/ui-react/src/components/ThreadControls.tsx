import { useState } from "react";
import { Network, BookOpen, MessageSquare, PencilLine, UsersRound } from "lucide-react";
import { isSessionCliLocked } from "@solir/stave";
import type { CLIRuntimeInfo } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "./CliBrandIcon";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Button } from "./ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

export const runtimeIds = ["claude", "codex", "agy"] as const;
export function runtimeOptions(clis: readonly CLIRuntimeInfo[]) {
  return runtimeIds.map((id) => {
    const tool = clis.find((c) => c.id === id);
    return {
      id,
      name: resolveCliDisplayName(id, tool?.name),
      available: Boolean(tool?.found && tool.enabled),
    };
  });
}

function RuntimeLabel({ id, name }: { readonly id: string; readonly name: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <CliBrandIcon cliId={id} className="size-3.5 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  );
}

function SwitchWhileRunning({ cli, close }: { readonly cli: string; readonly close: () => void }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const streaming = useSlice((s) => s.isStreaming);
  const stopping = useSlice((s) => s.stopBySession[s.activeSessionId]);
  const choose = (stop: boolean) => {
    close();
    void dispatch({ kind: "nav.setCli", cli });
    if (stop && streaming) void dispatch({ kind: "chat.stop" });
  };
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("thread.switchTitle", { tool: resolveCliDisplayName(cli) })}</DialogTitle>
          <DialogDescription>{t("thread.switchDesc")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {t("newProject.cancel")}
          </Button>
          {streaming && !stopping && (
            <Button variant="outline" onClick={() => choose(true)}>
              {t("thread.stopFirst")}
            </Button>
          )}
          <Button onClick={() => choose(false)}>{t("thread.nextTurn")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ThreadRuntimeControl() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const selected = useSlice((s) => s.selectedCli);
  const clis = useSlice((s) => s.clis);
  const locked = useSlice(isSessionCliLocked);
  const streaming = useSlice((s) => s.isStreaming);
  const [pending, setPending] = useState("");
  const options = runtimeOptions(clis);
  const current = options.find((o) => o.id === selected);
  const choose = (cli: string) => {
    if (cli === selected) return;
    if (streaming) return setPending(cli);
    void dispatch({ kind: "nav.setCli", cli });
  };
  return (
    <>
      <Select disabled={locked} value={selected} onValueChange={choose}>
        <SelectTrigger
          aria-label={t("composer.selectRuntimeAria")}
          data-testid="runtime-select"
          className="h-7 max-w-44 shrink-0 gap-1.5 border-transparent bg-transparent px-1.5 text-xs text-muted-foreground shadow-none hover:bg-accent hover:text-foreground [&>span]:min-w-0"
        >
          <SelectValue placeholder={t("thread.select")}>
            {current && <RuntimeLabel id={current.id} name={current.name} />}
            {!current && t("thread.select")}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((opt) => (
            <SelectItem key={opt.id} value={opt.id} data-testid={`runtime-${opt.id}`}>
              <span className="flex items-center gap-3">
                <RuntimeLabel id={opt.id} name={opt.name} />
                {!opt.available && (
                  <span className="text-xs text-muted-foreground">{t("thread.setup")}</span>
                )}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {pending && <SwitchWhileRunning cli={pending} close={() => setPending("")} />}
    </>
  );
}

const MODES = [
  { mode: "coordinate", key: "thread.coordinate", hint: "thread.coordinateHint", icon: Network },
  { mode: "discuss", key: "thread.discuss", hint: "thread.discussHint", icon: MessageSquare },
  { mode: "read", key: "thread.read", hint: "thread.readHint", icon: BookOpen },
  { mode: "write", key: "thread.write", hint: "thread.writeHint", icon: PencilLine },
] as const;

export function ModeSelect() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const mode = useSlice((s) => s.composerMode);
  const project = useSlice((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const active = useSlice((s) => s.activeSessionId);
  const locked = useSlice((s) => s.composerSending || Boolean(s.composerReview));
  if (!project || project.executionEnv === "remote") return null;
  const coordinator = Boolean(active && active === project.mainSessionId);
  const selected = MODES.find((item) => item.mode === mode) ?? MODES[2];
  const choose = (value: string) => {
    const found = MODES.find((m) => m.mode === value);
    if (found) void dispatch({ kind: "composer.setMode", mode: found.mode });
  };
  return (
    <Select value={mode} disabled={locked} onValueChange={choose}>
      <SelectTrigger
        data-testid="mode-select"
        aria-label={t("thread.mode")}
        title={t(selected.hint)}
        className="solir-composer-mode h-7 shrink-0 gap-1 border-transparent bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground shadow-none hover:bg-foreground/[0.06]"
      >
        <selected.icon className="size-3.5" />
        <SelectValue>{t(selected.key)}</SelectValue>
      </SelectTrigger>
      <SelectContent align="start">
        {MODES.filter((m) => {
          if (m.mode === "coordinate") return coordinator;
          return m.mode !== "write" || !coordinator;
        }).map(({ mode: value, key, hint, icon: Icon }) => (
          <SelectItem key={value} value={value} data-testid={`mode-${value}`}>
            <span className="flex items-center gap-2 py-0.5">
              <Icon className="size-4 text-muted-foreground" />
              <span className="grid gap-0.5">
                <span className="font-medium">{t(key)}</span>
                <span className="text-[11px] text-muted-foreground">{t(hint)}</span>
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function RoleSelect() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const roles = useSlice((s) => s.employees);
  const role = useSlice((s) => s.composerRoleId);
  const locked = useSlice((s) => s.composerSending || Boolean(s.composerReview));
  const choose = (value: string) => {
    if (value === "__new__") return void dispatch({ kind: "ui.setEmployeeEditor", open: true });
    if (value === "__none__")
      return void dispatch({ kind: "composer.setRole", agentProfileId: "" });
    void dispatch({ kind: "composer.setRole", agentProfileId: value });
  };
  return (
    <Select value={role || "__none__"} disabled={locked} onValueChange={choose}>
      <SelectTrigger
        data-testid="role-select"
        aria-label={t("thread.role")}
        title={roles.find((r) => r.id === role)?.name || t("thread.role")}
        className="h-6 max-w-32 gap-1 [&>span]:truncate [&>svg]:shrink-0 border-transparent bg-transparent px-1.5 text-xs text-muted-foreground shadow-none hover:bg-foreground/[0.06]"
      >
        <UsersRound className="size-3.5" />
        {role && (
          <SelectValue>{roles.find((r) => r.id === role)?.name || t("thread.role")}</SelectValue>
        )}
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="__none__">{t("thread.noRole")}</SelectItem>
        {roles.map((r) => (
          <SelectItem key={r.id} value={r.id}>
            {r.name}
          </SelectItem>
        ))}
        <SelectItem value="__new__">{t("thread.newRole")}</SelectItem>
      </SelectContent>
    </Select>
  );
}
