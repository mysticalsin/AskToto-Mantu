#!/usr/bin/env node
// Separate from build-native-mac.mjs: that command intentionally makes an ad-hoc QA ZIP.
// This command produces a release ZIP only after Developer ID signing, notarization, stapling,
// and verification of the exact final archive.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { syncNativeMarketingVersion } from './build-native-mac.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const NATIVE = join(ROOT, 'native-app')

function run(cmd, args, { cwd = NATIVE, sensitive = false } = {}) {
  const result = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.error || result.status !== 0) {
    let detail = [result.error?.message, result.stdout, result.stderr].filter(Boolean).join('\n').trim()
    if (sensitive) detail = detail.replaceAll(process.env.APPLE_APP_SPECIFIC_PASSWORD || '\0', '[REDACTED]')
    throw new Error(`${cmd} ${sensitive ? '(sensitive arguments hidden)' : args.join(' ')} failed: ${detail}`)
  }
  return { stdout: result.stdout.trim(), stderr: result.stderr.trim() }
}

export function selectDeveloperIdIdentity(output, teamId) {
  const identities = [...output.matchAll(/"([^"]+)"/g)]
    .map((match) => match[1])
    .filter((name) => name.startsWith('Developer ID Application: ') && name.endsWith(`(${teamId})`))
  if (identities.length !== 1) {
    throw new Error(`expected exactly one Developer ID Application identity for team ${teamId}; found ${identities.length}`)
  }
  return identities[0]
}

export function assertAcceptedNotarization(output) {
  let submission
  try { submission = JSON.parse(output) } catch { throw new Error('notarytool did not return JSON') }
  if (submission.status !== 'Accepted' || !submission.id) {
    throw new Error(`notarytool did not accept the native app (status: ${submission.status || 'unknown'})`)
  }
  return submission.id
}

export function requireXcode26(output) {
  const major = Number(/^Xcode (\d+)/m.exec(output)?.[1])
  if (!Number.isInteger(major) || major < 26) {
    throw new Error('native release requires full Xcode 26 or newer (Foundation Models SDK)')
  }
}

function verifyApp(app, teamId) {
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app])
  const signature = run('codesign', ['-dv', '--verbose=4', app]).stderr
  if (!signature.includes('Authority=Developer ID Application:') ||
      !signature.includes(`TeamIdentifier=${teamId}`) ||
      !/flags=.*\(runtime\)/.test(signature)) {
    throw new Error('native app lacks Developer ID, expected team, or hardened runtime')
  }
}

export function buildNativeMacRelease({ outDir = join(ROOT, 'release') } = {}) {
  if (process.platform !== 'darwin') throw new Error('native release requires macOS')
  for (const name of ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID']) {
    if (!process.env[name]) throw new Error(`missing ${name}; refusing an ad-hoc native release`)
  }
  if (!existsSync(join(NATIVE, 'project.yml'))) throw new Error('native-app/project.yml missing')
  // Command Line Tools alone can expose an incomplete FoundationModels SDK and misleading macro errors.
  requireXcode26(run('xcodebuild', ['-version']).stdout)
  run('xcodegen', ['--version'])
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
  const identity = selectDeveloperIdIdentity(
    run('security', ['find-identity', '-v', '-p', 'codesigning']).stdout,
    process.env.APPLE_TEAM_ID
  )
  syncNativeMarketingVersion(version)
  const work = mkdtempSync(join(tmpdir(), 'metis-native-release-'))
  const derived = join(work, 'derived')
  const staged = join(work, 'stage', 'Metis.app')
  const submissionZip = join(work, 'submission.zip')
  const finalZip = join(resolve(outDir), `Metis-Native-${version}.zip`)
  let finalZipCreated = false
  try {
    // MetisKit holds the native app's logic. The generated Xcode project builds the SwiftUI shell.
    run('swift', ['test', '--package-path', join(NATIVE, 'MetisKit')])
    run('xcodegen', ['generate'])
    run('xcodebuild', [
      '-project', join(NATIVE, 'Metis.xcodeproj'),
      '-scheme', 'Metis',
      '-configuration', 'Release',
      '-destination', 'generic/platform=macOS',
      '-derivedDataPath', derived,
      'CODE_SIGN_STYLE=Manual',
      `CODE_SIGN_IDENTITY=${identity}`,
      `DEVELOPMENT_TEAM=${process.env.APPLE_TEAM_ID}`,
      'CODE_SIGNING_ALLOWED=YES',
      'CODE_SIGNING_REQUIRED=YES',
      'ENABLE_HARDENED_RUNTIME=YES',
      'OTHER_CODE_SIGN_FLAGS=--timestamp',
      'ONLY_ACTIVE_ARCH=NO',
      'build'
    ])
    const built = join(derived, 'Build', 'Products', 'Release', 'Metis.app')
    if (!existsSync(built)) throw new Error(`xcodebuild did not produce ${built}`)
    mkdirSync(dirname(staged), { recursive: true })
    run('ditto', [built, staged])
    verifyApp(staged, process.env.APPLE_TEAM_ID)

    run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', staged, submissionZip])
    const submission = run('xcrun', [
      'notarytool', 'submit', submissionZip,
      '--apple-id', process.env.APPLE_ID,
      '--password', process.env.APPLE_APP_SPECIFIC_PASSWORD,
      '--team-id', process.env.APPLE_TEAM_ID,
      '--wait', '--output-format', 'json'
    ], { sensitive: true })
    assertAcceptedNotarization(submission.stdout)
    run('xcrun', ['stapler', 'staple', staged])
    run('xcrun', ['stapler', 'validate', staged])
    run('spctl', ['--assess', '--type', 'execute', '--verbose=4', staged])
    verifyApp(staged, process.env.APPLE_TEAM_ID)

    if (existsSync(finalZip)) throw new Error(`refusing to overwrite ${finalZip}`)
    mkdirSync(dirname(finalZip), { recursive: true })
    finalZipCreated = true
    run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', staged, finalZip])
    const extracted = join(work, 'final-check')
    run('ditto', ['-x', '-k', finalZip, extracted])
    if (JSON.stringify(readdirSync(extracted)) !== JSON.stringify(['Metis.app'])) {
      throw new Error('final native ZIP does not contain exactly Metis.app')
    }
    const finalApp = join(extracted, 'Metis.app')
    verifyApp(finalApp, process.env.APPLE_TEAM_ID)
    run('xcrun', ['stapler', 'validate', finalApp])
    run('spctl', ['--assess', '--type', 'execute', '--verbose=4', finalApp])
    if (statSync(finalZip).size === 0) throw new Error('final native ZIP is empty')
    return finalZip
  } catch (error) {
    // Never leave a failed or partially verified ZIP eligible for artifact upload.
    if (finalZipCreated) rmSync(finalZip, { force: true })
    throw error
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  try {
    const args = process.argv.slice(2)
    if (args.length !== 2 || args[0] !== '--out-dir' || !args[1]) {
      throw new Error('usage: node scripts/build-native-mac-release.mjs --out-dir <directory>')
    }
    console.log(`[build-native-mac-release] verified ${buildNativeMacRelease({ outDir: args[1] })}`)
  } catch (error) {
    console.error(`[build-native-mac-release] FAIL: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
