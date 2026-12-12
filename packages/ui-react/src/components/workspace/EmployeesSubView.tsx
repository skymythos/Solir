import type { EmployeeSummary } from "@solir/protocol";
import { Bot, MessageSquarePlus, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "../CliBrandIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";

function EmployeeCard({ emp }: { readonly emp: EmployeeSummary }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeProjectId = useSlice((s) => s.activeProjectId);

  const startChat = () => {
    void dispatch({
      kind: "session.create",
      title: emp.name,
      cli: emp.defaultModelId,
      projectId: activeProjectId ?? undefined,
      agentProfileId: emp.id,
    });
  };

  return (
    <div
      data-testid={`solir-employee-card-${emp.id}`}
      className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-card p-4"
    >
      <div className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <span className="inline-flex items-center gap-2 font-sans text-sm font-semibold text-foreground">
            <Bot className="size-4 shrink-0 text-primary" />
            <span className="truncate">{emp.name}</span>
          </span>
          <Badge variant="ok">
            {emp.completedCount} {t("agents.doneSuffix")}
          </Badge>
        </div>
        {emp.role && <div className="font-mono text-[11px] text-primary">{emp.role}</div>}
        {emp.description && (
          <p className="text-xs leading-relaxed text-muted-foreground">{emp.description}</p>
        )}
        {emp.systemPrompt && (
          <p className="line-clamp-2 rounded-lg bg-secondary/45 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
            {emp.systemPrompt}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-secondary/50 px-2 py-0.5 text-[11px] text-foreground">
          <CliBrandIcon cliId={emp.defaultModelId} className="size-3 shrink-0" />
          <span>{resolveCliDisplayName(emp.defaultModelId)}</span>
        </span>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="default" onClick={startChat}>
            <MessageSquarePlus className="size-3.5" />
            <span>{t("agents.chatAction")}</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("agents.editAction")}
            onClick={() =>
              void dispatch({ kind: "ui.setEmployeeEditor", open: true, employeeId: emp.id })
            }
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("agents.deleteAction")}
            onClick={() => void dispatch({ kind: "profile.delete", profileId: emp.id })}
          >
            <Trash2 className="size-3.5 text-muted-foreground" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function EmployeeCreateButtons({
  onCreate,
  onCreateViaChat,
}: {
  readonly onCreate: () => void;
  readonly onCreateViaChat: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <Button size="sm" variant="outline" onClick={onCreateViaChat}>
        <Sparkles className="size-3.5 text-primary" />
        <span>{t("agents.createViaChat")}</span>
      </Button>
      <Button size="sm" onClick={onCreate}>
        <Plus className="size-3.5" />
        <span>{t("agents.createButton")}</span>
      </Button>
    </>
  );
}

function EmployeesBody({
  employees,
  onCreate,
  onCreateViaChat,
}: {
  readonly employees: readonly EmployeeSummary[];
  readonly onCreate: () => void;
  readonly onCreateViaChat: () => void;
}) {
  const { t } = useI18n();
  if (employees.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center">
        <Bot className="mx-auto mb-2 size-6 text-muted-foreground" />
        <div className="text-sm font-medium text-foreground">{t("agents.emptyTitle")}</div>
        <p className="mt-1 text-xs text-muted-foreground">{t("agents.emptyDesc")}</p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <EmployeeCreateButtons onCreate={onCreate} onCreateViaChat={onCreateViaChat} />
        </div>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {employees.map((emp) => (
        <EmployeeCard key={emp.id} emp={emp} />
      ))}
    </div>
  );
}

export function EmployeesSubView() {
  const dispatch = useDispatch();
  const employees = useSlice((s) => s.employees);
  const { t } = useI18n();
  const hasEmployees = employees.length > 0;

  const openCreate = () => {
    void dispatch({ kind: "ui.setEmployeeEditor", open: true });
  };

  const createViaChat = () => {
    void dispatch({
      kind: "composer.seedDraft",
      text: t("agents.createViaChatSeed"),
      switchToChat: true,
    });
  };

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto max-w-4xl space-y-4 px-4 py-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <h1 className="font-sans text-xl font-semibold text-foreground">{t("agents.title")}</h1>
            <p className="text-xs text-muted-foreground">{t("agents.subtitle")}</p>
          </div>
          {hasEmployees && (
            <div className="flex flex-wrap items-center gap-2">
              <EmployeeCreateButtons onCreate={openCreate} onCreateViaChat={createViaChat} />
            </div>
          )}
        </div>
        <EmployeesBody
          employees={employees}
          onCreate={openCreate}
          onCreateViaChat={createViaChat}
        />
      </div>
    </ScrollArea>
  );
}
