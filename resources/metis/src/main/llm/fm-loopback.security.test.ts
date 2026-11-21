import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as fm from './fm-runtime'

function listen(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('no port'))
        return
      }
      resolve(address.port)
    })
  })
}

function status(port: number, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST', headers },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      }
    )
    req.on('error', reject)
    req.end()
  })
}

describe('METIS-08 foundation models loopback gate', () => {
  it('stops sending the placeholder fm-loopback api key', () => {
    const local = readFileSync(new URL('./local.ts', import.meta.url), 'utf8')
    expect(local).not.toMatch(/apiKey:\s*'fm-loopback'/)
    expect(local).toMatch(/fmRuntime\.sessionKey\(\)/)
  })

  it('answers 401 without the per-launch token and refuses a non-loopback Host', async () => {
    const create = (
      fm as {
        createFmLoopbackGate?: (options: { token: string; upstreamPort: number }) => Promise<{
          port: number
          close: () => Promise<void>
        }>
      }
    ).createFmLoopbackGate
    expect(typeof create).toBe('function')

    const token = 'synthetic-fm-token-0123456789abcdef'
    const upstream = createServer((_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
    const upstreamPort = await listen(upstream)
    const gate = await create!({ token, upstreamPort })
    try {
      expect(fm.buildServeArgs('/tmp/synthetic-fm.sock').join(' ')).not.toContain(token)
      expect(await status(gate.port, { host: `127.0.0.1:${gate.port}` })).toBe(401)
      expect(await status(gate.port, { host: 'evil.example', authorization: `Bearer ${token}` })).toBe(403)
      expect(
        await status(gate.port, { host: `127.0.0.1:${gate.port}`, authorization: `Bearer ${token}` })
      ).toBe(200)
      expect(
        await status(gate.port, {
          host: `localhost:${gate.port}`,
          authorization: 'Bearer wrong-token-0123456789abcdef'
        })
      ).toBe(401)
    } finally {
      await gate.close()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })
})
