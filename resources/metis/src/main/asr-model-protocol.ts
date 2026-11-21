import { realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isInsideResourceBase, realResourceBase } from './asr-model-path'

/**
 * CORS allow-origin for asr-model://. Absent Origin and a bare file origin map to the packaged
 * renderer. Localhost http is the dev server only, and is refused when packaged is true.
 * Anything else, including a public https origin, is refused.
 */
function isPackagedApp(): boolean {
  if (!process.versions.electron) return false
  try {
    const electron = require('electron') as { app?: { isPackaged?: boolean } }
    return electron.app?.isPackaged === true
  } catch {
    return false
  }
}

export function asrAllowOrigin(origin: string | null, options?: { packaged?: boolean }): string | null {
  const packaged = options?.packaged === true
  if (origin === null || origin === '') return 'file://'
  if (origin === 'null') return 'null'
  if (origin === 'file://' || origin.startsWith('file://')) return 'file://'
  if (origin.includes('@') || origin.includes('\\')) return null
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return null
  }
  if (url.protocol !== 'http:') return null
  if (packaged) return null
  if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return null
  if (url.username || url.password) return null
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return null
  const port = url.port === '' ? 80 : Number(url.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return url.origin
}

function requestOrigin(request: { headers?: { get?(name: string): string | null } }): string | null {
  const get = request.headers?.get
  if (typeof get !== 'function') return null
  return get.call(request.headers, 'origin')
}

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

/** Local asset protocol used by the renderer Whisper worker. */
export function createAsrModelProtocolHandler(
  options: AsrModelProtocolOptions
): (request: { url: string; headers?: { get(name: string): string | null } }) => Promise<Response> {
  return async (request) => {
    const allowOrigin = asrAllowOrigin(requestOrigin(request), { packaged: isPackagedApp() })
    const respond = (body: ConstructorParameters<typeof Response>[0], init: ResponseInit = {}): Response => {
      const headers = new Headers(init.headers)
      if (allowOrigin !== null) headers.set('Access-Control-Allow-Origin', allowOrigin)
      return new Response(body, { ...init, headers })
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
