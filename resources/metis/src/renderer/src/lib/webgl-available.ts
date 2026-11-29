let cached: boolean | null = null

/**
 * One probe for the whole session. The circle and the welcome bed skip Three when this is false,
 * so a missing context does not construct a renderer that only fails.
 */
export function webglCanStart(): boolean {
  if (cached !== null) return cached
  cached = false
  try {
    if (typeof document === 'undefined') return false
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl') || canvas.getContext('webgl2')
    if (!gl) return false
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    cached = true
    return true
  } catch {
    return false
  }
}
