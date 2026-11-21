#!/usr/bin/env node
// Customer installer builds fail while ALLOW_TEMP_SSO_SKIP is on.
// METIS_INTERNAL_PREVIEW=1 is the only exception, and that build must stamp About as "Internal preview".
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function read(rel) {
  return readFileSync(join(root, rel), 'utf8')
}

function flagOn(source) {
  const match = source.match(/export const ALLOW_TEMP_SSO_SKIP\s*=\s*(true|false)/)
  return match ? match[1] === 'true' : null
}

const sharedFlag = flagOn(read('src/shared/temporary-sso-skip.ts'))
const enforcementFlag = flagOn(read('src/main/auth-enforcement.ts'))
if (sharedFlag === null && enforcementFlag === null) {
  console.error('ALLOW_TEMP_SSO_SKIP is missing. Refusing to build an installer.')
  process.exit(1)
}
const skipOn = sharedFlag === true || enforcementFlag === true
if (!skipOn) process.exit(0)

const preview = /^(1|true|yes)$/i.test(process.env.METIS_INTERNAL_PREVIEW || '')
if (!preview) {
  console.error(
    'ALLOW_TEMP_SSO_SKIP is on. Customer installers cannot ship it. Set METIS_INTERNAL_PREVIEW=1 only for an internal preview build.'
  )
  process.exit(1)
}

const about = read('src/renderer/src/features/settings/AboutTab.tsx')
const vite = read('electron.vite.config.ts')
const stamped =
  about.includes('Internal preview') &&
  about.includes('__METIS_INTERNAL_PREVIEW__') &&
  vite.includes('METIS_INTERNAL_PREVIEW') &&
  vite.includes('__METIS_INTERNAL_PREVIEW__')
if (!stamped) {
  console.error('An internal preview build must stamp About with "Internal preview".')
  process.exit(1)
}
