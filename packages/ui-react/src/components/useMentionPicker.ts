import { useState } from "react";
import { MAX_REFERENCES, type ComposerReference } from "@solir/stave";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import type { SessionDraftStore } from "./useComposerHooks";
import {
  extractTrailingMention,
  mentionItems,
  withoutMention,
  type MentionCategory,
  type MentionItem,
} from "./composerMentionItems";

function useCatalog(
  mention: ReturnType<typeof extractTrailingMention>,
  category?: MentionCategory
) {
  const { t } = useI18n();
  const state = useSlice((s) => mention && s);
  if (!mention || !state) return [];
  return mentionItems(mention, state, t, category);
}

function useChatPreview() {
  const dispatch = useDispatch();
  const [chat, setChat] = useState<MentionItem>();
  function preview(entry: MentionItem) {
    if (!entry.sessionId) return;
    setChat(entry);
    void dispatch({ kind: "session.loadBlocks", sessionId: entry.sessionId });
  }
  return { chat, preview, close: () => setChat(undefined) };
}

function shouldReturn(key: string, query: string) {
  return key === "ArrowLeft" || (key === "Backspace" && !query);
}

interface PickerNav {
  readonly selectedIndex: number;
  readonly setSelectedIndex: (index: number) => void;
  readonly dismiss: () => void;
}

export function useMentionPicker(ds: SessionDraftStore, nav: PickerNav) {
  const dispatch = useDispatch();
  const preview = useChatPreview();
  const [section, setSection] = useState<{ start: number; category: MentionCategory }>();
  const active = ds.mention();
  let category: MentionCategory | undefined;
  if (active?.trigger === "@" && section?.start === active.start) category = section.category;
  const items = useCatalog(active, category);
  const full = ds.references.length >= MAX_REFERENCES;
  const index = Math.min(nav.selectedIndex, Math.max(0, items.length - 1));
  const back = () => {
    setSection(undefined);
    nav.setSelectedIndex(0);
  };
  const edit = (text: string, caret: number) => {
    if (!section) return;
    const next = extractTrailingMention(text, caret);
    if (next?.trigger !== "@" || next.start !== section.start) back();
  };
  const attach = (ref: ComposerReference) => {
    if (!active || full) return;
    ds.commit(
      ds.references.filter((x) => x.id !== ref.id).concat(ref),
      withoutMention(ds.draft, active)
    );
    preview.close();
    back();
  };
  const select = (entry: MentionItem) => {
    if (!active) return;
    nav.setSelectedIndex(0);
    if (entry.category) {
      setSection({ category: entry.category, start: active.start });
      if (entry.category === "app") void dispatch({ kind: "plugins.refresh" });
      return;
    }
    if (entry.type === "skill") {
      ds.setDraft(withoutMention(ds.draft, active));
      void dispatch({ kind: "composer.toggleSkill", name: entry.label });
      return;
    }
    if (full) return;
    if (entry.sessionId) return preview.preview(entry);
    if (entry.reference) attach(entry.reference);
  };
  const dismiss = () => {
    back();
    nav.dismiss();
  };
  const navigate = (key: string) => {
    if (!active) return false;
    if (category && shouldReturn(key, active.query)) {
      back();
      return true;
    }
    if (key === "Escape") {
      dismiss();
      return true;
    }
    if (!items.length) return key === "Enter";
    if (["ArrowDown", "ArrowUp"].includes(key)) {
      let step = 1;
      if (key === "ArrowUp") step = -1;
      nav.setSelectedIndex((index + items.length + step) % items.length);
      return true;
    }
    if (!["Enter", "Tab"].includes(key)) return false;
    const entry = items[index];
    if (entry) select(entry);
    return true;
  };
  return {
    active,
    category,
    index,
    items,
    back,
    edit,
    attach,
    preview,
    full,
    dismiss,
    select,
    navigate,
  };
}

export type MentionPicker = ReturnType<typeof useMentionPicker>;
