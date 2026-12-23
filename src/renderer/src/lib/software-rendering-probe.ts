/**
 * True when this PC has no working graphics card for the page: a virtual desktop, a remote session or a broken
 * driver. Cores and memory look fine there, and every animated frame is drawn by the processor.
 * The page asks for itself: main's GPU feature status is not known yet when the first window is created.
 */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|basic render|software/i

export function isSoftwareRendering(
  createCanvas: () => HTMLCanvasElement = () => document.createElement('canvas')
): boolean {
  // No WebGL in this runtime at all (tests, a worker): that says nothing about the graphics card.
  if (typeof WebGLRenderingContext === 'undefined') return false
  try {
    const gl = createCanvas().getContext('webgl', { failIfMajorPerformanceCaveat: true })
    if (!gl) return true
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : ''
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return SOFTWARE_RENDERER.test(name)
  } catch {
    return false
  }
}
