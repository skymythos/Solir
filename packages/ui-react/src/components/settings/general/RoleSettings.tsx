import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { useI18n } from "../../../i18n";
export function RoleSettings() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const roles = useSlice((s) => s.employees);
  const edit = (employeeId?: string) =>
    void dispatch({ kind: "ui.setEmployeeEditor", open: true, employeeId });
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-semibold">{t("thread.roles")}</h2>
        <button
          type="button"
          onClick={() => edit()}
          className="cursor-pointer rounded-lg px-2 py-1 text-xs text-primary hover:bg-foreground/[0.06]"
        >
          {t("thread.newRole")}
        </button>
      </div>
      {roles.length > 0 && (
        <div className="divide-y divide-border rounded-xl border border-border/70">
          {roles.map((role) => (
            <button
              key={role.id}
              type="button"
              onClick={() => edit(role.id)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-[13px] hover:bg-foreground/[0.04]"
            >
              <span className="truncate">{role.name}</span>
              <span className="truncate text-xs text-muted-foreground">{role.role}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
