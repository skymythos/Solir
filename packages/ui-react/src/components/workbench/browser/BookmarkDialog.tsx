import { useState } from "react";
import { browserLimits, descendantOf, bookmarkUrl, type Bookmark } from "@solir/stave";
import { useI18n, type TranslateFn } from "../../../i18n";
import { Dialog, DialogContent, DialogTitle } from "../../ui/dialog";
import { Button } from "../../ui/button";
import { useStaveGraph } from "../../../primitives/StaveContext";
import { useTabMenu } from "../../ui/useTabMenu";
import { browserUrl } from "../../../lib/newTabHelpers";
import type { Confirmation } from "./useBrowserLibrary";
import type { BrowserSurface } from "./useBrowserSurface";

const input =
  "mt-1 block h-8 w-full rounded-md border border-border bg-background px-2 text-[13px] text-foreground outline-ring";

function formTitle(entry: Bookmark, exists: boolean, t: TranslateFn) {
  if (entry.url === null) {
    if (exists) return t("page.editFolder");
    return t("page.folder");
  }
  if (exists) return t("page.edit");
  return t("page.add");
}

function selectName(node: HTMLInputElement | null) {
  node?.select();
}

function FolderField({
  folders,
  parent,
  setParent,
}: {
  folders: readonly Bookmark[];
  parent: string;
  setParent: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <label>
      {t("page.folderLabel")}
      <select className={input} value={parent} onChange={(e) => setParent(e.target.value)}>
        {parent && !folders.some((item) => item.id === parent) && (
          <option value={parent} disabled>
            {t("page.missingFolder")}
          </option>
        )}
        <option value="">{t("page.bookmarkBar")}</option>
        {folders.map((folder) => (
          <option key={folder.id} value={folder.id}>
            {folder.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function useSave(m: BrowserSurface) {
  const graph = useStaveGraph();
  const [failure, fail] = useState(false);
  async function save(entry: Bookmark) {
    const previous = graph.getState().browserLibrary.entries;
    await m.apply({ action: "save", entry });
    if (graph.getState().browserLibrary.entries === previous) return fail(true);
    m.edit((current) => {
      if (current?.id === entry.id) return null;
      return current;
    });
  }
  return { save, failure };
}

function bookmarkDraft(
  url: string | null,
  name: string,
  parent: string,
  folders: readonly Bookmark[]
) {
  const normalized = url && browserUrl(url.trim());
  const invalid = url !== null && !bookmarkUrl(normalized ?? "");
  const missing = Boolean(parent && !folders.some((item) => item.id === parent));
  const disabled = invalid || missing || !name.trim();
  return { normalized, invalid, disabled };
}

function BookmarkForm({ entry, m }: { entry: Bookmark; m: BrowserSurface }) {
  const { t } = useI18n();
  const { save, failure } = useSave(m);
  const [name, setName] = useState(entry.name);
  const [url, setUrl] = useState(entry.url);
  const [parent, setParent] = useState(entry.parent);
  const { entries } = m.library;
  const exists = entries.some((item) => item.id === entry.id);
  const folders = entries.filter((item) => !item.url && !descendantOf(entries, item, entry.id));
  const title = formTitle(entry, exists, t);
  let field = t("page.name");
  if (url === null) field = t("page.folderName");
  const { normalized, invalid, disabled } = bookmarkDraft(url, name, parent, folders);
  return (
    <form
      className="grid min-w-0 gap-3 text-xs text-muted-foreground"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        void save({ id: entry.id, name: name.trim(), url: normalized, parent });
      }}
    >
      <DialogTitle className="text-sm text-foreground">{title}</DialogTitle>
      <label>
        {field}
        <input
          ref={selectName}
          className={input}
          value={name}
          maxLength={browserLimits.bookmarkChars}
          required
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      {url !== null && (
        <label>
          {t("page.url")}
          <input
            className={input}
            value={url}
            required
            maxLength={browserLimits.urlChars}
            autoCapitalize="off"
            spellCheck={false}
            onChange={(e) => setUrl(e.target.value)}
          />
          {invalid && url && (
            <span className="mt-1 block text-destructive">{t("page.invalid")}</span>
          )}
        </label>
      )}
      <FolderField folders={folders} parent={parent} setParent={setParent} />
      {failure && (
        <div role="alert" className="text-destructive">
          {t("page.libraryFailure")}
        </div>
      )}
      <div className="mt-1 flex items-center gap-2">
        {exists && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-destructive"
            onClick={() => {
              m.edit(null);
              m.remove(entry);
            }}
          >
            {t("page.remove")}
          </Button>
        )}
        <Button
          size="sm"
          className="ms-auto"
          type="button"
          variant="ghost"
          onClick={() => m.edit(null)}
        >
          {t("window.cancel")}
        </Button>
        <Button size="sm" type="submit" disabled={disabled}>
          {t("files.save")}
        </Button>
      </div>
    </form>
  );
}

function confirmation(value: Confirmation, t: TranslateFn) {
  if (value === "notes") return t("page.discardConfirm");
  if (value === "cache") return t("page.confirmCache");
  if (value === "history") return t("page.confirmHistory");
  return t("page.deleteFolder");
}

export function BookmarkDialog({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const menu = useTabMenu();
  const { editing, confirmation: pending } = m;
  if (!editing && !pending) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        m.edit(null);
        m.confirm(null);
      }}
    >
      <DialogContent {...menu} aria-describedby={undefined} className="max-w-sm">
        {editing && <BookmarkForm m={m} key={editing.id} entry={editing} />}
        {pending && (
          <>
            <DialogTitle className="pe-5 text-sm">{confirmation(pending, t)}</DialogTitle>
            <div className="mt-3 flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => m.confirm(null)}>
                {t("window.cancel")}
              </Button>
              <Button size="sm" variant="destructive" onClick={m.confirmAction}>
                {t("files.delete")}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
