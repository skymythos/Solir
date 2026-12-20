import { ShieldAlert } from "lucide-react";
import type { StaveState } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { PortalApprovalCard } from "../portal/PortalApprovalCard";
import { Button } from "../ui/button";

function selectActiveApproval(s: StaveState) {
  if (!s.activeApprovalModalId) return undefined;
  return s.approvalsById[s.activeApprovalModalId];
}

export function ApprovalSecurityDialog() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeApprovalId = useSlice((s) => s.activeApprovalModalId);
  const approval = useSlice(selectActiveApproval);

  const open = Boolean(activeApprovalId && approval);

  if (approval?.status === "pending") {
    return (
      <aside className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg rounded-2xl shadow-lg">
        <Button
          variant="ghost"
          size="sm"
          className="absolute right-0 bottom-full mb-1 bg-card"
          onClick={() => void dispatch({ kind: "approval.openModal", approvalId: null })}
        >
          {t("common.close")}
        </Button>
        <PortalApprovalCard approval={approval} />
      </aside>
    );
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) void dispatch({ kind: "approval.openModal", approvalId: null });
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-destructive">
              <ShieldAlert className="size-5" />
              <AlertDialogTitle>{t("approval.title")}</AlertDialogTitle>
            </div>
            <Badge variant="destructive">{t("approval.badge")}</Badge>
          </div>
          <AlertDialogDescription>{t("approval.desc")}</AlertDialogDescription>
        </AlertDialogHeader>

        {approval ? (
          <div className="space-y-2 rounded-xl border border-border bg-secondary/70 p-3 text-xs">
            <div className="font-semibold text-foreground">{approval.title}</div>
            <div className="rounded-lg border border-border bg-card px-2.5 py-2 font-mono text-[11.5px] text-foreground">
              {approval.action}
            </div>
            <div className="flex flex-wrap justify-between gap-2 text-muted-foreground">
              <span>
                {t("approval.impact")}: {approval.impactScope}
              </span>
              <span>
                {t("approval.channel")}: {approval.channel}
              </span>
            </div>
          </div>
        ) : null}

        <AlertDialogFooter>
          <Button
            variant="outline"
            disabled={approval?.submitting}
            onClick={() => void dispatch({ kind: "approval.openModal", approvalId: null })}
          >
            {t("common.close")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
