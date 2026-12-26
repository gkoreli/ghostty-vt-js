/** One screen's page and image storage at the time of a read. Counts include its history. */
export interface ScreenMemory {
  readonly pages: number;
  /** Bytes in use by pages, including any compressed data. */
  readonly residentBytes: number;
  /** Address space for pages, including spares. Freed pages can stay reserved. */
  readonly reservedBytes: number;
  readonly compressedPages: number;
  readonly compressedBytes: number;
  /** Stored separately from pages. */
  readonly imageBytes: number;
}

/** Storage attributable to one terminal. Excludes renderer, JavaScript and allocator overhead. */
export interface TerminalMemory {
  /** Resident page bytes plus image bytes across both screens. */
  readonly totalBytes: number;
  readonly primary: ScreenMemory;
  readonly alternate: ScreenMemory;
  readonly compressionSupported: boolean;
}

export function terminalMemory(primary: ScreenMemory, alternate: ScreenMemory, compressionSupported: boolean): TerminalMemory {
  return {
    totalBytes: primary.residentBytes + primary.imageBytes + alternate.residentBytes + alternate.imageBytes,
    primary, alternate, compressionSupported,
  };
}
