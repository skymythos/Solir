import {
  FileArchive,
  FileAudio,
  FileImage,
  FileQuestion,
  FileText,
  FileSpreadsheet,
  FileVideo,
  FolderOpen,
  Presentation,
  type LucideIcon,
} from "lucide-react";
import { useI18n, type MessageKey } from "../../i18n";
import { OpenInHostMenu } from "./OpenInHostMenu";
import type { FileViewer } from "./useFileViewer";
import { Button } from "../ui/button";

type Format = { match: RegExp; label: MessageKey; icon: LucideIcon };
const formats: readonly Format[] = [
  {
    match: /^(zip|7z|rar|tar|gz|xz|bz2|tgz|jar|zst|dmg)$/,
    icon: FileArchive,
    label: "viewer.formatArchive",
  },
  {
    match: /^(wav|aac|flac|mp3|aif|aiff|m4a|ogg|opus)$/,
    icon: FileAudio,
    label: "viewer.formatAudio",
  },
  {
    match: /^(mp4|mov|m4v|webm|avi|mkv|wmv|mpeg|mpg)$/,
    icon: FileVideo,
    label: "viewer.formatVideo",
  },
  { match: /^(tiff?|psd|heic|heif|raw|dng)$/, icon: FileImage, label: "viewer.formatImage" },
  { match: /^xls[xmb]?$/, icon: FileSpreadsheet, label: "viewer.formatExcel" },
  { match: /^doc[xm]?$/, icon: FileText, label: "viewer.formatWord" },
  { match: /^ppt[xm]?$/, icon: Presentation, label: "viewer.formatSlides" },
  { match: /^key$/, icon: Presentation, label: "viewer.formatKeynote" },
  { match: /^pages$/, icon: FileText, label: "viewer.formatPages" },
  { match: /^numbers$/, icon: FileSpreadsheet, label: "viewer.formatNumbers" },
  { match: /^ods$/, icon: FileSpreadsheet, label: "viewer.formatOds" },
  { match: /^odt$/, icon: FileText, label: "viewer.formatOdt" },
  { match: /^odp$/, icon: Presentation, label: "viewer.formatOdp" },
  { match: /^rtf$/, icon: FileText, label: "viewer.formatRtf" },
];

export function unsupportedFormat(path: string, mediaType: string | null) {
  const ext = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
  const known = formats.find((item) => item.match.test(ext));
  if (known) return known;
  const mime = mediaType ?? "";
  if (mime.startsWith("audio/")) return { icon: FileAudio, label: "viewer.formatAudio" } as const;
  if (mime.startsWith("video/")) return { icon: FileVideo, label: "viewer.formatVideo" } as const;
  if (mime.startsWith("image/")) return { icon: FileImage, label: "viewer.formatImage" } as const;
  return { icon: FileQuestion, label: "files.binaryUnsupported" } as const;
}

function FileNotice({
  icon: Icon,
  title,
  detail,
  children,
}: {
  icon: LucideIcon;
  title: string;
  detail: string;
  children?: import("react").ReactNode;
}) {
  return (
    <div className="solir-thin-scroll flex min-h-0 min-w-0 flex-1 flex-col justify-center-safe overflow-auto px-4 py-6">
      <div className="mx-auto flex w-full max-w-sm flex-col items-center gap-1.5 text-center text-sm text-muted-foreground">
        <Icon
          aria-hidden="true"
          strokeWidth={1.45}
          className="mb-2 size-8 text-muted-foreground/70"
        />
        <h2 className="font-medium text-foreground">{title}</h2>
        <p className="text-[13px] text-balance">{detail}</p>
        {children}
      </div>
    </div>
  );
}
export function ChooseFile({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  return (
    <FileNotice icon={FolderOpen} title={t("viewer.emptyTitle")} detail={t("files.selectPrompt")}>
      {!m.tree && (
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          onClick={() => m.adjust({ tree: true })}
        >
          {t("files.explorerTitle")}
        </Button>
      )}
    </FileNotice>
  );
}
export function UnreadableFile({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  let detail = t("viewer.access");
  if (m.file.missing) detail = t("viewer.missing");
  return (
    <FileNotice icon={FileQuestion} title={t("files.readError")} detail={detail}>
      {!m.file.missing && m.file.error && (
        <span
          role="alert"
          className="solir-thin-scroll max-h-24 max-w-full overflow-auto font-mono text-xs break-words select-text"
        >
          {m.file.error}
        </span>
      )}
      <Button variant="outline" size="sm" className="mt-2" onClick={() => m.load(m.path)}>
        {t("tool.retry")}
      </Button>
    </FileNotice>
  );
}

function mebibytes(bytes: number) {
  return Math.ceil((bytes * 100) / 1048576) / 100;
}
export function UnsupportedFile({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  const { mediaType, totalSize, rawBytes, truncated } = m.file;
  const { label, icon } = unsupportedFormat(m.path, mediaType);
  let title = t(label);
  let detail = t("viewer.otherApp");
  const bytes = rawBytes?.byteLength;
  if (truncated) {
    title = t("viewer.tooLarge");
    if (totalSize && bytes && totalSize > bytes)
      detail = t("viewer.previewLimit", { size: mebibytes(totalSize), limit: mebibytes(bytes) });
  }
  return (
    <FileNotice icon={icon} title={title} detail={detail}>
      {m.actions.canOpen && (
        <OpenInHostMenu
          testId="solir-file-unavailable-host"
          className="mt-2"
          targetPath={m.hostPath}
        />
      )}
    </FileNotice>
  );
}
