import { RefreshCw } from "lucide-react";
import type { NavigationQuery } from "@solir/stave";
import { useI18n, type MessageKey } from "../../i18n";
import { ToolButton } from "../ui/ToolChrome";
import type { FileViewer } from "./useFileViewer";

type LocationStats = { count: number; query: NavigationQuery };

function countKey(action: NavigationQuery["action"], count: number): MessageKey {
  if (action === "definition") {
    if (count === 1) return "codeNav.oneDefinition";
    return "codeNav.definitionCount";
  }
  if (action === "typeDefinition") {
    if (count === 1) return "codeNav.oneTypeDefinition";
    return "codeNav.typeDefinitionCount";
  }
  if (count === 1) return "codeNav.one";
  return "codeNav.count";
}

function LocationCount({ count, query }: LocationStats) {
  const { t } = useI18n();
  if (query.refresh === "pending") return t("files.loading");
  if (query.refresh === "failed") return t("codeNav.refreshFailed");
  let amount = String(count);
  if (query.reply?.incomplete) {
    if (query.action === "references") return t("codeNav.incompleteCount", { count: amount });
    amount += "+";
  }
  return t(countKey(query.action, count), { count: amount });
}

function LocationScope({ query }: { query: NavigationQuery }) {
  const { t } = useI18n();
  if (!query.reply?.incomplete) return null;
  let detail = t("codeNav.partial");
  if (query.reply.detail === "document") detail = t("codeNav.fileReferences");
  return <span className="px-3 pb-2 text-xs text-muted-foreground">{detail}</span>;
}

export function LocationFooter({ m, query, count }: LocationStats & { m: FileViewer }) {
  const { t } = useI18n();
  const nav = m.navigation;
  const refreshable =
    query.action === "references" &&
    query.error !== "unsupported" &&
    (query.reply?.incomplete || query.refresh === "failed" || !count);
  return (
    <>
      <LocationScope query={query} />
      {query.reply && !query.error && (
        <div className="mt-auto flex shrink-0 items-center justify-end gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground select-none">
          <output aria-live="polite">
            <LocationCount count={count} query={query} />
          </output>
          {refreshable && (
            <ToolButton
              label={t("codeNav.refresh")}
              disabled={query.refresh === "pending"}
              onClick={() => nav.request(query.action, query.origin)}
            >
              <RefreshCw />
            </ToolButton>
          )}
        </div>
      )}
    </>
  );
}
