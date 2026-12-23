import { useCallback, useMemo } from "react";
import {
  fileHandlers,
  readyForViewer,
  selectedFile,
  toolSession,
  type ViewerState,
} from "@solir/stave";
import { useDispatch, useSlice } from "../../primitives/StaveContext";

function activeViewer(viewer: ViewerState | undefined, enabled: boolean) {
  if (!enabled || viewer?.status === "builtin") return;
  return viewer;
}

export function useFileExtensions() {
  const dispatch = useDispatch();
  const file = useSlice(selectedFile);
  const session = useSlice(toolSession);
  const plugins = useSlice((s) => s.plugins);
  const local = useSlice((s) => s.capabilities.supportsLocalPty && s.connected);
  const handlers = useMemo(() => fileHandlers(plugins, file.path), [plugins, file.path]);
  const eligible = Boolean(local && session && file.path);
  const available = eligible && handlers.length > 0;
  const enabled = available && readyForViewer(file);
  const { requestId } = file;
  const discover = eligible && !plugins.length;
  const view = activeViewer(file.viewer, enabled);
  const selected = handlers.find((h) => h.key === view?.handler);
  const auto = enabled && !file.viewer && !file.highlightLine && !file.reveal;
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      if (element && discover) void dispatch({ kind: "plugins.refresh" });
      if (element && auto) void dispatch({ kind: "viewer.switch", action: "inspect", requestId });
    },
    [auto, discover, dispatch, requestId]
  );
  const choose = (handler: string) =>
    void dispatch({ kind: "viewer.switch", requestId, action: "inspect", handler });
  const builtin = () => void dispatch({ kind: "viewer.switch", requestId, action: "builtin" });
  const allow = (grant: "once" | "always") => {
    if (!selected) return;
    void dispatch({
      kind: "viewer.switch",
      requestId,
      action: "open",
      handler: selected.key,
      grant,
    });
  };
  return { available, enabled, handlers, selected, attach, view, choose, builtin, allow };
}
export type FileExtensions = ReturnType<typeof useFileExtensions>;
