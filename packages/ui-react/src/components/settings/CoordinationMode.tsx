import type { WorkspaceProject } from "@solir/protocol";
import { useId } from "react";
import { Check } from "lucide-react";
import type { StaveState } from "@solir/stave";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

type Snapshot = StaveState["coordinationSettings"];
type Mode = "automatic" | "manual" | "inherit";

function useModeChange(snapshot: Snapshot, disabled: boolean) {
  const dispatch = useDispatch();
  return (mode: Mode) => {
    if (disabled || snapshot?.inheritedManual === undefined) return;
    void dispatch({
      kind: "project.coordinationMode",
      projectId: snapshot.projectId,
      expectedRevision: snapshot.revision,
      mode,
    });
  };
}

function Choice({
  label,
  hint,
  pressed,
  disabled,
  saving,
  choose,
}: {
  readonly label: string;
  readonly hint: string;
  readonly pressed: boolean;
  readonly saving: boolean;
  readonly disabled: boolean;
  readonly choose: () => void;
}) {
  const description = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <Button
        type="button"
        variant="outline"
        className={cn(
          "h-9 w-full px-2 shadow-none",
          pressed && "border-foreground/25 bg-foreground/[0.06] text-foreground"
        )}
        aria-pressed={pressed}
        aria-describedby={description}
        disabled={disabled && !saving}
        aria-disabled={disabled}
        onClick={() => {
          if (!pressed && !disabled) choose();
        }}
      >
        {pressed && <Check aria-hidden="true" />}
        {label}
      </Button>
      <p id={description} className="px-0.5 text-xs leading-5 text-muted-foreground">
        {hint}
      </p>
    </div>
  );
}

export function CoordinationMode({
  snapshot,
  disabled,
  saving,
}: {
  readonly snapshot: Snapshot;
  readonly disabled: boolean;
  readonly saving: boolean;
}) {
  const { t } = useI18n();
  const change = useModeChange(snapshot, disabled);
  const unavailable = snapshot?.inheritedManual === undefined;
  const manual = snapshot?.manual ?? snapshot?.inheritedManual;
  const locked = disabled || unavailable;
  return (
    <fieldset
      className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2"
      aria-label={t("coordination.execution")}
      aria-busy={saving}
    >
      <Choice
        label={t("coordination.automatic")}
        hint={t("coordination.autoHint")}
        pressed={!unavailable && !manual}
        disabled={locked}
        saving={saving}
        choose={() => change("automatic")}
      />
      <Choice
        label={t("coordination.manual")}
        hint={t("coordination.manualHint")}
        pressed={!unavailable && !!manual}
        disabled={locked}
        saving={saving}
        choose={() => change("manual")}
      />
      {snapshot && unavailable && (
        <p className="col-span-2 text-xs text-muted-foreground">
          {t("coordination.modeUnavailable")}
        </p>
      )}
    </fieldset>
  );
}

export function ModeInheritance({
  snapshot,
  disabled,
}: {
  readonly snapshot: NonNullable<Snapshot>;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const change = useModeChange(snapshot, disabled);
  if (!snapshot.projectId || snapshot.inheritedManual === undefined) return null;
  let value = t("coordination.automatic");
  if (snapshot.inheritedManual) value = t("coordination.manual");
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
      {t("coordination.current", { source: t("coordination.global"), value })}
      {snapshot.manual !== undefined && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => change("inherit")}
        >
          {t("coordination.followDefault")}
        </Button>
      )}
    </div>
  );
}

export function ScopeButtons({
  project,
  defaults,
  setDefaults,
  disabled,
}: {
  readonly project: WorkspaceProject;
  readonly defaults: boolean;
  readonly setDefaults: (value: boolean) => void;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 items-center gap-1 rounded-lg bg-foreground/[0.05] p-1">
      <Button
        type="button"
        aria-pressed={defaults}
        disabled={disabled}
        variant={(defaults && "outline") || "ghost"}
        size="sm"
        onClick={() => setDefaults(true)}
      >
        {t("coordination.global")}
      </Button>
      <Button
        type="button"
        aria-pressed={!defaults}
        disabled={disabled}
        className="min-w-0"
        title={project.name}
        variant={(!defaults && "outline") || "ghost"}
        size="sm"
        onClick={() => setDefaults(false)}
      >
        <span className="truncate">{project.name || project.dir}</span>
      </Button>
    </div>
  );
}
