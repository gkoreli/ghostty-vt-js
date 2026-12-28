import type { GlyphAtlasUpdate } from "./glyph-atlas.ts";

// Only zeroes are shared. Clear a default RGBA8 page in one upload and larger
// pages in strips, without retaining a large custom page for the module's life.
const MAX_CLEAR_BYTES = 1024 * 1024;
let atlasClearPixels = new Uint8Array(0);

/** A missing image needs a retry or another backend. A failed page copy only needs new pixels. */
export class AtlasStorageError extends Error {}

/**
 * A failed GPU operation can set more than one error flag. Clear them all at the
 * same boundary so a successful retry cannot inherit one. An invalid operation
 * remains a programming error even if storage pressure was reported first.
 */
export function takeStorageError(gl: WebGL2RenderingContext, operation: string): Error | undefined {
  let failure: Error | undefined;
  for (let error = gl.getError(); error !== gl.NO_ERROR; error = gl.getError()) {
    const message = `${operation} (${error})`;
    if (error === gl.OUT_OF_MEMORY || error === gl.CONTEXT_LOST_WEBGL) failure ??= new AtlasStorageError(message);
    else failure = new Error(message);
  }
  return failure;
}

/**
 * texStorage3D fixes a texture's dimensions. A pane with a small alphabet only needs one page.
 * Allocate on the first glyph upload and grow once to the atlas limit if a second page is needed.
 * Page numbers, UVs and the glyphs used by clean rows must survive this transition.
 */
export class AtlasTexture {
  private readonly gl: WebGL2RenderingContext;
  private readonly size: number;
  private readonly limit: number;
  private texture: WebGLTexture | null = null;
  private layers = 0;
  private readonly written: Uint8Array;

  constructor(gl: WebGL2RenderingContext, size: number, limit: number) {
    this.gl = gl;
    this.size = size;
    this.limit = limit;
    this.written = new Uint8Array(limit);
  }

  bind(): void {
    this.gl.bindTexture(this.gl.TEXTURE_2D_ARRAY, this.texture);
  }

  dispose(): void {
    this.gl.deleteTexture(this.texture);
  }

  /** A fresh packing replaces every glyph. Reserve before clearing the canvas, with no old pixels to copy. */
  reserveAll(): void {
    if (this.layers === this.limit) return;
    this.allocate(this.limit, false);
    this.written.fill(0);
  }

  /** False asks the owner to rebuild the image from its current terminal snapshot. */
  upload(updates: readonly GlyphAtlasUpdate[]): boolean {
    if (!updates.length) return true;
    const gl = this.gl;
    if (this.layers < this.limit) {
      let required = this.layers;
      for (const update of updates) {
        if (update.kind === "write") required = Math.max(required, update.page + 1);
      }
      if (!required) return true;
      if (required > this.layers && !this.allocate(required === 1 ? 1 : this.limit)) return false;
    }
    this.bind();
    for (const update of updates) {
      if (update.kind === "reset-page") {
        // WebGL2 texStorage3D zeroes every layer, including after restoration.
        // A font change restarts atlas generations but keeps the same texture.
        if (!this.written[update.page]) continue;
        const rowBytes = update.size * 4;
        const bytes = Math.min(MAX_CLEAR_BYTES, rowBytes * update.size);
        if (atlasClearPixels.length < bytes) atlasClearPixels = new Uint8Array(bytes);
        const rows = Math.floor(bytes / rowBytes);
        for (let y = 0; y < update.size; y += rows) {
          gl.texSubImage3D(
            gl.TEXTURE_2D_ARRAY,
            0,
            0,
            y,
            update.page,
            update.size,
            Math.min(rows, update.size - y),
            1,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            atlasClearPixels,
          );
        }
        this.written[update.page] = 0;
      } else {
        gl.texSubImage3D(
          gl.TEXTURE_2D_ARRAY,
          0,
          update.x,
          update.y,
          update.page,
          update.width,
          update.height,
          1,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          update.pixels,
        );
        this.written[update.page] = 1;
      }
    }
    return true;
  }

  private allocate(layers: number, preserve = true): boolean {
    const gl = this.gl;
    const previous = this.texture;
    const next = gl.createTexture();
    // A null handle can leave OUT_OF_MEMORY pending. Read it now so that a
    // successful retry never inherits the previous allocation's error.
    if (!next) {
      const reason = "WebGL2 failed to create the glyph texture";
      throw takeStorageError(gl, reason) ?? new AtlasStorageError(reason);
    }
    let copied: boolean;
    try {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, next);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, this.size, this.size, layers);
      // Storage failure sets a GL error without throwing. Only pay for this round trip at
      // allocation, before publishing the new capacity or losing the previous texture.
      const error = takeStorageError(gl, "WebGL2 failed to allocate the glyph texture");
      if (error) throw error;
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      copied = !preserve || !previous || this.copyFirstPage(previous);
    } catch (error) {
      gl.deleteTexture(next);
      throw error;
    }
    this.texture = next;
    this.layers = layers;
    if (previous) gl.deleteTexture(previous);
    return copied;
  }

  /** One GPU copy on growth. The draw framebuffer remains the canvas throughout. */
  private copyFirstPage(previous: WebGLTexture): boolean {
    const gl = this.gl;
    const reader = gl.createFramebuffer();
    if (!reader) {
      takeStorageError(gl, "WebGL2 failed to create a glyph copy framebuffer");
      return false;
    }
    try {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, reader);
      gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, previous, 0, 0);
      const complete = gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      if (complete) gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 0, 0, this.size, this.size);
      return !takeStorageError(gl, "WebGL2 failed to copy the first glyph page") && complete;
    } finally {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.deleteFramebuffer(reader);
    }
  }
}
