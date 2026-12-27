import type { ReactNode } from "react";
import { useI18n } from "../../i18n";
import { CliBrandIcon } from "../CliBrandIcon";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";

export interface ProjectCliOption {
  readonly id: string;
  readonly name: string;
  readonly disabled?: boolean;
}

interface ProjectCliSelectProps {
  readonly value: string;
  readonly options: readonly ProjectCliOption[];
  readonly onSelect: (next: string) => void;
  readonly onConnectTools: () => void;
  readonly ariaLabel?: string;
  readonly className?: string;
  readonly connectTestId: string;
}

export function ProjectCliSelect({
  value,
  options,
  onSelect,
  onConnectTools,
  ariaLabel,
  className,
  connectTestId,
}: ProjectCliSelectProps) {
  const { t } = useI18n();
  if (options.length === 0) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={className}
        data-testid={connectTestId}
        onClick={onConnectTools}
      >
        {t("thread.tools")}
      </Button>
    );
  }
  return (
    <Select value={value} onValueChange={onSelect}>
      <SelectTrigger aria-label={ariaLabel} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id} disabled={o.disabled}>
            <span className="inline-flex items-center gap-2">
              <CliBrandIcon cliId={o.id} className="size-3.5 shrink-0" />
              <span>{o.name}</span>
              {o.disabled && (
                <span className="text-xs text-muted-foreground">{t("thread.setup")}</span>
              )}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function EditorCliField({
  label,
  value,
  options,
  onChange,
  onConnectTools,
  connectTestId,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly ProjectCliOption[];
  readonly onChange: (next: string) => void;
  readonly onConnectTools: () => void;
  readonly connectTestId: string;
}) {
  return (
    <div className="space-y-1">
      <span className="text-xs font-medium text-foreground">{label}</span>
      <ProjectCliSelect
        value={value}
        options={options}
        onSelect={onChange}
        onConnectTools={onConnectTools}
        className="h-8 w-full justify-start"
        connectTestId={connectTestId}
      />
    </div>
  );
}

export function EditorFooter({
  canSubmit,
  onClose,
  cancel,
  submit,
}: {
  readonly canSubmit: boolean;
  readonly onClose: () => void;
  readonly cancel: string;
  readonly submit: string;
}) {
  return (
    <DialogFooter className="pt-2">
      <Button type="button" variant="outline" onClick={onClose}>
        {cancel}
      </Button>
      <Button type="submit" disabled={!canSubmit}>
        {submit}
      </Button>
    </DialogFooter>
  );
}

export function CatalogEditor({
  open,
  onClose,
  title,
  description,
  children,
  className,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className={className}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {open && children}
      </DialogContent>
    </Dialog>
  );
}
