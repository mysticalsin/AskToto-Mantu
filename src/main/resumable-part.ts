/** A cut model download keeps its bytes and asks only for the rest. The caller still checks size and digest. */
import { createHash, type Hash } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { hashFileInto } from './infra/storage/file-digest'

type ModelFetch = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>

/** The proxies the main-process fetch can use. One named in ALL_PROXY alone is not among them. */
const FETCH_PROXY_VARS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']

/** `net.fetch` knows only the system proxy. One named in the environment is honoured by the main-process fetch. */
export const proxyFetch =
  (systemFetch: ModelFetch): ModelFetch =>
  (url, init) =>
    FETCH_PROXY_VARS.some((name) => process.env[name]) ? fetch(url, init) : systemFetch(url, init)

export interface ResumablePart {
  path: string
  /** Bytes already on disk, 0 to start over. */
  have: number
  /** Digest of those bytes, to be fed with the rest. */
  hash: Hash
  headers: Record<string, string> | undefined
}

const sizeOf = (path: string): Promise<number> =>
  stat(path).then(
    (item) => item.size,
    () => 0
  )

/** Bytes of a model already here: finished files and what arrived of a cut one. A disk check must not ask for them again. */
export async function bytesOnDisk(dir: string, files: readonly { filename: string; bytes: number }[]): Promise<number> {
  let total = 0
  for (const file of files) {
    const path = join(dir, file.filename)
    total += (await sizeOf(path)) === file.bytes ? file.bytes : Math.min(await sizeOf(`${path}.part`), file.bytes)
  }
  return total
}

export async function openResumablePart(path: string, total: number): Promise<ResumablePart> {
  const have = await sizeOf(path)
  const hash = createHash('sha256')
  if (have <= 0 || have >= total) {
    await rm(path, { force: true })
    return { path, have: 0, hash, headers: undefined }
  }
  await hashFileInto(hash, path)
  return { path, have, hash, headers: { Range: `bytes=${have}-` } }
}

/**
 * True when the reply continues the file; a 200 reply sends the whole file again. Any other partial reply drops what
 * is on disk, or every later try would ask the same way and fail the same way.
 */
export async function continuesPart(response: Response, part: ResumablePart): Promise<boolean> {
  if (response.status !== 206) return false
  if (part.have > 0 && response.headers.get('content-range')?.startsWith(`bytes ${part.have}-`)) return true
  await rm(part.path, { force: true })
  throw new Error('HTTP 206')
}
