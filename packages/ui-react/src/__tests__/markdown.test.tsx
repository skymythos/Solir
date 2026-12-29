import { describe, expect, it, vi } from "vite-plus/test";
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

let mockMermaidPrimaryColor = "#f6f6f7";

vi.mock("mermaid", () => ({
  default: {
    initialize(cfg: { themeVariables?: { primaryColor?: string } }) {
      mockMermaidPrimaryColor = cfg.themeVariables?.primaryColor ?? "#f6f6f7";
    },
    async parse(code: string) {
      if (code.includes("???")) return false;
      return { diagramType: "flowchart-v2" };
    },
    async render(id: string, code: string) {
      const scratch = document.createElement("div");
      scratch.id = `d${id}`;
      document.body.appendChild(scratch);
      if (code.includes("???")) throw new Error("Parse error");
      const escaped = code.replace(/[<>&]/g, " ");
      return {
        svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 120"><rect fill="${mockMermaidPrimaryColor}" width="320" height="120"/><foreignObject width="300" height="80"><div xmlns="http://www.w3.org/1999/xhtml"><span>Line1<br>${escaped}</span></div></foreignObject></svg>`,
      };
    },
  },
}));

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

  it("keeps unclosed streaming mermaid and svg fences as plain code cards until closed", () => {
    const i18n = createSolirI18n("en-US");
    const streamingMermaid = ["```mermaid", "flowchart TB", "  Admin --> CP"].join("\n");
    const view = render(
      <I18nextProvider i18n={i18n}>
        <MarkdownContent content={streamingMermaid} />
      </I18nextProvider>
    );

    expect(view.queryByTestId("solir-diagram-card")).toBeNull();
    expect(view.getByText("mermaid")).toBeTruthy();

    view.rerender(
      <I18nextProvider i18n={i18n}>
        <MarkdownContent content={`${streamingMermaid}\n\`\`\``} />
      </I18nextProvider>
    );

    expect(view.getByTestId("solir-diagram-card")).toBeTruthy();
    cleanup();
  });

  it("sanitizes closed svg fences, toggles Diagram/Code mode, and supports zoom dialog", async () => {
    const i18n = createSolirI18n("en-US");
    const sampleSvg = [
      "```svg",
      '<svg viewBox="0 0 320 120">',
      "  <script>window.__xss = true;</script>",
      '  <rect x="8" y="8" width="304" height="104" rx="12" onclick="alert(1)" />',
      '  <image href="https://tracker.example/beacon.png" width="10" height="10" />',
      '  <text x="24" y="64">pole-control-plane</text>',
      "</svg>",
      "```",
    ].join("\n");

    const view = render(
      <I18nextProvider i18n={i18n}>
        <MarkdownContent content={sampleSvg} />
      </I18nextProvider>
    );

    const svgContainer = view.getByTestId("solir-svg-diagram");
    const img = svgContainer.querySelector("img");
    expect(img).toBeTruthy();
    const src = img?.getAttribute("src") ?? "";
    expect(src.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
    const decoded = decodeURIComponent(src.slice("data:image/svg+xml;charset=utf-8,".length));
    expect(decoded).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(decoded).toContain('width="320"');
    expect(decoded).toContain('height="120"');
    expect(decoded).toContain("pole-control-plane");
    expect(decoded).not.toContain("<script");
    expect(decoded).not.toContain("onclick");
    expect(decoded).not.toContain("tracker.example");

    fireEvent.click(view.getByRole("button", { name: "Code" }));
    expect(view.queryByTestId("solir-svg-diagram")).toBeNull();
    await waitFor(() => {
      expect(view.getByTestId("solir-diagram-card").textContent).toContain("pole-control-plane");
    });

    fireEvent.click(view.getByRole("button", { name: "Diagram" }));
    expect(view.getByTestId("solir-svg-diagram")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Expand diagram" }));
    expect(view.getByTestId("solir-diagram-zoom-stage")).toBeTruthy();
    expect(view.getByRole("button", { name: "Reset zoom" }).textContent).toBe("100%");
    fireEvent.click(view.getByRole("button", { name: "Zoom in" }));
    expect(view.getByRole("button", { name: "Reset zoom" }).textContent).toBe("125%");
    fireEvent.click(view.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(view.queryByTestId("solir-diagram-zoom-stage")).toBeNull();
    });

    cleanup();
  });

  it("falls back cleanly to source view when an svg fence has malformed XML", () => {
    const i18n = createSolirI18n("en-US");
    const brokenSvg = ["```svg", "<svg><g><rect></svg>", "```"].join("\n");

    const view = render(
      <I18nextProvider i18n={i18n}>
        <MarkdownContent content={brokenSvg} />
      </I18nextProvider>
    );

    expect(view.queryByTestId("solir-svg-diagram")).toBeNull();
    expect(view.getByTestId("solir-diagram-fallback-badge").textContent).toBe("Syntax fallback");
    cleanup();
  });

  it("renders closed mermaid and mmd fences, follows theme changes, and falls back on syntax error", async () => {
    const proto = SVGElement.prototype as SVGElement & { getBBox?: () => DOMRect };
    const prevGetBBox = proto.getBBox;
    proto.getBBox = () =>
      ({
        x: 0,
        y: 0,
        width: 140,
        height: 40,
        top: 0,
        right: 140,
        bottom: 40,
        left: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    document.documentElement.dataset.theme = "light";

    try {
      const i18n = createSolirI18n("en-US");
      const opsLabel = SOLIR_I18N_RESOURCES["zh-CN"].native["workbench.tabFiles"];
      const sample = [
        "```mermaid",
        "flowchart TB",
        `  Admin[${opsLabel}<br>Dev] --> CP`,
        "  subgraph CP[Control Plane pole-control-plane]",
        "    Registry[Service Registry]",
        "  end",
        "```",
        "",
        "```mmd",
        "flowchart LR",
        "  SDK --> Sidecar[pole-sidecar]",
        "```",
      ].join("\n");

      const view = render(
        <I18nextProvider i18n={i18n}>
          <MarkdownContent content={sample} />
        </I18nextProvider>
      );

      await waitFor(
        () => {
          const diagrams = view.getAllByTestId("solir-mermaid-diagram");
          expect(diagrams).toHaveLength(2);
          expect(diagrams[0]?.querySelector("svg")).toBeTruthy();
          expect(diagrams[1]?.querySelector("svg")).toBeTruthy();
        },
        { timeout: 8000 }
      );
      const renderedHtml = view.container.innerHTML;
      expect(renderedHtml).toContain("pole-control-plane");
      expect(renderedHtml).toContain("pole-sidecar");
      expect(renderedHtml).toContain("#f6f6f7");

      document.documentElement.dataset.theme = "dark";
      await waitFor(
        () => {
          expect(view.container.innerHTML).toContain("#2a2a2d");
        },
        { timeout: 5000 }
      );

      const invalidMermaid = ["```mermaid", "flowchart TB", "  A --> --> ???", "```"].join("\n");
      view.rerender(
        <I18nextProvider i18n={i18n}>
          <MarkdownContent content={invalidMermaid} />
        </I18nextProvider>
      );

      await waitFor(
        () => {
          expect(view.getByTestId("solir-diagram-fallback-badge")).toBeTruthy();
        },
        { timeout: 5000 }
      );
      expect(view.getByTestId("solir-mermaid-fallback")).toBeTruthy();
      expect(document.querySelector('[id^="dsolir-mermaid-"]')).toBeNull();
    } finally {
      delete document.documentElement.dataset.theme;
      if (prevGetBBox) proto.getBBox = prevGetBBox;
      else delete proto.getBBox;
      cleanup();
    }
  });

  it("preserves nested mermaid fences inside 4-backtick outer markdown blocks as literal code", () => {
    const sample = ["````markdown", "```mermaid", "flowchart LR", "  A --> B", "```", "````"].join(
      "\n"
    );

    const html = renderStaticMarkdown(sample);
    expect(html).not.toContain('data-testid="solir-diagram-card"');
    expect(html).toContain("markdown");
    expect(html).toContain("flowchart LR");
  });
});
