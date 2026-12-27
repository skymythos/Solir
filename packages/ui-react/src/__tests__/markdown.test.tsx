import { describe, expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { createSolirI18n, SOLIR_I18N_RESOURCES } from "@solir/i18n";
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
                    mainSessionId: "sess-loop-main",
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
  const labels = SOLIR_I18N_RESOURCES["zh-CN"].native;
  const files = labels["workbench.tabFiles"];
  const detail = labels["workbench.tabApprovals"];
  it("renders GFM tables with headers, rows, alignment, and inline code cells", () => {
    const sample = [
      "Easy Filebeat is a Go log collector.",
      "",
      `| ${files} | Purpose |`,
      "| --- | :--- |",
      "| `harvester.go` | **" + detail + "** |",
      "| `reader.go` | Read one line at a time |",
    ].join("\n");

    const html = renderStaticMarkdown(sample);
    expect(html).toContain("<table");
    expect(html).toContain("<th");
    expect(html).toContain(files);
    expect(html).toContain("<code");
    expect(html).toContain("harvester.go");
    expect(html).toContain("<strong");
    expect(html).toContain(detail);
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
    expect(html).toContain("<h2");
    expect(html).toContain("Summary</h2>");
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html).toContain("<del");
    expect(html).toContain("Deprecated step");
    expect(html.replace(/<[^>]+>/g, "")).toContain("fmt.Println");
  });

  it("keeps literal directory names in runtime file links", () => {
    const path = "src/__tests__/_shared_/diff-patch.test.ts";
    const html = renderStaticMarkdown(`[${path}](${path}#L24) __review__`);
    expect(html).toContain(">src/__tests__/_shared_/</bdi>");
    expect(html).toContain(">diff-patch.test.ts</span>");
    expect(html).toContain(">:L24</span>");
    expect(html).not.toContain("<strong>tests</strong>");
    expect(html).toContain(`title="${path}#L24"`);
    expect(html).toContain(">review</strong>");
  });

  it("renders file://, conversation://, solir://artifact/, and https:// links cleanly without raw scheme clutter", () => {
    const sample = [
      "Console ([runs.js](file:///Users/demo/LoopForge/web/app/runs.js) 3,536 lines, [README.md](file:///Users/demo/LoopForge/README.md#L1-L20)).",
      "Thread [Project Architecture Analyst](conversation://62f89edb-4f57-4889-86b6-e561e836eb9c) produced [reports/audit.md](solir://artifact/reports/audit.md).",
      "See [CommonMark](https://spec.commonmark.org) and [XSS](javascript:alert(1)).",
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
      "1. **`LoopForge` " +
        detail +
        "**" +
        files +
        " **[runs.js](file:///repo/runs.js)**, [`App.jsx`](file:///repo/App.jsx)",
      `   ${detail}`,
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
    expect(html).toContain(detail);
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
        <MarkdownContent content="Review [runs.js](file:///Users/demo/LoopForge/web/app/runs.js)." />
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

  it.each(["web/app/runs.js:55", "runs.js:55:3", "/Users/demo/LoopForge/runs.js:55"])(
    "opens the line in a Codex location %s",
    async (target) => {
      const { graph, readPaths } = makeMarkdownFileTestGraph();
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-loop" });
      const view = render(
        <StaveProvider graph={graph}>
          <MarkdownContent content={"[test](" + target + ")"} />
        </StaveProvider>
      );
      const button = view.getByRole("button", { name: /test.*:L55/ });
      fireEvent.click(button);
      await waitFor(() => {
        const state = graph.getState();
        expect(readPaths).toContain(target.split(":")[0]?.replace("/Users/demo/LoopForge/", ""));
        expect(state.documents.get(state.activeWorkspaceTabId)?.highlightLine).toBe(55);
      });
      cleanup();
      graph.dispose();
    }
  );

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
