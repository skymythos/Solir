import { useState } from "react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogContent,
  DialogFooter,
} from "../ui/dialog";

export function CloseSideChatDialog() {
  const pending = useSlice((s) => s.sideClose);
  const key = useSlice((s) => s.sessionViewKey);
  if (!pending || key !== pending.viewKey) return null;
  return <DiscardDraft key={pending.token} token={pending.token} />;
}

function DiscardDraft({ token }: { readonly token: string }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [skip, setSkip] = useState(false);
  const finish = (discard: boolean) =>
    void dispatch({ kind: "sidechat.close", token, discard, skip });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish(false);
      }}
    >
      <DialogContent showClose={false} className="max-w-[390px]">
        <DialogHeader>
          <DialogTitle>{t("sidechat.closeTitle")}</DialogTitle>
          <DialogDescription>{t("sidechat.closeBody")}</DialogDescription>
        </DialogHeader>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
          {t("sidechat.skip")}
        </label>
        <DialogFooter>
          <Button variant="ghost" onClick={() => finish(false)}>
            {t("history.cancel")}
          </Button>
          <Button variant="destructive" onClick={() => finish(true)}>
            {t("sidechat.closeConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
