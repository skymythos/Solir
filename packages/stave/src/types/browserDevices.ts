const pixelTolerance = 0.0000005;
const minimumLayoutScale = 0.002;

export const DEVICE_PRESETS = [
  { id: "responsive", width: 390, height: 844 },
  { id: "4K", width: 2560, height: 1440 },
  { id: "Laptop L", width: 1440, height: 900 },
  { id: "Laptop", width: 1024, height: 768 },
  { id: "Surface Pro 7", width: 912, height: 1368 },
  { id: "iPad Air", width: 820, height: 1180 },
  { id: "iPad Mini", width: 768, height: 1024 },
  { id: "Surface Duo", width: 540, height: 720 },
  { id: "iPhone 15 Pro Max", width: 430, height: 932 },
  { id: "Pixel 8", width: 412, height: 915 },
  { id: "iPhone 15 Pro", width: 393, height: 852 },
  { id: "Samsung Galaxy S24 Ultra", width: 384, height: 824 },
  { id: "iPhone SE", width: 375, height: 667 },
] as const;
export type DeviceId = (typeof DEVICE_PRESETS)[number]["id"];

export const DEFAULT_DEVICE_KEY = "browser-device-new-tabs";
export const DEVICE_LIMITS = { width: 240, height: 160, max: 4096 } as const;
export interface ViewSize {
  readonly width: number;
  readonly height: number;
}

export function deviceSize({ width, height }: ViewSize) {
  const limit = (size: number, min: number) =>
    Math.max(min, Math.min(DEVICE_LIMITS.max, Math.round(size)));
  return { width: limit(width, DEVICE_LIMITS.width), height: limit(height, DEVICE_LIMITS.height) };
}

function fitWidth({ width, height }: ViewSize, pixels: number, maxHeight: number) {
  const next = Math.floor((pixels / (width + 1)) * height) + 1;
  if (next > maxHeight) return;
  const min = Math.max(pixels / (width + 1), next / (height + 1));
  const max = Math.min(pixels / width, next / height);
  if (max - min < pixelTolerance) return;
  return { width: pixels, height: next, scale: (max + min) / 2 };
}

export function deviceLayout(panel: ViewSize, target: ViewSize) {
  const { width, height } = target;
  const available = {
    width: Math.max(0, panel.width - 40),
    height: Math.max(0, panel.height - 20),
  };
  const scale = Math.min(1, available.width / width, available.height / height);
  if (scale === 1) return { width, height, scale };
  if (scale < minimumLayoutScale) return { width: 0, height: 0, scale: 1 };
  const start = Math.min(available.width, Math.ceil(width * scale));
  const minimum = Math.max(1, start - 16, Math.floor(start * 0.95));
  for (let pixels = start; pixels >= minimum; pixels--) {
    const fit = fitWidth(target, pixels, available.height);
    if (fit) return fit;
  }
  const columns = Math.max(1, Math.floor(width * scale));
  const exact = columns / (width + 0.25);
  return {
    width: columns,
    height: Math.min(available.height, Math.round(height * exact)),
    scale: exact,
  };
}
