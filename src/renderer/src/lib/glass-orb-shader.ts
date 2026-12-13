/**
 * WebGL2 3D raymarched liquid-glass orb shader (V2).
 * Renders 4 smooth-min orbiting 3D metaballs with voice-energy displacement, tetrahedral SDF normals,
 * Fresnel rim, internal refraction (IOR 1.515), 6-band spectral chromatic dispersion (1.460..1.585),
 * Beer-Lambert tint absorption, studio softbox + caustic floor glow, ACES filmic tone map, and crisp
 * 1-ring (hold) / 2-ring (hands-free lock) indicators. All RGB vectors flow dynamically from tokens.css.
 */

export type RgbVec3 = readonly [number, number, number]

export interface GlassOrbShaderPalette {
  readonly shell: RgbVec3
  readonly core: RgbVec3
  readonly rim: RgbVec3
  readonly caustic: RgbVec3
  readonly specular: RgbVec3
  readonly ring: RgbVec3
  readonly lockRing: RgbVec3
}

export interface GlassOrbShaderFrame {
  readonly time: number
  readonly energy: number
  readonly rings: 0 | 1 | 2
  readonly opacity: number
  readonly active: boolean
  readonly palette: GlassOrbShaderPalette
}

export interface GlassOrbWebGL2Renderer {
  resize(widthPx: number, heightPx: number): void
  render(frame: GlassOrbShaderFrame): void
  dispose(): void
}

const DEFAULT_RGB: RgbVec3 = [0.58, 0.2, 0.92]

/** Parse a computed CSS color string (rgb/rgba or hex from tokens.css) into normalized 0..1 RGB. */
export function parseCssColorToRgb(cssColor: string, fallback: RgbVec3 = DEFAULT_RGB): RgbVec3 {
  const trimmed = cssColor.trim()
  if (!trimmed) return fallback
  const rgbMatch = trimmed.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
  if (rgbMatch) {
    return [
      Math.min(1, Math.max(0, Number(rgbMatch[1]) / 255)),
      Math.min(1, Math.max(0, Number(rgbMatch[2]) / 255)),
      Math.min(1, Math.max(0, Number(rgbMatch[3]) / 255))
    ]
  }
  if (trimmed.charCodeAt(0) === 35) {
    const raw = trimmed.slice(1)
    const short = raw.length === 3 || raw.length === 4
    if (short || raw.length === 6 || raw.length === 8) {
      const r = parseInt(short ? raw[0] + raw[0] : raw.slice(0, 2), 16)
      const g = parseInt(short ? raw[1] + raw[1] : raw.slice(2, 4), 16)
      const b = parseInt(short ? raw[2] + raw[2] : raw.slice(4, 6), 16)
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r / 255, g / 255, b / 255]
    }
  }
  return fallback
}

export const GLASS_ORB_VERTEX_SHADER = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`

export const GLASS_ORB_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec2 u_res;
uniform float u_time, u_energy, u_rings, u_opacity, u_active;
uniform vec3 u_shell, u_core, u_rim, u_caustic, u_specular, u_ring, u_lockRing;

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * h * k * (1.0 / 6.0);
}

float mapScene(vec3 p) {
  float e = clamp(u_energy, 0.0, 1.0), t = u_time;
  float breathe = 0.018 * sin(t * 2.1) + 0.032 * e;
  float orbit = 0.075 + 0.055 * e;
  // Crisp spherical liquid-glass envelope with subtle orbiting internal metaball waves.
  float shell = length(p) - (0.86 + breathe);
  vec3 c0 = vec3(cos(t * 0.95) * orbit, sin(t * 1.15) * orbit * 0.85, sin(t * 0.7) * orbit * 0.65);
  vec3 c1 = vec3(cos(t * 0.8 + 1.57) * orbit, cos(t * 1.05 + 1.1) * orbit, sin(t * 0.9 + 2.1) * orbit * 0.7);
  vec3 c2 = vec3(sin(t * 1.1 + 3.14) * orbit, sin(t * 0.85 + 2.4) * orbit, cos(t * 0.75 + 4.2) * orbit * 0.6);
  vec3 c3 = vec3(cos(t * 0.7 + 4.71) * orbit * 0.75, sin(t * 1.3 + 4.0) * orbit * 0.75, cos(t * 1.0) * orbit * 0.5);
  float d = smin(shell, length(p - c0) - (0.76 + 0.03 * e), 0.16);
  d = smin(d, length(p - c1) - (0.72 + 0.03 * e), 0.15);
  d = smin(d, length(p - c2) - (0.70 + 0.025 * e), 0.14);
  return smin(d, length(p - c3) - (0.68 + 0.025 * e), 0.14);
}

vec3 calcNormal(vec3 p) {
  const vec2 e = vec2(1.0, -1.0) * 0.0022;
  return normalize(e.xyy * mapScene(p + e.xyy) + e.yyx * mapScene(p + e.yyx) + e.yxy * mapScene(p + e.yxy) + e.xxx * mapScene(p + e.xxx));
}

vec3 envRadiance(vec3 dir) {
  float softbox = smoothstep(0.76, 0.985, dot(dir, normalize(vec3(-0.44, 0.66, 0.60))));
  float keyRim = smoothstep(0.32, 0.90, dot(dir, normalize(vec3(0.55, 0.35, -0.55))));
  float floorBounce = smoothstep(-0.22, -0.88, dir.y);
  vec3 col = mix(u_shell * 0.28, u_core * 0.72, clamp(dir.y * 0.5 + 0.5, 0.0, 1.0));
  return col + u_specular * softbox * 2.15 + u_rim * keyRim * 0.78 + u_caustic * floorBounce * (0.72 + 0.38 * u_energy);
}

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 p = v_uv * 2.0 - 1.0;
  p.x *= u_res.x / max(u_res.y, 1.0);
  float dist2D = length(p);
  float ringPad = (u_rings > 1.5) ? 0.16 : ((u_rings > 0.5) ? 0.10 : 0.035);
  vec3 ro = vec3(0.0, 0.0, 2.24), rd = normalize(vec3(p / (1.0 - ringPad), -1.96));

  float t = 0.0;
  bool hit = false;
  for (int i = 0; i < 40; i++) {
    float d = mapScene(ro + rd * t);
    if (d < 0.0025) { hit = true; break; }
    t += d;
    if (t > 4.2) break;
  }

  vec3 color = vec3(0.0);
  float alpha = 0.0;
  if (hit) {
    vec3 pos = ro + rd * t, n = calcNormal(pos);
    float ndv = clamp(dot(-rd, n), 0.0, 1.0);
    float fresnel = 0.05 + 0.95 * pow(max(1.0 - ndv, 0.0001), 3.6);
    // Primary internal refraction (IOR 1.515) + 6-band chromatic dispersion (1.460..1.585)
    vec3 baseRefract = refract(rd, n, 1.0 / 1.515);
    const float iors[6] = float[6](1.460, 1.485, 1.510, 1.535, 1.560, 1.585);
    const vec3 bands[6] = vec3[6](
      vec3(1.00, 0.12, 0.06), vec3(1.00, 0.54, 0.06), vec3(0.86, 0.92, 0.14),
      vec3(0.14, 0.92, 0.42), vec3(0.10, 0.68, 1.00), vec3(0.58, 0.18, 1.00)
    );
    vec3 dispersed = vec3(0.0);
    for (int i = 0; i < 6; i++) {
      dispersed += envRadiance(normalize(mix(baseRefract, refract(rd, n, 1.0 / iors[i]), 0.85))) * bands[i];
    }
    dispersed *= (1.0 / 2.25);

    // Beer-Lambert optical absorption with rich obsidian depth in the glass core
    float thickness = clamp(1.28 - ndv * 0.58, 0.35, 1.55);
    vec3 sigma = max(vec3(0.18), (vec3(1.0) - u_core) * 1.65);
    vec3 transmittance = exp(-sigma * thickness);
    float causticFloor = smoothstep(0.10, -0.78, n.y) * (0.55 + 0.45 * u_energy);
    float topSpec = pow(max(dot(reflect(rd, n), normalize(vec3(-0.42, 0.68, 0.60))), 0.0001), 26.0);
    vec3 coreDepth = mix(u_shell * 0.55, dispersed * transmittance * mix(u_core, u_caustic, 0.34), 0.72);
    vec3 body = coreDepth + u_caustic * causticFloor * 0.58 + u_specular * topSpec * 0.95;
    body = mix(body, envRadiance(reflect(rd, n)), clamp(fresnel * 0.88, 0.08, 0.88));
    body += u_rim * pow(max(1.0 - ndv, 0.0001), 2.6) * (0.72 + 0.35 * u_active);
    color = aces(body * (1.06 + 0.22 * u_energy));
    alpha = clamp(0.92 + 0.08 * fresnel, 0.0, 1.0) * smoothstep(0.0, 0.12, ndv + 0.04);
  }

  float px = 2.0 / max(min(u_res.x, u_res.y), 1.0);
  if (u_rings > 0.5) {
    float m1 = smoothstep(px * 1.6, px * 0.4, abs(dist2D - (1.0 - ringPad + 0.045)));
    color = mix(color, u_ring, m1 * (1.0 - alpha * 0.85));
    alpha = max(alpha, m1 * 0.82);
  }
  if (u_rings > 1.5) {
    float m2 = smoothstep(px * 1.7, px * 0.45, abs(dist2D - 0.965));
    color = mix(color, u_lockRing, m2 * (1.0 - alpha * 0.85));
    alpha = max(alpha, m2 * 0.9);
  }

  float finalAlpha = clamp(alpha * u_opacity, 0.0, 1.0);
  outColor = vec4(color * finalAlpha, finalAlpha);
}
`

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

/** Initialize WebGL2 raymarched glass orb renderer; returns null when unavailable for 2D Canvas fallback. */
export function createGlassOrbWebGL2(canvas: HTMLCanvasElement): GlassOrbWebGL2Renderer | null {
  let gl: WebGL2RenderingContext | null = null
  try {
    gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: 'low-power',
      preserveDrawingBuffer: false,
      failIfMajorPerformanceCaveat: true
    })
  } catch {
    return null
  }
  if (!gl) return null
  const vert = compileShader(gl, gl.VERTEX_SHADER, GLASS_ORB_VERTEX_SHADER)
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, GLASS_ORB_FRAGMENT_SHADER)
  const program = vert && frag ? gl.createProgram() : null
  if (!vert || !frag || !program) {
    if (vert) gl.deleteShader(vert)
    if (frag) gl.deleteShader(frag)
    return null
  }
  gl.attachShader(program, vert)
  gl.attachShader(program, frag)
  gl.linkProgram(program)
  gl.deleteShader(vert)
  gl.deleteShader(frag)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }

  const vao = gl.createVertexArray()
  const u = (name: string): WebGLUniformLocation | null => gl!.getUniformLocation(program, name)
  const loc = {
    res: u('u_res'),
    time: u('u_time'),
    energy: u('u_energy'),
    rings: u('u_rings'),
    opacity: u('u_opacity'),
    active: u('u_active'),
    shell: u('u_shell'),
    core: u('u_core'),
    rim: u('u_rim'),
    caustic: u('u_caustic'),
    specular: u('u_specular'),
    ring: u('u_ring'),
    lockRing: u('u_lockRing')
  }
  let width = Math.max(1, canvas.width)
  let height = Math.max(1, canvas.height)

  return {
    resize(widthPx: number, heightPx: number) {
      width = Math.max(1, Math.round(widthPx))
      height = Math.max(1, Math.round(heightPx))
    },
    render(frame: GlassOrbShaderFrame) {
      if (!gl || gl.isContextLost()) return
      gl.viewport(0, 0, width, height)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.useProgram(program)
      if (vao) gl.bindVertexArray(vao)
      gl.uniform2f(loc.res, width, height)
      gl.uniform1f(loc.time, frame.time)
      gl.uniform1f(loc.energy, frame.energy)
      gl.uniform1f(loc.rings, frame.rings)
      gl.uniform1f(loc.opacity, frame.opacity)
      gl.uniform1f(loc.active, frame.active ? 1 : 0)
      gl.uniform3fv(loc.shell, frame.palette.shell)
      gl.uniform3fv(loc.core, frame.palette.core)
      gl.uniform3fv(loc.rim, frame.palette.rim)
      gl.uniform3fv(loc.caustic, frame.palette.caustic)
      gl.uniform3fv(loc.specular, frame.palette.specular)
      gl.uniform3fv(loc.ring, frame.palette.ring)
      gl.uniform3fv(loc.lockRing, frame.palette.lockRing)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    dispose() {
      if (!gl) return
      const ctx = gl
      gl = null
      try {
        if (vao) ctx.deleteVertexArray(vao)
        ctx.deleteProgram(program)
        const detached = typeof Element === 'undefined' || !(ctx.canvas instanceof Element) || !ctx.canvas.isConnected
        if (detached && !ctx.isContextLost()) {
          ctx.getExtension('WEBGL_lose_context')?.loseContext()
        }
      } catch {
        // Ignore teardown errors on lost or stubbed contexts
      }
    }
  }
}
