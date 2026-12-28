import { AtlasStorageError, takeStorageError } from "./atlas-texture.ts";

const staging = "WebGL2 could not stage a glyph frame";

/**
 * A screen larger than the atlas still needs the rasterizer after its first draw.
 * Keep that work off the visible canvas until every batch and decoration succeeds.
 * The caller owns this context. Its normal framebuffer and renderbuffer bindings are null.
 */
export function drawStagedFrame(gl: WebGL2RenderingContext, draw: () => void): void {
  const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
  const frame = gl.createFramebuffer();
  const color = gl.createRenderbuffer();
  try {
    if (!frame || !color) throw takeStorageError(gl, staging) ?? new AtlasStorageError(staging);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, width, height);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    const ready = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    checkBatch(gl);
    if (!ready) throw new AtlasStorageError("Incomplete WebGL2 glyph framebuffer");
    try {
      draw();
    } catch (error) {
      // A scratch read can throw after an earlier batch set a GL error. Keep
      // the original exception unless a programming error would be hidden.
      const pending = takeStorageError(gl, staging);
      if (error instanceof AtlasStorageError && pending && !(pending instanceof AtlasStorageError)) throw pending;
      throw error;
    }
    checkBatch(gl);
    // Leave the staged image bound for reading. Only this blit can affect the page.
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    checkBatch(gl);
  } finally {
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    if (color) gl.deleteRenderbuffer(color);
    if (frame) gl.deleteFramebuffer(frame);
  }
}

function checkBatch(gl: WebGL2RenderingContext): void {
  const error = takeStorageError(gl, staging);
  if (error) throw error;
}
