import { useCallback } from "react";
import { workbenchLimits, type WorkspaceTabDescriptor } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
export function RenameTab({
  tab,
  label,
  finish,
}: {
  readonly tab: WorkspaceTabDescriptor;
  readonly label: string;
  readonly finish: () => void;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const focus = useCallback((input: HTMLInputElement | null) => {
    input?.focus();
    input?.select();
  }, []);
  return (
    <input
      ref={focus}
      maxLength={workbenchLimits.tabTitle}
      defaultValue={label}
      aria-label={t("tabs.rename")}
      className="h-7 w-36 min-w-0 rounded-md border border-border-strong bg-card px-1.5 text-sm text-foreground outline-none focus:border-ring"
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (!["Enter", "Escape"].includes(event.key)) return;
        event.stopPropagation();
        event.preventDefault();
        const title = event.currentTarget.value.trim();
        if (event.key === "Enter" && title && title !== label)
          void dispatch({ kind: "workspaceTab.rename", tabId: tab.id, title });
        finish();
      }}
    />
  );
}

export function revealActiveTab(node: HTMLButtonElement) {
  const pill = node.parentElement;
  const rail = pill?.closest<HTMLElement>('[role="tablist"]');
  if (!rail || !pill) return;
  function align() {
    if (!rail || !pill || !rail.clientWidth) return;
    const view = rail.getBoundingClientRect();
    const item = pill.getBoundingClientRect();
    if (item.left < view.left) rail.scrollLeft -= view.left - item.left;
    else if (item.right > view.right) rail.scrollLeft += item.right - view.right;
  }
  align();
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(align);
  observer.observe(rail);
  for (const item of rail.children) observer.observe(item);
  return () => observer.disconnect();
}
