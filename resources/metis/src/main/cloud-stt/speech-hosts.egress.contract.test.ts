/**
 * MF-96: every host the cloud-stt modules open is named in the egress host table,
 * as a direct socket, with meeting audio and the setting that opens it.
 * The broker WebSocket gap stays documented. A row does not widen egressAllowlist.
 */
import { readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'

const HERE = __dirname
const DOC = join(HERE, '../../../docs/NETWORK-EGRESS.md')
const SOURCE_EXT = ['.t' + 'sx', '.t' + 's']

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

function connectionHosts(): string[] {
  const hosts = new Set<string>()
  for (const file of productionSources(HERE)) {
    const text = readModuleSource(HERE, specifier(HERE, file)).text
    for (const host of hostsIn(text)) hosts.add(host)
  }
  return [...hosts].sort()
}

function tableRow(doc: string, host: string): string | undefined {
  return doc.split('\n').find((line) => line.startsWith('|') && line.includes(host))
}

function allowlistSample(doc: string): string {
  const start = doc.indexOf('```json')
  if (start < 0) throw new Error('egress allowlist sample missing')
  const end = doc.indexOf('```', start + 7)
  if (end < 0) throw new Error('egress allowlist sample unterminated')
  return doc.slice(start, end)
}

describe('cloud-stt host scanner', () => {
  it('reads scheme-bearing hosts and ignores a bare name', () => {
    const hosts = [...hostsIn('gateway.ai.cloudflare.com is named, wss://stt-rt.soniox.com/x is opened')]
    expect(hosts).toEqual(['stt-rt.soniox.com'])
  })

  it('does not treat a prose mention as a table row', () => {
    const fake = 'gateway.ai.cloudflare.com is open\n| Other | example.com | x | y |\n'
    expect(tableRow(fake, 'gateway.ai.cloudflare.com')).toBeUndefined()
  })
})

describe('cloud-stt egress contract', () => {
  const doc = readText(DOC)

  it('names every cloud-stt connection host in the egress host table', () => {
    const hosts = connectionHosts()
    expect(hosts).toEqual(['gateway.ai.cloudflare.com'])
    for (const host of hosts) {
      const row = tableRow(doc, host)
      expect(row, host).toEqual(expect.stringMatching(/Direct, not via Operator/))
      expect(row, host).toEqual(expect.stringMatching(/Meeting audio/))
      expect(row, host).toEqual(expect.stringMatching(/On-device engine/))
    }
    expect(tableRow(doc, 'gateway.ai.cloudflare.com')).toEqual(expect.stringMatching(/Nova-3 direct token/))
    expect(tableRow(doc, 'stt-rt.soniox.com')).toBeUndefined()
    expect(doc).toContain('Transcript source')
    expect(doc).toContain('direct-token')
    expect(doc).toContain('16 kHz linear PCM')
    expect(doc).toContain('A row here does not add a host to `egressAllowlist`')
    expect(doc).toContain('which `egressAllowlist` does not see')
    const sample = allowlistSample(doc)
    expect(sample).not.toContain('gateway.ai.cloudflare.com')
    expect(sample).not.toContain('stt-rt.soniox.com')
  })

  it('still refuses a direct socket that an admin allowlist omits', () => {
    const session = readModuleSource(HERE, './live-session').text
    const adapter = readModuleSource(HERE, './adapter').text
    expect(adapter).toContain('wss://gateway.ai.cloudflare.com/')
    expect(session).toMatch(/creds\.provider !== 'cloudflare-nova3'/)
    expect(session).toMatch(/buildNova3GatewayWsUrl\(/)
    const checked = session.indexOf('this.assertEgressAllowed(url)')
    const opened = session.indexOf('new this.Ws(url')
    expect(checked).toBeGreaterThan(-1)
    expect(opened).toBeGreaterThan(checked)
    expect(session.match(/new this\.Ws\(/g)).toEqual(['new this.Ws('])
    expect(session).not.toContain('creds.wsUrl')
    expect(session).toMatch(/hostAllowed\(host, this\.opts\.egressAllowlist \?\? null\)/)
    expect(session).toMatch(/throw new CloudSttEgressError\(\)/)
  })
})
