/**
 * download.mjs — the shared retrying HTTPS download used by the provisioning scripts
 * (fetch-managed-node.mjs). Idempotent, retry-with-backoff, verify-before-use is the caller's job.
 */

import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { get as httpsGet } from 'node:https'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const DEFAULT_RESPONSE_IDLE_TIMEOUT_MS = 30_000
const DEFAULT_MAX_ATTEMPTS = 3
const DEFAULT_BACKOFF_BASE_MS = 1_000

/** HTTPS GET with redirect following (GitHub release assets 302 to objects.githubusercontent.com).
 * The timer covers DNS, TCP/TLS setup, and response headers so a dead route cannot hang packaging. */
export function fetchStream(url, { requestGet = httpsGet, requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let timeout
    const req = requestGet(url, (res) => {
      clearTimeout(timeout)
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        const next = new URL(res.headers.location, url).toString()
        fetchStream(next, { requestGet, requestTimeoutMs }).then(resolve, reject)
        return
      }
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`HTTP ${res.statusCode} for ${url}`))
        return
      }
      resolve(res)
    })
    timeout = setTimeout(() => {
      req.destroy(new Error(`request timeout after ${requestTimeoutMs}ms for ${url}`))
    }, requestTimeoutMs)
    req.on('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
  })
}

/** Download url -> dest with retry+backoff on transient failures (mirrors fetch-models.mjs). A 4xx
 *  (bad pin/URL) never changes on retry, so it breaks out immediately instead of burning the budget.
 *  Skips outright when a non-empty archive already sits at `dest` (fetch-models.mjs's `filePresent`
 *  idiom) — the sha256 check right after this call in provision() is what actually gates trust, so a
 *  leftover archive from an interrupted prior run (e.g. one that failed during extraction, after the
 *  download itself succeeded) is reused instead of re-fetched. */
export async function download(
  url,
  dest,
  {
    requestGet = httpsGet,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    responseIdleTimeoutMs = DEFAULT_RESPONSE_IDLE_TIMEOUT_MS,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    backoffBaseMs = DEFAULT_BACKOFF_BASE_MS
  } = {}
) {
  mkdirSync(dirname(dest), { recursive: true })
  if (existsSync(dest) && statSync(dest).size > 0) {
    console.log(`  [skip-fetch] ${dest.replace(REPO_ROOT, '.')} already on disk`)
    return
  }
  if (existsSync(dest)) unlinkSync(dest)
  console.log(`  [fetch] ${url}`)
  const part = dest + '.part'
  let lastErr
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchStream(url, { requestGet, requestTimeoutMs })
      const total = Number(res.headers['content-length'] || 0)
      let got = 0
      let lastPct = -1
      const out = createWriteStream(part)
      res.setTimeout(responseIdleTimeoutMs, () => {
        res.destroy(new Error(`response idle timeout after ${responseIdleTimeoutMs}ms for ${url}`))
      })
      res.on('data', (chunk) => {
        got += chunk.length
        if (total) {
          const pct = Math.round((got / total) * 100)
          if (pct !== lastPct && pct % 10 === 0) {
            lastPct = pct
            process.stdout.write(`\r    ${pct}%  (${(got / 1024 / 1024).toFixed(1)} MB)`)
          }
        }
      })
      await pipeline(res, out)
      // IncomingMessage.setTimeout delegates to the underlying socket. After a normal response
      // finishes Node may detach that socket, so calling it here can throw while the archive is
      // already complete. The idle timer is only needed while the body is flowing; once pipeline
      // resolves the stream has ended and no timer needs clearing.
      process.stdout.write('\n')
      const size = statSync(part).size
      if (total && size !== total) throw new Error(`incomplete download: got ${size} of ${total} bytes`)
      renameSync(part, dest)
      return
    } catch (err) {
      lastErr = err
      try {
        unlinkSync(part)
      } catch {
        /* .part may not exist */
      }
      const clientErr = /HTTP 4\d\d/.test(err.message || '')
      if (attempt < maxAttempts && !clientErr) {
        const backoffMs = backoffBaseMs * 2 ** (attempt - 1)
        console.log(`  [retry ${attempt}/${maxAttempts - 1}] ${err.message}; waiting ${backoffMs}ms`)
        await new Promise((r) => setTimeout(r, backoffMs))
      } else break
    }
  }
  throw lastErr
}
