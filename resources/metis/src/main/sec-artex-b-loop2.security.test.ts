import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { asrAllowOrigin } from './asr-model-protocol'
import { buildServeArgs, createFmLoopbackGate } from './llm/fm-runtime'
import { authorizeFmRequest } from './llm/fm-loopback-gate'
import * as pins from './managed-cli-pin'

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

describe('ARTEX B loop 2', () => {
  it('does not publish an unauthenticated TCP fm serve backend', () => {
    const build = buildServeArgs as unknown as (socketPath: string) => string[]
    const args = build('/tmp/synthetic-fm.sock')
    expect(args).toEqual(['serve', '--socket', '/tmp/synthetic-fm.sock'])
    expect(args.join(' ')).not.toMatch(/--host|--port|127\.0\.0\.1/)
  })

  it('rejects a cross-site Origin at the gate even with the launch bearer', async () => {
    const token = 'synthetic-fm-token-0123456789abcdef'
    const port = 9
    const headers: { authorization?: string | null; host?: string | null; origin?: string | null } = {
      authorization: `Bearer ${token}`,
      host: `127.0.0.1:${port}`,
      origin: 'https://evil.example'
    }
    expect(authorizeFmRequest(headers, { token, port })).toBe(403)

    const upstream = createServer((_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
    const upstreamPort = await listen(upstream)
    const gate = await createFmLoopbackGate({ token, upstreamPort })
    try {
      expect(
        await status(gate.port, {
          host: `127.0.0.1:${gate.port}`,
          authorization: `Bearer ${token}`,
          origin: 'https://evil.example'
        })
      ).toBe(403)
      expect(
        await status(gate.port, {
          host: `127.0.0.1:${gate.port}`,
          authorization: `Bearer ${token}`
        })
      ).toBe(200)
    } finally {
      await gate.close()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })

  it('allows localhost CORS only outside a packaged build', () => {
    expect(asrAllowOrigin('http://localhost:5173', { packaged: true })).toBeNull()
    expect(asrAllowOrigin('http://127.0.0.1:5173', { packaged: true })).toBeNull()
    expect(asrAllowOrigin('http://localhost', { packaged: true })).toBeNull()
    expect(asrAllowOrigin('file://', { packaged: true })).toBe('file://')
    expect(asrAllowOrigin('null', { packaged: true })).toBe('null')
    expect(asrAllowOrigin('http://localhost:5173', { packaged: false })).toBe('http://localhost:5173')
    expect(asrAllowOrigin('http://127.0.0.1:1', { packaged: false })).toBe('http://127.0.0.1:1')
  })

  it('the provider-error comment agrees with the line that is logged', () => {
    const src = readFileSync(new URL('./mcp/provider-error-log.ts', import.meta.url), 'utf8')
    const commentStart = src.indexOf('/**')
    const comment = src.slice(commentStart, src.indexOf('*/', commentStart))
    expect(src).toMatch(/return `\$\{name\} http=\$\{http\} \$\{scrubbed\}`/)
    expect(comment).toMatch(/redacted message/i)
    expect(comment).not.toMatch(/message is not logged/i)
  })

  it('does not export the test-only pin setter from the production module', () => {
    expect('testingOnlySetManagedCliPins' in pins).toBe(false)
    const src = readFileSync(new URL('./managed-cli-pin.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/export\s+function\s+testingOnlySetManagedCliPins/)
    expect(src).not.toMatch(/export\s*\{[^}]*testingOnlySetManagedCliPins/)
  })
})
