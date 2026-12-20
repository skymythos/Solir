import { useState, type KeyboardEvent } from "react";
import { ChevronRight, FolderPlus, Pencil, Trash2, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

type ActiveTreeForm = "none" | "createDir" | "rename" | "delete";

interface TreePathFormProps {
  readonly testIdPrefix: string;
  readonly value: string;
  readonly placeholder: string;
  readonly submitLabel: string;
  readonly disabled: boolean;
  readonly onChange: (val: string) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
}

function TreePathInputForm(props: TreePathFormProps) {
  const { t } = useI18n();
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      props.onCancel();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      props.onSubmit();
    }
  };
  return (
    <div
      data-testid={`${props.testIdPrefix}-form`}
      className="flex items-center gap-1.5 rounded-lg border border-border bg-card p-1.5"
    >
      <input
        type="text"
        value={props.value}
        data-testid={`${props.testIdPrefix}-input`}
        placeholder={props.placeholder}
        aria-label={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-2 font-mono text-[11px] text-foreground outline-none focus:border-ring"
      />
      <Button
        type="button"
        size="sm"
        disabled={props.disabled}
        data-testid={`${props.testIdPrefix}-submit`}
        onClick={props.onSubmit}
        className="h-6 px-2 text-[11px]"
      >
        {props.submitLabel}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("common.close")}
        onClick={props.onCancel}
        className="size-6"
      >
        <X className="size-3" />
      </Button>
    </div>
  );
}

function TreeDeleteConfirmBar({
  filePath,
  onConfirm,
  onCancel,
}: {
  readonly filePath: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      data-testid="solir-file-delete-confirm-bar"
      className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px]"
    >
      <span className="min-w-0 truncate font-mono text-destructive">
        {t("files.deleteConfirmPrompt", { path: filePath })}
      </span>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="destructive"
          size="sm"
          data-testid="solir-file-delete-confirm"
          onClick={onConfirm}
          className="h-6 px-2 text-[11px]"
        >
          {t("files.delete")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onCancel}
          className="h-6 px-1.5 text-[11px]"
        >
          {t("common.close")}
        </Button>
      </div>
    </div>
  );
}

interface TreeDisclosure {
  readonly expanded: boolean;
  readonly onToggle: () => void;
}

function TreeBarToolbar({
  expanded,
  onToggle,
  selectedFilePath,
  onNewFolder,
  onRename,
  onDelete,
}: TreeDisclosure & {
  readonly selectedFilePath: string | null;
  readonly onNewFolder: () => void;
  readonly onRename: () => void;
  readonly onDelete: () => void;
}) {
  const { t } = useI18n();
  const actions = [
    { id: "create-dir", label: t("files.newFolder"), icon: FolderPlus, run: onNewFolder },
  ];
  if (selectedFilePath)
    actions.push(
      { id: "rename", label: t("files.rename"), icon: Pencil, run: onRename },
      { id: "delete", label: t("files.delete"), icon: Trash2, run: onDelete }
    );
  return (
    <div className="flex items-center justify-between gap-1 px-0.5">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex h-7 cursor-pointer items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground hover:text-foreground aria-expanded:[&>svg]:rotate-90"
      >
        <ChevronRight className="size-3.5 transition-transform" />
        {t("files.explorerTitle")}
      </button>
      <div className="flex items-center gap-1">
        {actions.map(({ id, label, icon: Icon, run }) => (
          <Button
            key={id}
            type="button"
            variant="ghost"
            size="icon-sm"
            data-testid={`solir-file-${id}-btn`}
            aria-label={label}
            title={label}
            onClick={run}
            className="size-7 text-muted-foreground data-[danger=true]:hover:text-destructive"
            data-danger={id === "delete"}
          >
            <Icon className="size-3.5" />
          </Button>
        ))}
      </div>
    </div>
  );
}

export function WorkbenchFileTreeBar({
  expanded,
  onToggle,
  projectId,
  selectedFilePath,
}: TreeDisclosure & {
  readonly projectId: string | null;
  readonly selectedFilePath: string | null;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [form, setForm] = useState<ActiveTreeForm>("none");
  const [inputValue, setInputValue] = useState("");
  if (!projectId) return null;

  const closeForm = () => {
    setForm("none");
    setInputValue("");
  };
  const submitCreateDir = () => {
    const trimmed = inputValue.trim();
    if (!trimmed) return;
    void dispatch({ kind: "file.createDir", projectId, relPath: trimmed });
    closeForm();
  };
  const submitRename = () => {
    const trimmed = inputValue.trim();
    if (!selectedFilePath || !trimmed || trimmed === selectedFilePath) return;
    void dispatch({
      kind: "file.renamePath",
      projectId,
      oldPath: selectedFilePath,
      newPath: trimmed,
    });
    closeForm();
  };
  const confirmDelete = () => {
    if (!selectedFilePath) return;
    void dispatch({ kind: "file.deletePath", projectId, relPath: selectedFilePath });
    closeForm();
  };

  return (
    <div className="shrink-0 space-y-1.5">
      <TreeBarToolbar
        expanded={expanded}
        onToggle={onToggle}
        selectedFilePath={selectedFilePath}
        onNewFolder={() => {
          setForm("createDir");
          setInputValue("");
        }}
        onRename={() => {
          if (!selectedFilePath) return;
          setForm("rename");
          setInputValue(selectedFilePath);
        }}
        onDelete={() => setForm("delete")}
      />
      {form === "createDir" && (
        <TreePathInputForm
          testIdPrefix="solir-file-create-dir"
          value={inputValue}
          placeholder={t("files.newFolderPlaceholder")}
          submitLabel={t("files.createAction")}
          disabled={!inputValue.trim()}
          onChange={setInputValue}
          onSubmit={submitCreateDir}
          onCancel={closeForm}
        />
      )}
      {form === "rename" && selectedFilePath && (
        <TreePathInputForm
          testIdPrefix="solir-file-rename"
          value={inputValue}
          placeholder={t("files.renamePlaceholder")}
          submitLabel={t("files.renameAction")}
          disabled={!inputValue.trim() || inputValue.trim() === selectedFilePath}
          onChange={setInputValue}
          onSubmit={submitRename}
          onCancel={closeForm}
        />
      )}
      {form === "delete" && selectedFilePath && (
        <TreeDeleteConfirmBar
          filePath={selectedFilePath}
          onConfirm={confirmDelete}
          onCancel={closeForm}
        />
      )}
    </div>
  );
}
