import { Component, type ReactNode } from "react";
import { PanelRightDashed } from "lucide-react";
import { useI18n } from "../../i18n";
import { Button } from "../ui/button";
import { ConfirmFileClose } from "./ConfirmFileClose";

function ToolUnavailable({ retry, file }: { retry: () => void; file?: boolean }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="m-auto flex flex-col items-center gap-2 p-5 text-center text-sm">
      <PanelRightDashed className="size-6 text-muted-foreground" strokeWidth={1.5} />
      <span>{t("tool.failed")}</span>
      <Button size="sm" variant="outline" onClick={retry}>
        {t("tool.retry")}
      </Button>
      {file && <ConfirmFileClose />}
    </div>
  );
}

export class ToolBoundary extends Component<
  { children: ReactNode; file?: boolean },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (this.state.failed)
      return (
        <ToolUnavailable file={this.props.file} retry={() => this.setState({ failed: false })} />
      );
    return this.props.children;
  }
}
