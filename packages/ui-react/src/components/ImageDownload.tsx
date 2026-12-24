import { imageFileName } from "@solir/stave";
import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { useI18n } from "../i18n";
import { useStaveGraph } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import { extractBase64Payload } from "./composerPaste";

export function ImageDownload({ url, name }: { url: string; name: string }) {
  const { t } = useI18n();
  const { desktop } = useStaveGraph();
  const [busy, wait] = useState(false);
  const [failed, fail] = useState(false);
  const target = imageFileName(name, url);
  if (!target) return null;
  async function save() {
    if (busy) return;
    wait(true);
    fail(false);
    try {
      const content = Uint8Array.from(atob(extractBase64Payload(url)), (ch) => ch.charCodeAt(0));
      await desktop.file?.saveCopy?.(target, content);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  if (!desktop.file?.saveCopy)
    return (
      <Button asChild size="icon-sm" variant="ghost">
        <a href={url} download={target} aria-label={t("media.download")}>
          <Download />
        </a>
      </Button>
    );
  return (
    <>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        disabled={busy}
        onClick={() => void save()}
        aria-label={t("media.download")}
        title={t("media.download")}
      >
        {busy && <Loader2 className="animate-spin" />}
        {!busy && <Download />}
      </Button>
      {failed && (
        <span className="text-xs text-destructive" role="alert">
          {t("tree.saveFailed")}
        </span>
      )}
    </>
  );
}
