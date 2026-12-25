import type { SettingsSection } from "@solir/stave";
import type { MessageKey, TranslateFn } from "../../i18n";
import { scoreFuzzyFields } from "../../lib/fuzzyMatch";

export interface SettingsSearchEntry {
  readonly id: string;
  readonly section: SettingsSection;
  readonly titleKey: MessageKey;
  readonly descKey?: MessageKey;
  readonly keywords: readonly string[];
}

export const SETTINGS_SECTION_LABEL_KEY: Readonly<Record<SettingsSection, MessageKey>> = {
  maas: "settings.tabMaas",
  appearance: "settings.tabAppearance",
  navigation: "codeNav.title",
  archive: "settings.tabArchive",
  isolation: "settings.tabIsolation",
  audit: "settings.tabAudit",
  hooks: "settings.tabHooks",
  connector: "settings.tabConnector",
  p2p: "settings.tabP2P",
};

export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = [
  {
    id: "code-navigation",
    section: "navigation",
    titleKey: "codeNav.title",
    descKey: "codeNav.description",
    keywords: ["lsp", "definition", "references", "language server", "typing", "usages"],
  },
  {
    id: "maas-overview",
    section: "maas",
    titleKey: "settings.tabMaas",
    descKey: "maas.subtitle",
    keywords: [
      "maas",
      "models",
      "engines",
      "providers",
      "gateway",
      "apigo",
      "skymythos",
      "openai",
      "api",
    ],
  },
  {
    id: "maas-cli-routing",
    section: "maas",
    titleKey: "maas.routingTitle",
    descKey: "maas.subtitle",
    keywords: [
      "cli",
      "routing",
      "default model",
      "claude",
      "codex",
      "pi",
      "dsh",
      "deepseek",
      "native",
    ],
  },
  {
    id: "appearance-predictions",
    section: "appearance",
    titleKey: "settings.predictions",
    descKey: "settings.predictionsDescription",
    keywords: ["prediction", "suggestion", "completion", "prompt", "tab"],
  },
  {
    id: "appearance-theme",
    section: "appearance",
    titleKey: "settings.tabAppearance",
    descKey: "settings.themeLabel",
    keywords: ["appearance", "theme", "dark", "light", "system", "liquid glass", "color"],
  },
  {
    id: "appearance-language",
    section: "appearance",
    titleKey: "settings.languageLabel",
    descKey: "settings.tabAppearance",
    keywords: ["language", "locale", "english", "chinese", "i18n"],
  },
  {
    id: "appearance-conversation",
    section: "appearance",
    titleKey: "settings.detailModeLabel",
    descKey: "settings.followUpModeLabel",
    keywords: ["conversation", "steps", "prose", "commands", "follow-up", "steer", "queue"],
  },
  {
    id: "archive-items",
    section: "archive",
    titleKey: "settings.archiveTitle",
    descKey: "settings.archiveSubtitle",
    keywords: ["archive", "archived", "restore", "purge", "projects", "chats", "delete"],
  },
  {
    id: "archive-storage-cleanup",
    section: "archive",
    titleKey: "storageCleanup.title",
    descKey: "storageCleanup.subtitle",
    keywords: [
      "storage",
      "cleanup",
      "disk",
      "cache",
      "zstd",
      "compact",
      "cold sessions",
      "search index",
      "reclaim",
    ],
  },
  {
    id: "isolation-sandbox",
    section: "isolation",
    titleKey: "settings.isolationTitle",
    descKey: "settings.isolationDesc",
    keywords: ["isolation", "sandbox", "safety", "seatbelt", "protected paths", "root", "security"],
  },
  {
    id: "isolation-cli-discovery",
    section: "isolation",
    titleKey: "settings.hostCliTitle",
    descKey: "settings.hostCliDesc",
    keywords: [
      "cli",
      "discovery",
      "updates",
      "upgrade",
      "scan",
      "claude codex gemini agy",
      "qwen grok dsh deepseek",
      "opencode pi",
    ],
  },
  {
    id: "isolation-account-profiles",
    section: "isolation",
    titleKey: "settings.profilesTitle",
    descKey: "settings.profilesDesc",
    keywords: [
      "profiles",
      "accounts",
      "multi-account",
      "failover",
      "rate limit",
      "cooldown",
      "quota",
    ],
  },
  {
    id: "isolation-computer-use",
    section: "isolation",
    titleKey: "settings.computerUseTitle",
    descKey: "settings.computerUseDesc",
    keywords: [
      "computer use",
      "desktop control",
      "accessibility",
      "screen recording",
      "permissions",
    ],
  },
  {
    id: "audit-guardian",
    section: "audit",
    titleKey: "audit.guardianTitle",
    descKey: "audit.subtitle",
    keywords: [
      "agent",
      "permissions",
      "guardian",
      "approval",
      "auto-allow",
      "policy",
      "redline",
      "safety",
    ],
  },
  {
    id: "audit-trust-ledger",
    section: "audit",
    titleKey: "audit.trustLedgerTitle",
    descKey: "audit.subtitle",
    keywords: ["trust", "ledger", "scripts", "extensions", "approve", "revoke", "sha256"],
  },
  {
    id: "audit-receipts",
    section: "audit",
    titleKey: "audit.receiptsTitle",
    descKey: "audit.telemetryTitle",
    keywords: ["audit", "receipts", "activity log", "telemetry", "usage", "tokens", "cost"],
  },
  {
    id: "hooks-rules",
    section: "hooks",
    titleKey: "hooks.title",
    descKey: "hooks.subtitle",
    keywords: ["hooks", "project rules", "automations", "solir.yaml", "scripts", "preToolUse"],
  },
  {
    id: "connector-cloud",
    section: "connector",
    titleKey: "settings.tabConnector",
    descKey: "connector.unpairedHint",
    keywords: [
      "connector",
      "cloud",
      "skymythos",
      "harness",
      "cluster",
      "pair",
      "directories",
      "materials",
      "sync",
      "skills",
      "mcp",
      "export",
      "zip",
    ],
  },
  {
    id: "isolation-pqc-updater",
    section: "isolation",
    titleKey: "updater.title",
    descKey: "updater.subtitle",
    keywords: ["updater", "pqc", "post-quantum", "ml-dsa", "ed25519", "signed updates", "release"],
  },
  {
    id: "p2p-sync",
    section: "p2p",
    titleKey: "settings.tabP2P",
    descKey: "workbench.p2pNote",
    keywords: ["p2p", "iroh", "relay", "lan", "devices", "sync", "encryption"],
  },
  {
    id: "p2p-ssh-remotes",
    section: "p2p",
    titleKey: "ssh.title",
    descKey: "ssh.subtitle",
    keywords: ["ssh", "remotes", "remote machines", "servers", "hosts", "fido", "known_hosts"],
  },
];

function searchScore(entry: SettingsSearchEntry, t: TranslateFn, query: string) {
  const { titleKey, section, keywords, descKey } = entry;
  const fields = [t(titleKey), t(SETTINGS_SECTION_LABEL_KEY[section]), section, ...keywords];
  if (descKey) fields.push(t(descKey));
  return scoreFuzzyFields(query, fields);
}

export function filterSettingsIndex(query: string, t: TranslateFn): readonly SettingsSearchEntry[] {
  const trimmed = query.trim();
  if (!trimmed) return SETTINGS_SEARCH_INDEX;
  return SETTINGS_SEARCH_INDEX.map((entry) => ({ entry, score: searchScore(entry, t, trimmed) }))
    .filter((item) => item.score > 0)
    .toSorted((a, b) => b.score - a.score)
    .map((item) => item.entry);
}
