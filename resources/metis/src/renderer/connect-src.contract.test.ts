/**
 * MF-96: connect-src may name a host only when a provider base or a renderer fetch uses it.
 * Stale provider hosts fail this contract. Dev remote speech keeps the hosts that branch fetches.
 */
import { readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'

const ROOT = join(__dirname, '..', '..')
const HTML = join(ROOT, 'src', 'renderer', 'index.html')
const RENDERER = join(ROOT, 'src', 'renderer')
const SOURCE_EXT = ['.t' + 'sx', '.t' + 's']
const STALE = ['api.anthropic.com', 'api.moonshot.ai', 'api.together.xyz', 'api.fireworks.ai']

function readText(path: string): string {
  const text = ts.sys.readFile(path)
  if (text === undefined) throw new Error(`Could not read ${path}`)
  return text.replace(/\r\n/g, '\n')
}

function specifier(fromDir: string, file: string): string {
  const noExt = file.replace(/\.tsx?$/, '')
  let spec = relative(fromDir, noExt)
  if (sep !== '/') spec = spec.split(sep).join('/')
  if (!spec.startsWith('.')) spec = `./${spec}`
  return spec
}

function isSourceName(name: string): boolean {
  if (name.endsWith('.d.t' + 's')) return false
  if (name.includes('.test.') || name.includes('.spec.')) return false
  return SOURCE_EXT.some((ext) => name.endsWith(ext))
}

function productionSources(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...productionSources(path))
      continue
    }
    if (isSourceName(entry.name)) out.push(path)
  }
  return out
}

function hostsIn(text: string): Set<string> {
  const hosts = new Set<string>()
  const urlHost = /\b(?:https?|wss?):\/\/(\*\.)?([A-Za-z0-9.-]+)/g
  for (const match of text.matchAll(urlHost)) {
    const host = `${match[1] ?? ''}${match[2]}`.toLowerCase().replace(/\.$/, '')
    if (host.includes('.')) hosts.add(host)
  }
  return hosts
}

/** Hosts the installed transformers.js build fetches when remote models are on. */
function transformersRemoteHosts(): Set<string> {
  const root = join(ROOT, 'node_modules', '@huggingface', 'transformers', 'src')
  const env = readText(join(root, 'env.js'))
  const onnx = readText(join(root, 'backends', 'onnx.js'))
  const hub = readText(join(root, 'utils', 'hub.js'))
  const hosts = hostsIn(`${env}\n${onnx}`)
  if (hub.includes("'hf.co'") || hub.includes('"hf.co"')) hosts.add('hf.co')
  return hosts
}

/**
 * Dev-only remote ASR (whisper.worker.ts) fetches the library defaults.
 * Production sets allowRemoteModels false and uses asr-model:.
 * *.hf.co is the CDN redirect form of the hf.co apex the library accepts.
 */
function devRemoteAsrHosts(worker: string): Set<string> {
  const hosts = new Set<string>()
  if (!/allowRemoteModels\s*=\s*true/.test(worker)) return hosts
  const library = transformersRemoteHosts()
  if (worker.includes('cdn.jsdelivr.net') && library.has('cdn.jsdelivr.net')) {
    hosts.add('cdn.jsdelivr.net')
  }
  if (/HF hub|HF CDN/.test(worker) && library.has('huggingface.co')) {
    hosts.add('huggingface.co')
    if (library.has('hf.co')) hosts.add('*.hf.co')
  }
  return hosts
}

function allowedHosts(): Set<string> {
  const allowed = hostsIn(readModuleSource(__dirname, '../shared/providers').text)
  for (const file of productionSources(RENDERER)) {
    const text = readModuleSource(__dirname, specifier(__dirname, file)).text
    for (const host of hostsIn(text)) allowed.add(host)
  }
  const worker = readModuleSource(__dirname, './src/lib/whisper.worker').text
  for (const host of devRemoteAsrHosts(worker)) allowed.add(host)
  return allowed
}

function connectSrc(html: string): string {
  const at = html.indexOf('content="default-src')
  if (at < 0) throw new Error('renderer policy missing')
  const policy = html.slice(at)
  const start = policy.indexOf('connect-src')
  if (start < 0) throw new Error('connect-src missing')
  const end = policy.indexOf(';', start)
  if (end < 0) throw new Error('connect-src unterminated')
  return policy.slice(start, end)
}

function directiveHosts(directive: string): string[] {
  const hosts: string[] = []
  for (const raw of directive.split(/\s+/)) {
    if (raw === '' || raw === 'connect-src') continue
    const token = raw.replace(/^https?:\/\//, '')
    const host = (token.split('/')[0] ?? '').toLowerCase()
    if (!host || host.endsWith(':') || !host.includes('.')) continue
    if (host.includes('*') && !host.startsWith('*.')) continue
    hosts.push(host)
  }
  return hosts
}

function covered(host: string, allowed: Set<string>): boolean {
  if (allowed.has(host)) return true
  if (!host.startsWith('*.')) return false
  const apex = host.slice(2)
  const suffix = host.slice(1)
  for (const candidate of allowed) {
    if (candidate === apex || candidate.endsWith(suffix)) return true
  }
  return false
}

describe('connect-src parser', () => {
  it('refuses a renderer page with no policy', () => {
    expect(() => connectSrc('<html></html>')).toThrow(/renderer policy missing/)
  })

  it('parses wildcard hosts and ignores non-host tokens', () => {
    const directive = "connect-src 'self' blob: asr-model: https://*.dust.tt https://api.openai.com/v1"
    expect(directiveHosts(directive)).toEqual(['*.dust.tt', 'api.openai.com'])
  })

  it('ignores an empty directive and a trailing dot on a host', () => {
    expect(directiveHosts('connect-src')).toEqual([])
    expect(directiveHosts("connect-src 'self' blob:")).toEqual([])
    expect([...hostsIn('see https://example.com. and wss://stt-rt.soniox.com/x')].sort()).toEqual([
      'example.com',
      'stt-rt.soniox.com'
    ])
  })

  it('treats a wildcard as covered by its apex or a subdomain', () => {
    expect(covered('*.dust.tt', new Set(['dust.tt']))).toBe(true)
    expect(covered('*.dust.tt', new Set(['eu.dust.tt']))).toBe(true)
    expect(covered('*.hf.co', new Set(['hf.co']))).toBe(true)
    expect(covered('*.hf.co', new Set(['cdn.hf.co']))).toBe(true)
    expect(covered('*.hf.co', new Set(['huggingface.co']))).toBe(false)
    expect(covered('api.fireworks.ai', new Set(['dust.tt']))).toBe(false)
  })
})

describe('renderer connect-src contract', () => {
  const html = readText(HTML)
  const directive = connectSrc(html)

  it('lists no host absent from provider bases and renderer fetches', () => {
    const allowed = allowedHosts()
    const missing = directiveHosts(directive)
      .filter((host) => !covered(host, allowed))
      .sort()
    expect(missing).toEqual([])
    expect(directiveHosts(directive)).toEqual(
      expect.arrayContaining(['api.openai.com', 'dust.tt', '*.dust.tt'])
    )
    expect(directive).not.toMatch(/(?:^|\s)https:(?:\s|$)/)
  })

  it('drops connect-src hosts the renderer and provider bases do not use', () => {
    const allowed = allowedHosts()
    for (const host of STALE) {
      expect(covered(host, allowed), host).toBe(false)
      expect(directive, host).not.toContain(host)
    }
  })

  it('keeps dev remote-speech hosts while the worker still fetches them', () => {
    const worker = readModuleSource(__dirname, './src/lib/whisper.worker').text
    const needed = [...devRemoteAsrHosts(worker)].sort()
    expect(needed).toEqual(['*.hf.co', 'cdn.jsdelivr.net', 'huggingface.co'])
    const allowed = allowedHosts()
    for (const host of needed) {
      expect(covered(host, allowed), host).toBe(true)
      expect(directive, host).toContain(host)
    }
  })

  it('does not grant the main-process speech hosts to the renderer', () => {
    expect(directive).not.toContain('gateway.ai.cloudflare.com')
    expect(directive).not.toContain('stt-rt.soniox.com')
  })
})
