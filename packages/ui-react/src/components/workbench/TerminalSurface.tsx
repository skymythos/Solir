import {
  Activity,
  ChevronDown,
  Clipboard,
  MessageSquarePlus,
  Minus,
  Plus,
  Search,
  ShieldCheck,
  TextSelect,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { useDispatch } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  ContextMenuItem,
} from "../ui/context-menu";
import { DropdownMenuSeparator } from "../ui/dropdown-menu";
import { ToolButton, ToolItem, ToolMenu } from "../ui/ToolChrome";
import { ToolFind } from "../ui/ToolFind";
import { TerminalSources } from "./TerminalSources";
import { TerminalPrompt, SourceWarning } from "./TerminalPrompt";
import { TabAccessory } from "../ui/TabAccessory";
import { WorkbenchUtilityStrip } from "./WorkbenchUtilityStrip";

import {
  terminalFont,
  useSurface,
  type TerminalProps as Props,
  type TerminalModel as Model,
} from "./useTerminalSurface";
function Options({ m }: { m: Model }) {
  const { t } = useI18n();
  const { terminal, session } = m;
  const dispatch = useDispatch();
  const { cwd, cols, rows } = session;
  return (
    <ToolMenu label={t("terminal.options")}>
      <div
        className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"
        title={t("terminal.sandboxPath", { path: cwd })}
      >
        <ShieldCheck className="size-3.5" />
        <span className="max-w-48 truncate">{cwd}</span>
        <span className="ms-auto text-[11px] tabular-nums">
          {cols}×{rows}
        </span>
      </div>
      <DropdownMenuSeparator />
      <ToolItem icon={<Search />} run={m.show} shortcut="⌘F">
        {t("tool.findTerminal")}
      </ToolItem>
      <ToolItem
        icon={<Activity />}
        run={() => void dispatch({ kind: "ui.setWorkbenchTab", tab: "processes" })}
      >
        {t("activity.processes")}
      </ToolItem>
      <ToolItem icon={<TextSelect />} run={terminal.select}>
        {t("terminal.select")}
      </ToolItem>
      <ToolItem icon={<Clipboard />} run={m.copy} disabled={!terminal.selected}>
        {t("terminal.copy")}
      </ToolItem>
      <ToolItem icon={<MessageSquarePlus />} run={m.quote} disabled={!terminal.selected}>
        {t("review.addChat")}
      </ToolItem>
      <ToolItem icon={<Trash2 />} run={terminal.clear} shortcut="⌘K">
        {t("terminal.clear")}
      </ToolItem>
      <DropdownMenuSeparator />
      <div className="flex items-center gap-1 px-2 py-0.5 text-xs">
        <span className="me-auto">{t("terminal.textSize")}</span>
        <ToolButton
          label={t("terminal.decrease")}
          disabled={m.size <= terminalFont.minimum}
          onClick={() => m.zoom(-1)}
        >
          <Minus />
        </ToolButton>
        <ToolButton label={t("terminal.reset")} onClick={m.reset}>
          {m.size}
        </ToolButton>
        <ToolButton
          label={t("terminal.increase")}
          disabled={m.size >= terminalFont.maximum}
          onClick={() => m.zoom(1)}
        >
          <Plus />
        </ToolButton>
      </div>
      <DropdownMenuSeparator />
      {m.hidden.map((item) => (
        <ToolItem
          icon={<Terminal />}
          key={item.sessionId}
          run={() => m.resume(item.sessionId)}
          shortcut={new Date(item.createdAtMs).toLocaleTimeString()}
        >
          {t("terminal.resume")}
        </ToolItem>
      ))}
      <ToolItem icon={<Plus />} shortcut="⌘T" run={m.launch} disabled={m.opening}>
        {t("terminal.newSandboxed")}
      </ToolItem>
      <ToolItem icon={<X />} run={m.kill}>
        {t("terminal.closeSessionAria")}
      </ToolItem>
    </ToolMenu>
  );
}

function Actions({ m }: { m: Model }) {
  const { t } = useI18n();
  return (
    <TabAccessory>
      <span className="sr-only">{t("terminal.sandboxedBadge")}</span>
      <span className="sr-only">{m.session.cwd}</span>
      <WorkbenchUtilityStrip tabKind="terminal" />
      <ToolButton label={t("tool.findTerminal")} disabled={m.terminal.failed} onClick={m.show}>
        <Search />
      </ToolButton>
      <TerminalSources m={m} />
      {!m.terminal.failed && <Options m={m} />}
      {m.terminal.failed && (
        <>
          <ToolButton label={t("terminal.newSandboxed")} onClick={m.launch} disabled={m.opening}>
            <Plus />
            <span className="sr-only">{t("terminal.newSandboxed")}</span>
          </ToolButton>
          <ToolButton label={t("terminal.closeSessionAria")} onClick={m.kill}>
            <X />
          </ToolButton>
        </>
      )}
    </TabAccessory>
  );
}

function TerminalPane({ m, retry }: { m: Model; retry: () => void }) {
  const { t } = useI18n();
  const { terminal, find } = m;
  return (
    <div
      ref={m.keys}
      className="group relative flex min-h-0 flex-1 flex-col bg-background tracking-normal"
    >
      {!find.open && <Actions m={m} />}
      <ToolFind
        find={find}
        label={t("tool.findTerminal")}
        message={m.message}
        onClose={terminal.focus}
        onStep={terminal.query}
        className="z-20 my-2 me-4 max-w-[calc(100%-32px)] shrink-0 self-end"
      />
      <SourceWarning m={m} />
      {terminal.failed && <RetryTerminal retry={retry} />}
      <ContextMenu modal={false}>
        <ContextMenuTrigger asChild>
          <div
            ref={terminal.attach}
            hidden={terminal.failed}
            aria-label={t("terminal.sandboxPath", { path: m.session.cwd })}
            data-testid="solir-xterm-container"
            className="min-h-0 min-w-0 flex-1 overflow-hidden pt-2 pe-1 pb-3 ps-4"
          />
        </ContextMenuTrigger>
        <ContextMenuContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            terminal.focus();
          }}
          className="[&_[role=menuitem]]:text-xs"
        >
          <ContextMenuItem disabled={!terminal.selected} onSelect={m.copy}>
            {t("terminal.copy")}
          </ContextMenuItem>
          <ContextMenuItem disabled={!m.connected} onSelect={terminal.paste}>
            {t("viewer.paste")}
          </ContextMenuItem>
          <ContextMenuItem disabled={!terminal.selected} onSelect={m.quote}>
            {t("review.addChat")}
          </ContextMenuItem>
          <ContextMenuItem onSelect={terminal.select}>{t("terminal.select")}</ContextMenuItem>
          <ContextMenuItem onSelect={m.show}>{t("tool.findTerminal")}</ContextMenuItem>
          <ContextMenuItem onSelect={terminal.clear}>{t("terminal.clear")}</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <TerminalPrompt m={m} />
      {terminal.url && (
        <output
          dir="ltr"
          className="pointer-events-none absolute bottom-0 start-0 z-10 max-w-full truncate rounded-tr-md border border-border bg-popover px-2 py-0.5 text-xs text-muted-foreground"
        >
          {terminal.url}
        </output>
      )}
      {terminal.scrolled && (
        <ToolButton
          label={t("terminal.bottom")}
          onClick={terminal.bottom}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-border bg-popover shadow-md"
        >
          <ChevronDown />
        </ToolButton>
      )}
      {(terminal.interrupted || terminal.pasteFailed) && (
        <output className="flex items-center gap-2 px-2 text-xs text-muted-foreground">
          {terminal.interrupted && t("terminal.incomplete")}
          {terminal.pasteFailed && t("terminal.pasteFailed")}
          <ToolButton label={t("terminal.dismiss")} onClick={terminal.dismiss}>
            <X />
          </ToolButton>
        </output>
      )}
    </div>
  );
}

function RetryTerminal({ retry }: { retry: () => void }) {
  const { t } = useI18n();

  return (
    <div
      role="alert"
      className="m-auto flex flex-col items-center gap-2 text-sm text-muted-foreground"
    >
      {t("terminal.crash")}
      <button
        className="cursor-pointer text-foreground hover:underline"
        type="button"
        onClick={retry}
      >
        {t("tool.reload")}
      </button>
    </div>
  );
}

function Renderer({ props, retry }: { props: Props; retry: () => void }) {
  const m = useSurface(props);
  return <TerminalPane m={m} retry={retry} />;
}

export default function TerminalSurface(props: Props) {
  const [attempt, setAttempt] = useState(0);
  return <Renderer key={attempt} props={props} retry={() => setAttempt(attempt + 1)} />;
}
