import type { TerminalRendererPreference } from '../interfaces.ts';
import {
  CanvasRenderer,
  type RendererOptions,
} from '../renderer.ts';
import type { ITerminalRenderer } from '../renderer-interface.ts';
import { GpuRenderer } from './adapter.ts';
import { themeOpacity } from '../../domain/theme.ts';
import { webgl2ContextAttributes } from './core/webgl2-renderer.ts';

export interface TerminalRendererFactories {
  canvas(canvas: HTMLCanvasElement, options: RendererOptions): ITerminalRenderer;
  gpu(canvas: HTMLCanvasElement, options: RendererOptions, gl: WebGL2RenderingContext): ITerminalRenderer;
}

const DEFAULT_FACTORIES: TerminalRendererFactories = {
  canvas: (canvas, options) => new CanvasRenderer(canvas, options),
  gpu: (canvas, options, gl) => new GpuRenderer(canvas, options, gl),
};

/**
 * Resolve the requested backend before any renderer claims the canvas.
 *
 * `auto` and `gpu` are WebGL2-first and fall back synchronously when context
 * acquisition is unavailable. Explicit `canvas` never probes a GPU context.
 */
export function createTerminalRenderer(
  canvas: HTMLCanvasElement,
  options: RendererOptions,
  preference: TerminalRendererPreference,
  factories: TerminalRendererFactories = DEFAULT_FACTORIES,
): ITerminalRenderer {
  if (preference !== 'canvas') {
    // The first context allocation uses the canvas dimensions. Assign both before acquiring it
    // so the browser needn't replace a zero-sized drawing buffer as each dimension changes.
    const box = options.geometry.canvasBox();
    canvas.width = box.deviceWidth;
    canvas.height = box.deviceHeight;
    let gl: WebGL2RenderingContext | null = null;
    try {
      // Acquire with the final attributes before constructing resources. A
      // failed getContext leaves the canvas eligible for the 2D fallback;
      // once WebGL owns it, initialization defects must surface because the
      // same canvas can no longer vend a CanvasRenderingContext2D.
      gl = canvas.getContext('webgl2', webgl2ContextAttributes(themeOpacity(options.theme) < 1));
    } catch (error) {
      console.warn('[ghostty-vt] WebGL2 renderer unavailable; falling back to CanvasRenderer.', error);
    }
    if (gl) return factories.gpu(canvas, options, gl);
    console.warn('[ghostty-vt] WebGL2 renderer unavailable; falling back to CanvasRenderer.');
  }
  return factories.canvas(canvas, options);
}
