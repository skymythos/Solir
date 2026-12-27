import { useState } from "react";
import { Cancel, Action } from "@radix-ui/react-alert-dialog";
import { X } from "lucide-react";
import { canCloseInGroup } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useStaveGraph } from "../../primitives/StaveContext";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { ContextMenuItem, ContextMenuSeparator } from "../ui/context-menu";
import { useTabMenu } from "../ui/useTabMenu";

export type CloseGroup = { readonly viewKey: string; readonly tabIds: readonly string[] };

export function TabCloseActions({
  tabId,
  detached,
  confirm,
}: {
  readonly tabId: string;
  readonly detached: boolean;
  readonly confirm: (pending: CloseGroup) => void;
}) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const dispatch = useDispatch();
  const [groups] = useState(() => {
    const state = graph.getState();
    const tabs = state.workspaceTabs;
    const index = tabs.findIndex((tab) => tab.id === tabId);
    const eligible = tabs.filter((tab) => canCloseInGroup(state, tab));
    return {
      viewKey: state.sessionViewKey,
      others: eligible.filter((tab) => tab.id !== tabId).map((tab) => tab.id),
      right: eligible.filter((tab) => tab.order > index).map((tab) => tab.id),
      all: eligible.map((tab) => tab.id),
      multiple: tabs.length > 1,
    };
  });
  const close = (tabIds: readonly string[]) =>
    void dispatch({ kind: "workspaceTab.closeMany", tabIds, viewKey: groups.viewKey });
  return (
    <>
      <ContextMenuSeparator />
      {!detached && (
        <ContextMenuItem onSelect={() => void dispatch({ kind: "workspaceTab.close", tabId })}>
          <X className="size-4" />
          {t("tabs.closeAria")}
        </ContextMenuItem>
      )}
      <ContextMenuItem disabled={!groups.others.length} onSelect={() => close(groups.others)}>
        <X className="size-4" />
        {t("tabs.closeOthers")}
      </ContextMenuItem>
      <ContextMenuItem disabled={!groups.right.length} onSelect={() => close(groups.right)}>
        <X className="size-4" />
        {t("tabs.closeRight")}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!groups.multiple || !groups.all.length}
        onSelect={() => confirm({ viewKey: groups.viewKey, tabIds: groups.all })}
      >
        <X className="size-4" />
        {t("tabs.closeAll")}
      </ContextMenuItem>
    </>
  );
}

export function ConfirmCloseTabs({
  group,
  cancel,
}: {
  readonly group: CloseGroup;
  readonly cancel: () => void;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const overlay = useTabMenu();
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <AlertDialogContent {...overlay}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("tabs.closeAllTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("tabs.closeAllBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Cancel asChild>
            <Button variant="outline" size="sm">
              {t("window.cancel")}
            </Button>
          </Cancel>
          <Action asChild>
            <Button
              size="sm"
              onClick={() => void dispatch({ kind: "workspaceTab.closeMany", ...group })}
            >
              {t("tabs.closeAll")}
            </Button>
          </Action>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
