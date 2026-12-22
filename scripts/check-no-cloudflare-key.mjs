#!/usr/bin/env node
/**
 * check-no-cloudflare-key.mjs [output-directory] — refuses a release that carries a leftover Cloudflare key bundle.
 *
 * The app has no Cloudflare AI provider, so no build may hold a key for it. A checkout or a reused output
 * directory can still hold the bundle an earlier build wrote; it stops the release here instead of shipping.
 * Without an argument only the build folder is checked. With one, every packaged cloudflare-embed folder
 * under it is checked too. Nothing is read or printed from a bundle: only its path.
 */
import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE_DIR = 'cloudflare-embed'

/** Every file under `dir` that sits inside a bundle folder; the tracked empty .gitkeep is not a bundle. */
function bundleFiles(dir, inside = basename(dir) === BUNDLE_DIR) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    // A Dirent for a symlink is not a directory, so framework links cannot loop the walk.
    if (entry.isDirectory()) return bundleFiles(path, inside || entry.name === BUNDLE_DIR)
    return inside && entry.name !== '.gitkeep' && entry.name !== '.DS_Store' ? [path] : []
  })
}

/** @param {{ root?: string, outputDir?: string }} [options] @returns {{ ok: boolean, message: string }} */
export function checkNoCloudflareKey({ root = REPO_ROOT, outputDir } = {}) {
  const found = [
    ...bundleFiles(join(root, 'build', BUNDLE_DIR)),
    ...(outputDir ? bundleFiles(resolve(outputDir)) : [])
  ]
  return found.length
    ? {
        ok: false,
        message:
          '[check:no-cloudflare-key] FAIL - a leftover Cloudflare key bundle is present. The app no longer uses ' +
          `it and it must not ship. Delete these files and build again:\n  ${found.join('\n  ')}`
      }
    : { ok: true, message: '[check:no-cloudflare-key] OK - no Cloudflare key bundle' }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkNoCloudflareKey({ outputDir: process.argv[2] })
  ;(result.ok ? console.log : console.error)(result.message)
  process.exit(result.ok ? 0 : 1)
}
