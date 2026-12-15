import { useRef, type ChangeEvent } from "react";
import { Image, Paperclip, Plus, Shield, X } from "lucide-react";
import type { PermissionModeName } from "@solir/protocol";
import { useI18n, type MessageKey } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import {
  clearAttachmentPreview,
  getAttachmentPreview,
  isImageFilename,
  readFileAsDataUrl,
  registerAttachmentPreview,
} from "./composerPaste";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

const PERMISSION_OPTIONS: ReadonlyArray<{
  readonly mode: PermissionModeName;
  readonly labelKey: MessageKey;
}> = [
  { mode: "strict", labelKey: "composer.permissionStrict" },
  { mode: "standard", labelKey: "composer.permissionStandard" },
  { mode: "auto", labelKey: "composer.permissionAuto" },
];

function extractBasename(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] ?? path;
}

function AttachmentThumb({ path, name }: { readonly path: string; readonly name: string }) {
  const preview = getAttachmentPreview(path);
  if (preview) {
    return (
      <img
        src={preview}
        alt={name}
        className="size-4 shrink-0 rounded-[4px] object-cover ring-1 ring-border/70"
      />
    );
  }
  if (isImageFilename(name)) {
    return <Image className="size-3 shrink-0 text-primary" aria-hidden="true" />;
  }
  return <Paperclip className="size-3 shrink-0 text-primary" aria-hidden="true" />;
}

export function AttachmentPills() {
  const dispatch = useDispatch();
  const attachments = useSlice((s) => s.composerAttachments);
  if (attachments.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 pb-1">
      {attachments.map((item) => {
        const name = extractBasename(item);
        return (
          <span
            key={item}
            title={item}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/75 py-0.5 pr-2 pl-1.5 font-mono text-[11px] text-foreground"
          >
            <AttachmentThumb path={item} name={name} />
            <span className="max-w-[180px] truncate">{name}</span>
            <button
              type="button"
              aria-label={`Remove ${item}`}
              onClick={() => {
                clearAttachmentPreview(item);
                void dispatch({ kind: "composer.removeAttachment", path: item });
              }}
              className="cursor-pointer rounded-full p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-2.5" />
            </button>
          </span>
        );
      })}
    </div>
  );
}

export function AttachmentUploadButton() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list) return;
    for (const file of Array.from(list)) {
      readFileAsDataUrl(file, (dataUrl, contentBase64) => {
        if (!contentBase64) return;
        registerAttachmentPreview(file.name, dataUrl);
        void dispatch({
          kind: "composer.uploadAttachment",
          filename: file.name,
          contentBase64,
        });
      });
    }
    e.target.value = "";
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        aria-label={t("composer.attachTooltip")}
        onChange={handleChange}
      />
      <button
        type="button"
        aria-label={t("composer.attachTooltip")}
        title={t("composer.attachTooltip")}
        onClick={() => inputRef.current?.click()}
        className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
      >
        <Plus className="size-4" />
      </button>
    </>
  );
}

export function PermissionModeSelect() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const permissionMode = useSlice((s) => s.permissionMode);

  const handleChange = (val: string) => {
    if (val !== "strict" && val !== "standard" && val !== "auto") return;
    void dispatch({ kind: "settings.setPermissionMode", mode: val });
  };

  return (
    <Select value={permissionMode} onValueChange={handleChange}>
      <SelectTrigger
        data-testid="solir-composer-permission-select"
        aria-label={t("composer.permissionAria")}
        title={t("composer.permissionNote")}
        className="h-7 shrink-0 gap-1 border-transparent bg-transparent px-1.5 text-[11.5px] whitespace-nowrap text-muted-foreground shadow-none hover:bg-foreground/[0.06] hover:text-foreground"
      >
        <Shield className="size-3 shrink-0 opacity-75" aria-hidden="true" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {PERMISSION_OPTIONS.map((opt) => (
          <SelectItem key={opt.mode} value={opt.mode}>
            {t(opt.labelKey)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
