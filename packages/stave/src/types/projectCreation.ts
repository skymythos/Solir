interface ProjectWindow {
  readonly activeTab: string;
  readonly activeWorkspaceTabId: string;
  readonly sessionViewKey: string;
  readonly connected: boolean;
  readonly newProjectDialogOpen: boolean;
  readonly projectDraftRevision: number;
  readonly projectCreatedFrom?: { readonly draft: number; readonly projectId: string };
}

function departed(previous: ProjectWindow, current: ProjectWindow) {
  return (
    previous.sessionViewKey !== current.sessionViewKey ||
    previous.activeTab !== current.activeTab ||
    previous.activeWorkspaceTabId !== current.activeWorkspaceTabId ||
    (previous.connected && !current.connected)
  );
}

export function retainProjectCreation<T extends ProjectWindow>(previous: T, current: T): T {
  const receipt = current.projectCreatedFrom;
  if (!receipt && !previous.newProjectDialogOpen) return current;
  if (receipt !== previous.projectCreatedFrom) return current;
  if (previous.projectDraftRevision !== current.projectDraftRevision)
    return { ...current, projectCreatedFrom: undefined };
  if (!departed(previous, current)) return current;
  if (!current.newProjectDialogOpen) return { ...current, projectCreatedFrom: undefined };
  return { ...current, projectDraftRevision: current.projectDraftRevision + 1 };
}
