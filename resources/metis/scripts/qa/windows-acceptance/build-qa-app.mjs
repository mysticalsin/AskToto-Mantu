#!/usr/bin/env node
/**
 * Build the QA-identity unpacked Windows app the `tls-inspection` check drives (WIN-TLS): lean profile, x64, with the
 * QA TLS probe seam compiled in (METIS_QA_IDENTITY=1), packaged as a directory only (no installer, no signing, no
 * publish). Prints the launch exe path on its last stdout line. Runs only in the hosted-VM acceptance workflow.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import path from 'node:path'

const OUT = 'release/qa-win'
const env = { ...process.env, METIS_PACKAGE_PROFILE: 'lean', METIS_PACKAGE_ARCH: 'x64', METIS_QA_IDENTITY: '1' }

function run(command, args) {
  console.log(`[build-qa-app] ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { env, stdio: 'inherit', shell: process.platform === 'win32' })
  if (result.status !== 0) {
    console.error(`[build-qa-app] step failed with exit ${result.status}`)
    process.exit(result.status ?? 1)
  }
}

// The workflow's own outputs (the report folder and the Setup hand-off folder) are untracked files in this checkout.
// Exclude them locally (.git/info/exclude is never committed) so the clean-checkout rule sees only source changes.
appendFileSync('.git/info/exclude', '\n/acceptance-report/\n/setup-x64/\n')

// The lean staging step refuses a dirty checkout. Name what is dirty (paths only) so a refusal is diagnosable.
const dirty = spawnSync('git', ['status', '--porcelain', '--untracked-files=normal'], {
  encoding: 'utf8'
}).stdout.trim()
if (dirty) console.log(`[build-qa-app] dirty paths before the build:\n${dirty.split('\n').slice(0, 40).join('\n')}`)

run('npm', ['run', 'build'])
run('npx', [
  'electron-builder',
  '--config',
  'build/qa-identity.win.electron-builder.yml',
  '--win',
  'dir',
  '--x64',
  '--publish',
  'never',
  '-c.npmRebuild=false',
  `-c.directories.output=${OUT}`
])
const exe = path.resolve(OUT, 'win-unpacked', 'Metis.exe')
if (!existsSync(exe)) {
  console.error('[build-qa-app] the QA app was not produced')
  process.exit(1)
}
console.log(exe)
