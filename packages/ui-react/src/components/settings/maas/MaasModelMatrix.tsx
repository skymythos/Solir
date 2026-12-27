import { magnitude } from "../../../lib/units";
import { cn } from "../../../lib/utils";
import { useState } from "react";
import { Loader2, Search } from "lucide-react";
import type { MaasModel, MaasProviderSummary } from "@solir/protocol";
import { useI18n } from "../../../i18n";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { Badge } from "../../ui/badge";
import { Input } from "../../ui/primitives";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { ModelBrandIcon } from "./ModelBrandIcon";

type MatrixFilter =
  | "all"
  | "openai_responses"
  | "anthropic_messages"
  | "openai_chat_completions"
  | "deepseek";

const TARGET_CHIPS: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude" },
  { id: "pi", label: "Pi" },
  { id: "dsh", label: "DSH" },
];

const PROTOCOL_LABELS: Readonly<Record<string, string>> = {
  openai_responses: "responses",
  anthropic_messages: "messages",
  openai_chat_completions: "chat",
  gemini_generate_content: "gemini",
};

const PROTO_AUTO = "__auto__";

function formatContextWindow(tokens: number | undefined): string {
  if (!tokens || tokens <= 0) return "";
  if (tokens >= magnitude.million) return `${Math.round(tokens / (magnitude.million / 10)) / 10}M`;
  if (tokens >= magnitude.thousand) return `${Math.round(tokens / magnitude.thousand)}k`;
  return String(tokens);
}

function matchesFilter(model: MaasModel, query: string, filter: MatrixFilter): boolean {
  const q = query.trim().toLowerCase();
  if (q && !model.id.toLowerCase().includes(q)) return false;
  if (filter === "all") return true;
  if (filter === "deepseek") return model.id.toLowerCase().includes("deepseek");
  return model.protocols.includes(filter);
}

function toggleModelAssignment(
  assignments: Readonly<Record<string, readonly string[]>>,
  cli: string,
  modelId: string
): Record<string, readonly string[]> {
  const current = assignments[cli] ?? [];
  let nextList: readonly string[] = [...current, modelId];
  if (current.includes(modelId)) {
    nextList = current.filter((id) => id !== modelId);
  }
  return { ...assignments, [cli]: nextList };
}

function ModelIdentityCell({ model }: { readonly model: MaasModel }) {
  const { t } = useI18n();
  const ctxLabel = formatContextWindow(model.contextWindow);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <ModelBrandIcon modelId={model.id} ownedBy={model.ownedBy} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate font-mono text-xs font-semibold text-foreground">
            {model.id}
          </span>
          {ctxLabel && (
            <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
              {ctxLabel}
            </Badge>
          )}
          {model.vision && (
            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
              {t("maas.visionBadge")}
            </Badge>
          )}
          {model.reasoning && (
            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
              {t("maas.reasoningBadge")}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {model.protocols.map((p: string) => (
            <Badge key={p} variant="default" className="px-1.5 py-0 text-[10px]">
              {PROTOCOL_LABELS[p] ?? p}
            </Badge>
          ))}
        </div>
      </div>
    </div>
  );
}

function ModelMatrixRow(props: {
  readonly provider: MaasProviderSummary;
  readonly model: MaasModel;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { provider, model } = props;
  const currentProto = provider.modelProtocols?.[model.id] ?? "";

  const handleToggleCli = (cli: string) => {
    void dispatch({
      kind: "maas.updateAssignments",
      providerId: provider.id,
      cliAssignments: toggleModelAssignment(provider.cliAssignments, cli, model.id),
      modelProtocols: provider.modelProtocols,
    });
  };

  const handleProtoChange = (val: string) => {
    const nextProtocols: Record<string, string> = { ...provider.modelProtocols };
    if (val === PROTO_AUTO) {
      delete nextProtocols[model.id];
    } else {
      nextProtocols[model.id] = val;
    }
    void dispatch({
      kind: "maas.updateAssignments",
      providerId: provider.id,
      cliAssignments: provider.cliAssignments,
      modelProtocols: nextProtocols,
    });
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3 py-2 transition-colors hover:border-border-strong">
      <ModelIdentityCell model={model} />
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {TARGET_CHIPS.map((chip) => {
          const active = (provider.cliAssignments[chip.id] ?? []).includes(model.id);
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() => handleToggleCli(chip.id)}
              className={cn(
                "cursor-pointer rounded-md border px-2.5 py-1 text-[11px]",
                active && "border-primary/50 bg-primary/15 font-medium text-primary",
                !active &&
                  "border-border bg-secondary/50 text-muted-foreground hover:text-foreground"
              )}
            >
              {chip.label}
            </button>
          );
        })}

        <Select value={currentProto || PROTO_AUTO} onValueChange={handleProtoChange}>
          <SelectTrigger
            aria-label={t("maas.protocolForModel", { name: model.id })}
            className="h-7 w-[100px] text-[11px]"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={PROTO_AUTO}>{t("maas.protoAuto")}</SelectItem>
            <SelectItem value="openai_responses">{t("maas.protoResponses")}</SelectItem>
            <SelectItem value="anthropic_messages">{t("maas.protoMessages")}</SelectItem>
            <SelectItem value="openai_chat_completions">{t("maas.protoChat")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

export function MaasModelMatrix({ provider }: { readonly provider: MaasProviderSummary }) {
  const { t } = useI18n();
  const busyAction = useSlice((s) => s.maasBusyAction);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<MatrixFilter>("all");
  const isUpdating = busyAction === `assign:${provider.id}`;

  if (provider.models.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border bg-card/60 p-4 text-center text-xs text-muted-foreground">
        {t("maas.emptyModels")}
      </p>
    );
  }

  const filterButtons: ReadonlyArray<{ readonly id: MatrixFilter; readonly label: string }> = [
    { id: "all", label: t("maas.filterAll") },
    { id: "openai_responses", label: "responses" },
    { id: "anthropic_messages", label: "messages" },
    { id: "openai_chat_completions", label: "chat" },
    { id: "deepseek", label: t("maas.filterDeepseek") },
  ];

  const visibleModels = provider.models.filter((m) => matchesFilter(m, query, filter));

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <span>
              {t("maas.matrixTitle")} · {provider.name}
            </span>
            {isUpdating && <Loader2 className="size-3 animate-spin text-primary" />}
          </div>
          <p className="text-[11px] text-muted-foreground">{t("maas.matrixHint")}</p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {TARGET_CHIPS.map((chip) => (
            <Badge key={chip.id} variant="secondary" className="px-2 py-0.5 text-[10.5px]">
              {chip.label} · {(provider.cliAssignments[chip.id] ?? []).length}
            </Badge>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={t("maas.searchPlaceholder")}
            placeholder={t("maas.searchPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-8 pl-8"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {filterButtons.map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setFilter(btn.id)}
              className={cn(
                "cursor-pointer rounded-full px-2.5 py-1 text-[11px]",
                filter === btn.id && "bg-primary/15 font-medium text-primary",
                filter !== btn.id &&
                  "border border-border bg-card text-muted-foreground hover:text-foreground"
              )}
            >
              {btn.label}
            </button>
          ))}
        </div>
      </div>

      {visibleModels.length === 0 && (
        <p className="rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
          {t("maas.noMatchModels")}
        </p>
      )}
      {visibleModels.length > 0 && (
        <div className="space-y-1.5">
          {visibleModels.map((m) => (
            <ModelMatrixRow key={m.id} provider={provider} model={m} />
          ))}
        </div>
      )}
    </section>
  );
}
