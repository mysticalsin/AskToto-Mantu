// Entry point of the Métis VibeApps container: one HTTP server on 0.0.0.0:$PORT, no state between requests.

import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { readConfig } from './src/config.mjs'
import { createHandler } from './src/handler.mjs'
import { keyVaultReader, secretsLoader } from './src/secrets.mjs'

const MAX_HEADER_BYTES = 16 * 1024

const config = readConfig()
const landingHtml = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8')
const readSecret = keyVaultReader({ keyVaultUri: config.keyVaultUri })
const handle = createHandler({
  config,
  landingHtml,
  loadSecrets: secretsLoader({ readSecret, trustMode: config.trustMode })
})

if (config.trustMode === 'unverified') {
  console.warn('identity: DEGRADED trust mode — forwarded user headers are not verified (dev only)')
}

const server = createServer({ maxHeaderSize: MAX_HEADER_BYTES }, async (req, res) => {
  const started = Date.now()
  let status = 500
  try {
    // Requests carry no body we read; drain whatever comes so the socket can be reused.
    req.resume()
    const out = await handle({ method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers })
    status = out.status
    res.writeHead(out.status, out.headers)
    res.end(req.method === 'HEAD' ? undefined : out.body)
  } catch (err) {
    console.error(`identity: request failed: ${err instanceof Error ? err.message : 'unknown error'}`)
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end('Something went wrong.')
  } finally {
    // Path only: the query carries the sign-in state and the response carries tokens; neither is ever logged.
    const path = (req.url ?? '/').split('?')[0]
    console.log(`${req.method} ${path} ${status} ${Date.now() - started}ms`)
  }
})

server.listen(config.port, '0.0.0.0', () => {
  console.log(`identity: listening on ${config.port} (${config.environment}, base ${config.basePath})`)
})

// VibeApps guide §3a: stop taking new work on SIGTERM and finish open requests within 30 seconds.
function shutdown() {
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 25_000).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
