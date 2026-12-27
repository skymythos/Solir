import { describe, expect, it } from "vite-plus/test";
import { formatToolContent } from "../lib/formatToolContent";

describe("formatToolContent", () => {
  it("unwraps JSON-quoted zsh -lc command strings cleanly", () => {
    const raw =
      'args: "/bin/zsh -lc \\"rg -n \'easy-filebeat|project_dispatch_thread\' /Users/test/repo\\""';
    const formatted = formatToolContent(raw);
    expect(formatted.args).toBe("rg -n 'easy-filebeat|project_dispatch_thread' /Users/test/repo");
    expect(formatted.output).toBeUndefined();
  });

  it("pretty-prints JSON object args and unwraps MCP text envelopes", () => {
    const argsJson = JSON.stringify({
      cli: "codex",
      title: "repo-scan",
      wait: true,
      prompt: "Inspect repo files",
    });
    const outputJson = JSON.stringify({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            threadId: "thr-1",
            status: "completed",
            summary: "Scanned 9 root files",
          }),
        },
      ],
    });
    const formatted = formatToolContent(`args: ${argsJson}\n\n${outputJson}`);
    expect(formatted.args).toContain('  "cli": "codex"');
    expect(formatted.args).toContain('  "title": "repo-scan"');
    expect(formatted.output).toContain('  "threadId": "thr-1"');
    expect(formatted.output).toContain('  "status": "completed"');
  });

  it("extracts plain text from MCP content envelope", () => {
    const raw = `args: {"path":"README.md"}\n\n${JSON.stringify({
      content: [{ type: "text", text: "Command exited with code 0" }],
    })}`;
    const formatted = formatToolContent(raw);
    expect(formatted.output).toBe("Command exited with code 0");
  });

  it("falls back to raw when no args prefix is present", () => {
    const formatted = formatToolContent("line 1\nline 2");
    expect(formatted).toEqual({ raw: "line 1\nline 2" });
  });
});

it("splits tool output at the first blank line and preserves internal line endings", () => {
  for (const sep of ["\n\n", "\r\n\r\n", "\r\n \t\r\n", "\n \r\n"]) {
    expect(formatToolContent("args: echo a" + sep + "alpha\r\n\r\nbeta")).toEqual({
      args: "echo a",
      output: "alpha\r\n\r\nbeta",
    });
  }
});
