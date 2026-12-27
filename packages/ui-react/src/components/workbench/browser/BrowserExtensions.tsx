import { useState } from "react";
import { ExternalLink, Loader2, Pin, PinOff, Plus, Puzzle, Trash2 } from "lucide-react";
import type { WebExtensionItem } from "@solir/native-spec";
import { useI18n } from "../../../i18n";
import { ToolButton } from "../../ui/ToolChrome";
import type { WebControls } from "./useWebProfile";

function ExtensionStatus({ enabled }: { enabled: boolean }) {
  const { t } = useI18n();
  if (enabled) return t("webHost.active");
  return t("webHost.inactive");
}

type Props = WebControls & { run: (id: string) => void };
function Extension({ item, send, run, profile }: Props & { item: WebExtensionItem }) {
  const { t } = useI18n();
  const [remove, ask] = useState(false);
  const { id, name, pinned, enabled } = item;
  const action = (choice: "remove" | "pin" | "unpin" | "enable" | "disable") =>
    send({ kind: "extension", id, action: choice });
  let pin = t("webHost.pin");
  let PinIcon = Pin;
  if (pinned) {
    pin = t("webHost.unpin");
    PinIcon = PinOff;
  }
  return (
    <fieldset className="border-b border-border/70 py-3" disabled={profile.extensionBusy}>
      <div className="flex items-center gap-1">
        <ToolButton
          label={t("webHost.run", { name })}
          disabled={!item.loaded}
          onClick={() => run(id)}
        >
          <Puzzle />
        </ToolButton>
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-medium" title={name}>
            {name}
          </h3>
          <p className="truncate text-[11px] text-muted-foreground">
            {item.version} · {item.publisher} · <ExtensionStatus enabled={item.loaded} />
          </p>
        </div>
        <ToolButton
          label={pin}
          active={pinned}
          onClick={() => {
            if (pinned) return action("unpin");
            action("pin");
          }}
        >
          <PinIcon />
        </ToolButton>
        <ToolButton label={t("webHost.removeExtension")} onClick={() => ask(true)}>
          <Trash2 />
        </ToolButton>
        <input
          type="checkbox"
          role="switch"
          aria-checked={enabled}
          aria-label={name}
          className="ms-2 size-4 accent-primary"
          checked={enabled}
          onChange={(e) => {
            if (e.currentTarget.checked) return action("enable");
            action("disable");
          }}
        />
      </div>
      {item.permissions.length > 0 && (
        <p className="mt-2 ps-8 text-[11px] text-muted-foreground">
          {t("webHost.permissions")} · {item.permissions.join(", ")}
        </p>
      )}
      {remove && (
        <div
          role="alert"
          className="mt-2 flex flex-wrap justify-end gap-2 rounded-lg bg-secondary p-2"
        >
          <p className="w-full">{t("webHost.removeQuestion", { name })}</p>
          <button type="button" className="cursor-pointer" onClick={() => ask(false)}>
            {t("webHost.dismiss")}
          </button>
          <button
            type="button"
            className="cursor-pointer text-destructive"
            onClick={() => action("remove")}
          >
            {t("webHost.confirm")}
          </button>
        </div>
      )}
    </fieldset>
  );
}
export function BrowserExtensions(props: Props) {
  const { t } = useI18n();
  const { profile, send } = props;
  return (
    <>
      <p className="leading-relaxed text-muted-foreground">{t("webHost.extensionNote")}</p>
      <div className="my-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={profile.extensionBusy}
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50"
          onClick={() => send({ kind: "addExtension" })}
        >
          <Plus size={14} />
          {t("webHost.addExtension")}
        </button>
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-2 hover:bg-accent"
          onClick={() => send({ kind: "extensionStore" })}
        >
          {t("webHost.store")}
          <ExternalLink size={13} />
        </button>
        {profile.extensionBusy && <Loader2 className="size-4 animate-spin" />}
      </div>
      {profile.extensions.map((item) => (
        <Extension {...props} key={item.id} item={item} />
      ))}
      {!profile.extensions.length && (
        <p className="py-10 text-center text-muted-foreground">{t("webHost.none")}</p>
      )}
    </>
  );
}
