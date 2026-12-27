const FALLBACK_CLI_NAMES: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  codex: "OpenAI Codex",
  agy: "Antigravity",
  gemini: "Gemini CLI",
  qwen: "Qwen Code",
  pi: "Pi Runtime",
  dsh: "DeepSeek Harness",
  opencode: "OpenCode",
  grok: "Grok Build",
  auto: "Auto Router",
};

export function resolveCliDisplayName(id: string, name?: string): string {
  const key = id.trim().toLowerCase();
  const trimmedName = (name ?? "").trim();
  if (trimmedName && trimmedName.toLowerCase() !== key) return trimmedName;
  const fallback = FALLBACK_CLI_NAMES[key];
  if (Object.hasOwn(FALLBACK_CLI_NAMES, key) && fallback) return fallback;
  if (trimmedName) return trimmedName;
  return id;
}
