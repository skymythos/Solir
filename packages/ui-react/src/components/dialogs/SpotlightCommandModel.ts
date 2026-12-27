import type { MessageKey } from "../../i18n";
import { scoreFuzzyFields } from "../../lib/fuzzyMatch";
import {
  collectSpotlightCandidates,
  type SpotlightGroup,
  type SpotlightGroupId,
  type SpotlightItem,
  type SpotlightModelInput,
} from "./SpotlightCommandSources";

const quickActions = 6;

export type { SpotlightItem };

const GROUP_LABEL_KEY: Readonly<Record<SpotlightGroupId, MessageKey>> = {
  vault: "spotlight.groupVault",
  projects: "spotlight.groupProjects",
  sessions: "spotlight.groupSessions",
  files: "spotlight.groupFiles",
  tabs: "spotlight.groupTabs",
  hostApps: "spotlight.groupHostApps",
  settings: "spotlight.groupSettings",
  profiles: "spotlight.groupProfiles",
  automations: "spotlight.groupAutomations",
  actions: "spotlight.groupActions",
  ask: "spotlight.groupAsk",
};

const EMPTY_QUERY_GROUP_LIMIT: Readonly<Record<SpotlightGroupId, number>> = {
  actions: 6,
  hostApps: 4,
  projects: 4,
  sessions: 5,
  files: 4,
  tabs: 4,
  settings: 5,
  profiles: 3,
  automations: 3,
  vault: 0,
  ask: 0,
};

const GROUP_ORDER_EMPTY: readonly SpotlightGroupId[] = [
  "actions",
  "hostApps",
  "projects",
  "sessions",
  "tabs",
  "files",
  "settings",
  "profiles",
  "automations",
];

function scoreItem(item: SpotlightItem, query: string): number {
  if (item.group === "ask") return 1;
  const rawScore = scoreFuzzyFields(query, [item.title, item.subtitle ?? "", ...item.keywords]);
  if (item.alwaysInclude && rawScore <= 0) return 50;
  return rawScore;
}

function groupEmptyQueryItems(allItems: readonly SpotlightItem[]): {
  readonly groups: readonly SpotlightGroup[];
  readonly flatItems: readonly SpotlightItem[];
} {
  const byGroup = new Map<SpotlightGroupId, SpotlightItem[]>();
  for (const item of allItems) {
    const cap = EMPTY_QUERY_GROUP_LIMIT[item.group];
    if (cap <= 0) continue;
    const list = byGroup.get(item.group) ?? [];
    if (list.length >= cap) continue;
    list.push(item);
    byGroup.set(item.group, list);
  }
  const groups: SpotlightGroup[] = [];
  const flatItems: SpotlightItem[] = [];
  for (const groupId of GROUP_ORDER_EMPTY) {
    const list = byGroup.get(groupId);
    if (!list || list.length === 0) continue;
    groups.push({ id: groupId, labelKey: GROUP_LABEL_KEY[groupId], items: list });
    flatItems.push(...list);
  }
  return { groups, flatItems };
}

function groupRankedItems(
  allItems: readonly SpotlightItem[],
  query: string
): { readonly groups: readonly SpotlightGroup[]; readonly flatItems: readonly SpotlightItem[] } {
  const scoredByGroup = new Map<
    SpotlightGroupId,
    Array<{ readonly item: SpotlightItem; readonly score: number }>
  >();
  for (const item of allItems) {
    const score = scoreItem(item, query);
    if (score <= 0) continue;
    const list = scoredByGroup.get(item.group) ?? [];
    list.push({ item, score });
    scoredByGroup.set(item.group, list);
  }
  const rankedGroups: Array<{
    readonly group: SpotlightGroup;
    readonly topScore: number;
    readonly isAsk: boolean;
  }> = [];
  for (const [groupId, entries] of scoredByGroup.entries()) {
    entries.sort((a, b) => b.score - a.score);
    const items = entries.slice(0, quickActions).map((entry) => entry.item);
    rankedGroups.push({
      group: { id: groupId, labelKey: GROUP_LABEL_KEY[groupId], items },
      topScore: entries[0]?.score ?? 0,
      isAsk: groupId === "ask",
    });
  }
  rankedGroups.sort((a, b) => {
    if (a.isAsk !== b.isAsk) return Number(a.isAsk) - Number(b.isAsk);
    return b.topScore - a.topScore;
  });
  const groups = rankedGroups.map((entry) => entry.group);
  const flatItems = groups.flatMap((group) => group.items);
  return { groups, flatItems };
}

export function buildSpotlightGroups(input: SpotlightModelInput): {
  readonly groups: readonly SpotlightGroup[];
  readonly flatItems: readonly SpotlightItem[];
} {
  const allItems = collectSpotlightCandidates(input);
  const trimmed = input.query.trim();
  if (!trimmed) return groupEmptyQueryItems(allItems);
  return groupRankedItems(allItems, trimmed);
}

export function buildItemIndexMap(items: readonly SpotlightItem[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item) map.set(item.id, i);
  }
  return map;
}
