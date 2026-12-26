// A local OpenAI-compatible endpoint that streams markdown, and the throwaway certificate that serves it. The app
// accepts https custom endpoints only and ignores NODE_EXTRA_CA_CERTS (fuse), but does read the Windows root store,
// so a hosted runner trusts one single-host, non-CA certificate for the length of the measurement.
import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import { join } from 'node:path'
import { isHostedRunner } from './windows-host.mjs'

const BODY =
  '## Answer\n\nHere is a **clear** plan with a table and code.\n\n| Step | Owner | Due |\n|---|---|---|\n' +
  '| Scope | Team A | Monday |\n| Build | Team B | Friday |\n\n- First point with `inline code` and detail to wrap.\n' +
  '- Second point that explains the trade-off.\n\n```ts\nexport const add = (a: number, b: number) => a + b\n```\n\n' +
  'A closing paragraph long enough to wrap and to keep the markdown parser busy for every new token.\n\n'

// CA:FALSE: the certificate can prove 127.0.0.1 only and can sign nothing else.
const CONFIG = `[req]
distinguished_name = dn
x509_extensions = v3
prompt = no
[dn]
CN = 127.0.0.1
[v3]
subjectAltName = IP:127.0.0.1
basicConstraints = critical,CA:FALSE
extendedKeyUsage = serverAuth
`

export function makeCertificate(directory) {
  const [config, key, cert] = ['openssl.cnf', 'key.pem', 'cert.pem'].map((name) => join(directory, name))
  writeFileSync(config, CONFIG)
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-config', config, '-keyout', key, '-out', cert],
    { stdio: 'ignore', timeout: 60_000 }
  )
  return { certPath: cert, key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') }
}

/** Trust the certificate on a hosted Windows runner only. Returns the function that removes it again. */
export function trustOnRunner({ certPath, cert }, env = process.env) {
  if (!isHostedRunner(env)) throw new Error('the certificate is only ever trusted on a hosted CI runner')
  const certutil = (args) => execFileSync('certutil', args, { stdio: 'ignore', timeout: 60_000 })
  certutil(['-f', '-addstore', 'Root', certPath])
  const thumbprint = new X509Certificate(cert).fingerprint.replaceAll(':', '')
  return () => certutil(['-delstore', 'Root', thumbprint])
}

// `reply` gives the whole answer text for one request body; without it every request gets the long markdown.
export function startMock({ key, cert, tokensPerSecond = 60, tokens = 900, reply }) {
  const server = https.createServer({ key, cert }, (request, response) => {
    let raw = ''
    request.on('data', (data) => (raw += data))
    request.on('end', () => {
      let body = {}
      try {
        body = JSON.parse(raw)
      } catch {}
      const json = (value) => {
        response.setHeader('content-type', 'application/json')
        response.end(JSON.stringify(value))
      }
      if (/models/.test(request.url)) return json({ object: 'list', data: [{ id: 'mock', object: 'model' }] })
      const words = (reply ? reply(body) : BODY.repeat(20)).match(/\S+\s*|\s+/g).slice(0, tokens)
      const envelope = { id: 'x', model: 'mock' }
      if (!body.stream) {
        const message = { role: 'assistant', content: words.join('') }
        return json({
          ...envelope,
          object: 'chat.completion',
          choices: [{ index: 0, finish_reason: 'stop', message }]
        })
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (delta, finish) =>
        response.write(
          `data: ${JSON.stringify({ ...envelope, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
        )
      let next = 0
      const timer = setInterval(() => {
        if (next < words.length && !response.destroyed) return send({ content: words[next++] }, null)
        clearInterval(timer)
        send({}, 'stop')
        response.end('data: [DONE]\n\n')
      }, 1000 / tokensPerSecond)
      response.on('close', () => clearInterval(timer))
    })
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `https://127.0.0.1:${server.address().port}/v1`,
        close: () => {
          server.closeAllConnections()
          server.close()
        }
      })
    })
  )
}
