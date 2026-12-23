import { useCallback, useState } from "react";
import { Check, Loader2, Terminal } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogFooter,
} from "../ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";
import { languages } from "./languages";

function Programs({
  language,
  selected,
  choose,
}: {
  language: string;
  selected: string;
  choose: (path: string) => void;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const load = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) void dispatch({ kind: "navigation.settings", action: "discover", language });
    },
    [dispatch, language]
  );
  const { settings, saving, settingsError } = useSlice((s) => s.codeNavigation);
  const candidates = settings?.candidates.filter((c) => c.language === language) ?? [];
  return (
    <div ref={load} className="max-h-52 overflow-y-auto">
      {saving === "discover" && (
        <output className="flex gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t("codeNav.loadingServers")}
        </output>
      )}
      {settingsError === "discover" && (
        <p role="alert" className="text-sm text-destructive">
          {t("codeNav.loadFailure")}
        </p>
      )}
      {candidates.map((c) => (
        <button
          key={c.path}
          type="button"
          disabled={!!saving}
          aria-pressed={selected === c.path}
          title={c.path}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg p-2 text-start hover:bg-accent aria-pressed:bg-accent"
          onClick={() => choose(c.path)}
        >
          <Terminal className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm">{c.name}</span>
            <span className="block truncate text-xs text-muted-foreground" dir="ltr">
              {c.path}
            </span>
          </span>
          {selected === c.path && <Check className="size-4" />}
        </button>
      ))}
    </div>
  );
}

export function RegisterServer({
  initial,
  close,
}: {
  initial: string;
  close: (success: boolean) => void;
}) {
  const { t } = useI18n();
  const graph = useStaveGraph();
  const [path, choose] = useState("");
  const [language, setLanguage] = useState(initial);
  const { settingsError, saving } = useSlice((s) => s.codeNavigation);
  const programs = languages.find((lang) => lang.id === language)?.programs ?? [];
  async function register() {
    await graph.dispatcher.dispatch({
      kind: "navigation.settings",
      action: "register",
      language,
      path: path.trim(),
    });
    const result = graph.getState().codeNavigation;
    if (
      !result.settingsError &&
      result.settings?.servers.some((s) => s.path === path.trim() && s.language === language)
    )
      close(true);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && saving !== "register") close(false);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("codeNav.discover")}</DialogTitle>
          <DialogDescription>{t("codeNav.offline")}</DialogDescription>
        </DialogHeader>
        <LanguageChoice
          language={language}
          disabled={saving === "register"}
          select={(id) => {
            setLanguage(id);
            choose("");
          }}
        />
        <Programs language={language} selected={path} choose={choose} />
        <form
          className="grid min-w-0 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (path.trim() && !saving) void register();
          }}
        >
          <Input
            aria-label={t("codeNav.path")}
            placeholder={t("codeNav.path")}
            value={path}
            onChange={(e) => choose(e.currentTarget.value)}
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">
            {t("codeNav.eligible", { names: programs.join(", ") })}
          </p>
          {settingsError === "register" && (
            <p role="alert" className="text-xs text-destructive">
              {t("codeNav.registerFailure")}
            </p>
          )}
          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => close(false)}
              disabled={saving === "register"}
            >
              {t("common.close")}
            </Button>
            <Button type="submit" disabled={!path.trim() || !!saving}>
              {t("codeNav.register")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LanguageChoice({
  language,
  select,
  disabled,
}: {
  language: string;
  select: (id: string) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <Select
      value={language}
      onValueChange={(id) => {
        select(id);
      }}
      disabled={disabled}
    >
      <SelectTrigger aria-label={t("codeNav.languages")} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {languages.map((lang) => (
          <SelectItem key={lang.id} value={lang.id}>
            {t(lang.label)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
