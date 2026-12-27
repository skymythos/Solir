import { RotateCw, X, Pin } from "lucide-react";
import { useState } from "react";
import { DEVICE_PRESETS, DEVICE_LIMITS } from "@solir/stave";
import { useI18n } from "../../../i18n";
import { useSlice } from "../../../primitives/StaveContext";
import { ToolButton, ToolItem } from "../../ui/ToolChrome";
import type { BrowserSurface } from "./useBrowserSurface";

const dimensionDigits = 4;

type Model = { m: BrowserSurface };
type Device = BrowserSurface["device"];
const zoomLevels = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400];

function Dimension({ field, device }: { field: "width" | "height"; device: Device }) {
  const { t } = useI18n();
  const value = device.size[field];
  const [draft, write] = useState<string>();
  let label = t("page.width");
  if (field === "height") label = t("page.height");
  function commit() {
    write(undefined);
    if (!draft || !/^\d+$/.test(draft)) return;
    device.resize({ ...device.size, [field]: Number(draft) });
  }
  return (
    <input
      type="text"
      role="spinbutton"
      aria-valuenow={value}
      inputMode="numeric"
      title={label}
      aria-label={label}
      aria-valuemin={DEVICE_LIMITS[field]}
      aria-valuemax={DEVICE_LIMITS.max}
      className="h-6 w-[44px] rounded-lg border border-transparent bg-foreground/5 px-1 text-center text-[13px] font-semibold text-foreground tabular-nums outline-none hover:bg-secondary focus:border-ring focus:bg-background @min-[460px]:w-[72px]"
      value={draft ?? value}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => write(event.target.value.slice(0, dimensionDigits))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          write(undefined);
          event.stopPropagation();
          return;
        }
        if (event.key === "Enter") event.currentTarget.blur();
        if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const delta = 1 - 2 * Number(event.key === "ArrowDown");
        write(undefined);
        device.resize({
          ...device.size,
          [field]: value + delta * (1 + 9 * Number(event.shiftKey)),
        });
      }}
    />
  );
}

function ViewportZoom({ m }: Model) {
  const { t } = useI18n();
  const percent = Math.round((m.tab?.zoom ?? 1) * 100);
  const levels = [...new Set([...zoomLevels, percent])].toSorted((a, b) => a - b);
  return (
    <select
      aria-label={t("device.zoom")}
      title={t("device.zoom")}
      value={percent}
      className="hidden h-7 w-16 cursor-pointer rounded-md bg-transparent px-1 font-medium tabular-nums outline-ring hover:bg-secondary @min-[410px]:block"
      onChange={(e) => m.command({ action: "zoom", factor: Number(e.target.value) / 100 })}
    >
      {levels.map((level) => (
        <option key={level} value={level}>
          {level}%
        </option>
      ))}
    </select>
  );
}

export function DevicePreferences({ m }: Model) {
  const { t } = useI18n();
  const always = useSlice((s) => s.browserDeviceDefault);
  return (
    <ToolItem
      icon={<Pin />}
      checked={always}
      run={() => void m.dispatch({ kind: "browser.deviceDefault", enabled: !always })}
    >
      {t("device.always")}
    </ToolItem>
  );
}

export function DeviceToolbar({ m }: Model) {
  const { t } = useI18n();
  const { device } = m;
  if (!device.enabled || !m.tab) return null;
  return (
    <div
      role="toolbar"
      aria-label={t("page.device")}
      className="flex h-10 min-w-0 shrink-0 items-center justify-center gap-1 border-b border-border bg-background px-1 text-xs text-muted-foreground @min-[510px]:gap-2"
    >
      <label className="flex min-w-0 items-center gap-1 text-[13px] font-medium">
        <span className="sr-only @min-[625px]:not-sr-only">{t("device.preset")}</span>
        <select
          aria-label={t("device.preset")}
          className="h-7 min-w-0 max-w-44 cursor-pointer truncate rounded-md bg-transparent px-1 font-medium outline-ring hover:bg-secondary @max-[510px]:w-[100px]"
          value={device.preset.id}
          onChange={(e) => device.select(e.target.value)}
        >
          {DEVICE_PRESETS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id === "responsive" && t("device.responsive")}
              {item.id !== "responsive" && item.id}
            </option>
          ))}
        </select>
      </label>
      <div className="flex shrink-0 items-center gap-1">
        <Dimension field="width" device={device} />
        <span>×</span>
        <Dimension field="height" device={device} />
      </div>
      <ToolButton label={t("page.rotate")} onClick={device.rotate}>
        <RotateCw />
      </ToolButton>
      <ViewportZoom m={m} />
      <ToolButton label={t("device.close")} onClick={m.toggleDevice}>
        <X />
      </ToolButton>
    </div>
  );
}
