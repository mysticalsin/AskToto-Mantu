import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { evaluateSigningGate, hasAuthenticodeBlob } from './windows-signature-gate.mjs'

/** Minimal PE32+ image: DOS header -> PE header -> optional header with a security directory entry. */
function pe(security?: { offset: number; size: number }): Buffer {
  const buf = Buffer.alloc(0x400)
  buf.write('MZ', 0, 'latin1')
  buf.writeUInt32LE(0x80, 0x3c)
  buf.write('PE\0\0', 0x80, 'latin1')
  const optional = 0x80 + 24
  buf.writeUInt16LE(0x20b, optional)
  if (security) {
    buf.writeUInt32LE(security.offset, optional + 112 + 4 * 8)
    buf.writeUInt32LE(security.size, optional + 112 + 4 * 8 + 4)
  }
  return buf
}

const dirs: string[] = []
function stage(name: string, bytes: Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'sig-gate-'))
  dirs.push(dir)
  writeFileSync(join(dir, name), bytes)
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('Windows signing gate (NEW-5)', () => {
  it('sees an Authenticode blob only when the security directory points inside the file', () => {
    expect(hasAuthenticodeBlob(pe({ offset: 0x200, size: 0x100 }))).toBe(true)
    expect(hasAuthenticodeBlob(pe())).toBe(false)
    expect(hasAuthenticodeBlob(pe({ offset: 0x3f0, size: 0x100 }))).toBe(false)
    expect(hasAuthenticodeBlob(Buffer.from('not a pe file'))).toBe(false)
  })

  it('WINDOWS_SIGNING_REQUIRED=true FAILS on an unsigned installer', () => {
    const dir = stage('Metis-Setup-2.12.0.exe', pe())
    const r = evaluateSigningGate({ dir, required: 'true' })
    expect(r.ok).toBe(false)
    expect(r.level).toBe('error')
  })

  it('WINDOWS_SIGNING_REQUIRED=true FAILS when no installer is staged', () => {
    const dir = stage('readme.txt', Buffer.from('x'))
    expect(evaluateSigningGate({ dir, required: 'true' }).ok).toBe(false)
  })

  it('WINDOWS_SIGNING_REQUIRED=true passes a signed installer', () => {
    const dir = stage('Metis-Setup-2.12.0.exe', pe({ offset: 0x200, size: 0x100 }))
    expect(evaluateSigningGate({ dir, required: 'true' }).ok).toBe(true)
  })

  it('the switch is case- and space-tolerant so a typo cannot silently turn it off', () => {
    const dir = stage('Metis-Setup-2.12.0.exe', pe())
    expect(evaluateSigningGate({ dir, required: ' TRUE ' }).ok).toBe(false)
  })

  it.each([undefined, '', 'false'])('default off (%s) never fails but warns visibly on unsigned', (required) => {
    const dir = stage('Metis-Setup-2.12.0.exe', pe())
    const r = evaluateSigningGate({ dir, required })
    expect(r.ok).toBe(true)
    expect(r.level).toBe('warning')
    expect(r.message).toMatch(/unsigned/i)
  })

  it('promote-candidate.yml runs the gate with the repo variable before publishing', () => {
    const wf = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'promote-candidate.yml'), 'utf8')
    expect(wf).toMatch(/WINDOWS_SIGNING_REQUIRED: \$\{\{ vars\.WINDOWS_SIGNING_REQUIRED \}\}/)
    const gate = wf.indexOf('scripts/qa/windows-signature-gate.mjs')
    expect(gate).toBeGreaterThan(0)
    expect(gate).toBeLessThan(wf.indexOf('scripts/qa/publish-dual-release.mjs'))
  })
})
