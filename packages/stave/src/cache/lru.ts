const defaultCacheBytes = 16 * 1024 * 1024;

// INV-08: L1 in-memory LRU cache keyed by solir:// handle.
// Never places ArrayBuffer/Blob inside Stave state or React props.

export class HandleLRUCache {
  private readonly maxBytes: number;
  private currentBytes = 0;
  private readonly entries = new Map<string, ArrayBuffer>();

  constructor(maxBytes = defaultCacheBytes) {
    this.maxBytes = maxBytes;
  }

  get(handle: string): ArrayBuffer | null {
    const found = this.entries.get(handle);
    if (!found) return null;
    this.entries.delete(handle);
    this.entries.set(handle, found);
    return found;
  }

  put(handle: string, bytes: ArrayBuffer): void {
    const existing = this.entries.get(handle);
    if (existing) {
      this.currentBytes -= existing.byteLength;
      this.entries.delete(handle);
    }
    if (bytes.byteLength > this.maxBytes) {
      return;
    }
    while (this.currentBytes + bytes.byteLength > this.maxBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      const oldestVal = this.entries.get(oldestKey);
      if (oldestVal) {
        this.currentBytes -= oldestVal.byteLength;
      }
      this.entries.delete(oldestKey);
    }
    this.entries.set(handle, bytes);
    this.currentBytes += bytes.byteLength;
  }

  evict(handle: string): void {
    const existing = this.entries.get(handle);
    if (existing) {
      this.currentBytes -= existing.byteLength;
      this.entries.delete(handle);
    }
  }

  byteSize(): number {
    return this.currentBytes;
  }

  clear(): void {
    this.entries.clear();
    this.currentBytes = 0;
  }
}
