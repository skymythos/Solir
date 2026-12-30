import { afterEach, describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  BootstrapResponseSchema,
  CapabilityMode,
  ClefOp,
  FRAME_KIND,
  RpcRequestSchema,
  RpcResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  toBinary,
  type StreamBlock,
} from "@solir/protocol";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import { StreamBlockRow } from "../components/conversation/StreamBlockRow";
import {
  createObjectGraph,
  blockResources,
  webActivity,
  toBlockStructuralDescriptor,
} from "@solir/stave";
import { classifyBlockRole } from "../lib/turnActivityClassify";
import { buildConversationDisplayNodes } from "../lib/turnActivityModel";
import { tokenizeMarkdownInline } from "../lib/markdownInline";
import { tokenizeCode } from "../lib/syntaxHighlight";
import { StaveProvider } from "../primitives/StaveContext";
import { FileChangeDiffCard } from "../components/FileChangeDiffCard";
import { TerminalToolCard } from "../components/TerminalToolCard";
import { ThinkingCard } from "../components/ThinkingCard";
import { TurnActivityDisclosure } from "../components/conversation/TurnActivityDisclosure";

function makeBlock(overrides: Partial<StreamBlock>): StreamBlock {
  return {
    id: overrides.id ?? "blk-1",
    sessionId: "sess-1",
    role: overrides.role ?? "assistant",
    kind: overrides.kind ?? "text",
    title: overrides.title,
    content: overrides.content ?? "",
    cli: "codex",
    streaming: overrides.streaming ?? false,
    collapsed: overrides.collapsed ?? false,
    meta: overrides.meta,
    createdAt: overrides.createdAt ?? "2026-12-13T12:00:00Z",
  };
}

afterEach(cleanup);

function createGraphWithBlocks(blocks: readonly StreamBlock[]) {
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
    link: {
      async send() {},
      onFrame() {
        return () => {};
      },
    },
    secureStorage: {
      async hasKey() {
        return false;
      },
      async setSecret() {},
      async deleteSecret() {},
    },
    trust: {
      async publicKey() {
        return "aa".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "aa".repeat(32),
          signatureHex: "bb".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };
  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: true,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };
  return createObjectGraph({
    native,
    capabilities,
    seedBlocks: { "sess-1": blocks },
  });
}

describe("turnActivityModel 5-role folding and exploration rollup", () => {
  it("auto-folds thinking, commentary, and explorations but keeps diffs visible when final_answer arrives", () => {
    const blocks: StreamBlock[] = [
      makeBlock({
        id: "u1",
        role: "user",
        kind: "text",
        content: "Fix ledger.py",
        meta: { turnId: "t1" },
      }),
      makeBlock({
        id: "th1",
        kind: "thinking",
        content: "**Checking files**",
        meta: { turnId: "t1", durationMs: 1200 },
      }),
      makeBlock({
        id: "c1",
        kind: "text",
        content: "Inspecting interval merge.",
        meta: { turnId: "t1", phase: "commentary" },
      }),
      makeBlock({
        id: "r1",
        kind: "tool_call",
        title: "ledger.py",
        meta: { turnId: "t1", toolKind: "read", filePath: "ledger.py" },
      }),
      makeBlock({
        id: "s1",
        kind: "tool_call",
        title: "rg merge",
        meta: { turnId: "t1", toolKind: "search", command: "rg merge" },
      }),
      makeBlock({
        id: "d1",
        kind: "diff",
        title: "Edited ledger.py",
        content: "-a\n+b\n",
        meta: { turnId: "t1", filePath: "ledger.py", added: 1, deleted: 1 },
      }),
      makeBlock({
        id: "f1",
        kind: "text",
        content: "Fixed the bug.",
        meta: { turnId: "t1", phase: "final_answer" },
      }),
    ];

    const nodes = buildConversationDisplayNodes(
      blocks.map(toBlockStructuralDescriptor),
      "STEPS_COMMANDS",
      false,
      { turnDurationMsByTurnId: { t1: 8400 } }
    );
    expect(nodes).toHaveLength(4);
    expect(nodes[0]).toEqual({ kind: "block", blockId: "u1", role: "bubble" });
    expect(nodes[2]).toEqual({ kind: "block", blockId: "d1", role: "keep" });
    expect(nodes[3]).toEqual({ kind: "block", blockId: "f1", role: "final" });

    const group = nodes[1];
    expect(group?.kind).toBe("activity_group");
    if (group?.kind !== "activity_group") return;
    expect(group.autoFolded).toBe(true);
    expect(group.durationMs).toBe(8400);
    const replay = buildConversationDisplayNodes(
      blocks.map(toBlockStructuralDescriptor),
      "STEPS_COMMANDS",
      false,
      {}
    );
    expect(replay[1]).toMatchObject({ kind: "activity_group", durationMs: 0 });
    expect(group.readCount).toBe(1);
    expect(group.searchCount).toBe(1);
    expect(group.items.some((item) => item.kind === "exploration_rollup")).toBe(true);
  });

  it("breaks failed tool calls out as visible keep items instead of burying them", () => {
    const blocks: StreamBlock[] = [
      makeBlock({
        id: "r1",
        kind: "tool_call",
        meta: { turnId: "t2", toolKind: "read", filePath: "a.go" },
      }),
      makeBlock({
        id: "cmd-fail",
        kind: "tool_call",
        title: "go test ./...",
        content: "FAIL",
        meta: {
          turnId: "t2",
          toolKind: "command",
          command: "go test ./...",
          hasExitCode: true,
          exitCode: 1,
          toolStatus: "failed",
        },
      }),
      makeBlock({
        id: "f2",
        kind: "text",
        content: "Tests failed.",
        meta: { turnId: "t2", phase: "final_answer" },
      }),
    ];

    const nodes = buildConversationDisplayNodes(
      blocks.map(toBlockStructuralDescriptor),
      "STEPS_COMMANDS",
      false,
      {}
    );
    const failedNode = nodes.find((n) => n.kind === "block" && n.blockId === "cmd-fail");
    expect(failedNode).toEqual({ kind: "block", blockId: "cmd-fail", role: "keep" });
  });

  it("unwraps a lone active command in STEPS_COMMANDS mode while keeping it grouped in STEPS_PROSE", () => {
    const blocks: StreamBlock[] = [
      makeBlock({
        id: "cmd-live",
        kind: "tool_call",
        streaming: true,
        meta: { turnId: "t3", toolKind: "command", command: "pytest -v" },
      }),
    ];

    const descriptors = blocks.map(toBlockStructuralDescriptor);
    const detailed = buildConversationDisplayNodes(descriptors, "STEPS_COMMANDS", true, {});
    expect(detailed).toEqual([{ kind: "block", blockId: "cmd-live", role: "work" }]);

    const prose = buildConversationDisplayNodes(descriptors, "STEPS_PROSE", true, {});
    expect(prose[0]?.kind).toBe("activity_group");
  });
});

describe("Wave 1b output cards, markdown emphasis, and syntax highlighting", () => {
  it("parses word-boundary _italic_ without breaking snake_case identifiers", () => {
    const tokens = tokenizeMarkdownInline("Check _important_ and my_snake_var here");
    expect(tokens.some((tok) => tok.type === "em" && tok.content === "important")).toBe(true);
    expect(tokens.some((tok) => tok.type === "text" && tok.text.includes("my_snake_var"))).toBe(
      true
    );
  });

  it("tokenizes keywords, strings, numbers, and comments in code fences", () => {
    const tokens = tokenizeCode(`const count = 42 // answer`, "ts").flat();
    expect(tokens.some((tok) => tok.className === "tok-keyword" && tok.text === "const")).toBe(
      true
    );
    expect(tokens.some((tok) => tok.className === "tok-number" && tok.text === "42")).toBe(true);
    expect(
      tokens.some((tok) => tok.className === "tok-comment" && tok.text.includes("answer"))
    ).toBe(true);
  });

  it("preserves multiline code across file and fence aliases", () => {
    const source = "const name = 12;\n  const value = name;\n";
    const rows = tokenizeCode(source, "src/VIEW.MTS");
    expect(rows).toEqual(tokenizeCode(source, "typescript"));
    expect(rows.map((row) => row.map((token) => token.text).join("")).join("\n")).toBe(source);
    expect(
      tokenizeCode("let x = 42", "test.swift")
        .flat()
        .some((t) => t.className === "tok-number")
    ).toBe(true);
    expect(
      tokenizeCode("# verify", "example.sh")
        .flat()
        .some((t) => t.className === "tok-comment")
    ).toBe(true);
    expect(tokenizeCode("a < b", "unknown.ext")).toEqual([[{ className: "", text: "a < b" }]]);
  });

  it("renders folded TurnActivityDisclosure, ThinkingCard markdown, TerminalToolCard, and FileChangeDiffCard guard", () => {
    const blocks: StreamBlock[] = [
      makeBlock({
        id: "th1",
        kind: "thinking",
        content: "**Plan**: update interval check",
        meta: { turnId: "t1", durationMs: 2100 },
      }),
      makeBlock({
        id: "cmd1",
        kind: "tool_call",
        title: "python3 -m unittest",
        content: "Ran 4 tests\nOK",
        meta: {
          turnId: "t1",
          toolKind: "command",
          command: "python3 -m unittest",
          hasExitCode: true,
          exitCode: 0,
          durationMs: 85,
        },
      }),
      makeBlock({
        id: "diff-big",
        kind: "diff",
        title: "Edited huge.ts",
        content: Array.from({ length: 5005 }, () => "+line").join("\n"),
        meta: { turnId: "t1", filePath: "huge.ts", toolKind: "edit", added: 5005, deleted: 0 },
      }),
    ];
    const graph = createGraphWithBlocks(blocks);
    const nodes = buildConversationDisplayNodes(
      blocks.slice(0, 2).map(toBlockStructuralDescriptor),
      "STEPS_COMMANDS",
      false,
      {
        turnDurationMsByTurnId: { t1: 3000 },
      }
    );
    const group = nodes[0];
    expect(group?.kind).toBe("activity_group");
    if (group?.kind !== "activity_group") return;

    render(
      <StaveProvider graph={graph}>
        <TurnActivityDisclosure group={group} detailMode="STEPS_COMMANDS" />
        <ThinkingCard block={blocks[0]!} />
        <TerminalToolCard block={blocks[1]!} detailMode="STEPS_PROSE" />
        <FileChangeDiffCard block={blocks[2]!} detailMode="STEPS_COMMANDS" />
      </StaveProvider>
    );

    const disclosureBtn = screen.getByRole("button", { name: /Worked for 3s/i });
    expect(disclosureBtn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(disclosureBtn);
    expect(disclosureBtn.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Ran command")).toBeTruthy();
    expect(screen.getByText(/Diff too large to preview inline/i)).toBeTruthy();
  });
});

it("keeps merge receipts, missing checks and repairs visible after review", () => {
  for (const tag of ["merged", "no-check", "run-repair"]) {
    const notice = makeBlock({ id: `blk-notice-${tag}-123`, kind: "notice" });
    expect(classifyBlockRole(toBlockStructuralDescriptor(notice))).toBe("keep");
  }
});

const tool = (id: string, toolKind: string, title: string, content = "") =>
  makeBlock({ id, kind: "tool_call", title, content, meta: { turnId: "t", toolKind } });
it("keeps apps and generated images visible, groups consecutive related calls and preserves detail on demand", ({
  onTestFinished,
}) => {
  const input = `args: {"query":"term"}\n\nMatches\n\n[{"name":"one","count":3},{"name":"two","count":4}]`;
  const blocks = [
    tool("a", "mcp", "drive/list", input),
    tool("b", "mcp", "drive/get"),
    tool("c", "mcp", "mail/get"),
    tool("d", "command", "ls"),
    tool("e", "command", "pwd"),
    tool("f", "web_search", "first search"),
    tool("g", "web_search", "next search"),
    tool("h", "mcp_app", "Open app"),
    tool("i", "image_generation", "Result image"),
  ];
  const nodes = buildConversationDisplayNodes(
    blocks.map(toBlockStructuralDescriptor),
    "STEPS_COMMANDS",
    false,
    {}
  );
  expect(nodes.slice(1)).toMatchObject([
    { role: "keep", blockId: "h" },
    { role: "keep", blockId: "i" },
  ]);
  const group = nodes[0];
  if (group?.kind !== "activity_group") throw new Error("Missing activity");
  expect(group.items).toMatchObject([
    { kind: "tool_rollup", family: "mcp", name: "drive" },
    { kind: "block", block: { id: "c" } },
    { family: "command" },
    { family: "web_search" },
  ]);
  const graph = createGraphWithBlocks(blocks);
  onTestFinished(() => graph.dispose());
  const view = render(
    <StaveProvider graph={graph}>
      <TurnActivityDisclosure group={group} detailMode="STEPS_COMMANDS" />
    </StaveProvider>
  );
  fireEvent.click(view.getByRole("button"));
  expect(view.queryByText("drive/list")).toBeNull();
  fireEvent.click(view.getByText("Used drive 2 times"));
  fireEvent.click(view.getByText("drive/list"));
  expect(view.getByRole("table").textContent).toContain("one3two4");
  expect(view.getByText(/term/u)).toBeTruthy();
  expect(view.getByText("Matches")).toBeTruthy();
  fireEvent.click(view.getByLabelText("View raw result"));
  expect(view.queryByRole("table")).toBeNull();
  expect(view.getByText(/"count":3/u)).toBeTruthy();
});
it("shares web sources with the thread, omits unsafe links and expands long lists", ({
  onTestFinished,
}) => {
  const urls = [
    "file:///tmp/file",
    "javascript:bad()",
    "https://x:y@example.org",
    ...Array.from({ length: 4 }, (_, index) => "https://example.org/item/" + index),
  ];
  const web = tool(
    "w",
    "web_search",
    "tools",
    JSON.stringify({
      action: "search",
      queries: ["tools", "tool use"],
      sources: urls.map((url) => ({ url, title: "Docs", snippet: url })),
    })
  );
  expect(webActivity(web)?.sources).toHaveLength(4);
  expect(blockResources(web).map((x) => x.value)).toEqual(["tools", ...urls.slice(3)]);
  const graph = createGraphWithBlocks([web]);
  onTestFinished(() => graph.dispose());
  const view = render(
    <StaveProvider graph={graph}>
      <StreamBlockRow blockId="w" />
    </StaveProvider>
  );
  fireEvent.click(view.getByText("tools"));
  expect(view.getAllByText("Docs")).toHaveLength(3);
  fireEvent.click(view.getByText("Show 1 more"));
  expect(view.getAllByText("Docs")).toHaveLength(4);
  expect(view.container.textContent).not.toContain("javascript");
});

async function createProcessCapableGraph(blocks: readonly StreamBlock[]) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const replyBootstrap = (reqId: string) => {
    const payload = toBinary(
      BootstrapResponseSchema,
      create(BootstrapResponseSchema, {
        sessions: [{ id: "sess-1", title: "Debug", toolId: "codex" }],
        clis: [
          {
            id: "codex",
            enabled: true,
            found: true,
            capabilities: { backgroundProcesses: CapabilityMode.NATIVE },
          },
        ],
      })
    );
    const reply = encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
      reqId,
      ok: true,
      payload,
    });
    for (const cb of listeners) cb(reply.slice().buffer);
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
    link: {
      async send(frame: ArrayBuffer) {
        const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
        for (const f of frames) {
          if (f.kind !== FRAME_KIND.RPC_REQ) continue;
          const req = decodeProtoFrame(RpcRequestSchema, f);
          if (req.op === ClefOp.SESSION_BOOTSTRAP) replyBootstrap(req.reqId);
        }
      },
      onFrame(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    },
    secureStorage: {
      async hasKey() {
        return false;
      },
      async setSecret() {},
      async deleteSecret() {},
    },
    trust: {
      async publicKey() {
        return "aa".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "aa".repeat(32),
          signatureHex: "bb".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };
  const graph = createObjectGraph({
    native,
    capabilities: {
      supportsNativeLiquidGlass: false,
      supportsLocalPty: true,
      supportsFilePicker: false,
      supportsP2PDirect: false,
      supportsSystemKeychain: false,
      prefersReducedTransparency: false,
      prefersReducedMotion: false,
      viewportClass: "wide",
    },
    seedBlocks: { "sess-1": blocks },
  });
  await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
  return graph;
}

it("exposes tooltips on all terminal header icons and displays full command and error output", async ({
  onTestFinished,
}) => {
  const longCommand =
    "/bin/zsh -lc 'for f in */README.md; do echo ==== $f; head -14 \"$f\" | cat; done'";
  const longError = Array.from(
    { length: 14 },
    (_, idx) => `zsh:${idx + 1}: ==== command or path segment failed`
  ).join("\n");
  const failedBlock = makeBlock({
    id: "blk-tool-err-1",
    kind: "tool_call",
    title: longCommand,
    content: longError,
    meta: {
      turnId: "t-err",
      toolKind: "command",
      command: longCommand,
      hasExitCode: true,
      exitCode: 1,
      durationMs: 12,
      toolStatus: "failed",
    },
  });
  const commandOnlyBlock = makeBlock({
    id: "blk-tool-cmd-only",
    kind: "tool_call",
    title: longCommand,
    content: "",
    meta: {
      turnId: "t-err",
      toolKind: "command",
      command: longCommand,
      hasExitCode: true,
      exitCode: 0,
      durationMs: 4,
    },
  });

  const graph = await createProcessCapableGraph([failedBlock, commandOnlyBlock]);
  onTestFinished(() => graph.dispose());

  const view = render(
    <StaveProvider graph={graph}>
      <TerminalToolCard block={failedBlock} detailMode="STEPS_COMMANDS" />
      <TerminalToolCard block={commandOnlyBlock} detailMode="STEPS_COMMANDS" />
    </StaveProvider>
  );

  const failedCard = view.getByTestId("solir-terminal-tool-blk-tool-err-1");
  const headlineSpan = failedCard.querySelector("button span.font-mono");
  expect(headlineSpan?.textContent).toBe(longCommand);
  expect(headlineSpan?.className).toContain("whitespace-pre-wrap");
  expect(headlineSpan?.className).not.toContain("truncate");

  const outputWrapper = failedCard.querySelector("pre")?.parentElement;
  expect(outputWrapper?.className).toContain("max-h-64");
  expect(outputWrapper?.className).not.toContain("flex-col-reverse");

  fireEvent.click(view.getByRole("button", { name: "Show full output" }));
  expect(outputWrapper?.className).not.toContain("max-h-64");
  expect(view.getByRole("button", { name: "Collapse output" })).toBeTruthy();

  expect(view.getAllByRole("button", { name: "Background processes" }).length).toBeGreaterThan(0);
  const copyCmdBtn = view.getAllByRole("button", { name: "Copy command" })[0]!;
  expect(view.getByRole("button", { name: "Copy output" })).toBeTruthy();
  const collapseBtn = view.getByRole("button", { name: "Collapse details" });

  fireEvent.focus(copyCmdBtn);
  expect(await screen.findByRole("tooltip")).toBeTruthy();
  fireEvent.blur(copyCmdBtn);

  fireEvent.click(collapseBtn);
  expect(headlineSpan?.className).toContain("truncate");

  const expandButtons = view.getAllByRole("button", { name: "Expand details" });
  expect(expandButtons).toHaveLength(2);
  fireEvent.click(expandButtons[1]!);

  const cmdOnlyCard = view.getByTestId("solir-terminal-tool-blk-tool-cmd-only");
  const cmdOnlyHeadline = cmdOnlyCard.querySelector("button span.font-mono");
  expect(cmdOnlyHeadline?.className).toContain("whitespace-pre-wrap");
});

function commandResult(id: string, command: string, exitCode: number, content: string) {
  return makeBlock({
    id,
    kind: "tool_call",
    content,
    meta: {
      turnId: "inspect",
      command,
      toolKind: "command",
      hasExitCode: true,
      exitCode,
      isError: exitCode !== 0,
    },
  });
}

function inspectionNodes(blocks: StreamBlock[], status: string, runId = "inspect") {
  return buildConversationDisplayNodes(
    blocks.map(toBlockStructuralDescriptor),
    "STEPS_COMMANDS",
    status === "running",
    { blocksById: Object.fromEntries(blocks.map((b) => [b.id, b])), latestRun: { runId, status } }
  );
}

function searchResult(id: string, command: string, exitCode: number, content: string) {
  const block = commandResult(id, command, exitCode, content);
  return { ...block, meta: { ...block.meta, toolKind: "search" } };
}

const missed = searchResult("miss", "/bin/zsh -lc 'rg setup docs'", 1, "");
const badHeading = commandResult("bad", "echo ==== file", 1, "zsh:1: === not found");
const retryRead = commandResult("retry", "head README.md", 0, "Setup");
const finalReply = makeBlock({
  id: "answer",
  meta: { turnId: "inspect", phase: "final_answer" },
  content: "See README.md",
});

it("separates a clean search miss from failed commands and retains both raw results", ({
  onTestFinished,
}) => {
  const blocks = [missed, badHeading, retryRead, finalReply];
  const group = inspectionNodes(blocks, "done")[0];
  if (group?.kind !== "activity_group") throw new Error("Missing step group");
  expect(group).toMatchObject({
    failedCount: 1,
    emptySearch: true,
    autoFolded: true,
    rawBlockIds: ["miss", "bad", "retry"],
  });
  const graph = createGraphWithBlocks(blocks);
  onTestFinished(() => graph.dispose());
  const view = render(
    <StaveProvider graph={graph}>
      <TurnActivityDisclosure group={group} detailMode="STEPS_COMMANDS" />
    </StaveProvider>
  );
  fireEvent.click(view.getByText("1 failed"));
  const miss = view.getByTestId("solir-terminal-tool-miss");
  expect(miss.textContent).toContain("No matches");
  expect(miss.className).not.toContain("destructive");
  expect(view.queryByText(badHeading.content)).toBeNull();
  expect(view.getByText("Exit 1")).toBeTruthy();
  fireEvent.click(view.getByText("echo ==== file"));
  expect(view.getByText(badHeading.content)).toBeTruthy();
  fireEvent.click(view.getByText(missed.meta?.command ?? ""));
  expect(miss.textContent).toContain("Exit 1");
  expect(miss.querySelector(".text-destructive")).toBeNull();
});

it("keeps terminal failures visible on stop, stale run, and unsuccessful attempts", () => {
  expect(inspectionNodes([badHeading], "running")[0]).toMatchObject({ role: "work" });
  expect(inspectionNodes([badHeading], "running", "other")[0]).toMatchObject({ role: "keep" });
  expect(inspectionNodes([badHeading, finalReply], "done")[0]).toMatchObject({ role: "keep" });
  for (const status of ["failed", "stopped", "interrupted", "unknown"]) {
    expect(inspectionNodes([badHeading, retryRead, finalReply], status)[0]).toMatchObject({
      role: "keep",
    });
  }
});

it("does not classify a compound search, diagnostic or unrelated exit as no matches", () => {
  for (const command of [
    searchResult("pipeline", "rg x | grep y", 1, ""),
    searchResult("message", "rg x", 1, "invalid input"),
    searchResult("code", "rg x", 2, ""),
    commandResult("test", "go test", 1, ""),
  ]) {
    expect(inspectionNodes([command], "done")[0]).toMatchObject({ role: "keep" });
  }
});

it("keeps denials outside steps even when later commands succeed", () => {
  const denied = { ...missed, meta: { ...missed.meta, toolStatus: "declined" } };
  for (const block of [
    denied,
    { ...badHeading, content: "cat: Permission denied" },
    { ...badHeading, content: "Sandbox blocked this operation" },
  ]) {
    expect(inspectionNodes([block, retryRead, finalReply], "running")[0]).toMatchObject({
      role: "keep",
    });
    expect(inspectionNodes([block, retryRead, finalReply], "done")[0]).toMatchObject({
      role: "keep",
    });
  }
});
