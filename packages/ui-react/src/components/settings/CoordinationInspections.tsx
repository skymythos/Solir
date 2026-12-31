import { useState } from "react";
import type { CoordinationInspection, CoordinationSettingsResponse } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

function ReviewThread({ projectId, id }: { readonly projectId: string; readonly id: string }) {
  const dispatch = useDispatch();
  const session = useSlice((s) =>
    s.sessions.find((item) => item.id === id && item.projectId === projectId)
  );
  if (!session || session.archived) return <span className="break-all">{id}</span>;
  return (
    <button
      type="button"
      className="max-w-full cursor-pointer truncate text-left font-medium underline-offset-2 hover:underline"
      title={session.title}
      onClick={() => void dispatch({ kind: "session.select", sessionId: id })}
    >
      {session.title || id}
    </button>
  );
}

function InspectionRow({
  item,
  projectId,
  disabled,
}: {
  readonly item: CoordinationInspection;
  readonly projectId: string;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [confirming, setConfirming] = useState(false);
  let confirm = t("coordination.reviewed");
  let detail = t("coordination.resultHint");
  if (item.stopRequired) {
    confirm = t("coordination.confirmStopped");
    detail = t("coordination.stopHint");
  }
  const sessions = (item.threadIds.length && item.threadIds) || [item.sessionId];
  return (
    <div className="space-y-2 px-4 py-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {sessions.map((id) => (
          <ReviewThread key={id} id={id} projectId={projectId} />
        ))}
        {!confirming && (
          <Button
            type="button"
            size="sm"
            className="ml-auto"
            variant="outline"
            disabled={disabled}
            onClick={() => setConfirming(true)}
          >
            {t("coordination.review")}
          </Button>
        )}
      </div>
      <p className="text-muted-foreground">{detail}</p>
      {confirming && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            {t("window.cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={disabled}
            onClick={() => {
              setConfirming(false);
              void dispatch({
                kind: "project.coordinationResolve",
                projectId,
                inspectionId: item.id,
                confirmedStopped: item.stopRequired,
              });
            }}
          >
            {confirm}
          </Button>
        </div>
      )}
    </div>
  );
}

export function CoordinationInspections({
  snapshot,
  disabled,
}: {
  readonly snapshot: CoordinationSettingsResponse;
  readonly disabled: boolean;
}) {
  const { t } = useI18n();
  if (!snapshot.inspections.length) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-[13px] font-semibold">{t("coordination.inspections")}</h3>
      <p className="text-xs leading-5 text-muted-foreground">{t("coordination.inspectHint")}</p>
      <div className="divide-y divide-border rounded-xl border border-border/80">
        {snapshot.inspections.map((item) => (
          <InspectionRow
            key={JSON.stringify([item.id, item.stopRequired, item.threadIds])}
            item={item}
            projectId={snapshot.projectId}
            disabled={disabled}
          />
        ))}
      </div>
    </section>
  );
}
