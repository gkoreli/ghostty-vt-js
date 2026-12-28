/**
 * The instanced unit quad follows the design of xterm.js addon-webgl (MIT).
 * Texture-array sampling and the rectangle and glyph passes draw on restty's GLSL renderer (MIT).
 *
 * Queue every compile and link before checking the first result. A status query can wait for the
 * graphics process. A successful link proves both shaders compiled. Opening a terminal still
 * returns with both programs ready for its first paint.
 */
export function createPrograms(gl: WebGL2RenderingContext) {
  const shaders: [WebGLProgram, WebGLShader][] = [];
  const attach = (program: WebGLProgram, type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("WebGL2 failed to create shader");
    shaders.push([program, shader]);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  };

  const rect = gl.createProgram();
  const glyph = gl.createProgram();
  try {
    if (!rect || !glyph) throw new Error("WebGL2 failed to create program");
    attach(rect, gl.VERTEX_SHADER, RECT_VERTEX);
    attach(rect, gl.FRAGMENT_SHADER, RECT_FRAGMENT);
    attach(glyph, gl.VERTEX_SHADER, GLYPH_VERTEX);
    attach(glyph, gl.FRAGMENT_SHADER, GLYPH_FRAGMENT);
    gl.linkProgram(rect);
    gl.linkProgram(glyph);
    for (const program of [rect, glyph]) {
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) continue;
      const logs = [gl.getProgramInfoLog(program)];
      for (const [owner, shader] of shaders) {
        if (owner === program) logs.push(gl.getShaderInfoLog(shader));
      }
      throw new Error(logs.filter(Boolean).join("\n") || "WebGL2 failed to link program");
    }
    for (const [program, shader] of shaders) gl.detachShader(program, shader);
    return { rect, glyph };
  } catch (error) {
    gl.deleteProgram(rect);
    gl.deleteProgram(glyph);
    throw error;
  } finally {
    for (const [, shader] of shaders) gl.deleteShader(shader);
  }
}

const QUAD_VERTEX = `
  vec2 corner(int id) {
    if (id == 0) return vec2(0.0, 0.0);
    if (id == 1) return vec2(1.0, 0.0);
    if (id == 2) return vec2(0.0, 1.0);
    return vec2(1.0, 1.0);
  }
`;

const COLOR_GLSL = `
  vec4 unpackColor(uint value) {
    return vec4(
      float(value & 255u),
      float((value >> 8u) & 255u),
      float((value >> 16u) & 255u),
      float((value >> 24u) & 255u)
    ) / 255.0;
  }
`;

const RECT_VERTEX = `#version 300 es
  precision highp float;
  precision highp int;
  layout(location = 0) in vec4 a_rect;
  layout(location = 1) in uint a_color;
  uniform vec2 u_surface;
  flat out uint v_color;
  ${QUAD_VERTEX}
  void main() {
    vec2 p = a_rect.xy + corner(gl_VertexID) * a_rect.zw;
    gl_Position = vec4(p.x / u_surface.x * 2.0 - 1.0, 1.0 - p.y / u_surface.y * 2.0, 0.0, 1.0);
    v_color = a_color;
  }
`;

const RECT_FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  flat in uint v_color;
  out vec4 outColor;
  ${COLOR_GLSL}
  void main() {
    vec4 color = unpackColor(v_color);
    outColor = vec4(color.rgb * color.a, color.a);
  }
`;

const GLYPH_VERTEX = `#version 300 es
  precision highp float;
  precision highp int;
  layout(location = 0) in vec2 a_position;
  layout(location = 1) in uvec4 a_glyph;
  uniform highp sampler2DArray u_atlas;
  uniform vec2 u_surface;
  out vec2 v_uv;
  flat out uint v_color;
  flat out uint v_meta;
  ${QUAD_VERTEX}
  void main() {
    vec2 origin = vec2(a_glyph.x & 65535u, a_glyph.x >> 16u);
    vec2 size = vec2(a_glyph.y & 65535u, a_glyph.y >> 16u);
    vec2 delta = corner(gl_VertexID) * size;
    vec2 p = a_position + delta;
    gl_Position = vec4(p.x / u_surface.x * 2.0 - 1.0, 1.0 - p.y / u_surface.y * 2.0, 0.0, 1.0);
    v_uv = (origin + delta) / vec2(textureSize(u_atlas, 0).xy);
    v_color = a_glyph.z;
    v_meta = a_glyph.w;
  }
`;

const GLYPH_FRAGMENT = `#version 300 es
  precision highp float;
  precision highp int;
  uniform highp sampler2DArray u_atlas;
  in vec2 v_uv;
  flat in uint v_color;
  flat in uint v_meta;
  out vec4 outColor;
  ${COLOR_GLSL}
  void main() {
    uint page = v_meta & 65535u;
    bool colored = (v_meta & 65536u) != 0u;
    vec4 sampleColor = texture(u_atlas, vec3(v_uv, float(page)));
    vec4 foreground = unpackColor(v_color);
    float alpha = sampleColor.a * foreground.a;
    vec3 rgb = colored ? sampleColor.rgb * alpha : foreground.rgb * alpha;
    outColor = vec4(rgb, alpha);
  }
`;
