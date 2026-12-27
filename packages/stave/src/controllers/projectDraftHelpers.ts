import type { ParsedIntentByKind } from "../intents/parseTypes";
import type { ControllerContext } from "./types";

function appendDraftDirList(existing: readonly string[], dir: string): readonly string[] {
  const clean = dir.trim();
  if (!clean || existing.includes(clean)) return existing;
  return [...existing, clean];
}

export function setProjectDraft(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.setDraft">
): void {
  ctx.store.setState((s) => ({
    newProjectName: intent.name ?? s.newProjectName,
    newProjectDir: intent.dir ?? s.newProjectDir,
  }));
}

export function addProjectDraftDir(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.addDraftDir">
): void {
  ctx.store.setState((s) => {
    const nextDirs = appendDraftDirList(s.newProjectDirs, intent.dir);
    return {
      newProjectDirs: nextDirs,
      newProjectDir: nextDirs[0] ?? s.newProjectDir,
    };
  });
}

export function removeProjectDraftDir(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.removeDraftDir">
): void {
  ctx.store.setState((s) => {
    const nextDirs = s.newProjectDirs.filter((d) => d !== intent.dir);
    return {
      newProjectDirs: nextDirs,
      newProjectDir: nextDirs[0] ?? "",
    };
  });
}

export async function pickProjectDirectory(ctx: ControllerContext): Promise<void> {
  if (!ctx.store.getState().capabilities.supportsFilePicker || !ctx.native.desktop.file) {
    ctx.showToast("Directory picker is only available in the Desktop app");
    return;
  }
  const picked = await ctx.native.desktop.file.pickDirectory();
  if (!picked) return;
  ctx.store.setState({ newProjectDir: picked, newProjectDirs: [picked], projectRootPreview: null });
}
