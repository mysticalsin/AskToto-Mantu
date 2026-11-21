#!/usr/bin/env node
// check-embedded-cloudflare-key.mjs <output-directory> — packaging-time guard: no package ships an
// installer-embedded Cloudflare key. The build step that wrote one is gone, so any key.json staged under
// build/cloudflare-embed/ or carried by the package is stale and refuses the build. There is no opt-in.
//
// The empty cloudflare-embed directory is still part of the package (the lean inventory expects it and
// src/main/embedded-cloudflare-key.ts still reads it); only a non-empty key.json fails.

import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const LOCAL_BUNDLE = join(repositoryRoot, 'build', 'cloudflare-embed', 'key.json')

const hasContent = (path) => existsSync(path) && statSync(path).size > 0

// Find the packaged resource dir regardless of platform layout (win-unpacked/resources, mac .app's
// Contents/Resources, or a bare 'resources' dir passed directly).
function findResourcesDir(root) {
  const candidates = [
    join(root, 'win-unpacked', 'resources'),
    join(root, 'resources'),
    ...(existsSync(root) ? readdirSync(root) : [])
      .filter((n) => n.endsWith('.app'))
      .map((n) => join(root, n, 'Contents', 'Resources'))
  ]
  return candidates.find((c) => existsSync(c)) ?? null
}

/**
 * @param {{ dir: string, localBundlePath?: string }} options
 * @returns {{ ok: boolean, message: string }}
 */
export function checkEmbeddedCloudflareKey({ dir, localBundlePath = LOCAL_BUNDLE }) {
  if (hasContent(localBundlePath)) {
    return {
      ok: false,
      message:
        `[check:embedded-cloudflare-key] FAIL - ${localBundlePath} is staged. Packages no longer embed a ` +
        'Cloudflare key and there is no opt-in; delete it and build again.'
    }
  }
  const resourcesDir = findResourcesDir(resolve(dir))
  const packaged = resourcesDir ? join(resourcesDir, 'cloudflare-embed', 'key.json') : null
  if (packaged && hasContent(packaged)) {
    return {
      ok: false,
      message:
        `[check:embedded-cloudflare-key] FAIL - the package carries ${packaged}. Packages no longer embed ` +
        'a Cloudflare key; delete it (stale output directory?) and build again.'
    }
  }
  return { ok: true, message: '[check:embedded-cloudflare-key] OK - no embedded Cloudflare proxy key' }
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const dir = process.argv[2]
  if (!dir) {
    console.error('Usage: node scripts/check-embedded-cloudflare-key.mjs <output-directory>')
    process.exit(2)
  }
  const result = checkEmbeddedCloudflareKey({ dir })
  ;(result.ok ? console.log : console.error)(result.message)
  process.exit(result.ok ? 0 : 1)
}
