import { useState } from "react";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

export interface PrCreateFormProps {
  readonly projectId: string;
  readonly sessionId?: string;
  readonly loading: boolean;
  readonly onClose: () => void;
}

export function PrCreateForm({ projectId, sessionId, loading, onClose }: PrCreateFormProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [draft, setDraft] = useState(false);

  const handleSubmit = () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle || loading) return;
    void dispatch({
      kind: "githubPr.create",
      projectId,
      sessionId,
      title: trimmedTitle,
      body: body.trim() || undefined,
      baseBranch: baseBranch.trim() || undefined,
      draft,
    });
    setTitle("");
    setBody("");
    setBaseBranch("");
    setDraft(false);
    onClose();
  };

  return (
    <div data-testid="solir-pr-create-form" className="space-y-1.5 border-t border-border/70 pt-2">
      <input
        type="text"
        value={title}
        data-testid="solir-pr-title-input"
        placeholder={t("pr.titlePlaceholder")}
        aria-label={t("pr.titlePlaceholder")}
        onChange={(e) => setTitle(e.target.value)}
        className="h-7 w-full rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
      />
      <textarea
        rows={2}
        value={body}
        data-testid="solir-pr-body-input"
        placeholder={t("pr.bodyPlaceholder")}
        aria-label={t("pr.bodyPlaceholder")}
        onChange={(e) => setBody(e.target.value)}
        className="w-full resize-none rounded-lg border border-border bg-background px-2 py-1 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={baseBranch}
            data-testid="solir-pr-base-input"
            placeholder={t("pr.basePlaceholder")}
            aria-label={t("pr.basePlaceholder")}
            onChange={(e) => setBaseBranch(e.target.value)}
            className="h-6 w-28 rounded border border-border bg-background px-2 font-mono text-[11px] text-foreground outline-none focus:border-ring"
          />
          <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={draft}
              data-testid="solir-pr-draft-checkbox"
              onChange={(e) => setDraft(e.target.checked)}
              className="size-3.5 rounded border-border"
            />
            <span>{t("pr.draftOption")}</span>
          </label>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="h-6 px-2 text-[11px]"
          >
            {t("common.close")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!title.trim() || loading}
            data-testid="solir-pr-submit-btn"
            onClick={handleSubmit}
            className="h-6 px-2.5 text-[11px]"
          >
            {t("pr.createSubmit")}
          </Button>
        </div>
      </div>
    </div>
  );
}
