import { expect, test } from 'bun:test';
import { init, Terminal, setGhosttyWasmUrl } from '../src/browser-terminal/index.ts';
import * as canvas from '../src/canvas/index.ts';
import { Ghostty } from '../src/browser-terminal/ghostty.ts';
import { instantiateEmulator } from '../src/terminal-screen-emulator/wasm-loader.ts';

test('the Canvas entry shares native initialization and fixes its backend without changing the root', async () => {
  expect(canvas.init).toBe(init);
  expect(canvas.setGhosttyWasmUrl).toBe(setGhosttyWasmUrl);
  const ghostty = Ghostty.fromInstance(await instantiateEmulator());
  const full = new Terminal({ ghostty });
  const fixed = new canvas.Terminal({ ghostty });
  try {
    expect(full.options.renderer).toBe('auto');
    expect(fixed.options.renderer).toBe('canvas');
    expect(fixed.engineVersion).toBe(full.engineVersion);
    // @ts-expect-error The fixed backend is enforced for plain JavaScript callers too.
    expect(() => new canvas.Terminal({ ghostty, renderer: 'auto' })).toThrow(/package root/);
    // @ts-expect-error Changing options may not claim a backend this bundle cannot create.
    expect(() => { fixed.options.renderer = 'gpu'; }).toThrow();
    expect(fixed.options.renderer).toBe('canvas');
  } finally {
    full.dispose();
    fixed.dispose();
  }
});
