import type { IBuffer, IBufferLine, IBufferNamespace } from '../browser-terminal/interfaces.ts';

type Line = Omit<IBufferLine, 'isWrapContinuation' | 'isWrapped'> & {
  /** xterm counts a wrap from the previous row, including the first visible row after scrolling. */
  readonly isWrapped: boolean;
};
type BufferView = Omit<IBuffer, 'getLine'> & { getLine(y: number): Line | undefined };

function view(source: IBuffer): BufferView {
  return {
    get type() { return source.type; },
    get cursorX() { return source.cursorX; },
    get cursorY() { return source.cursorY; },
    get viewportY() { return source.viewportY; },
    get baseY() { return source.baseY; },
    get length() { return source.length; },
    getNullCell: () => source.getNullCell(),
    getLine(y) {
      const line = source.getLine(y);
      if (!line) return undefined;
      return {
        length: line.length,
        isWrapped: line.isWrapContinuation,
        getCell: x => line.getCell(x),
        translateToString: (trim, start, end) => line.translateToString(trim, start, end),
      };
    },
  };
}

/** Stable views, live positions. The native line owns the cells and both wrap directions. */
export function bufferView(source: IBufferNamespace): { readonly active: BufferView } {
  let normal: BufferView | undefined;
  let alternate: BufferView | undefined;
  return {
    get active() {
      const active = source.active;
      return active.type === 'normal' ? normal ??= view(active) : alternate ??= view(active);
    },
  };
}
