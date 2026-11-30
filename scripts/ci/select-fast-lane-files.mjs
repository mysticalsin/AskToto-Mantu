#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const INCLUDED_ROOTS = ['src/', 'scripts/', 'intelligence/src/', 'operator/', 'cloudflare-proxy/', 'meeting-bot/']
const KEPT_EXTENSION = /\.(?:[cm]?[jt]s|[jt]sx|json)$/
const PACKAGE_MANIFEST = /(?:^|\/)package(?:-lock)?\.json$/

/**
 * @param {string} path
 * @returns {boolean}
 */
function isFastLaneFile(path) {
  if (!INCLUDED_ROOTS.some((root) => path.startsWith(root))) return false
  if (PACKAGE_MANIFEST.test(path)) return false
  return KEPT_EXTENSION.test(path)
}

/**
 * Filters a diff path list down to workspace code and test files for `vitest related`.
 * @param {Iterable<string>} paths
 * @returns {string[]}
 */
export function selectFastLaneFiles(paths) {
  const seen = new Set()
  const kept = []
  for (const raw of paths) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const normalized = trimmed.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
    if (!normalized || seen.has(normalized)) continue
    if (!isFastLaneFile(normalized)) continue
    seen.add(normalized)
    kept.push(normalized)
  }
  return kept
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function main() {
  const input = await readStdin()
  const files = selectFastLaneFiles(input.split(/\r?\n/))
  if (files.length > 0) {
    process.stdout.write(`${files.join('\n')}\n`)
  }
}

function isEntrypoint() {
  if (!process.argv[1]) return false
  try {
    return fileURLToPath(import.meta.url) === realpathSync(process.argv[1])
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href
  }
}

if (isEntrypoint()) {
  main().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
