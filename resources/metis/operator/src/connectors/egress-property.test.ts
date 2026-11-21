/**
 * Verifier-owned property and boundary checks for the SSRF classifier.
 *
 * The expected block/allow decision is computed here from the published ranges
 * (loopback, RFC 1918, link-local, CGNAT RFC 6598, this-network, benchmarking
 * 198.18/15, IETF 192.0.0.0/24, multicast, reserved 240/4 including the limited
 * broadcast, and IPv4-mapped IPv6). It does not call the implementation to
 * decide the oracle.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isUnsafeProbeHost, safeProbeUrl } from './probe'

function specPrivateV4(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0 && c === 0) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true
  return false
}

function ipv4ToInt(a: number, b: number, c: number, d: number): number {
  return ((a * 256 + b) * 256 + c) * 256 + d
}

function mappedHex(a: number, b: number, c: number, d: number): string {
  const hi = (a << 8) | b
  const lo = (c << 8) | d
  return `::ffff:${hi.toString(16)}:${lo.toString(16)}`
}

function lcg(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state
  }
}

const BOUNDARIES: Array<[number, number, number, number]> = [
  [0, 0, 0, 0],
  [0, 255, 255, 255],
  [1, 0, 0, 0],
  [9, 255, 255, 255],
  [10, 0, 0, 0],
  [10, 255, 255, 255],
  [11, 0, 0, 0],
  [100, 63, 255, 255],
  [100, 64, 0, 0],
  [100, 64, 0, 1],
  [100, 127, 255, 255],
  [100, 128, 0, 0],
  [126, 255, 255, 255],
  [127, 0, 0, 0],
  [127, 0, 0, 1],
  [127, 255, 255, 255],
  [128, 0, 0, 0],
  [169, 253, 255, 255],
  [169, 254, 0, 0],
  [169, 254, 169, 254],
  [169, 254, 255, 255],
  [169, 255, 0, 0],
  [172, 15, 255, 255],
  [172, 16, 0, 0],
  [172, 31, 255, 255],
  [172, 32, 0, 0],
  [192, 167, 255, 255],
  [192, 168, 0, 0],
  [192, 168, 255, 255],
  [192, 169, 0, 0],
  [8, 8, 8, 8],
  [1, 1, 1, 1],
  [192, 0, 0, 0],
  [192, 0, 0, 8],
  [192, 0, 0, 255],
  [192, 0, 1, 0],
  [198, 17, 255, 255],
  [198, 18, 0, 0],
  [198, 19, 255, 255],
  [198, 20, 0, 0],
  [223, 255, 255, 255],
  [224, 0, 0, 0],
  [224, 0, 0, 1],
  [239, 255, 255, 255],
  [240, 0, 0, 0],
  [240, 0, 0, 1],
  [255, 255, 255, 255]
]

describe('egress address property (verifier-owned)', () => {
  it('matches the RFC block decision for dotted IPv4 and IPv4-mapped IPv6', () => {
    const next = lcg(0xa11e)
    const samples: Array<[number, number, number, number]> = [...BOUNDARIES]
    for (let i = 0; i < 48; i++) {
      samples.push([next() % 256, next() % 256, next() % 256, next() % 256])
    }
    for (const [a, b, c, d] of samples) {
      const blocked = specPrivateV4(a, b, c, d)
      const dotted = `${a}.${b}.${c}.${d}`
      expect(isUnsafeProbeHost(dotted), dotted).toBe(blocked)
      const mapped = mappedHex(a, b, c, d)
      expect(isUnsafeProbeHost(mapped), mapped).toBe(true)
      const viaUrl = new URL(`https://${ipv4ToInt(a, b, c, d)}/`).hostname
      expect(isUnsafeProbeHost(viaUrl), `decimal ${dotted}`).toBe(blocked)
    }
  })

  it('blocks URL-normalized decimal, hex, octal, and short encodings of loopback', () => {
    for (const raw of ['https://2130706433/', 'https://0x7f.0.0.1/', 'https://0177.0.0.1/', 'https://127.1/', 'https://[::ffff:127.0.0.1]/']) {
      const check = safeProbeUrl(raw)
      expect(check.ok, raw).toBe(false)
      expect(check.error?.code, raw).toBe('blocked-host')
    }
  })

  it('allows the public address on each side of a blocked range', () => {
    for (const host of ['1.1.1.1', '8.8.8.8', '100.63.255.255', '100.128.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255', '192.169.0.0', '169.253.255.255', '169.255.0.0', '192.0.1.1', '198.17.255.255', '198.20.0.0', '223.255.255.255']) {
      expect(isUnsafeProbeHost(host), host).toBe(false)
      expect(safeProbeUrl(`https://${host}/`).ok, host).toBe(true)
    }
  })

  it('blocks benchmarking, IETF protocol, reserved, and broadcast IPv4 literals', () => {
    for (const host of ['198.18.0.1', '198.19.255.255', '192.0.0.0', '192.0.0.8', '192.0.0.171', '192.0.0.255', '240.0.0.1', '255.255.255.255']) {
      expect(isUnsafeProbeHost(host), host).toBe(true)
      expect(safeProbeUrl(`https://${host}/`).ok, host).toBe(false)
    }
  })

  it('blocks NAT64, 6to4, SIIT, and site-local IPv6, including the embedded IPv4', () => {
    for (const host of [
      '64:ff9b::',
      '64:ff9b::808:808',
      '64:ff9b::a00:1',
      '64:ff9b::c612:1',
      '2002::',
      '2002:808:808::',
      '2002:a00:1::',
      '2002:c612:1::',
      '::ffff:0:808:808',
      '::ffff:0:a00:1',
      '0:0:0:0:ffff:0:808:808',
      'fec0::1',
      'feff::1',
      '::c612:1'
    ]) {
      expect(isUnsafeProbeHost(host), host).toBe(true)
      expect(safeProbeUrl(`https://[${host}]/`).ok, host).toBe(false)
    }
  })

  it('allows IPv6 just outside NAT64, 6to4, and site-local', () => {
    for (const host of ['64:ff9c::1', '64:ff9b:0:0:0:1::', '2001:4860:4860::8888', '2003::1', '2606:4700:4700::1111', 'fe00::1']) {
      expect(isUnsafeProbeHost(host), host).toBe(false)
      expect(safeProbeUrl(`https://[${host}]/`).ok, host).toBe(true)
    }
  })

  it('refuses userinfo, a non-default port, and a single-label name', () => {
    expect(safeProbeUrl('https://user:secret@api.hubapi.com/x').ok).toBe(false)
    expect(safeProbeUrl('https://api.hubapi.com:8443/x').ok).toBe(false)
    expect(safeProbeUrl('https://api.hubapi.com:443/x').ok).toBe(true)
    expect(isUnsafeProbeHost('intranet')).toBe(true)
    expect(safeProbeUrl('https://intranet/mcp').ok).toBe(false)
    expect(safeProbeUrl('https://printer.local/mcp').error?.code).toBe('blocked-host')
  })
})

describe('skip/xfail gate', () => {
  it('the security tests added for this change introduce no skipped cases', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const files = [
      join(here, 'egress-property.test.ts'),
      join(here, 'probe.test.ts'),
      join(here, 'oauth.test.ts'),
      join(here, '../routes/integrations.test.ts'),
      join(here, '../routes/mcp-gateway.test.ts'),
      join(here, '../session-reflection.test.ts'),
      join(here, '../../../cloudflare-proxy/src/caller-ip.test.ts'),
      join(here, '../../../license-server/admin-session-lockout.test.mjs')
    ]
    const banned = /\.(?:skip|todo)\(|\bxit\(|\bxdescribe\(/
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      expect(text, file).not.toMatch(banned)
    }
  })
})
