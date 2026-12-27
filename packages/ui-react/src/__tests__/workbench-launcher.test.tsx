import { describe, expect, it } from "vite-plus/test";
import type { BlockStructuralDescriptor, WorkspaceFileNode } from "@solir/protocol";
import type { WorkspaceTabDescriptor } from "@solir/stave";
import {
  browserUrl,
  searchLauncher,
  suggestedFiles,
  type LauncherContext,
} from "../components/workbench/newTabHelpers";
import { sideChatLabels } from "../components/workbench/sideChatLabels";
import { workspaceLabel, workbenchTools } from "../components/workbench/workbenchTools";

function file(path: string): WorkspaceFileNode {
  return { path, name: path.split("/").at(-1) ?? path, kind: "file", size: 12 };
}

function fileTab(path: string): WorkspaceTabDescriptor {
  return {
    id: "view:" + path,
    kind: "files",
    title: path.split("/").at(-1) ?? path,
    targetId: path,
    order: 0,
  };
}

function block(filePath: string, toolKind = "write"): BlockStructuralDescriptor {
  return {
    id: filePath,
    role: "assistant",
    kind: "tool_call",
    filePath,
    toolKind,
    streaming: false,
    isError: false,
  };
}

const ctx: LauncherContext = {
  tools: [],
  locale: "en-US",
  tabs: [],
  nativeTitles: new Map([["diff", "Diff"]]),
  browsers: [],
  browser: true,
  files: ["src/App.tsx.bak", "src/App.tsx", "src/MyApp.tsx", "README.md"].map(file),
  closed: [],
  diffs: [],
  blocks: [],
  dir: "/repo",
  t: (key) => key,
};

describe("Workspace launcher search", () => {
  it("ranks exact file names before partial matches and URL guesses, but reuses open files", () => {
    const tabs = [fileTab("src/App.tsx.bak")];
    const matches = searchLauncher({ ...ctx, tabs }, " app.TSX ");
    expect(matches[0]?.target).toEqual({ kind: "file", path: "src/App.tsx" });
    expect(matches[1]?.target).toEqual({ kind: "tab", tabId: tabs[0]?.id });
    expect(matches.some((r) => r.target.kind === "url")).toBe(false);
    expect(searchLauncher(ctx, "https://example.org/App.tsx")[0]?.id).toBe("navigate");
    const active = { ...fileTab("src/App.tsx"), customTitle: "Entry" };
    const open = searchLauncher({ ...ctx, tabs: [...tabs, active] }, "App.tsx");
    expect(open[0]?.target).toEqual({ kind: "tab", tabId: active.id });
    expect(open.filter((r) => r.title === "App.tsx")).toHaveLength(0);
    expect(searchLauncher({ ...ctx, tabs: [active] }, "entry")[0]?.title).toBe("Entry");
  });

  it("matches available tools at word boundaries and prefers an open singleton", () => {
    const tools = workbenchTools(ctx.t, true, true, []).map((tool) => ({
      ...tool,
      label: { sidechat: "Side chat", browser: "Browser", diff: "Changes" }[tool.id] ?? tool.id,
    }));
    const host = { ...ctx, tools };
    expect(searchLauncher(host, "chat")[0]?.id).toBe("action:sidechat");
    expect(searchLauncher(host, "hat").some((row) => row.target.kind === "tool")).toBe(false);
    expect(searchLauncher(host, "diff")[0]?.id).toBe("action:diff");
    const changes = { kind: "diff", id: "review", order: 0, title: "Changes" };
    const opened = searchLauncher({ ...host, tabs: [changes] }, "changes");
    expect(opened[0]?.id).toBe("tab:review");
    expect(opened.some((row) => row.id === "action:diff")).toBe(false);
    expect(searchLauncher(host, "www.example.com")[0]?.id).toBe("navigate");
    expect(searchLauncher(host, "https://example.com")[0]?.id).toBe("navigate");
  });

  it("filters directories and duplicate files and limits the search list", () => {
    const files = Array.from({ length: 12 }, (_, i) => file("src/app" + i + ".tsx"));
    const matches = searchLauncher(
      {
        ...ctx,
        files: [{ ...file("app"), kind: "directory" }, ...files, ...files],
        browser: false,
      },
      "app"
    );
    expect(matches).toHaveLength(6);
    expect(new Set(matches.map((r) => r.id)).size).toBe(6);
    expect(matches[0]?.id).toBe("file:src/app0.tsx");
  });

  it("offers only valid addresses and makes web searches distinct from opening URLs", () => {
    expect(browserUrl("localhost:5173/preview")).toBe("http://localhost:5173/preview");
    expect(browserUrl("[::1]:3000")).toBe("http://[::1]:3000/");
    expect(browserUrl("docs.example.org")).toBe("https://docs.example.org/");
    for (const text of [
      "file:///etc/hosts",
      "javascript:alert(1)",
      "data:text/html,hidden",
      "https://name:pass@example.com",
      "http://localhost:99999",
      "/workspace/app",
      "../private.ts",
      "src/missing.ts",
    ]) {
      expect(searchLauncher(ctx, text)).toEqual([]);
    }
    expect(searchLauncher({ ...ctx, browser: false }, "example.com")).toHaveLength(0);
    expect(searchLauncher(ctx, "scope & focus")).toMatchObject([
      {
        id: "search",
        target: { kind: "url", url: "https://www.google.com/search?q=scope%20%26%20focus" },
      },
    ]);
  });

  it("offers recent and suggested files only when present in the active workspace", () => {
    const closed = ["README.md", "src/App.tsx", "elsewhere.ts", "README.md"].map(fileTab);
    expect(searchLauncher({ ...ctx, closed }, "").map((r) => r.id)).toEqual([
      "file:README.md",
      "file:src/App.tsx",
    ]);
    const blocks = [
      block("/repo/src/App.tsx"),
      block("./README.md"),
      block("gone.ts"),
      block("src/App.tsx.bak", "delete"),
      { ...block("src/App.tsx.bak"), streaming: true },
      { ...block("src/App.tsx.bak"), isError: true },
    ];
    const diffs = ["src/MyApp.tsx", "src/App.tsx", "/other/file"].map((path) => ({
      path,
      added: 1,
      deleted: 0,
      patch: "",
    }));
    expect(suggestedFiles({ ...ctx, blocks, diffs }).map((r) => r.id)).toEqual([
      "file:README.md",
      "file:src/App.tsx",
      "file:src/MyApp.tsx",
    ]);
  });

  it("uses live capabilities and gives sibling tools distinct titles", () => {
    const review = { kind: "diff", id: "review", title: "Changes", order: 0 };
    expect(searchLauncher({ ...ctx, tabs: [review] }, "diff")[0]?.id).toBe("tab:review");
    const host = workbenchTools(ctx.t, true, true, []);
    expect(host.map((t) => t.id)).toContain("terminal");
    const local = workbenchTools(ctx.t, false, false, []);
    expect(local.some((t) => ["browser", "terminal"].includes(t.kind))).toBe(false);
    const first = { id: "one", kind: "terminal", title: "terminal", order: 0 };
    const second = { ...first, id: "two", order: 1 };
    expect(workspaceLabel(second, { ...ctx, tabs: [first, second] })).toBe("tabs.terminal 2");
    expect(
      workspaceLabel({ ...first, customTitle: "Build" }, { ...ctx, tabs: [first, second] })
    ).toBe("Build");
  });
});

it("shares side chat titles across search, overflow and open tabs without renumbering on drag", () => {
  const chats = ["a", "b", "c", "d"].map((id, i) => ({
    id,
    title: "New Chat",
    updatedAt: "2026-12-24T11:01:0" + i + "Z",
  }));
  const tabs: WorkspaceTabDescriptor[] = chats.map((chat, order) => ({
    id: chat.id,
    targetId: chat.id,
    title: "sidechat",
    kind: "sidechat",
    order,
  }));
  const titled = tabs.map((tab) => {
    if (tab.id === "c") return { ...tab, customTitle: "Side chat 2" };
    if (tab.id === "d") return { ...tab, customTitle: "Design notes" };
    return tab;
  });
  const labels = sideChatLabels(chats.toReversed(), titled.toReversed(), (key, vars) => {
    if (key === "tabs.sideChat") return "Side chat";
    return "Side chat " + vars?.["index"];
  });
  expect(
    titled.map((tab) => workspaceLabel(tab, { ...ctx, tabs: titled, sideChatLabels: labels }))
  ).toEqual(["Side chat", "Side chat 3", "Side chat 2", "Design notes"]);
  const matches = searchLauncher({ ...ctx, tabs: titled, sideChatLabels: labels }, "Design");
  expect(matches[0]?.target).toEqual({ kind: "tab", tabId: "d" });
});
