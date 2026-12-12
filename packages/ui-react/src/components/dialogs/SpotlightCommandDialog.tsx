// Spotlight Command Palette (⌘K) — backed by @radix-ui/react-dialog + IME-safe Enter
import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Bot, Command, FolderGit2, Sparkles, Workflow } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";

function SpotlightQuickActions() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
      <Button
        variant="outline"
        className="justify-start"
        onClick={() => {
          void dispatch({ kind: "ui.setSpotlight", open: false });
          void dispatch({ kind: "session.create", title: t("spotlight.newQuickChatTitle") });
        }}
      >
        <Sparkles className="size-3.5 text-primary" />
        <span>{t("spotlight.newQuickChat")}</span>
      </Button>
      <Button
        variant="outline"
        className="justify-start"
        onClick={() => {
          void dispatch({ kind: "ui.setSpotlight", open: false });
          void dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
        }}
      >
        <FolderGit2 className="size-3.5 text-primary" />
        <span>{t("spotlight.openDiff")}</span>
      </Button>
      <Button
        variant="outline"
        className="justify-start"
        onClick={() => {
          void dispatch({ kind: "ui.setSpotlight", open: false });
          void dispatch({ kind: "ui.setEmployeeEditor", open: true });
        }}
      >
        <Bot className="size-3.5 text-primary" />
        <span>{t("spotlight.newEmployee")}</span>
      </Button>
      <Button
        variant="outline"
        className="justify-start"
        onClick={() => {
          void dispatch({ kind: "ui.setSpotlight", open: false });
          void dispatch({ kind: "ui.setAutomationEditor", open: true });
        }}
      >
        <Workflow className="size-3.5 text-primary" />
        <span>{t("spotlight.newAutomation")}</span>
      </Button>
    </div>
  );
}

export function SpotlightCommandDialog() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { t: tNat } = useTranslation(["web", "native"]);
  const open = useSlice((s) => s.spotlightOpen);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const selectedCli = useSlice((s) => s.selectedCli);
  const [query, setQuery] = useState("");

  const runQuickCommand = () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    setQuery("");
    void dispatch({ kind: "ui.setSpotlight", open: false });
    void dispatch({
      kind: "chat.send",
      sessionId: activeSessionId,
      prompt: trimmed,
      cli: selectedCli,
      idempotencyKey: `spot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      runQuickCommand();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => void dispatch({ kind: "ui.setSpotlight", open: next })}
    >
      <DialogContent className="max-w-xl p-4">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Command className="size-4 text-primary" />
            <span>{t("spotlight.title")}</span>
          </DialogTitle>
          <DialogDescription>{t("spotlight.desc")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <label htmlFor="solir-spotlight-input" className="sr-only">
            {t("spotlight.title")}
          </label>
          <Input
            id="solir-spotlight-input"
            aria-label={tNat("native:toolbar.quickCommandAria")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t("spotlight.placeholder")}
          />

          <SpotlightQuickActions />
        </div>

        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => void dispatch({ kind: "ui.setSpotlight", open: false })}
          >
            {t("spotlight.cancel")}
          </Button>
          <Button onClick={runQuickCommand} disabled={!query.trim()}>
            {t("spotlight.run")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
