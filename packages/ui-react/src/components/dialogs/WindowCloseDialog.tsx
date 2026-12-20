import { useRef } from "react";
import type { WindowCloseRequest } from "@solir/native-spec";
import { useI18n } from "../../i18n";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

export function WindowCloseDialog({
  pending,
  finish,
}: {
  readonly pending: WindowCloseRequest;
  readonly finish: (confirmed: boolean) => void;
}) {
  const { t } = useI18n();
  const cancel = useRef<HTMLButtonElement>(null);
  const details = [];
  if (pending.activeRuns) details.push(t("window.stopRuns", { count: pending.activeRuns }));
  if (pending.activePtys) details.push(t("window.closeTerminals", { count: pending.activePtys }));
  if (pending.unsaved) details.push(t("files.discardConfirm"));
  let title = t("window.closeTitle");
  let action = t("window.discard");
  if (pending.action === "reload") {
    title = t("window.reloadTitle");
    action = t("window.reload");
  }
  if (pending.action === "quit") {
    title = t("window.quitTitle");
    action = t("window.quit");
  }
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) finish(false);
      }}
    >
      <AlertDialogContent
        className="max-w-[360px] gap-2 border border-border bg-card px-5 py-4 text-foreground shadow-xl"
        data-testid="solir-window-confirm"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
      >
        <AlertDialogTitle className="text-[15px]">{title}</AlertDialogTitle>
        <AlertDialogDescription>{details.join(" ")}</AlertDialogDescription>
        <AlertDialogFooter className="mt-2 flex-row justify-end">
          <Button
            ref={cancel}
            variant="ghost"
            size="sm"
            data-testid="solir-close-cancel"
            onClick={() => finish(false)}
          >
            {t("window.cancel")}
          </Button>
          <Button size="sm" data-testid="solir-close-accept" onClick={() => finish(true)}>
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
