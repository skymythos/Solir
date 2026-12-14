import { execFile as nodeExecFile } from "node:child_process";
import type { HostAppId } from "./ipcParsers";

export type HostAppExecFileFn = (file: string, args: readonly string[]) => Promise<void>;
export type HostAppShellOpenFn = (targetPath: string) => Promise<string>;

export interface OpenPathInHostDeps {
  readonly openPath: HostAppShellOpenFn;
  readonly execFile?: HostAppExecFileFn;
  readonly platform?: NodeJS.Platform;
}

export const MACOS_HOST_APP_NAMES: Readonly<Record<Exclude<HostAppId, "finder">, string>> = {
  cursor: "Cursor",
  vscode: "Visual Studio Code",
  zed: "Zed",
  windsurf: "Windsurf",
  antigravity: "Antigravity",
  xcode: "Xcode",
  ghostty: "Ghostty",
  iterm2: "iTerm",
  warp: "Warp",
  terminal: "Terminal",
};

export const NON_MACOS_HOST_APP_BINS: Readonly<
  Partial<Record<Exclude<HostAppId, "finder">, string>>
> = {
  cursor: "cursor",
  vscode: "code",
  zed: "zed",
  windsurf: "windsurf",
  antigravity: "antigravity",
  ghostty: "ghostty",
  warp: "warp",
};

function defaultExecFile(file: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    nodeExecFile(file, [...args], (err) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

async function openWithDefaultShell(
  targetPath: string,
  openPath: HostAppShellOpenFn
): Promise<void> {
  const errMsg = await openPath(targetPath);
  if (errMsg.length > 0) {
    throw new Error(errMsg);
  }
}

export async function openPathInHostApp(
  targetPath: string,
  app: HostAppId | undefined,
  deps: OpenPathInHostDeps
): Promise<void> {
  if (app === undefined || app === "finder") {
    await openWithDefaultShell(targetPath, deps.openPath);
    return;
  }
  const execFile = deps.execFile ?? defaultExecFile;
  const platform = deps.platform ?? process.platform;
  if (platform === "darwin") {
    const appName = MACOS_HOST_APP_NAMES[app];
    await execFile("open", ["-a", appName, targetPath]);
    return;
  }
  const cliBin = NON_MACOS_HOST_APP_BINS[app];
  if (cliBin !== undefined) {
    await execFile(cliBin, [targetPath]);
    return;
  }
  await openWithDefaultShell(targetPath, deps.openPath);
}
