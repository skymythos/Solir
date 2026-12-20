import { Cloud } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { ConnectorPairForm } from "./ConnectorPairForm";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

export function QuickPairConnectorDialog() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const open = useSlice((s) => s.quickPairModalOpen);
  const closeDialog = () => {
    void dispatch({ kind: "connector.setQuickPairModal", open: false });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeDialog();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Cloud className="size-4 text-primary" />
            <span>{t("connector.quickPairTitle")}</span>
          </DialogTitle>
          <DialogDescription className="text-xs">{t("connector.quickPairDesc")}</DialogDescription>
        </DialogHeader>
        <ConnectorPairForm canCancel onClose={closeDialog} />
      </DialogContent>
    </Dialog>
  );
}
