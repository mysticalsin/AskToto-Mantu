/** A cut model download keeps its bytes and asks only for the rest. The caller still checks size and digest. */
import { createHash, type Hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { rm, stat } from 'node:fs/promises'

export interface ResumablePart {
  path: string
  /** Bytes already on disk, 0 to start over. */
  have: number
  /** Digest of those bytes, to be fed with the rest. */
  hash: Hash
  headers: Record<string, string> | undefined
}

export async function openResumablePart(path: string, total: number): Promise<ResumablePart> {
  const have = await stat(path).then(
    (item) => item.size,
    () => 0
  )
  const hash = createHash('sha256')
  if (have <= 0 || have >= total) {
    await rm(path, { force: true })
    return { path, have: 0, hash, headers: undefined }
  }
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return { path, have, hash, headers: { Range: `bytes=${have}-` } }
}

export function sha256Of(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk: string | Buffer) => hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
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
