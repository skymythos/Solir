import { describe, expect, it } from "vitest";
import {
  MACOS_HOST_APP_NAMES,
  NON_MACOS_HOST_APP_BINS,
  openPathInHostApp,
} from "../main/hostAppLauncher";
import { ALLOWED_HOST_APPS, parseNativeInvokeEnvelope } from "../main/ipcParsers";

describe("file.openInHost L0 allowlist parsing and host launcher", () => {
  it("parses omitted, blank, and allowlisted host apps while rejecting unknown values", () => {
    expect(
      parseNativeInvokeEnvelope({ method: "file.openInHost", args: { path: "/tmp/repo" } })
    ).toEqual({
      method: "file.openInHost",
      path: "/tmp/repo",
    });

    expect(
      parseNativeInvokeEnvelope({
        method: "file.openInHost",
        args: { path: "/tmp/repo", app: "   " },
      })
    ).toEqual({
      method: "file.openInHost",
      path: "/tmp/repo",
    });

    for (const app of ALLOWED_HOST_APPS) {
      expect(
        parseNativeInvokeEnvelope({
          method: "file.openInHost",
          args: { path: "/tmp/repo", app: ` ${app.toUpperCase()} ` },
        })
      ).toEqual({
        method: "file.openInHost",
        path: "/tmp/repo",
        app,
      });
    }

    expect(() =>
      parseNativeInvokeEnvelope({
        method: "file.openInHost",
        args: { path: "/tmp/repo", app: "evil;rm -rf /" },
      })
    ).toThrow("Unsupported host application");

    expect(() =>
      parseNativeInvokeEnvelope({
        method: "file.openInHost",
        args: { path: "/tmp/repo", app: 42 },
      })
    ).toThrow('Expected string argument "app"');
  });

  it("launches mapped macOS apps with open -a and falls back to shell.openPath for finder or omitted app", async () => {
    const execCalls: { readonly file: string; readonly args: readonly string[] }[] = [];
    const shellCalls: string[] = [];

    const deps = {
      platform: "darwin" as const,
      async execFile(file: string, args: readonly string[]) {
        execCalls.push({ file, args });
      },
      async openPath(targetPath: string) {
        shellCalls.push(targetPath);
        return "";
      },
    };

    await openPathInHostApp("/tmp/project", undefined, deps);
    await openPathInHostApp("/tmp/project", "finder", deps);
    expect(shellCalls).toEqual(["/tmp/project", "/tmp/project"]);
    expect(execCalls).toHaveLength(0);

    for (const [appId, appName] of Object.entries(MACOS_HOST_APP_NAMES)) {
      await openPathInHostApp("/tmp/project", appId as keyof typeof MACOS_HOST_APP_NAMES, deps);
      expect(execCalls.at(-1)).toEqual({
        file: "open",
        args: ["-a", appName, "/tmp/project"],
      });
    }
    expect(execCalls).toHaveLength(Object.keys(MACOS_HOST_APP_NAMES).length);
  });

  it("launches CLI binaries on Linux/Windows and falls back to shell.openPath when no CLI binary exists", async () => {
    const execCalls: { readonly file: string; readonly args: readonly string[] }[] = [];
    const shellCalls: string[] = [];

    const deps = {
      platform: "linux" as const,
      async execFile(file: string, args: readonly string[]) {
        execCalls.push({ file, args });
      },
      async openPath(targetPath: string) {
        shellCalls.push(targetPath);
        return "";
      },
    };

    for (const [appId, cliBin] of Object.entries(NON_MACOS_HOST_APP_BINS)) {
      await openPathInHostApp(
        "/workspace/app",
        appId as keyof typeof NON_MACOS_HOST_APP_BINS,
        deps
      );
      expect(execCalls.at(-1)).toEqual({
        file: cliBin,
        args: ["/workspace/app"],
      });
    }

    await openPathInHostApp("/workspace/app", "iterm2", deps);
    await openPathInHostApp("/workspace/app", "finder", deps);
    expect(shellCalls).toEqual(["/workspace/app", "/workspace/app"]);
  });

  it("propagates shell.openPath error messages", async () => {
    await expect(
      openPathInHostApp("/missing/path", undefined, {
        platform: "darwin",
        async openPath() {
          return "ENOENT: no such file";
        },
      })
    ).rejects.toThrow("ENOENT: no such file");
  });
});
