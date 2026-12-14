/**
 * Analytical GLSL shaders for the supersampled sentient Sparkle orb.
 * Computes radial falloff per fragment in floating-point (no texture quantization or blocky pixels).
 */

export const JARVIS_PARTICLE_VERT = `
  attribute float aSize;
  attribute vec3 color;
  uniform float uSizeScale;
  uniform float uPixelRatio;
  uniform float uAttenuate;
  varying vec3 vColor;
  varying float vSizeTier;

  void main() {
    vColor = color;
    vSizeTier = aSize;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    float persp = uAttenuate > 0.5 ? (300.0 / max(1.0, -mvPosition.z)) : 1.0;
    gl_PointSize = clamp(aSize * uSizeScale * uPixelRatio * persp, 1.5, 42.0);
  }
`

export const JARVIS_PARTICLE_FRAG = `
  precision highp float;
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vSizeTier;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d = length(uv) * 2.0;
    if (d > 1.0) discard;

    float edge = 1.0 - d;
    // Silky analytical star-pearl falloff: hot pinpoint center + velvety exponential bloom
    float core = exp(-d * d * 10.5);
    float halo = exp(-d * 3.3) * edge * edge * 0.64;
    // Subtle 4-ray jewel sheen ONLY on the rare hero diamond nodes (vSizeTier > 1.5)
    float hero = smoothstep(1.45, 1.85, vSizeTier);
    float ray = hero * (exp(-abs(uv.y) * 18.0) * exp(-abs(uv.x) * 4.2) + exp(-abs(uv.x) * 18.0) * exp(-abs(uv.y) * 4.2)) * edge * 0.28;

    float alpha = clamp(core * 0.95 + halo + ray, 0.0, 1.0) * uOpacity;
    vec3 col = mix(vColor, vec3(0.95, 0.99, 1.0), core * 0.52 + ray * 0.5);
    gl_FragColor = vec4(col * alpha, alpha);
  }
`

export const JARVIS_CORE_VERT = `
  uniform float uCoreSize;
  uniform float uPixelRatio;

  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = uCoreSize * uPixelRatio;
  }
`

export const JARVIS_CORE_FRAG = `
  precision highp float;
  uniform float uTime;
  uniform float uPulse;
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d = length(uv) * 2.0;
    if (d > 1.0) discard;

    // Breathing volumetric sentient plasma nucleus behind the orbiting starfield
    float breathe = 0.88 + 0.12 * sin(uTime * 2.1);
    float inner = exp(-d * d * 7.5) * 0.34 * uPulse * breathe;
    float nebula = exp(-d * 2.6) * (1.0 - d) * 0.24 * uPulse;
    float swirlAngle = atan(uv.y, uv.x) + uTime * 0.65 - d * 2.4;
    float wave = 0.5 + 0.5 * sin(swirlAngle * 3.0);
    vec3 col = mix(uPrimary, uSecondary, wave * 0.55 + d * 0.35);
    float alpha = clamp(inner + nebula, 0.0, 0.58);
    gl_FragColor = vec4(col * alpha, alpha);
  }
`
