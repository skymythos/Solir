import { useI18n, type TranslateFn } from "../../i18n";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

export type ArchiveCleanupScope =
  | { readonly mode: "all" }
  | { readonly mode: "selected"; readonly ids: readonly string[] };

function resolveCleanupCopy(
  t: TranslateFn,
  scope: ArchiveCleanupScope | null,
  totalCount: number
): { readonly title: string; readonly desc: string } {
  if (!scope) {
    return { title: "", desc: "" };
  }
  if (scope.mode === "all") {
    return {
      title: t("settings.archiveClearAllTitle"),
      desc: t("settings.archiveClearAllDesc", { count: totalCount }),
    };
  }
  return {
    title: t("settings.archiveClearSelectedTitle", { count: scope.ids.length }),
    desc: t("settings.archiveClearSelectedDesc", { count: scope.ids.length }),
  };
}

export function ArchiveCleanupDialog({
  scope,
  totalCount,
  onCancel,
  onConfirm,
}: {
  readonly scope: ArchiveCleanupScope | null;
  readonly totalCount: number;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useI18n();
  const copy = resolveCleanupCopy(t, scope, totalCount);

  return (
    <AlertDialog
      open={scope !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription>{copy.desc}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            {t("settings.archiveCancel")}
          </Button>
          <Button type="button" variant="destructive" onClick={onConfirm}>
            {t("settings.archiveConfirmClear")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
