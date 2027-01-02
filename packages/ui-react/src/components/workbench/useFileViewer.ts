import { useRef, useState, useMemo } from "react";
import { useFileActions as usePathActions } from "./useFileActions";
import { completeFile, selectedFile, type ToolOptions } from "@solir/stave";
import type { UnifiedAnnotationSourceName } from "@solir/protocol";
import {
  detectRichPreviewKind,
  isDefaultPreviewKind,
  type RichPreviewKind,
} from "./review/RichDocumentPreview";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { editorText } from "../../primitives/editorSource";
import { comparisonText } from "../../primitives/comparisonText";
import type { ComparisonPosition } from "../../primitives/editorComparison";
import type { EditorTools } from "../../primitives/editorTools";
import { useTextSearch } from "../../primitives/useTextSearch";
import { writableCopy } from "./treeEntries";
import { useToolView, useToolKeys } from "../ui/ToolChrome";
import { useProjectSearch } from "./useProjectSearch";
import { useFileExtensions } from "./useFileExtensions";
import { useCodeNavigation } from "./useCodeNavigation";
import { useToolFind } from "../ui/ToolFind";

const fileNoteChars = 4096;
const selectionChars = 1024;

type FileViewerMode = NonNullable<ToolOptions["mode"]>;

function sourceFor(path: string): UnifiedAnnotationSourceName {
  if (/\.pdf$/i.test(path)) return "pdf";
  if (/\.(mdx?|markdown)$/i.test(path)) return "markdown";
  return "diff";
}

function fileMode(
  kind: RichPreviewKind | null,
  binary: boolean,
  mode?: FileViewerMode
): FileViewerMode {
  if (!kind) return "source";
  if (binary) return "preview";
  if (mode) return mode;
  if (isDefaultPreviewKind(kind)) return "preview";
  return "source";
}

function useFileModel() {
  const { options, adjust } = useToolView();
  const dispatch = useDispatch();
  const file = useSlice(selectedFile);

  const viewKey = useSlice((s) => s.sessionViewKey);
  const tabId = useSlice((s) => s.activeWorkspaceTabId);
  const projectId = useSlice((s) => s.activeProjectId) || file.projectId;
  const projectGit = useSlice((s) => s.projects.find((p) => p.id === s.activeProjectId)?.isGitRepo);
  const diffs = useSlice((s) => s.diffs);
  const writable = useSlice(writableCopy);
  const git = Boolean(projectGit) || writable;
  const { path, content, isBinary, draft, saving, revision } = file;
  const kind = detectRichPreviewKind(path, file.mediaType);
  const mode = fileMode(kind, isBinary, options.mode);
  const text = draft ?? content ?? "";
  const code = useMemo(() => editorText(text), [text]);
  const dirty = draft !== undefined;
  const selected = diffs.find((item) => item.path === path);
  const complete = completeFile(file);
  const canEdit = writable && (!isBinary || !!file.document) && complete;
  const tree = options.tree ?? !path;
  const actions = usePathActions(path);
  return {
    options,
    adjust,
    dispatch,
    file,
    hostPath: actions.absolute,
    actions,
    path,
    text,
    code,
    mode,
    kind,
    complete,
    canEdit,
    dirty,
    tree,
    diffs,
    selected,
    git,
    writable,
    projectId,
    source: sourceFor(path),
    change: (value: string) => void dispatch({ kind: "file.edit", viewKey, tabId, content: value }),
    load: (next: string) => void dispatch({ kind: "project.readFile", projectId, path: next }),
    copy: actions.copy,
    save: () => {
      if (!canEdit || !dirty || saving) return;
      void dispatch({
        kind: "file.save",
        projectId,
        relPath: path,
        content: text,
        expectedRevision: revision ?? undefined,
      });
    },
    showDiff: actions.showDiff,
  };
}

function useComparison(m: ReturnType<typeof useFileModel>) {
  const [position, setPosition] = useState<ComparisonPosition>({ index: 0, count: 0 });
  const available = m.complete && !m.file.isBinary && Boolean(m.selected || m.dirty);
  const visible = available && !!m.options.compare && m.mode !== "preview";
  const saved = m.file.content;
  const patch = m.selected?.patch;
  const data = useMemo(() => {
    if (!visible || saved === null) return { original: undefined, error: undefined };
    return comparisonText(saved, patch);
  }, [visible, saved, patch]);
  function toggle() {
    if (!visible && m.mode === "preview") return m.adjust({ compare: true, mode: "source" });
    m.adjust({ compare: !visible });
  }
  return { available, visible, position, setPosition, toggle, ...data };
}

function previewSelection(dom: HTMLElement | null) {
  const range = window.getSelection();
  if (
    !dom ||
    !range ||
    range.isCollapsed ||
    !dom.contains(range.anchorNode) ||
    !dom.contains(range.focusNode)
  )
    return;
  return range.toString().slice(0, fileNoteChars);
}

function useFileActions(m: ReturnType<typeof useFileModel>) {
  const tools = useRef<EditorTools | null>(null);
  const page = m.options.page ?? 1;
  const setPage = (pageNumber: number) => m.adjust({ page: pageNumber });
  const [jump, setJump] = useState(false);
  const [discard, setDiscard] = useState<"revert" | "reload" | null>(null);
  const comment = m.options.fileNote;
  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const preview = useRef<HTMLDivElement | null>(null);
  const [blame, setBlame] = useState(false);
  const find = useToolFind();
  const result = useTextSearch((find.open && m.code) || "", find.flags);
  function toSource() {
    if (m.mode === "preview") m.adjust({ mode: "source" });
  }
  function showFind(replacing = false) {
    if (!m.path || m.file.isBinary) return;
    toSource();
    setJump(false);
    find.show(replacing && m.canEdit, tools.current?.selected().text.slice(0, selectionChars));
  }
  function showJump() {
    toSource();
    find.close();
    setJump(true);
  }
  function replace(all: boolean) {
    if (!m.canEdit || !result.hits.length || (all && result.clipped)) return;
    const index = Math.min(find.position, result.hits.length - 1);
    if (all) return tools.current?.replace(result.hits, find.value);
    tools.current?.replace(result.hits.slice(index, index + 1), find.value);
  }
  function reload() {
    m.change(m.file.content ?? "");
    m.load(m.path);
  }
  function toggleBlame() {
    if (!blame) {
      toSource();
      if (!Array.isArray(m.file.attribution)) void m.dispatch({ kind: "file.attribution" });
    }
    setBlame(!blame);
  }
  function toggleComment() {
    if (comment) return m.adjust({ fileNote: null });
    const excerpt = previewSelection(preview.current);
    if (excerpt) return m.adjust({ fileNote: { text: excerpt, page, comment: "" } });
    const selected = tools.current?.selected();
    if (selected) {
      const { line, endLine, text, lineText } = selected;
      return m.adjust({
        fileNote: { line, endLine, text: (text || lineText).slice(0, fileNoteChars), comment: "" },
      });
    }
    m.adjust({ fileNote: { page, text: "", comment: "" } });
  }
  return {
    tools,
    find,
    result,
    showFind,
    replace,
    jump,
    setJump,
    showJump,
    blame,
    toggleBlame,
    discard,
    setDiscard,
    comment,
    preview,
    toggleComment,
    noteInputRef,
    page,
    setPage,
    reload,
  };
}

function goToResult(actions: ReturnType<typeof useFileActions>, event: KeyboardEvent) {
  if (event.ctrlKey) {
    actions.showJump();
    return true;
  }
  if (!actions.find.open) return false;
  let delta = 1;
  if (event.shiftKey) delta = -1;
  actions.find.step(delta, actions.result.hits.length);
  return true;
}

function fileFindKey(event: KeyboardEvent) {
  return !event.shiftKey && (event.key.toLowerCase() === "f" || event.code === "KeyF");
}

export function useFileViewer() {
  const model = useFileModel();
  const actions = useFileActions(model);
  const extension = useFileExtensions();
  const navigation = useCodeNavigation(actions.tools);
  const comparison = useComparison(model);
  const projectSearch = useProjectSearch(actions.find.close);
  const { showFind } = actions;
  const source = Boolean(model.path && !model.file.isBinary);
  const keys = useToolKeys((event) => {
    if (extension.view) return false;
    if (navigation.keyboard(event)) return true;
    if (!(event.metaKey || event.ctrlKey)) return false;
    const key = event.key.toLowerCase();

    if (key === "s" && model.canEdit) {
      model.save();
      return true;
    }
    if (!source) return false;
    if (fileFindKey(event)) {
      showFind(event.altKey);
      return true;
    }
    if (key === "g") return goToResult(actions, event);

    return false;
  });
  return { ...model, ...actions, keys, comparison, projectSearch, navigation, extension };
}

export type FileViewer = ReturnType<typeof useFileViewer>;
