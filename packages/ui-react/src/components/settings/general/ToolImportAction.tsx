import { useState } from "react";
import { Download } from "lucide-react";
import { useI18n } from "../../../i18n";
import { useDispatch } from "../../../primitives/StaveContext";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { resolveCliDisplayName } from "../../CliBrandIcon";
import { Button } from "../../ui/button";

export function ToolImportAction({
  toolId,
  profileId,
}: {
  readonly toolId: string;
  readonly profileId: string;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [importing, setImporting] = useState(false);

  const [reviewing, setReviewing] = useState(false);
  const needsReview = toolId === "claude";
  const handleImport = async () => {
    setReviewing(false);
    setImporting(true);
    try {
      await dispatch({ kind: "sandbox.importAuth", toolId, profileId });
    } finally {
      setImporting(false);
    }
  };

  let label = t("settings.hostCliImportButton");
  if (importing) label = t("settings.hostCliImporting");

  const action = t("settings.confirmImport");
  const trigger = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-6 px-2 text-[11px]"
      disabled={importing}
      onClick={() => {
        if (!needsReview) void handleImport();
      }}
    >
      <Download className="mr-1 size-3" />
      {label}
    </Button>
  );
  if (!needsReview) return trigger;
  return (
    <Popover open={reviewing} onOpenChange={setReviewing}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-72 p-3 text-xs leading-relaxed">
        <p>{t("settings.keychainImportNotice", { tool: resolveCliDisplayName(toolId) })}</p>
        <div className="mt-3 flex justify-end gap-1.5">
          <Button size="sm" variant="ghost" onClick={() => setReviewing(false)}>
            {t("newProject.cancel")}
          </Button>
          <Button size="sm" data-testid="confirm-login-import" onClick={() => void handleImport()}>
            {action}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
