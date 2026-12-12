import { expect, test } from 'bun:test';
import { headlessTerminal } from './headless-terminal.ts';

test('native lines distinguish a soft break from its continuation across the history boundary', async () => {
  const term = await headlessTerminal({ cols: 4, rows: 3, scrollback: 50 });
  const paint = () => term.renderer!.render(term.wasmTerm!, true, 0, term);
  const write = (text: string) => new Promise<void>(done => term.write(text, done));
  const line = (y: number) => term.buffer.active.getLine(y)!;
  const flags = (row: ReturnType<typeof line>) => [row.translateToString(true), row.isWrapped, row.isWrapContinuation];
  try {
    await write('abcdef\r\nghijklmnop\r\nZ');
    paint();
    // Three history rows. The third starts a logical line whose middle and end are still on screen.
    expect(term.buffer.active.baseY).toBe(3);
    const held = [0, 1, 2, 3, 4, 5].map(line);
    expect(held.map(flags)).toEqual([
      ['abcd', true, false], ['ef', false, true], ['ghij', true, false],
      ['klmn', true, true], ['op', false, true], ['Z', false, false],
    ]);
    expect([2, 1, 0, -1, 3].map(y => term.wasmTerm!.isRowWrapped(y))).toEqual([false, false, true, false, false]);
    await write('\x1b[H\x1b[2Jnew');
    // A newer write cannot change a line in the painted snapshot.
    expect(flags(line(3))).toEqual(['klmn', true, true]);
    paint();
    expect(flags(line(3))).toEqual(['new', false, false]);
    expect(flags(held[3])).toEqual(['klmn', true, true]);
    await write('\r\n'.repeat(4));
    paint();
    expect(flags(line(3))).toEqual(['new', false, false]);
    expect(flags(held[2])).toEqual(['ghij', true, false]);
  } finally {
    term.dispose();
  }
});

test('a full-width hard break stays distinct from a wrap, including after a read before repaint', async () => {
  const term = await headlessTerminal({ cols: 4, rows: 4 });
  const paint = () => term.renderer!.render(term.wasmTerm!, true, 0, term);
  try {
    await new Promise<void>(done => term.write('abcd\r\nefghi', done));
    paint();
    await new Promise<void>(done => term.write('\x1b[2J', done));
    const b = term.buffer.active;
    expect([2, 0, 1].map(y => b.getLine(y)!.isWrapped)).toEqual([false, false, true]);
    expect([2, 0, 1].map(y => b.getLine(y)!.isWrapContinuation)).toEqual([true, false, false]);
    paint();
    expect([0, 1, 2].map(y => b.getLine(y)!.isWrapped)).toEqual([false, false, false]);
  } finally {
    term.dispose();
  }
});
