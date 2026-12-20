import { useState, type FormEvent } from "react";
import { Send } from "lucide-react";
import type { DagTaskItem, DecisionGateItem } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Select, SelectTrigger, SelectContent, SelectValue, SelectItem } from "../ui/select";
import { Input, Switch } from "../ui/primitives";

function resolveDepChipClass(selected: boolean): string {
  if (selected) return "border-primary/50 bg-primary/15 text-foreground";
  return "border-border/75 bg-background/80 text-muted-foreground hover:text-foreground";
}

function toggleDepId(current: readonly string[], id: string): readonly string[] {
  if (current.includes(id)) {
    return current.filter((item) => item !== id);
  }
  return [...current, id];
}

function DagDependenciesPicker({
  existingTasks,
  selectedIds,
  onToggle,
}: {
  readonly existingTasks: readonly DagTaskItem[];
  readonly selectedIds: readonly string[];
  readonly onToggle: (taskId: string) => void;
}) {
  const { t } = useI18n();
  if (existingTasks.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] text-muted-foreground">{t("orch.dagDependsOnLabel")}</span>
      {existingTasks.map((task) => {
        const selected = selectedIds.includes(task.id);
        return (
          <button
            key={task.id}
            type="button"
            aria-pressed={selected}
            data-testid={`solir-dag-dep-option-${task.id}`}
            onClick={() => onToggle(task.id)}
            className={cn(
              "inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 font-mono text-[11px] transition-colors",
              resolveDepChipClass(selected)
            )}
          >
            <span>{`${task.id} · ${task.title}`}</span>
          </button>
        );
      })}
    </div>
  );
}

function DagGateSelector({
  existingGates,
  selectedGateId,
  onChange,
}: {
  readonly existingGates: readonly DecisionGateItem[];
  readonly selectedGateId: string;
  readonly onChange: (gateId: string) => void;
}) {
  const { t } = useI18n();
  if (existingGates.length === 0) return null;

  return (
    <label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
      <span>{t("orch.dagGateSelectLabel")}</span>
      <Select
        value={selectedGateId || "__none__"}
        onValueChange={(value) => {
          if (value === "__none__") {
            onChange("");
            return;
          }
          onChange(value);
        }}
      >
        <SelectTrigger
          data-testid="solir-dag-gate-select"
          aria-label={t("orch.dagGateSelectLabel")}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">{t("orch.dagGateNone")}</SelectItem>
          {existingGates.map((gate) => (
            <SelectItem key={gate.id} value={gate.id} data-testid={"gate-choice-" + gate.id}>
              {gate.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}

function DagDispatchOptionsRow({
  existingGates,
  selectedGateId,
  onGateChange,
  useWorktree,
  onWorktreeChange,
}: {
  readonly existingGates: readonly DecisionGateItem[];
  readonly selectedGateId: string;
  readonly onGateChange: (gateId: string) => void;
  readonly useWorktree: boolean;
  readonly onWorktreeChange: (checked: boolean) => void;
}) {
  const { t } = useI18n();

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <DagGateSelector
        existingGates={existingGates}
        selectedGateId={selectedGateId}
        onChange={onGateChange}
      />
      <div className="inline-flex items-center gap-2 text-xs text-muted-foreground">
        <span>{t("orch.dagUseWorktreeLabel")}</span>
        <Switch
          data-testid="solir-dag-worktree-toggle"
          aria-label={t("orch.dagUseWorktreeLabel")}
          checked={useWorktree}
          onCheckedChange={onWorktreeChange}
        />
      </div>
    </div>
  );
}

export function DagDispatchBar({
  projectId,
  existingTasks,
  existingGates,
}: {
  readonly projectId: string;
  readonly existingTasks: readonly DagTaskItem[];
  readonly existingGates: readonly DecisionGateItem[];
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [dependsOn, setDependsOn] = useState<readonly string[]>([]);
  const [gateId, setGateId] = useState("");
  const [useWorktree, setUseWorktree] = useState(true);
  const canSubmit = Boolean(title.trim() && prompt.trim());

  const validDependsOn = dependsOn.filter((id) => existingTasks.some((task) => task.id === id));
  let validGateId = "";
  if (existingGates.some((gate) => gate.id === gateId)) validGateId = gateId;

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    const cleanTitle = title.trim();
    const cleanPrompt = prompt.trim();
    if (!cleanTitle || !cleanPrompt) return;
    void dispatch({
      kind: "orchestration.dagDispatch",
      projectId,
      title: cleanTitle,
      prompt: cleanPrompt,
      dependsOn: validDependsOn,
      gateId: validGateId || undefined,
      useWorktree,
    });
    setTitle("");
    setPrompt("");
    setDependsOn([]);
    setGateId("");
    setUseWorktree(true);
  };

  return (
    <div className="space-y-2">
      <div className="px-1 text-[13px] font-medium text-foreground">
        {t("orch.dagDispatchTitle")}
      </div>
      <form
        onSubmit={handleSubmit}
        data-testid="solir-dag-dispatch-form"
        className="space-y-2.5 rounded-2xl border border-border/75 bg-card/85 p-3"
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("orch.dagTaskTitlePlaceholder")}
            aria-label={t("orch.dagTaskTitlePlaceholder")}
            className="h-8 bg-background/85 text-xs sm:w-56 sm:shrink-0"
          />
          <Input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t("orch.dagTaskPromptPlaceholder")}
            aria-label={t("orch.dagTaskPromptPlaceholder")}
            className="h-8 flex-1 bg-background/85 text-xs"
          />
          <Button
            type="submit"
            size="sm"
            disabled={!canSubmit}
            className="h-8 shrink-0 gap-1.5 px-3"
          >
            <Send className="size-3" />
            <span>{t("orch.dagDispatchAction")}</span>
          </Button>
        </div>

        <DagDependenciesPicker
          existingTasks={existingTasks}
          selectedIds={validDependsOn}
          onToggle={(id) => setDependsOn((prev) => toggleDepId(prev, id))}
        />

        <DagDispatchOptionsRow
          existingGates={existingGates}
          selectedGateId={validGateId}
          onGateChange={setGateId}
          useWorktree={useWorktree}
          onWorktreeChange={setUseWorktree}
        />
      </form>
    </div>
  );
}
