import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createSolirI18n } from "@solir/i18n";
import {
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  ReadFileRequestSchema,
  ReadFileResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { MarkdownContent } from "../components/MarkdownContent";
import { StaveProvider } from "../primitives/StaveContext";

function renderStaticMarkdown(content: string): string {
  const i18n = createSolirI18n("en-US");
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <MarkdownContent content={content} />
    </I18nextProvider>
  );
}

function makeMarkdownFileTestGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const readPaths: string[] = [];
  const emit = (bytes: Uint8Array) => {
    const ab = bytes.slice().buffer;
    for (const cb of listeners) cb(ab);
  };
  const replyOk = (reqId: string, payload: Uint8Array) => {
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        if (req.op === ClefOp.SESSION_BOOTSTRAP) {
          replyOk(
            req.reqId,
            toBinary(
              BootstrapResponseSchema,
              create(BootstrapResponseSchema, {
                projects: [
                  {
                    id: "proj-loop",
                    name: "LoopForge",
                    dir: "/Users/demo/LoopForge",
                    dirs: ["/Users/demo/LoopForge"],
                    branch: "main",
                    coordinatorTool: "agy",
                    isGitRepo: true,
                    archived: false,
                  },
                ],
                sessions: [
                  {
                    id: "sess-loop-main",
                    title: "Main Chat",
                    projectId: "proj-loop",
                    toolId: "agy",
                    pendingApproval: false,
                    updatedAt: "2026-12-11T10:00:00Z",
                  },
                  {
                    id: "sess-thread-42",
                    title: "LoopForge Audit",
                    projectId: "proj-loop",
                    parentSessionId: "sess-loop-main",
                    worktreeMode: "worktree",
                    branch: "solir/loopforge-42",
                    toolId: "agy",
                    pendingApproval: false,
                    updatedAt: "2026-12-11T10:05:00Z",
                  },
                ],
              })
            )
          );
        } else if (req.op === ClefOp.PROJECT_READ_FILE) {
          const body = fromBinary(ReadFileRequestSchema, req.payload);
          readPaths.push(body.relPath);
          replyOk(
            req.reqId,
            toBinary(
              ReadFileResponseSchema,
              create(ReadFileResponseSchema, {
                relPath: body.relPath,
                content: "export const ok = true;",
                revision: "rev-1",
              })
            )
          );
        } else {
          replyOk(req.reqId, new Uint8Array(0));
        }
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  const native: NativeModules = {
    cache: {
      async get() {
        return null;
      },
      async put() {},
      async evict() {},
    },
    storage: { getString: () => null, setString() {}, remove() {} },
    hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
    link,
    secureStorage: {
      async hasKey() {
        return false;
      },
      async setSecret() {},
      async deleteSecret() {},
    },
    trust: {
      async publicKey() {
        return "00".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "00".repeat(32),
          signatureHex: "22".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: true,
    supportsLocalPty: true,
    supportsFilePicker: true,
    supportsP2PDirect: true,
    supportsSystemKeychain: true,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return { graph: createObjectGraph({ native, capabilities }), readPaths };
}

describe("MarkdownContent GFM & link rendering", () => {
  it("renders GFM tables with headers, rows, alignment, and inline code cells", () => {
    const sample = [
      "Easy Filebeat 是一个轻量级 Go 日志采集库。",
      "",
      "| 根目录文件 | 主要职责 |",
      "| --- | :--- |",
      "| `harvester.go` | 发现和切换日志文件，**持续**读取 |",
      "| `reader.go` | 逐行读取日志 |",
    ].join("\n");

    const html = renderStaticMarkdown(sample);
    expect(html).toContain("<table");
    expect(html).toContain("<th");
    expect(html).toContain("根目录文件");
    expect(html).toContain("<code");
    expect(html).toContain("harvester.go");
    expect(html).toContain("<strong");
    expect(html).toContain("持续");
  });

  it("renders headings, strikethrough, task lists, and code fences without blank-line gaps", () => {
    const sample = [
      "## Summary",
      "- [x] Verify `repo-scan`",
      "- [ ] ~~Deprecated step~~",
      "```go",
      'fmt.Println("ok")',
      "```",
    ].join("\n");

    const html = renderStaticMarkdown(sample);
    expect(html).toContain("Summary");
    expect(html).toContain("<del");
    expect(html).toContain("Deprecated step");
    expect(html.replace(/<[^>]+>/g, "")).toContain("fmt.Println");
  });

  it("renders file://, conversation://, solir://artifact/, and https:// links cleanly without raw scheme clutter", () => {
    const sample = [
      "管理台（[runs.js](file:///Users/demo/LoopForge/web/app/runs.js) 3,536 行，[README.md](file:///Users/demo/LoopForge/README.md#L1-L20)）。",
      "线程 [Project Architecture Analyst](conversation://62f89edb-4f57-4889-86b6-e561e836eb9c) 产出了 [reports/audit.md](solir://artifact/reports/audit.md)。",
      "参考 [CommonMark](https://spec.commonmark.org) 与 [XSS](javascript:alert(1))。",
    ].join("\n");

    const html = renderStaticMarkdown(sample);
    expect(html).toContain(">runs.js<");
    expect(html).toContain('title="/Users/demo/LoopForge/web/app/runs.js"');
    expect(html).toContain('title="/Users/demo/LoopForge/README.md#L1-L20"');
    expect(html).toContain("Project Architecture Analyst");
    expect(html).toContain("reports/audit.md");
    expect(html).toContain('href="https://spec.commonmark.org"');
    expect(html).not.toContain("file:///");
    expect(html).not.toContain("conversation://");
    expect(html).not.toContain("solir://");
    expect(html).not.toContain("javascript:");
  });

  it("renders nested bold/code/links, multi-backtick c++ fences, and indented list continuations", () => {
    const sample = [
      "1. **`LoopForge` 核心**与 **[runs.js](file:///repo/runs.js)**、[`App.jsx`](file:///repo/App.jsx)",
      "   这是同一条列表项的缩进续行内容。",
      "````c++",
      "```inner",
      "int main() { return 0; }",
      "````",
    ].join("\n");

    const html = renderStaticMarkdown(sample);
    expect(html).toContain("<strong");
    expect(html).toContain("<code");
    expect(html).toContain("LoopForge");
    expect(html).toContain("runs.js");
    expect(html).toContain("App.jsx");
    expect(html).toContain("这是同一条列表项的缩进续行内容。");
    expect(html).toContain("c++");
    expect(html).toContain("```inner");
    expect(html).not.toContain("file:///repo/");
  });

  it("dispatches project.readFile in Workbench when clicking an intra-project file:// link", async () => {
    const { graph, readPaths } = makeMarkdownFileTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-loop" });

    const view = render(
      <StaveProvider graph={graph}>
        <MarkdownContent content="查看 [runs.js](file:///Users/demo/LoopForge/web/app/runs.js) 逻辑。" />
      </StaveProvider>
    );

    fireEvent.click(view.getByRole("button", { name: "runs.js" }));
    await waitFor(() => {
      expect(readPaths).toContain("web/app/runs.js");
      expect(graph.getState().workbenchOpen).toBe(true);
      expect(graph.getState().workbenchTab).toBe("files");
    });

    cleanup();
    graph.dispose();
  });

  it("renders solir://thread/ links cleanly without raw scheme clutter", () => {
    const html = renderStaticMarkdown(
      "See [Analysis Thread](solir://thread/sess-1797005482884063000) for details."
    );
    expect(html).toContain("Analysis Thread");
    expect(html).not.toContain("solir://");
  });

  it("jumps to the target thread when clicking solir://thread/, inline code sess-*, or bare sess-* shortcuts", async () => {
    const { graph } = makeMarkdownFileTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-loop" });
    expect(graph.getState().activeSessionId).toBe("sess-loop-main");

    const view = render(
      <StaveProvider graph={graph}>
        <MarkdownContent
          content={[
            "Open [LoopForge Audit](solir://thread/sess-thread-42).",
            "Inspect `sess-thread-42` or bare sess-thread-42 and unknown `sess-unknown-999999`.",
          ].join("\n")}
        />
      </StaveProvider>
    );

    const buttons = view.getAllByRole("button");
    expect(buttons).toHaveLength(3);
    for (const btn of buttons) {
      await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-loop-main" });
      expect(graph.getState().activeSessionId).toBe("sess-loop-main");
      fireEvent.click(btn);
      await waitFor(() => {
        expect(graph.getState().activeSessionId).toBe("sess-thread-42");
      });
    }

    const unknownCode = view.getByText("sess-unknown-999999");
    expect(unknownCode.tagName).toBe("CODE");

    cleanup();
    graph.dispose();
  });
});
