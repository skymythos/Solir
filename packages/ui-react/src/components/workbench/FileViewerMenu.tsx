import { OpenInHostMenu } from "./OpenInHostMenu";
import type { FileViewer } from "./useFileViewer";

export function FileViewerMenu({ m }: { m: FileViewer }) {
  if (!m.actions.canOpen) return null;
  const targetPath = (m.actions.canOpen && m.hostPath) || "";
  return <OpenInHostMenu targetPath={targetPath} compact testId="solir-file-open-in-host-btn" />;
}
