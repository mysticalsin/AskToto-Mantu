// The launch-film toolchain is separate from the desktop app. These pins are the
// smallest lock that clears the two confirmed highs in that tree: sharp 0.35.4
// (librsvg before 2.63.2) and source-map-js 1.2.1 (unbounded indexed-map offsets).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const lock = JSON.parse(readFileSync(new URL('./package-lock.json', import.meta.url), 'utf8'))

function lockedVersions(name) {
  const suffix = `node_modules/${name}`
  return Object.entries(lock.packages ?? {})
    .filter(([path]) => path === suffix || path.endsWith(`/${suffix}`))
    .map(([, pkg]) => pkg.version)
}

test('sharp is overridden to 0.35.5 and every lockfile copy matches', () => {
  const versions = lockedVersions('sharp')
  assert.ok(versions.length > 0, 'sharp is missing from the film lockfile')
  assert.deepEqual(
    { override: manifest.overrides?.sharp ?? null, locked: [...new Set(versions)] },
    { override: '0.35.5', locked: ['0.35.5'] }
  )
})

test('source-map-js is overridden to 1.2.2 and every lockfile copy matches', () => {
  const versions = lockedVersions('source-map-js')
  assert.ok(versions.length > 0, 'source-map-js is missing from the film lockfile')
  assert.deepEqual(
    { override: manifest.overrides?.['source-map-js'] ?? null, locked: [...new Set(versions)] },
    { override: '1.2.2', locked: ['1.2.2'] }
  )
})
