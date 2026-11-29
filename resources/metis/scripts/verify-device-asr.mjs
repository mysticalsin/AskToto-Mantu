/**
 * Run the on-device speech fit check on this machine.
 * Bundles the TypeScript probe, then times Parakeet TDT 0.6B v3 against the pinned English fixture.
 */
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(tmpdir(), 'metis-verify-device-asr.mjs')
const require = createRequire(join(root, 'package.json'))
const esbuild = require('esbuild')
await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['scripts/verify-device-asr.mts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: out,
  external: ['sherpa-onnx-node']
})
const run = spawnSync(process.execPath, [out], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, METIS_ROOT: root }
})
process.exit(run.status ?? 1)
