#!/usr/bin/env node
/**
 * The vendored TinyASR sources must be exactly the files listed in native/tinyasr-core/SHA256SUMS: nothing
 * changed, added or removed. The library is never edited here (native/tinyasr-core/UPSTREAM.md).
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const CRATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'tinyasr-core')

function filesUnder(dir, root = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return filesUnder(full, root)
    return [relative(root, full).replace(/\\/g, '/')]
  })
}

/** One line per difference; empty when the folder matches the list. */
export function vendorProblems(vendorDir, sums) {
  const listed = new Map()
  for (const line of sums.split('\n')) {
    const match = /^([a-f0-9]{64}) {2}(.+?)\r?$/.exec(line)
    if (match) listed.set(match[2], match[1])
  }
  if (listed.size === 0) return ['the list of checksums is empty']
  const problems = []
  const present = new Set(filesUnder(vendorDir))
  for (const [file, sha256] of listed) {
    if (!present.has(file)) problems.push(`missing: ${file}`)
    else if (
      createHash('sha256')
        .update(readFileSync(join(vendorDir, file)))
        .digest('hex') !== sha256
    )
      problems.push(`changed: ${file}`)
  }
  for (const file of present) if (!listed.has(file)) problems.push(`not listed: ${file}`)
  return problems.sort()
}

export function checkTinyAsrVendor(crate = CRATE) {
  return vendorProblems(join(crate, 'vendor', 'tinyasr'), readFileSync(join(crate, 'SHA256SUMS'), 'utf8'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = checkTinyAsrVendor()
  if (problems.length > 0) {
    console.error(`tinyasr vendor check failed:\n${problems.join('\n')}`)
    process.exit(1)
  }
  console.log('tinyasr vendor check: the sources match SHA256SUMS')
}
