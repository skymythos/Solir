import {
  AgentProfileSchema,
  AutomationSchema,
  ClefOp,
  DeleteAutomationRequestSchema,
  DeleteAutomationResponseSchema,
  DeleteProfileRequestSchema,
  DeleteProfileResponseSchema,
  RunAutomationRequestSchema,
  TurnEventSchema,
  type AutomationSummary,
  type EmployeeSummary,
} from "@solir/protocol";
import { mapAgentProfile, mapAutomation } from "../clef/catalogMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { runWithErrorToast, type ControllerContext } from "./types";

type WorkspaceCatalogHandlers = Pick<
  ParsedIntentRegistry,
  | "profile.upsert"
  | "profile.delete"
  | "automation.upsert"
  | "automation.delete"
  | "automation.run"
  | "ui.setEmployeeEditor"
  | "ui.setAutomationEditor"
  | "composer.seedDraft"
>;

function sortEmployees(list: readonly EmployeeSummary[]): EmployeeSummary[] {
  return [...list].toSorted((a, b) => {
    const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    if (cmp !== 0) return cmp;
    return a.id.localeCompare(b.id);
  });
}

function sortAutomations(list: readonly AutomationSummary[]): AutomationSummary[] {
  return [...list].toSorted((a, b) => {
    const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    if (cmp !== 0) return cmp;
    return a.id.localeCompare(b.id);
  });
}

function upsertById<T extends { readonly id: string }>(list: readonly T[], item: T): T[] {
  return [...list.filter((it) => it.id !== item.id), item];
}

async function handleProfileUpsert(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"profile.upsert">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to save employee", async () => {
    const saved = mapAgentProfile(
      await ctx.clef.call({
        op: ClefOp.PROFILES_UPSERT,
        reqSchema: AgentProfileSchema,
        reqInit: {
          id: intent.id ?? "",
          name: intent.name,
          role: intent.role ?? "",
          description: intent.description ?? "",
          defaultToolId: intent.defaultModelId,
          systemPrompt: intent.systemPrompt ?? "",
        },
        resSchema: AgentProfileSchema,
      })
    );
    ctx.store.setState((s) => ({
      employees: sortEmployees(upsertById(s.employees, saved)),
      employeeEditorOpen: false,
      editingEmployeeId: null,
    }));
    ctx.showToast(`Saved employee "${saved.name}"`);
  });
}

async function handleProfileDelete(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"profile.delete">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to delete employee", async () => {
    await ctx.clef.call({
      op: ClefOp.PROFILES_DELETE,
      reqSchema: DeleteProfileRequestSchema,
      reqInit: { profileId: intent.profileId },
      resSchema: DeleteProfileResponseSchema,
    });
    ctx.store.setState((s) => ({
      employees: s.employees.filter((emp) => emp.id !== intent.profileId),
    }));
    ctx.showToast("Employee deleted");
  });
}

async function handleAutomationUpsert(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"automation.upsert">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to save automation", async () => {
    const saved = mapAutomation(
      await ctx.clef.call({
        op: ClefOp.AUTOMATIONS_UPSERT,
        reqSchema: AutomationSchema,
        reqInit: {
          id: intent.id ?? "",
          name: intent.name,
          projectId: intent.projectId ?? "",
          toolId: intent.toolId,
          prompt: intent.prompt,
          schedule: intent.schedule,
          enabled: intent.enabled,
          triggerKind: intent.triggerKind ?? "",
          precheckCmd: intent.precheckCmd ?? "",
          maxConcurrency: intent.maxConcurrency ?? 0,
          wakeSettleSec: intent.wakeSettleSec ?? 0,
          triggerFilter: intent.triggerFilter ?? "",
        },
        resSchema: AutomationSchema,
      })
    );
    ctx.store.setState((s) => ({
      automations: sortAutomations(upsertById(s.automations, saved)),
      automationEditorOpen: false,
      editingAutomationId: null,
    }));
    ctx.showToast(`Saved automation "${saved.name}"`);
  });
}

async function handleAutomationDelete(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"automation.delete">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to delete automation", async () => {
    await ctx.clef.call({
      op: ClefOp.AUTOMATIONS_DELETE,
      reqSchema: DeleteAutomationRequestSchema,
      reqInit: { automationId: intent.automationId },
      resSchema: DeleteAutomationResponseSchema,
    });
    ctx.store.setState((s) => ({
      automations: s.automations.filter((item) => item.id !== intent.automationId),
    }));
    ctx.showToast("Automation deleted");
  });
}

async function handleAutomationRun(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"automation.run">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to run automation", async () => {
    const auto = ctx.store.getState().automations.find((a) => a.id === intent.automationId);
    const turn = await ctx.clef.call({
      op: ClefOp.AUTOMATIONS_RUN,
      reqSchema: RunAutomationRequestSchema,
      reqInit: { automationId: intent.automationId },
      resSchema: TurnEventSchema,
    });
    if (turn.sessionId) {
      ctx.store.setState((s) => ({
        activeSessionId: turn.sessionId,
        activeProjectId: auto?.projectId ?? s.activeProjectId,
        activeTab: "chat",
        activeDestination: "home",
        settingsDialogOpen: false,
        mobileDrawerOpen: false,
        loadedSessionIds: { ...s.loadedSessionIds, [turn.sessionId]: true },
      }));
    }
    ctx.showToast(`Triggered "${auto?.name ?? intent.automationId}"`);
  });
}

export function createWorkspaceCatalogHandlers(ctx: ControllerContext): WorkspaceCatalogHandlers {
  return {
    "profile.upsert": (intent) => handleProfileUpsert(ctx, intent),
    "profile.delete": (intent) => handleProfileDelete(ctx, intent),
    "automation.upsert": (intent) => handleAutomationUpsert(ctx, intent),
    "automation.delete": (intent) => handleAutomationDelete(ctx, intent),
    "automation.run": (intent) => handleAutomationRun(ctx, intent),
    "ui.setEmployeeEditor": (intent) => {
      let editingEmployeeId: string | null = null;
      if (intent.open) editingEmployeeId = intent.employeeId ?? null;
      ctx.store.setState({
        employeeEditorOpen: intent.open,
        editingEmployeeId,
      });
    },
    "ui.setAutomationEditor": (intent) => {
      let editingAutomationId: string | null = null;
      if (intent.open) editingAutomationId = intent.automationId ?? null;
      ctx.store.setState({
        automationEditorOpen: intent.open,
        editingAutomationId,
      });
    },
    "composer.seedDraft": (intent) => {
      ctx.store.setState((s) => {
        const nextNonce = s.composerDraftNonce + 1;
        if (!intent.switchToChat) {
          return { composerDraftSeed: intent.text, composerDraftNonce: nextNonce };
        }
        return {
          composerDraftSeed: intent.text,
          composerDraftNonce: nextNonce,
          activeTab: "chat",
          activeDestination: "home",
          settingsDialogOpen: false,
          mobileDrawerOpen: false,
        };
      });
    },
  };
}
