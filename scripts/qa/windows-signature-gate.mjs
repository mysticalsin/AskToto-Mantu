#!/usr/bin/env node
// NEW-5: promote-candidate gate for the Windows installer's Authenticode signature.
//
// Windows candidates are built unsigned by design until the owner has a code-signing certificate. This gate
// is OFF by default (a visible ::warning:: names the unsigned installer). Setting the repository variable
// WINDOWS_SIGNING_REQUIRED=true turns an unsigned (or missing) installer into a hard failure.
//
// It checks that the PE file carries an Authenticode certificate table (the "security" data directory points
// inside the file). That proves a signature is PRESENT, not that the chain is trusted: the release workflow
// still compares the certificate to WIN_CSC_EXPECTED_SUBJECT, and Windows verifies the chain at install time.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const INSTALLER = /^Metis-Setup-.+\.exe$/

/** True when the PE optional header's certificate-table entry (data directory 4) lies inside the file. */
export function hasAuthenticodeBlob(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 0x40 || buf.toString('latin1', 0, 2) !== 'MZ') return false
  const peOffset = buf.readUInt32LE(0x3c)
  if (peOffset + 24 + 2 > buf.length || buf.toString('latin1', peOffset, peOffset + 4) !== 'PE\0\0') return false
  const optional = peOffset + 24
  const magic = buf.readUInt16LE(optional)
  const dirs = optional + (magic === 0x20b ? 112 : magic === 0x10b ? 96 : -1)
  if (dirs < optional || dirs + 5 * 8 > buf.length) return false
  const offset = buf.readUInt32LE(dirs + 4 * 8)
  const size = buf.readUInt32LE(dirs + 4 * 8 + 4)
  return offset > 0 && size > 8 && offset + size <= buf.length
}

/** @returns {{ ok: boolean, level: 'notice' | 'warning' | 'error', message: string }} */
export function evaluateSigningGate({ dir, required }) {
  const enforce =
    String(required ?? '')
      .trim()
      .toLowerCase() === 'true'
  let installers = []
  try {
    installers = readdirSync(dir).filter((n) => INSTALLER.test(n))
  } catch {
    installers = []
  }
  const unsigned = installers.filter((n) => !hasAuthenticodeBlob(readFileSync(join(dir, n))))
  if (installers.length > 0 && unsigned.length === 0) {
    return { ok: true, level: 'notice', message: 'Windows installer carries an Authenticode signature.' }
  }
  const what =
    installers.length === 0
      ? 'No Windows installer (Metis-Setup-*.exe) was staged'
      : `Unsigned Windows installer: ${unsigned.join(', ')}`
  if (enforce) {
    return { ok: false, level: 'error', message: `${what}; WINDOWS_SIGNING_REQUIRED=true refuses to promote it.` }
  }
  return {
    ok: true,
    level: 'warning',
    message: `${what}. Windows users will see an unsigned-publisher warning. Set the repository variable WINDOWS_SIGNING_REQUIRED=true to make this a failure once a certificate is in place.`
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = evaluateSigningGate({
    dir: process.argv[2] ?? 'downloads',
    required: process.env.WINDOWS_SIGNING_REQUIRED
  })
  console.log(`::${result.level}::${result.message}`)
  process.exit(result.ok ? 0 : 1)
}
