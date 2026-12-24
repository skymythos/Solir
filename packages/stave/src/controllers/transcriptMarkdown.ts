import type { StreamBlock, StreamBlockKind } from "@solir/protocol";
import { webActivity } from "../state/webActivity";
import type { ControllerContext } from "./types";

function escapeHeading(value: string) {
  return value
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[\\*_[\]`<>#|]/gu, "\\$&");
}

function fenced(body: string, language = "") {
  const spans = body.match(/`+/gu) ?? [];
  const delimiter = "`".repeat(spans.reduce((n, part) => Math.max(n, part.length + 1), 3));
  return delimiter + language + "\n" + body + "\n" + delimiter;
}

const labels = {
  text: "",
  approval: "web:transcript.approval",
  artifact: "web:transcript.artifact",
  notice: "web:transcript.notice",
  a2ui: "web:transcript.a2ui",
  diff: "web:transcript.diff",
  thinking: "web:transcript.thinking",
  tool_call: "web:transcript.tool_call",
} as const satisfies Record<StreamBlockKind, string>;

function content(block: StreamBlock) {
  const activity = webActivity(block);
  if (activity)
    return [
      ...new Set([...activity.queries, activity.pattern].filter(Boolean).map(escapeHeading)),
      ...activity.sources.map(
        (s) => `- [${escapeHeading(s.title)}](<${s.url}>) ${escapeHeading(s.snippet)}`
      ),
    ].join("\n");
  if (!block.content) return "";
  if (block.kind === "diff") return fenced(block.content, "diff");
  if (["a2ui", "tool_call", "approval"].includes(block.kind)) return fenced(block.content);
  return block.content;
}

function commandLine(block: StreamBlock, value: string) {
  if (block.meta?.toolKind === "web_search") return escapeHeading(value);
  return fenced(value, "sh");
}

function blockTitle(block: StreamBlock, ctx: ControllerContext) {
  const names = {
    user: ctx.i18n.t("web:transcript.user"),
    assistant: ctx.i18n.t("web:transcript.assistant"),
    system: ctx.i18n.t("web:transcript.system"),
  };
  const role = names[block.role];
  const key = labels[block.kind];
  const kind = key && ctx.i18n.t(key);
  return [role, kind, block.title]
    .filter(Boolean)
    .map((value) => escapeHeading(value ?? ""))
    .join(" · ");
}

function exitCode(ctx: ControllerContext, block: StreamBlock) {
  return ctx.i18n.t("web:transcript.exit", { code: block.meta?.exitCode ?? 0 });
}
function blockMarkdown(block: StreamBlock, ctx: ControllerContext) {
  const fields = ["## " + blockTitle(block, ctx)];
  const meta = block.meta;
  if (meta?.filePath) fields.push(escapeHeading(meta.filePath));
  if (meta?.command && meta.command !== block.content && !webActivity(block))
    fields.push(commandLine(block, meta.command));
  addFiles(ctx, fields, meta);
  const body = content(block);
  if (body) fields.push(body);
  if (meta?.hasExitCode) fields.push(exitCode(ctx, block));
  return fields.join("\n\n");
}

function parsedBody(data: unknown, block: StreamBlock): StreamBlock {
  if (!data || typeof data !== "object") throw new Error("Invalid message");
  const record = data as Record<string, unknown>;
  if (typeof record.content !== "string") throw new Error("Missing message content");
  const names = record.attachmentNames;
  const meta = { ...block.meta };
  if (Array.isArray(names) && names.every((item) => typeof item === "string"))
    meta.attachmentNames = names;
  if (typeof record.filePath === "string") meta.filePath = record.filePath;
  if (typeof record.command === "string") meta.command = record.command;
  let title = block.title;
  if (typeof record.title === "string") title = record.title;
  let role = block.role;
  if (record.role === "system") role = "system";
  return { ...block, content: record.content, role, title, meta };
}

export async function transcriptPart(ctx: ControllerContext, block: StreamBlock) {
  if (!block.meta?.payloadOffloaded) return blockMarkdown(block, ctx);
  const address = block.meta.attachmentUri ?? "";
  const base = "solir://attachments/" + block.sessionId + "/";
  const digest = address.slice(base.length);
  if (!address.startsWith(base) || !/^[0-9a-f]{64}$/u.test(digest))
    throw new Error("Invalid attachment owner");
  const bytes = await ctx.clef.readBlob(block.sessionId, digest);
  const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  return blockMarkdown(parsedBody(data, block), ctx);
}

export function transcriptTitle(title: string) {
  return "# " + escapeHeading(title);
}
function addFiles(ctx: ControllerContext, fields: string[], meta: StreamBlock["meta"]) {
  const namesOnly = meta?.attachmentNames?.map((name) =>
    escapeHeading(name.split(/[\\/]/u).at(-1) ?? "")
  );
  if (namesOnly?.length)
    fields.push(ctx.i18n.t("web:transcript.files") + " · " + namesOnly.join(", "));
}
