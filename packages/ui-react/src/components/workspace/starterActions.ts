import type { ComponentType } from "react";
import { Bug, GitCompareArrows, Layers, ListChecks } from "lucide-react";
import type { MessageKey, TranslateFn } from "../../i18n";

export interface StarterAction {
  readonly id: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly titleKey: MessageKey;
  readonly descKey: MessageKey;
  readonly promptKey: MessageKey;
  readonly promptWithProjectKey: MessageKey;
}

export function resolveStarterPrompt(
  action: StarterAction,
  t: TranslateFn,
  projectName?: string
): string {
  if (projectName) {
    return t(action.promptWithProjectKey, { project: projectName });
  }
  return t(action.promptKey);
}

export const STARTER_ACTIONS: readonly StarterAction[] = [
  {
    id: "map-architecture",
    icon: Layers,
    titleKey: "starter.arch.title",
    descKey: "starter.arch.desc",
    promptKey: "starter.arch.prompt",
    promptWithProjectKey: "starter.arch.promptWithProject",
  },
  {
    id: "review-diff",
    icon: GitCompareArrows,
    titleKey: "starter.diff.title",
    descKey: "starter.diff.desc",
    promptKey: "starter.diff.prompt",
    promptWithProjectKey: "starter.diff.promptWithProject",
  },
  {
    id: "debug-issue",
    icon: Bug,
    titleKey: "starter.debug.title",
    descKey: "starter.debug.desc",
    promptKey: "starter.debug.prompt",
    promptWithProjectKey: "starter.debug.promptWithProject",
  },
  {
    id: "plan-change",
    icon: ListChecks,
    titleKey: "starter.plan.title",
    descKey: "starter.plan.desc",
    promptKey: "starter.plan.prompt",
    promptWithProjectKey: "starter.plan.promptWithProject",
  },
];
