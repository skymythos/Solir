export const percentScale = 100;
export const seconds = { minute: 60, hour: 3600 } as const;
export const magnitude = { thousand: 1_000, million: 1_000_000 } as const;
export const byteScale = { kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3 } as const;
export const millis = { second: 1000, minute: 60_000 } as const;
export const minutes = { hour: 60, day: 1440, week: 10080 } as const;

export function formatFileSize(bytes: number) {
  if (bytes < byteScale.kib) return bytes + " B";
  if (bytes < byteScale.mib) return (bytes / byteScale.kib).toFixed(1) + " KB";
  return (bytes / byteScale.mib).toFixed(1) + " MB";
}
