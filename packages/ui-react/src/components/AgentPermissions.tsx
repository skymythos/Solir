import { useId, useRef, useState, type ReactNode } from "react";
import { PopoverAnchor } from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import { agentWorkspace, conversationAccess, projectModePending } from "@solir/stave";
import type { AgentPermission } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useSlice, useDispatch } from "../primitives/StaveContext";
import { Popover, PopoverContent } from "./ui/popover";
import {
  type Choice,
  permissionIcons,
  permissionLabels,
  type PermissionProps,
  PermissionPanel,
} from "./ui/AgentPermissionControls";

export function ConversationPermission({ fallback = null }: { readonly fallback?: ReactNode }) {
  const session = useSlice((s) => s.sessions.find((row) => row.id === s.activeSessionId));
  const project = useSlice((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const policy = useSlice((s) => s.guardianPolicy);
  const workspace = useSlice(agentWorkspace);
  const localDraft = useSlice((s) => !s.activeSessionId && s.composerTargetEnv === "local");
  const strict = useSlice((s) => s.permissionMode === "strict");
  const cli = useSlice((s) => s.selectedCli);
  const mode = useSlice((s) => s.composerMode);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const delegated = useSlice(
    (s) =>
      session?.parentSessionId &&
      (s.isStreaming ||
        session.pendingApproval ||
        s.subagentsBySession[session.parentSessionId]?.some(
          (task) =>
            task.childSessionId === session.id &&
            !task.proposal &&
            (task.status === "pending" ||
              task.status === "running" ||
              task.status === "waiting_approval")
        ))
  );
  const busy = useSlice(
    (s) => s.composerSending || Boolean(s.composerReview) || projectModePending(s)
  );
  if (delegated) return null;
  if (strict) return fallback;
  const access = conversationAccess({ policy, cli, mode, session, project, workspace, localDraft });
  if (!access) return fallback;
  const identity = [
    viewKey,
    busy,
    cli,
    project?.id,
    project?.dir,
    workspace?.id,
    workspace?.branch,
    workspace?.baselineRevision,
    mode,
    access,
  ];
  return <PermissionDisclosure key={JSON.stringify(identity)} busy={busy} {...access} />;
}

function PermissionDisclosure(props: PermissionProps) {
  const { busy, binding, value } = props;
  const { t } = useI18n();
  const dispatch = useDispatch();
  const groupId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [panel, setPanel] = useState<Choice | "confirm" | null>(null);
  const open = panel !== null && !busy;
  const Icon = permissionIcons[value];
  const label = [t("perm.title"), t(permissionLabels[value])].join(" · ");
  function toggle() {
    if (open) return close();
    setPanel(value);
  }
  function close() {
    setPanel(null);
    trigger.current?.focus({ preventScroll: true });
  }
  function save(mode: AgentPermission) {
    if (!binding) return;
    const { toolId, sessionId, revision } = binding;
    void dispatch({
      kind: "governance.setAgentPermission",
      toolId,
      sessionId,
      mode,
      confirmFull: mode === "full",
      revision,
    });
  }
  function choose(mode: Choice) {
    if (busy) return;
    if (mode === "full" && value !== "full" && panel !== "confirm") {
      setPanel("confirm");
      return;
    }
    close();
    if (mode === value) return;
    if (mode === "read" || mode === "discuss" || mode === "write")
      return void dispatch({ kind: "composer.setMode", mode });
    save(mode);
  }
  return (
    <Popover open={open} onOpenChange={() => setPanel(null)}>
      <PopoverAnchor asChild>
        <button
          ref={trigger}
          type="button"
          disabled={busy}
          aria-label={label}
          aria-expanded={open}
          aria-controls={(open && groupId) || undefined}
          onClick={toggle}
          data-testid="session-policy"
          className="solir-composer-mode inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-secondary disabled:cursor-default"
        >
          <Icon className="size-3.5" />
          <span className={(value === "full" && "text-[var(--warn)]") || undefined}>
            {t(permissionLabels[value])}
          </span>
          <ChevronDown className="size-3" />
        </button>
      </PopoverAnchor>
      <PopoverContent
        asChild
        role={undefined}
        onEscapeKeyDown={close}
        onInteractOutside={(event) => {
          if (event.target instanceof Node && trigger.current?.contains(event.target))
            event.preventDefault();
        }}
        side="top"
        align="start"
        className="w-80 min-w-0 max-w-[90vw] overflow-y-auto p-2 text-[13px]"
      >
        <fieldset id={groupId}>
          <legend className="sr-only">{t("perm.title")}</legend>
          {panel && (
            <PermissionPanel
              options={props}
              panel={panel}
              choose={choose}
              cancel={() => setPanel("full")}
            />
          )}
        </fieldset>
      </PopoverContent>
    </Popover>
  );
}
