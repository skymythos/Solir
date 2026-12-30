import type { ConversationDetailMode, StreamBlock } from "@solir/protocol";
import type { TranslateFn } from "../i18n";

export const toolDisplayBytes = 192 * 1024;
const minimumJsonChars = 2;

interface FormattedToolContent {
  readonly args?: string;
  readonly output?: string;
  readonly raw?: string;
}

interface McpEnvelope {
  readonly content?: readonly { readonly type?: unknown; readonly text?: unknown }[];
}

const SHELL_PREFIX_RE = /^\/(?:usr\/)?bin\/(?:z|ba|da)?sh\s+-[a-z]*c\s+([\s\S]+)$/;

function tryParseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

function stripOuterQuotes(cmd: string): string {
  const trimmed = cmd.trim();
  if (trimmed.length < minimumJsonChars) return trimmed;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function unwrapShellCommand(cmd: string): string {
  const match = SHELL_PREFIX_RE.exec(cmd.trim());
  if (!match?.[1]) return cmd.trim();
  return stripOuterQuotes(match[1]);
}

function formatJsonValue(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  try {
    const compact = JSON.stringify(value);
    if (compact.length > toolDisplayBytes) return compact;
    return JSON.stringify(value, null, 2);
  } catch {
    return null;
  }
}

function formatJsonIfValid(raw: string): string | null {
  const parsed = tryParseJson(raw.trim());
  if (!parsed.ok) return null;
  return formatJsonValue(parsed.value);
}

function formatToolArgs(argsRaw: string): string {
  const trimmed = argsRaw.trim();
  if (!trimmed) return "";
  const parsed = tryParseJson(trimmed);
  if (!parsed.ok) return unwrapShellCommand(trimmed);
  if (typeof parsed.value === "string") {
    const innerJson = formatJsonIfValid(parsed.value);
    return innerJson ?? unwrapShellCommand(parsed.value);
  }
  return formatJsonValue(parsed.value) ?? trimmed;
}

function extractMcpText(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const envelope = value as McpEnvelope;
  if (!Array.isArray(envelope.content)) return null;
  const texts: string[] = [];
  for (const item of envelope.content) {
    if (typeof item?.text === "string") texts.push(item.text);
  }
  if (texts.length > 0) return texts.join("\n");
  return null;
}

function formatToolOutput(outputRaw: string): string {
  const trimmed = outputRaw.trim();
  if (!trimmed) return "";
  const parsed = tryParseJson(trimmed);
  if (!parsed.ok) return trimmed;

  const mcpText = extractMcpText(parsed.value);
  if (mcpText !== null) {
    const nestedJson = formatJsonIfValid(mcpText);
    return nestedJson ?? mcpText.trim();
  }
  if (typeof parsed.value === "string") {
    return parsed.value.trim();
  }
  return formatJsonValue(parsed.value) ?? trimmed;
}

export function formatToolContent(content: string): FormattedToolContent {
  const trimmed = content.trim();
  if (!trimmed) return {};

  if (!trimmed.startsWith("args:")) {
    const raw = formatToolOutput(trimmed);
    if (raw) return { raw };
    return {};
  }

  const afterPrefix = trimmed.slice("args:".length).trimStart();
  const delimiter = /\r?\n[ \t]*\r?\n/.exec(afterPrefix);
  let argsRaw = afterPrefix;
  let outputRaw = "";
  if (delimiter) {
    argsRaw = afterPrefix.slice(0, delimiter.index);
    outputRaw = afterPrefix.slice(delimiter.index + delimiter[0].length);
  }

  const args = formatToolArgs(argsRaw);
  const output = formatToolOutput(outputRaw);
  return {
    args: args || undefined,
    output: output || undefined,
  };
}

function resolveProseHeadline(isRunning: boolean, isError: boolean, t: TranslateFn): string {
  if (isRunning) return t("stream.runningCommand");
  if (isError) return t("stream.commandFailed");
  return t("stream.ranCommand");
}

export function resolveCommandHeadline(
  block: StreamBlock,
  detailMode: ConversationDetailMode,
  isError: boolean,
  t: TranslateFn
): string {
  if (detailMode === "STEPS_PROSE") {
    return resolveProseHeadline(Boolean(block.streaming), isError, t);
  }
  const cmd = block.meta?.command?.trim();
  if (cmd) return cmd;
  return block.title ?? t("stream.toolCall");
}

export function resolveOutputText(block: StreamBlock): string {
  if (!block.content) return "";
  const fmt = formatToolContent(block.content);
  if (fmt.raw) return fmt.raw;
  if (fmt.output && fmt.args) return `${fmt.args}\n\n${fmt.output}`;
  return fmt.output ?? fmt.args ?? block.content;
}
