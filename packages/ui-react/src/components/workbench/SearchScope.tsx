import { workspaceLimits } from "@solir/stave";
import { ChevronDown, FolderClosed, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { ToolButton, ToolMenu, ToolItem } from "../ui/ToolChrome";
import type { SearchForm } from "./useProjectSearch";
type FormProps = { form: SearchForm };

export function SearchMask({ form }: FormProps) {
  const { t } = useI18n();
  const masks = form.recall?.masks;
  const { fileMask } = form.criteria;
  return (
    <div className="flex min-w-0 items-center gap-1">
      <input
        aria-label={t("contentSearch.types")}
        placeholder={t("contentSearch.maskHint")}
        className="h-7 w-32 min-w-0 rounded-md bg-foreground/[0.05] px-2 text-xs outline-none focus:ring-1 focus:ring-ring"
        maxLength={workspaceLimits.mask}
        value={fileMask}
        onChange={(e) => form.change({ fileMask: e.target.value })}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) form.input.current?.focus();
        }}
      />
      {masks && masks.length > 0 && (
        <ToolMenu label={t("contentSearch.previousTypes")} icon={<ChevronDown />}>
          {masks.map((mask) => (
            <ToolItem
              key={mask}
              checked={fileMask === mask}
              run={() => form.change({ fileMask: mask })}
            >
              <span className="block max-w-56 truncate">{mask}</span>
            </ToolItem>
          ))}
        </ToolMenu>
      )}
    </div>
  );
}

export function SearchScope({ form }: FormProps) {
  const { t } = useI18n();
  const { directory } = form.criteria;
  const title = t("contentSearch.chooseFolder");
  let label = t("contentSearch.entire");
  if (directory) label = t("contentSearch.in", { folder: directory });
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <button
        type="button"
        aria-label={title}
        title={label}
        onClick={() => form.chooseFolder(true)}
        className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
      >
        <FolderClosed className="size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
        {!directory && <ChevronDown className="size-3 shrink-0" />}
      </button>
      {directory && (
        <ToolButton
          label={t("contentSearch.entire")}
          className="size-6"
          onClick={() => form.change({ directory: "" })}
        >
          <X />
        </ToolButton>
      )}
    </div>
  );
}
