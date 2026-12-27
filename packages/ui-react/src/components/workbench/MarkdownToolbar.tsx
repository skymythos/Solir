import { useState } from "react";
import { Baseline, Redo2, Undo2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { DraftFormatting } from "../DraftFormatting";
import type { DraftRange } from "../../lib/draftFormatting";
import type { FileViewer } from "./useFileViewer";
import { ToolButton } from "../ui/ToolChrome";
export function MarkdownToolbar({ m }: { readonly m: FileViewer }) {
  const { t } = useI18n();
  const [open, show] = useState(false);
  const [link, editLink] = useState<DraftRange>();
  function toggle() {
    show(!open);
    editLink(undefined);
  }
  const editor = m.tools;
  function commit(change: DraftRange) {
    editor.current?.format(link?.text ?? m.code, change);
    editLink(undefined);
  }
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border p-1">
      <ToolButton active={open} label={t("sheet.formatting")} onClick={toggle}>
        <Baseline />
      </ToolButton>
      <ToolButton label={t("viewer.undo")} onClick={() => editor.current?.undo()}>
        <Undo2 />
      </ToolButton>
      <ToolButton label={t("viewer.redo")} onClick={() => editor.current?.redo()}>
        <Redo2 />
      </ToolButton>
      {open && (
        <DraftFormatting
          selection={() => editor.current?.range()}
          focus={() => editor.current?.focus()}
          commit={commit}
          preview={m.mode === "split"}
          setPreview={(split) => {
            if (split) return m.adjust({ mode: "split" });
            m.adjust({ mode: "source" });
          }}
          close={toggle}
          link={link}
          editLink={editLink}
        />
      )}
    </div>
  );
}
