// lean-release-plan.mjs — the ordered build plan for the lean release profile (G11).
//
// Lean is the profile the 2.12 owner-channel lane builds and ships: no GGUF weights, no ASR models, no ONNX or
// llama runtimes, and no per-arch native inference payloads. The optional components (local LLM, Whisper,
// Parakeet) are described in src/main/features/components/speech-pack/optional-component-descriptors.ts and are
// offered with consent. The `full` profile stays buildable on purpose, for 1.9.x hotfixes and legacy comparison;
// it is selected only by its own chains (dist, dist:local, dist:win, release*), never by this plan.
//
// Every step runs through scripts/lean-release.mjs, so the QA lane, the lean-candidates lane and a maintainer
// run the same commands in the same order. The plan is pure data: tests pin it, nothing here spawns a process.
import { posix } from 'node:path'

/** The package profile every release candidate is built with. A full package is a legacy, explicit opt-in. */
export const RELEASE_PACKAGE_PROFILE = 'lean'

const TARGETS = ['mac', 'win']
const ARCHES = ['arm64', 'x64']
const RELEASE_DIR = 'release'
const INSTALLER_PATTERN = '\\.(dmg|zip|exe|msi)$'

function node(name, script, args = [], env) {
  return { name, command: 'node', args: [script, ...args], ...(env ? { env } : {}) }
}

/** @returns {{ target: 'mac'|'win', arch: 'arm64'|'x64', qaIdentity: boolean, developerId: boolean, dryRun: boolean }} */
export function parseLeanReleaseArgs(argv) {
  const [target, arch, ...options] = argv
  if (!TARGETS.includes(target)) throw new Error(`The lean release target must be mac or win; got ${String(target)}`)
  if (!ARCHES.includes(arch)) throw new Error(`The lean release architecture must be arm64 or x64; got ${String(arch)}`)
  if (target === 'win' && arch !== 'x64') throw new Error('Lean Windows packages are x64 only')
  let qaIdentity = false
  let developerId = false
  let dryRun = false
  for (const option of options) {
    if (option === '--qa-identity') qaIdentity = true
    else if (option === '--developer-id') developerId = true
    else if (option === '--dry-run') dryRun = true
    else throw new Error(`Unknown option: ${option}`)
  }
  if (qaIdentity && target !== 'mac') throw new Error('The QA identity variant exists for macOS only')
  if (qaIdentity && arch !== 'arm64') {
    // Metis-QA-<version>.zip carries no architecture, so only one arch can ship under that name.
    throw new Error('The QA identity variant is built for arm64 only')
  }
  if (developerId && target !== 'mac') throw new Error('The Developer ID variant exists for macOS only')
  if (developerId && qaIdentity) throw new Error('A QA identity build is never Developer ID signed')
  return { target, arch, qaIdentity, developerId, dryRun }
}

/** A keychain identity name for the QA build's local signature: plain words only, never a flag or a path. */
const QA_SIGN_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,79}$/

/**
 * Opt-in local signing for --qa-identity builds (env METIS_QA_SIGN_IDENTITY, read by scripts/lean-release.mjs):
 * the named keychain identity signs the QA app instead of the ad-hoc default, so its designated requirement
 * survives rebuilds and Screen Recording grants stay valid. Ignored, by design, for every other build.
 * @returns {string|null}
 */
export function qaSignIdentityFor(name, { target, qaIdentity }) {
  const identity = typeof name === 'string' ? name.trim() : ''
  if (!identity || !qaIdentity || target !== 'mac') return null
  if (!QA_SIGN_IDENTITY.test(identity)) throw new Error('METIS_QA_SIGN_IDENTITY must be a plain keychain identity name')
  return identity
}

/**
 * --developer-id (macOS): electron-builder signs with the Developer ID Application identity in CSC_LINK, notarizes
 * with APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID and staples, instead of the afterPack ad-hoc signature.
 * The secrets are checked (check-release-secrets.mjs mac-developer-id) before anything is built, and
 * verify-signing --require-notarized proves the result.
 * @param {{ target: 'mac'|'win', arch: 'arm64'|'x64', qaIdentity?: boolean, developerId?: boolean, hostArch?: string, qaSignIdentity?: string }} options
 * @returns {{ outputDir: string, appDir: string, steps: object[] }}
 */
export function leanReleasePlan({
  target,
  arch,
  qaIdentity = false,
  developerId = false,
  hostArch = process.arch,
  qaSignIdentity
}) {
  parseLeanReleaseArgs([
    target,
    arch,
    ...(qaIdentity ? ['--qa-identity'] : []),
    ...(developerId ? ['--developer-id'] : [])
  ])
  const mac = target === 'mac'
  const signIdentity = qaSignIdentityFor(qaSignIdentity, { target, qaIdentity })
  const outputDir = posix.join(RELEASE_DIR, `lean-${target}-${arch}`)
  // electron-builder names the unpacked app directory by architecture: mac-arm64 for arm64, plain `mac` for x64.
  const appDir = mac ? posix.join(outputDir, arch === 'arm64' ? 'mac-arm64' : 'mac') : outputDir
  const profile = { METIS_PACKAGE_PROFILE: RELEASE_PACKAGE_PROFILE }
  const archPin = { ...profile, METIS_PACKAGE_ARCH: arch }
  // V8 bytecode is architecture-bound (MQA-207). Cross-arch builds set ASKTOTO_MAC_UNIVERSAL=1 so the
  // vite config cannot ship one cache into the other CPU. Electron 43 also refuses bytecode on the host
  // architecture: electron-vite 5's ELECTRON_RUN_AS_NODE cache wedges snapshot_deserialize_main. The
  // config reads scripts/lib/bytecode-snapshot-policy.mjs, so a same-arch lean mac arm64 build is plain JS
  // even when this flag is unset.
  const crossArch = arch !== hostArch
  const buildEnv = {
    ...profile,
    ...(qaIdentity ? { METIS_QA_IDENTITY: '1' } : {}),
    ...(crossArch ? { ASKTOTO_MAC_UNIVERSAL: '1' } : {})
  }

  const builderArgs = mac
    ? [
        'electron-builder',
        ...(qaIdentity
          ? ['--config', 'build/qa-identity.electron-builder.yml', '--mac', 'zip']
          : ['--mac', 'dmg', 'zip']),
        `--${arch}`,
        '--publish',
        'never',
        '-c.npmRebuild=false',
        '-c.electronDist=resources/electron-dist',
        // Developer ID: electron-builder signs with the CSC_LINK identity. Otherwise it signs nothing (afterPack does).
        ...(developerId ? [] : ['-c.mac.identity=null']),
        `-c.directories.output=${outputDir}`,
        ...(qaIdentity ? [] : ['-c.mac.artifactName=Metis-${version}-${arch}.${ext}'])
      ]
    : [
        'electron-builder',
        '--config',
        'electron-builder.win.yml',
        '--win',
        'nsis',
        'msi',
        'portable',
        '--x64',
        '--publish',
        'never',
        '-c.npmRebuild=false',
        `-c.directories.output=${outputDir}`
      ]

  const steps = [
    ...(developerId
      ? [node('Check the Developer ID signing secrets', 'scripts/check-release-secrets.mjs', ['mac-developer-id'])]
      : []),
    node('Embed the Cloudflare key (when authorised)', 'scripts/embed-cloudflare-key.mjs'),
    node(
      'Embed the Operator enrolment blob (when a token is provided)',
      'scripts/embed-operator-enroll-token.mjs',
      qaIdentity ? ['--qa'] : []
    ),
    node('Validate the embedded Cloudflare key', 'scripts/check-cloudflare-key-valid.mjs'),
    ...(mac
      ? [
          node('Check the reviewed FFmpeg decoder', 'scripts/check-ffmpeg-sidecar.mjs', ['mac', arch]),
          node('Provision the Electron distribution', 'scripts/provision-electron-dist.mjs', [arch]),
          node('Build the capture helper', 'scripts/build-mac-helper.mjs'),
          node('Check the capture helper', 'scripts/check-mac-helper.mjs', ['mac']),
          node('Provision managed Node', 'scripts/fetch-managed-node.mjs', ['mac'])
        ]
      : [
          node('Check the reviewed FFmpeg decoder', 'scripts/check-ffmpeg-sidecar.mjs', ['win', 'x64']),
          node('Provision managed Node and the VC++ runtime', 'scripts/fetch-managed-node.mjs', ['win'])
        ]),
    { name: 'Build the Intelligence bundle', command: 'npm', args: ['run', 'build:intelligence'] },
    { name: 'Compile the lean application', command: 'npm', args: ['run', 'build'], env: buildEnv },
    {
      name: `Package the lean ${target} ${arch} installers`,
      command: 'npx',
      args: builderArgs,
      env: {
        ...archPin,
        ...(mac && !developerId ? { ASKTOTO_ADHOC_SIGN: '1' } : {}),
        ...(developerId ? { CSC_IDENTITY_AUTO_DISCOVERY: 'true' } : {}),
        // A shell-exported identity must never sign a distributable bundle: blank it unless this is the QA opt-in.
        ...(signIdentity
          ? { ASKTOTO_MAC_SIGN_IDENTITY: signIdentity }
          : mac && !qaIdentity
            ? { ASKTOTO_MAC_SIGN_IDENTITY: '' }
            : {}),
        ...(qaIdentity ? { METIS_QA_IDENTITY: '1' } : {})
      }
    },
    // electron-builder flips the fuses right before signing, after afterPack, so only the finished package can prove them.
    node('Check the Electron fuses in the package', 'scripts/check-electron-fuses.mjs', [appDir]),
    node('Check the embedded Cloudflare key in the package', 'scripts/check-embedded-cloudflare-key.mjs', [appDir]),
    node('Check the embedded enrolment blob in the package', 'scripts/check-embedded-operator-enroll.mjs', [appDir]),
    ...(developerId
      ? [node('Verify the Developer ID signature and notarization', 'scripts/verify-signing.mjs', [outputDir, '--require-notarized'])]
      : []),
    // The QA identity build ships a zip only; the measurement reads the unsigned DMG or Setup it was written for.
    ...(qaIdentity
      ? []
      : [node('Measure the installer and app tree', 'scripts/measure-lean-candidate.mjs', [target, arch, outputDir])]),
    {
      name: 'Move the installers to the release directory',
      collect: { from: outputDir, to: RELEASE_DIR, pattern: INSTALLER_PATTERN }
    }
  ]
  return { outputDir, appDir, steps }
}

/** One readable line per step, with its environment, for logs and for tests that pin the order. */
export function formatStep(step) {
  if (step.collect) return `collect ${step.collect.from} -> ${step.collect.to} /${step.collect.pattern}/`
  // The signing identity name is the owner's keychain label: logged as <set>, and not at all when blank.
  const env = Object.entries(step.env ?? {})
    .filter(([key, value]) => key !== 'ASKTOTO_MAC_SIGN_IDENTITY' || value)
    .map(([key, value]) => `${key}=${key === 'ASKTOTO_MAC_SIGN_IDENTITY' ? '<set>' : value}`)
  return [...env, step.command, ...step.args].join(' ')
}
