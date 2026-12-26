import { realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isInsideResourceBase, realResourceBase } from './asr-model-path'

export interface AsrModelProtocolOptions {
  resourcesRoot: string
  userModelsRoot?: string
  /** Approved selected Whisper pack root in lean profile. No bundled/user fallback is permitted there. */
  speechPackModelsRoot?: string
  /** True only for the explicit package-owned lean profile, even when its selected pack is missing. */
  useOnlySpeechPackModels?: boolean
  /** Optional resolver is evaluated per request so successful activation is visible without reload. */
  resolveSpeechPackModels?: () => Promise<{
    useOnlySpeechPackModels: boolean
    speechPackModelsRoot?: string
  }>
  readLocal: (fileUrl: string) => Promise<Response>
}

function isTrustedAsrOrigin(origin: string): boolean {
  if (origin === 'null' || origin === 'file://' || origin === 'app://') return true
  try {
    const parsed = new URL(origin)
    if (parsed.protocol === 'file:') return true
    if (parsed.protocol === 'app:') {
      return (
        !parsed.username &&
        !parsed.password &&
        Boolean(parsed.hostname) &&
        (parsed.pathname === '' || parsed.pathname === '/') &&
        !parsed.search &&
        !parsed.hash
      )
    }
    if (parsed.username || parsed.password || parsed.origin !== origin) return false
    return parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  } catch {
    return false
  }
}

/** Local asset protocol used by the renderer Whisper worker. */
export function createAsrModelProtocolHandler(
  options: AsrModelProtocolOptions
): (request: { url: string; headers?: { get(name: string): string | null } }) => Promise<Response> {
  return async (request) => {
    const origin = request.headers?.get('origin')?.trim() || null
    const trustedOrigin = origin !== null && isTrustedAsrOrigin(origin)
    const respond = (body: ConstructorParameters<typeof Response>[0], init: ResponseInit = {}): Response => {
      const headers = new Headers(init.headers)
      if (origin !== null) {
        headers.set('Vary', 'Origin')
        if (trustedOrigin) headers.set('Access-Control-Allow-Origin', origin)
      }
      return new Response(body, { ...init, headers })
    }
    if (origin !== null && !trustedOrigin) {
      return respond(null, { status: 403 })
    }
    let url: URL
    let rel: string
    try {
      url = new URL(request.url)
      rel = decodeURIComponent(url.pathname).slice(1)
    } catch {
      return respond(null, { status: 400 })
    }
    try {
      if (
        url.protocol !== 'asr-model:' ||
        (url.host !== 'models' && url.host !== 'ort') ||
        url.username ||
        url.password
      ) {
        return respond(null, { status: 403 })
      }
      // Reject cross-platform path syntax before resolving. URL normalization alone does not catch
      // encoded separators, and a parent resources-root check would permit sibling app source files.
      if (isAbsolute(rel) || /[\\:\0]/.test(rel) || rel.split('/').includes('..')) return respond(null, { status: 403 })
      const speechPack = options.resolveSpeechPackModels ? await options.resolveSpeechPackModels() : undefined
      // An explicit dynamic denial must never revive a stale root captured when the handler was built.
      const onlySpeechPackModels = speechPack?.useOnlySpeechPackModels ?? options.useOnlySpeechPackModels
      const speechPackRoot = options.resolveSpeechPackModels
        ? speechPack?.speechPackModelsRoot
        : options.speechPackModelsRoot
      const roots =
        url.host === 'models'
          ? onlySpeechPackModels
            ? speechPackRoot
              ? [speechPackRoot]
              : []
            : [join(options.resourcesRoot, 'models'), ...(options.userModelsRoot ? [options.userModelsRoot] : [])]
          : [join(options.resourcesRoot, 'ort')]
      let real: string | undefined
      for (const root of roots) {
        try {
          const candidate = realpathSync(resolve(root, rel))
          if (!isInsideResourceBase(realResourceBase(root), candidate)) return respond(null, { status: 403 })
          if (!statSync(candidate).isFile()) return respond(null, { status: 404 })
          real = candidate
          break
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
      if (!real) return respond(null, { status: 404 })
      const response = await options.readLocal(pathToFileURL(real).toString())
      const types: Record<string, string> = {
        '.mjs': 'text/javascript',
        '.js': 'text/javascript',
        '.wasm': 'application/wasm',
        '.json': 'application/json',
        '.onnx': 'application/octet-stream',
        '.txt': 'text/plain'
      }
      const headers = new Headers(response.headers)
      const mime = types[extname(real).toLowerCase()]
      if (mime) headers.set('Content-Type', mime)
      if (!headers.has('Content-Length')) headers.set('Content-Length', String(statSync(real).size))
      return respond(response.body, { status: response.status, statusText: response.statusText, headers })
    } catch {
      return respond(null, { status: 500 })
    }
  }
}
