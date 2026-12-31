import { ChevronRight, FileText, Folder, X } from "lucide-react";
import { useCallback, useState } from "react";
import type { ProjectInput } from "@solir/protocol";
import type { projectInputLibrary } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useWorkspaceRead } from "../../primitives/useWorkspaceRead";
import { formatFileSize } from "../../lib/units";
import { Button } from "./button";

type View = {
  readonly library: ReturnType<typeof projectInputLibrary>;
  readonly files: readonly ProjectInput[];
  readonly remove: (item: ProjectInput) => void;
  readonly disabled: boolean;
  readonly reload: () => void;
};

function CopyPreview({
  library,
  file,
  reload,
}: Pick<View, "library" | "reload"> & { file: ProjectInput }) {
  const { t } = useI18n();
  const read = useCallback(() => library.preview(file), [library, file]);
  const { mount, data, failed } = useWorkspaceRead(file.revision, read);
  return (
    <div ref={mount} className="my-1 rounded-lg bg-muted/45 p-3 text-xs leading-5">
      {!failed && !data && <output>{t("files.loading")}</output>}
      {failed && (
        <button className="cursor-pointer text-left hover:underline" type="button" onClick={reload}>
          {t("contextInputs.changed")}
        </button>
      )}
      {data?.binary && <p>{t("files.binaryUnsupported")}</p>}
      {data && !data.binary && (
        <pre className="solir-thin-scroll max-h-56 overflow-auto font-sans whitespace-pre-wrap wrap-anywhere">
          {data.preview}
        </pre>
      )}
      {data?.truncated && (
        <p className="mt-2 text-muted-foreground">{t("contextInputs.truncated")}</p>
      )}
    </div>
  );
}

function CopyRows({ files, library, remove, disabled, reload }: View) {
  const { t } = useI18n();
  const [shown, show] = useState("");
  return files.map((file) => (
    <div key={file.revision}>
      <div className="group flex items-center gap-1 rounded-lg hover:bg-foreground/[0.04]">
        <button
          type="button"
          aria-expanded={shown === file.revision}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-2 text-left"
          onClick={() => show((shown !== file.revision && file.revision) || "")}
          title={file.path}
        >
          <FileText className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{file.path}</span>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">
            {formatFileSize(Number(file.size))}
          </span>
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          aria-label={t("common.removeItem", { name: file.path })}
          className="text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() => remove(file)}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      {shown === file.revision && <CopyPreview library={library} file={file} reload={reload} />}
    </div>
  ));
}

function CopyFolder({ name, ...view }: View & { readonly name: string }) {
  const [open, toggle] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-foreground/[0.04]"
        onClick={() => toggle(!open)}
      >
        <ChevronRight
          className="size-3.5 shrink-0 text-muted-foreground"
          style={{ transform: "rotate(" + Number(open) * 90 + "deg)" }}
        />
        <Folder className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{name}</span>
        <span className="text-xs text-muted-foreground">{view.files.length}</span>
      </button>
      {open && (
        <div className="ml-3 border-l border-border/60 pl-2">
          <CopyRows {...view} />
        </div>
      )}
    </div>
  );
}

export function ProjectInputList(view: View) {
  const folders = new Map<string, ProjectInput[]>();
  const files: ProjectInput[] = [];
  for (const item of view.files) {
    const slash = item.path.indexOf("/");
    if (slash === -1) {
      files.push(item);
      continue;
    }
    const name = item.path.slice(0, slash);
    const members = folders.get(name) ?? [];
    members.push(item);
    folders.set(name, members);
  }
  return (
    <div className="solir-thin-scroll max-h-72 overflow-y-auto text-[13px]">
      {Array.from(folders, ([name, members]) => (
        <CopyFolder key={name} {...view} name={name} files={members} />
      ))}
      <CopyRows {...view} files={files} />
    </div>
  );
}
