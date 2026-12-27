import type { WorkspaceProject } from "@solir/protocol";

export function abbreviatePath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

export function getProjectDirs(project: WorkspaceProject): readonly string[] {
  if (project.dirs && project.dirs.length > 0) {
    return project.dirs;
  }
  return [project.dir];
}
