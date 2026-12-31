import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ExternalLink } from "lucide-react";
import type { SessionSummary } from "@solir/protocol";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
} from "../components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../components/ui/context-menu";
import { ThreadMenuItems } from "../components/ThreadMenuItems";
import { NewConversation, SidebarNavigation } from "../components/sidebar/SidebarNavigation";

const dispatch = vi.fn();
const state = {
  activeTab: "chat",
  transcript: null as { id: string; delivering: boolean } | null,
  streamingBySession: {} as Record<string, boolean>,
};
const graph = {
  desktop: {
    detachTab: vi.fn(),
    file: { saveCopy: vi.fn() },
  },
};

vi.mock("../primitives/StaveContext", () => ({
  useDispatch: () => dispatch,
  useSlice: (read: (s: typeof state) => unknown) => read(state),
  useStaveGraph: () => graph,
}));

vi.mock("../i18n", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(() => {
  cleanup();
  state.transcript = null;
  state.streamingBySession = {};
  dispatch.mockReset();
});

const sampleSession: SessionSummary = {
  id: "sess-1",
  title: "Sample Thread",
  cli: "codex",
  model: "gpt-5",
  effort: "high",
  projectId: "proj-1",
  worktreeMode: "local",
  executionEnv: "local",
  sshHostId: "",
  archived: false,
  pinned: false,
  sideChat: false,
  parentSessionId: "",
  pendingApproval: false,
  updatedAt: "2026-12-30T10:00:00Z",
  revision: "rev-1",
  permissionMode: "standard",
  epoch: 1,
  lastSeq: 4,
  eventCount: 4,
};

describe("menu and sidebar icon sizing invariants", () => {
  it("constrains bare SVG icons inside DropdownMenuItem and ThreadMenuItems to compact muted styling", () => {
    render(
      <DropdownMenu open>
        <DropdownMenuContent>
          <DropdownMenuItem>
            <ExternalLink className="size-4 text-primary" />
            custom.override
          </DropdownMenuItem>
          <ThreadMenuItems session={sampleSession} />
        </DropdownMenuContent>
      </DropdownMenu>
    );

    const overrideSvg = screen
      .getByText("custom.override")
      .closest("[role='menuitem']")
      ?.querySelector("svg");
    expect(overrideSvg?.getAttribute("class")).toContain("size-4");
    expect(overrideSvg?.getAttribute("class")).toContain("text-primary");

    const items = [
      screen.getByText("transcript.window").closest("[role='menuitem']"),
      screen.getByText("transcript.link").closest("[role='menuitem']"),
      screen.getByText("transcript.copy").closest("[role='menuitem']"),
      screen.getByText("transcript.save").closest("[role='menuitem']"),
    ];

    for (const item of items) {
      expect(item).not.toBeNull();
      expect(item?.className).toContain("[&_svg:not([class*='size-'])]:size-3.5");
      expect(item?.className).toContain("[&_svg]:shrink-0");
      expect(item?.className).toContain("[&_svg:not([class*='text-'])]:text-muted-foreground");
      expect(item?.querySelector("svg")).not.toBeNull();
    }
  });

  it("constrains bare SVG icons inside ContextMenuItem", () => {
    render(
      <ContextMenu>
        <ContextMenuTrigger>trigger</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>
            <ExternalLink />
            context.open
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );

    fireEvent.contextMenu(screen.getByText("trigger"));
    const item = screen.getByText("context.open").closest("[role='menuitem']");
    expect(item).not.toBeNull();
    expect(item?.className).toContain("[&_svg:not([class*='size-'])]:size-3.5");
    expect(item?.className).toContain("[&_svg]:shrink-0");
    expect(item?.className).toContain("[&_svg:not([class*='text-'])]:text-muted-foreground");
  });

  it("aligns NewConversation icon stroke weight and size with SidebarNavigation items", () => {
    const view = render(
      <div>
        <NewConversation onCreate={() => {}} />
        <SidebarNavigation placement="main" />
      </div>
    );

    const svgs = Array.from(view.container.querySelectorAll("svg"));
    expect(svgs.length).toBeGreaterThanOrEqual(4);
    for (const svg of svgs) {
      expect(svg.getAttribute("class")).toContain("size-4");
      expect(svg.getAttribute("class")).toContain("shrink-0");
      expect(svg.getAttribute("stroke-width")).toBe("1.7");
    }
  });
});
