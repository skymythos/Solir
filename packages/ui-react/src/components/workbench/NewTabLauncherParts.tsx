import {
  lazy,
  Suspense,
  startTransition,
  useRef,
  useId,
  useState,
  useCallback,
  useSyncExternalStore,
} from "react";
import { NewBadge, gridClass, tileClass } from "./ShortcutTile";
import { rankShortcuts } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { ShortcutMenu } from "./ShortcutMenu";
import type { WorkbenchTool, ToolActions, ShortcutList } from "./workbenchTools";

const CustomizeGrid = lazy(() => import("./CustomizeGrid"));

function ShortcutGrid({ tools, newIds, onOpen }: ShortcutList) {
  return (
    <div className={gridClass}>
      {tools.map((tool) => (
        <button
          key={tool.id}
          type="button"
          className={tileClass}
          title={tool.label}
          data-testid={"solir-newtab-open-" + tool.id}
          onClick={() => onOpen(tool)}
        >
          <span className="flex h-4 w-full items-center justify-between gap-1">
            <tool.icon className="size-4 shrink-0" />
            {newIds.has(tool.id) && <NewBadge />}
          </span>
          <span className="max-w-full truncate">{tool.label}</span>
        </button>
      ))}
    </div>
  );
}

function useExpiry(expiresAt: number) {
  const { scheduler } = useStaveGraph();
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!Number.isFinite(expiresAt)) return () => {};
      const timer = scheduler.schedule(Math.max(0, expiresAt - Date.now()), notify);
      return () => timer.cancel();
    },
    [expiresAt, scheduler]
  );
  const expired = () => Date.now() >= expiresAt;
  useSyncExternalStore(subscribe, expired, expired);
}

function focusDone(button: HTMLButtonElement | null) {
  button?.focus();
}

export function NewTabLaunchSection({
  tools,
  onOpen,
}: {
  readonly tools: readonly WorkbenchTool[];
  readonly onOpen: ToolActions["onOpen"];
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const heading = useId();
  const [editing, setEditing] = useState(false);
  const restoreFocus = useRef(false);
  const finish = () => {
    restoreFocus.current = true;
    setEditing(false);
  };
  const triggerRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button || !restoreFocus.current) return;
    restoreFocus.current = false;
    button.focus({ preventScroll: true });
  }, []);
  const prefs = useSlice((s) => s.workspaceShortcuts);
  const changes = useSlice((s) => s.diffs.length > 0);
  const { ordered, shortcuts, newIds, expiresAt } = rankShortcuts(tools, prefs, changes);
  useExpiry(expiresAt);
  const pins = new Set(shortcuts.map((tool) => tool.id));
  const save = (order: string[], selected: ReadonlySet<string>) =>
    void dispatch({
      kind: "workspace.setShortcuts",
      order,
      pins: order.filter((id) => selected.has(id)),
    });
  const onToggle = (id: string) => {
    const selected = new Set(pins);
    if (!selected.delete(id)) selected.add(id);
    save(
      ordered.map((tool) => tool.id),
      selected
    );
  };
  const actions = { tools: ordered, pins, newIds, onOpen, onToggle };
  let title = t("workbench.openSection");
  if (editing) title = t("workbench.customize");
  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 id={heading} className="text-[13px] font-medium text-muted-foreground">
          {title}
        </h3>
        {!editing && (
          <ShortcutMenu
            {...actions}
            canReset={prefs.pins !== null || prefs.clicks.length > 0}
            triggerRef={triggerRef}
            onCustomize={() => startTransition(() => setEditing(true))}
          />
        )}
        {editing && (
          <button
            type="button"
            className="h-7 cursor-pointer rounded-lg px-2 text-[13px] font-medium hover:bg-accent"
            onClick={finish}
            ref={focusDone}
            onKeyDown={(e) => {
              if (e.key === "Escape") finish();
            }}
          >
            {t("workbench.done")}
          </button>
        )}
      </div>
      <Suspense fallback={null}>
        {editing && (
          <CustomizeGrid {...actions} onExit={finish} onOrder={(order) => save(order, pins)} />
        )}
        {!editing && <ShortcutGrid {...actions} tools={shortcuts} />}
      </Suspense>
    </section>
  );
}
