import { useState } from "react";
import { Cloud } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/primitives";

export function QuickPairConnectorDialog() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const open = useSlice((s) => s.quickPairModalOpen);
  const busy = useSlice((s) => s.connectorPairingBusy);
  const [endpointUrl, setEndpointUrl] = useState("");
  const [label, setLabel] = useState("");
  const [pairingCode, setPairingCode] = useState("");

  const closeDialog = () => {
    void dispatch({ kind: "connector.setQuickPairModal", open: false });
  };

  const submitPair = () => {
    if (!endpointUrl.trim() || !pairingCode.trim() || busy) return;
    void dispatch({
      kind: "connector.pair",
      endpointUrl: endpointUrl.trim(),
      label: label.trim(),
      pairingCode: pairingCode.trim(),
    });
  };

  let submitText = t("connector.pairAction");
  if (busy) {
    submitText = t("connector.pairingBusy");
  }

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
        <div className="space-y-3 py-1">
          <div className="space-y-1">
            <label htmlFor="solir-pair-endpoint" className="text-xs font-medium text-foreground">
              {t("connector.endpointLabel")}
            </label>
            <Input
              id="solir-pair-endpoint"
              value={endpointUrl}
              onChange={(e) => setEndpointUrl(e.target.value)}
              placeholder={t("connector.endpointPlaceholder")}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="solir-pair-label" className="text-xs font-medium text-foreground">
              {t("connector.clusterNameLabel")}
            </label>
            <Input
              id="solir-pair-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t("connector.clusterNamePlaceholder")}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="solir-pair-code" className="text-xs font-medium text-foreground">
              {t("connector.pairingCodeLabel")}
            </label>
            <Input
              id="solir-pair-code"
              value={pairingCode}
              onChange={(e) => setPairingCode(e.target.value)}
              placeholder={t("connector.pairingCodePlaceholder")}
            />
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" size="sm" onClick={closeDialog}>
            {t("connector.cancelAction")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy || !endpointUrl.trim() || !pairingCode.trim()}
            onClick={submitPair}
          >
            {submitText}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
