import { useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";

export function DagGateCreateBar({ projectId }: { readonly projectId: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const canSubmit = Boolean(title.trim());

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    const cleanTitle = title.trim();
    const cleanPrompt = prompt.trim();
    if (!cleanTitle) return;
    void dispatch({
      kind: "orchestration.gateCreate",
      projectId,
      title: cleanTitle,
      prompt: cleanPrompt || undefined,
    });
    setTitle("");
    setPrompt("");
  };

  return (
    <div className="space-y-2">
      <div className="px-1 text-[13px] font-medium text-foreground">
        {t("orch.gateCreateTitle")}
      </div>
      <form
        onSubmit={handleSubmit}
        data-testid="solir-dag-gate-create-form"
        className="flex flex-col gap-2 rounded-2xl border border-border/75 bg-card/85 p-3 sm:flex-row"
      >
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          data-testid="solir-dag-gate-title-input"
          placeholder={t("orch.gateTitlePlaceholder")}
          aria-label={t("orch.gateTitlePlaceholder")}
          className="h-8 bg-background/85 text-xs sm:w-56 sm:shrink-0"
        />
        <Input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          data-testid="solir-dag-gate-prompt-input"
          placeholder={t("orch.gatePromptPlaceholder")}
          aria-label={t("orch.gatePromptPlaceholder")}
          className="h-8 flex-1 bg-background/85 text-xs"
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={!canSubmit}
          data-testid="solir-dag-gate-create-submit"
          className="h-8 shrink-0 gap-1.5 px-3"
        >
          <Plus className="size-3" />
          <span>{t("orch.gateCreateAction")}</span>
        </Button>
      </form>
    </div>
  );
}
