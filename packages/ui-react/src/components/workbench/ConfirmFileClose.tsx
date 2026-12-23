import { Cancel } from "@radix-ui/react-alert-dialog";
import { useI18n } from "../../i18n";
import { useSlice, useStaveGraph } from "../../primitives/StaveContext";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import type { FileViewer } from "./useFileViewer";

export function ConfirmFileClose({ m }: { m?: FileViewer }) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const request = useSlice((s) => s.fileClose);
  if (!request) return null;
  const { token, note, tabId, viewKey } = request;
  const resolve = (discard: boolean) =>
    void graph.dispatcher.dispatch({ kind: "workspaceTab.resolveFileClose", token, discard });
  function restore(event: Event) {
    event.preventDefault();
    const s = graph.getState();
    if (
      !s.workbenchOpen ||
      s.sessionViewKey !== viewKey ||
      s.activeWorkspaceTabId !== tabId ||
      s.fileClose
    )
      return;
    if (note) return m?.noteInputRef.current?.focus();
    m?.tools.current?.focus();
  }
  let body = t("viewer.discardBody", { path: request.file.path });
  if (note?.comment.trim()) body = t("viewer.discardWithNote", { path: request.file.path });
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) resolve(false);
      }}
    >
      <AlertDialogContent className="max-w-sm" onCloseAutoFocus={restore}>
        <AlertDialogHeader>
          <AlertDialogTitle className="text-base">{t("viewer.discardTitle")}</AlertDialogTitle>
          <AlertDialogDescription className="break-words [overflow-wrap:anywhere]">
            {body}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Cancel asChild>
            <Button size="sm" variant="outline">
              {t("viewer.continue")}
            </Button>
          </Cancel>
          <Button size="sm" variant="destructive" onClick={() => resolve(true)}>
            {t("viewer.discard")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
