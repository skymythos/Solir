import { useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { ToolButton } from "../ui/ToolChrome";
import { ToolFind } from "../ui/ToolFind";
import type { FileViewer } from "./useFileViewer";

function JumpLine({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  const count = m.text.split("\n").length;
  function close() {
    m.setJump(false);
    m.tools.current?.focus();
  }
  return (
    <form
      className="absolute top-2 right-2 z-20 max-w-[calc(100%-16px)] rounded-xl border border-border bg-popover/95 px-2 text-xs shadow-lg backdrop-blur-sm"
      onSubmit={(event) => {
        event.preventDefault();
        const target = Number(value);
        if (!Number.isInteger(target) || target < 1 || target > count) return setInvalid(true);
        m.tools.current?.jump(target);
        close();
      }}
    >
      <div className="flex h-[42px] items-center gap-2">
        <label className="flex items-center gap-2 ps-1">
          {t("viewer.jump")}
          <input
            ref={(node) => {
              node?.focus();
            }}
            value={value}
            inputMode="numeric"
            placeholder={t("viewer.line")}
            onChange={(event) => {
              setValue(event.target.value);
              setInvalid(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") close();
            }}
            aria-invalid={invalid}
            className="h-7 w-20 rounded-md bg-secondary px-2 tabular-nums outline-none"
          />
        </label>
        <span className="text-muted-foreground">1–{count}</span>
        <ToolButton label={t("common.close")} onClick={close}>
          <X />
        </ToolButton>
      </div>
      {invalid && (
        <p role="alert" className="pb-1.5 text-destructive">
          {t("viewer.invalidLine", { count })}
        </p>
      )}
    </form>
  );
}

function BlameStatus({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  const status = m.file.attribution;
  if (!m.blame || m.mode === "preview") return null;
  if (m.dirty) return <output>{t("viewer.blameDirty")}</output>;
  if (typeof status === "object") return null;
  if (status === "loading") return <output>{t("viewer.blameLoading")}</output>;
  let label = t("viewer.blameFailure");
  if (status === "unavailable") label = t("viewer.blameNone");
  return (
    <output className="flex items-center justify-between gap-2">
      {label}
      <button
        type="button"
        className="cursor-pointer font-medium"
        onClick={() => void m.dispatch({ kind: "file.attribution" })}
      >
        {t("tool.retry")}
      </button>
    </output>
  );
}

function DiscardBar({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  if (!m.discard) return null;
  function accept() {
    if (m.discard === "reload") m.reload();
    if (m.discard === "revert") m.change(m.file.content ?? "");
    m.setDiscard(null);
  }
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 border-b border-border bg-secondary p-2 text-xs"
    >
      <span className="flex-1">
        {t("viewer.discardTitle")} {t("files.discardConfirm")}
      </span>
      <button className="cursor-pointer px-1 py-1" type="button" onClick={() => m.setDiscard(null)}>
        {t("viewer.continue")}
      </button>
      <button
        type="button"
        className="cursor-pointer rounded-lg bg-destructive px-2 py-1 text-destructive-foreground"
        onClick={accept}
      >
        {t("viewer.discard")}
      </button>
    </div>
  );
}

export function FileStatus({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  return (
    <>
      <DiscardBar m={m} />
      {m.file.conflict && !m.discard && (
        <div
          role="alert"
          data-testid="solir-file-conflict-banner"
          className="flex items-center gap-2 border-b border-destructive/30 bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
        >
          <AlertTriangle className="size-3.5 shrink-0" />
          <span className="flex-1">{t("files.conflictMessage")}</span>
          <button
            type="button"
            data-testid="solir-file-reload-btn"
            className="cursor-pointer font-medium"
            onClick={m.reload}
          >
            {t("files.reload")}
          </button>
        </div>
      )}
      <div className="shrink-0 text-xs text-muted-foreground empty:hidden [&>output]:border-b [&>output]:border-border [&>output]:px-3 [&>output]:py-1.5">
        {m.file.redacted && <output className="block">{t("viewer.masked")}</output>}
        {!m.file.isBinary && !m.file.redacted && m.file.truncated && (
          <output className="block">{t("viewer.truncated")}</output>
        )}
        <BlameStatus m={m} />
      </div>
    </>
  );
}

export function FileOverlays({ m }: { m: FileViewer }) {
  const { t } = useI18n();
  return (
    <>
      {m.jump && <JumpLine m={m} />}
      <ToolFind
        find={m.find}
        label={t("tool.findFile")}
        onFindFiles={m.projectSearch.show}
        result={m.result}
        advanced
        onClose={() => m.tools.current?.focus()}
        onReplace={(m.canEdit && m.replace) || undefined}
        className="absolute top-2 right-4 max-w-[calc(100%-32px)]"
      />
    </>
  );
}
