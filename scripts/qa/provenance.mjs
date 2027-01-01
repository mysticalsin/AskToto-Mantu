#!/usr/bin/env node
// scripts/qa/provenance.mjs — provenance, evidence binding and release preparation for the build-once
// candidate lane (M2-0187). Node builtins only.
//
// Identified by sha256: every consumer verifies each installer's sha256 against this run's
// provenance.json before using it — evidence binds to bytes by (build_run_id, artifact_sha256), while
// provenance binds the exact workflow attempt, platform, byte size and commit that produced them.
// Published = tested: promotion uploads exactly the promotable installers, SHA256SUMS.txt and
// the unmodified provenance.json — no build, install or npm step ever runs here.
// Evidence required: promotion needs a PASS evidence record bound to this run's bytes for every
// promotable asset it stages (see evidenceProblems below for the exact rule).
//
// A function reports what it found. Functions named *Problems return string[]; empty means OK.
// stageBuild, assembleProvenance and prepareRelease throw an Error listing every problem, one per line,
// and leave the filesystem untouched when they throw.
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Every candidate target. QA-only variants are built and launch-checked, but never promoted. */
export const VARIANTS = Object.freeze({
  mac: {
    promotable: true,
    platform: 'mac',
    configs: ['electron-builder.yml'],
    // A lean package is single-architecture (G11): one DMG and zip per architecture, named by it. The full
    // package is one universal DMG and zip. The profile is recorded in the build record only when it is lean.
    assets: (version, profile = 'full') =>
      profile === 'lean'
        ? [
            `Metis-${version}-arm64.dmg`,
            `Metis-${version}-arm64.zip`,
            `Metis-${version}-x64.dmg`,
            `Metis-${version}-x64.zip`
          ]
        : [`Metis-${version}.dmg`, `Metis-${version}.zip`]
  },
  'mac-qa-identity': {
    promotable: false,
    platform: 'mac',
    configs: ['build/qa-identity.electron-builder.yml', 'electron-builder.yml'],
    assets: (version) => [`Metis-QA-${version}.zip`]
  },
  win: {
    promotable: true,
    platform: 'win',
    configs: ['electron-builder.win.yml', 'electron-builder.yml'],
    // Only the lean unsigned candidate builds the MSI; the full-profile Windows build stays NSIS-only.
    assets: (version, profile = 'full') =>
      profile === 'lean' ? [`Metis-Setup-${version}.exe`, `Metis-${version}.msi`] : [`Metis-Setup-${version}.exe`]
  },
  'win-portable': {
    promotable: false,
    platform: 'win',
    configs: ['electron-builder.win.yml', 'electron-builder.yml'],
    assets: (version) => [`Metis-Portable-${version}.exe`]
  }
})

/** The package profiles a candidate may be built with. `full` is the default; `lean` is opt-in (G11). */
export const CANDIDATE_PROFILES = Object.freeze(['full', 'lean'])

export const PROMOTABLE_VARIANTS = Object.keys(VARIANTS).filter((variant) => VARIANTS[variant].promotable)

/** Every asset a provenance's promotable builds produced, in build order. Never includes QA-only
 *  builds: they are built but never shipped, so evidence naming them never counts toward promotion. */
export function promotableAssets(provenance) {
  return provenance.builds
    .filter((build) => PROMOTABLE_VARIANTS.includes(build.variant))
    .flatMap((build) => build.assets)
}

/** Streaming sha256, so a multi-GB installer is never read fully into memory. */
export async function sha256File(path) {
  return await new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })
}

function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * Strips every trailing line ending (LF or CRLF), all of it, not just the last one — the evidence
 * schema allows a CRLF file, and a lone-`\n` strip on 'x\r\n\r\n' would leave a dangling '\r\n' behind
 * and misreport it as a blank line.
 */
function stripTrailingNewlines(text) {
  return text.replace(/(\r?\n)+$/, '')
}

/** Every line of an evidence file, in order, with every trailing line ending removed first. An empty
 *  file (or one holding only line endings) has zero lines, not one empty line. */
function evidenceLines(text) {
  const stripped = stripTrailingNewlines(text)
  return stripped === '' ? [] : stripped.split(/\r?\n/)
}

/**
 * win is always unsigned, whatever the environment holds. mac is signed with the lane's stable QA
 * identity when the owner has stored one, and ad-hoc otherwise — never a Developer ID.
 */
function resolveSigning(platform, env) {
  if (platform === 'win') return { mode: 'unsigned' }
  const identity = env.ASKTOTO_MAC_SIGN_IDENTITY
  if (!identity) return { mode: 'ad-hoc' }
  if (!/^[0-9A-Fa-f]{40}$/.test(identity)) {
    throw new Error(
      `ASKTOTO_MAC_SIGN_IDENTITY is not a 40-character certificate fingerprint: ${JSON.stringify(identity)}`
    )
  }
  return { mode: 'qa-identity', certificate_sha1: identity.toLowerCase() }
}

const RUNNER_FIELDS = { os: 'RUNNER_OS', arch: 'RUNNER_ARCH', image: 'ImageOS', image_version: 'ImageVersion' }
const positiveInteger = (value) => {
  if (!/^[1-9]\d*$/.test(String(value ?? ''))) return null
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : null
}

/** Reads and hashes one file, folding any error (missing, unreadable) into `problems` by its path. */
function readAndHash(repoRoot, path, problems) {
  try {
    return sha256Bytes(readFileSync(join(repoRoot, path)))
  } catch (error) {
    problems.push(`cannot read ${path}: ${error.message}`)
    return undefined
  }
}

/** Reads one `node_modules/<name>/package.json`'s version, folding any error into `problems`. */
function readDependencyVersion(repoRoot, name, problems) {
  const path = join('node_modules', name, 'package.json')
  try {
    return JSON.parse(readFileSync(join(repoRoot, path), 'utf8')).version
  } catch (error) {
    problems.push(`cannot read ${path}: ${error.message}`)
    return undefined
  }
}

/**
 * Stages one variant's installers out of `releaseDir` into `<outDir>/assets/`, hashes them, and writes
 * `<outDir>/build-<variant>.json`. Validates everything first, including every file this function reads
 * besides the installers themselves: a failure moves nothing.
 */
export async function stageBuild({ variant, repoRoot, releaseDir, outDir, env, nodeVersion }) {
  const config = VARIANTS[variant]
  if (!Object.hasOwn(VARIANTS, variant)) throw new Error(`unknown variant: ${variant}`)
  const profile = env.METIS_CANDIDATE_PROFILE || 'full'
  if (!CANDIDATE_PROFILES.includes(profile)) {
    throw new Error(`METIS_CANDIDATE_PROFILE must be full or lean; got ${JSON.stringify(profile)}`)
  }

  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
  const version = pkg.version
  const expectedAssets = config.assets(version, profile)

  const problems = []

  const sha = env.GITHUB_SHA ?? ''
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    problems.push(`GITHUB_SHA is not a 40-character lowercase commit hash: ${JSON.stringify(sha)}`)
  }
  const runId = positiveInteger(env.GITHUB_RUN_ID)
  if (runId === null) problems.push(`GITHUB_RUN_ID is not a positive integer: ${JSON.stringify(env.GITHUB_RUN_ID)}`)
  const runAttempt = positiveInteger(env.GITHUB_RUN_ATTEMPT)
  if (runAttempt === null) {
    problems.push(`GITHUB_RUN_ATTEMPT is not a positive integer: ${JSON.stringify(env.GITHUB_RUN_ATTEMPT)}`)
  }

  const runner = Object.fromEntries(Object.entries(RUNNER_FIELDS).map(([field, envVar]) => [field, env[envVar] ?? '']))
  for (const [field, value] of Object.entries(runner)) {
    if (!value) problems.push(`${RUNNER_FIELDS[field]} is empty: the runner image cannot be recorded`)
  }

  let signing
  try {
    signing = resolveSigning(config.platform, env)
  } catch (error) {
    problems.push(error.message)
  }

  const releaseFiles = existsSync(releaseDir) ? readdirSync(releaseDir) : []
  for (const name of expectedAssets) {
    if (!releaseFiles.includes(name)) {
      problems.push(`${variant}: the build produced no ${name} in ${basename(releaseDir)}/`)
    }
  }

  const builderConfig = config.configs.map((path) => ({ path, sha256: readAndHash(repoRoot, path, problems) }))
  const electron = readDependencyVersion(repoRoot, 'electron', problems)
  const electronBuilder = readDependencyVersion(repoRoot, 'electron-builder', problems)

  if (problems.length) throw new Error(problems.join('\n'))

  const assetsDir = join(outDir, 'assets')
  mkdirSync(assetsDir, { recursive: true })
  const assets = []
  for (const name of expectedAssets) {
    const from = join(releaseDir, name)
    const to = join(assetsDir, name)
    const { size } = statSync(from)
    renameSync(from, to)
    assets.push({ name, size, sha256: await sha256File(to) })
  }

  const record = {
    variant,
    artifact: `candidate-${variant}`,
    commit: sha,
    version,
    platform: config.platform,
    run: { id: runId, attempt: runAttempt },
    runner,
    node: nodeVersion,
    electron,
    electron_builder: electronBuilder,
    builder_config: builderConfig,
    signing,
    ...(profile === 'lean' ? { profile } : {}),
    assets
  }

  writeFileSync(join(outDir, `build-${variant}.json`), `${JSON.stringify(record, null, 2)}\n`)
  return record
}

/** Binds each build record to one commit, workflow attempt, version, platform and exact asset list. */
export function assembleProvenance(records, env) {
  const problems = []

  const sha = env.GITHUB_SHA ?? ''
  if (!/^[0-9a-f]{40}$/.test(sha))
    problems.push(`GITHUB_SHA is not a 40-character lowercase commit hash: ${JSON.stringify(sha)}`)
  const runId = positiveInteger(env.GITHUB_RUN_ID)
  if (runId === null) {
    problems.push(`GITHUB_RUN_ID is not a positive integer: ${JSON.stringify(env.GITHUB_RUN_ID)}`)
  }
  const runAttempt = positiveInteger(env.GITHUB_RUN_ATTEMPT)
  if (runAttempt === null) {
    problems.push(`GITHUB_RUN_ATTEMPT is not a positive integer: ${JSON.stringify(env.GITHUB_RUN_ATTEMPT)}`)
  }
  if (!env.GITHUB_REPOSITORY) problems.push('GITHUB_REPOSITORY is empty')
  if (!env.GITHUB_SERVER_URL) problems.push('GITHUB_SERVER_URL is empty')

  const byVariant = new Map()
  for (const record of records) {
    if (typeof record !== 'object' || record === null || Array.isArray(record)) {
      problems.push('build record is not a JSON object')
      continue
    }
    if (!Object.hasOwn(VARIANTS, record.variant)) {
      problems.push(`unknown variant: ${record.variant}`)
      continue
    }
    if (byVariant.has(record.variant)) {
      problems.push(`duplicate variant: ${record.variant}`)
      continue
    }
    byVariant.set(record.variant, record)
  }
  for (const variant of Object.keys(VARIANTS)) {
    if (!byVariant.has(variant)) problems.push(`missing variant: ${variant}`)
  }

  for (const record of byVariant.values()) {
    if (record.commit !== sha) {
      problems.push(`${record.variant}: commit ${record.commit} does not match this run's commit ${sha}`)
    }
    const expectedPlatform = VARIANTS[record.variant].platform
    if (record.platform !== expectedPlatform) {
      problems.push(`${record.variant}: platform ${record.platform} does not match expected ${expectedPlatform}`)
    }
    if (record.run?.id !== runId) {
      problems.push(`${record.variant}: run ${record.run?.id} does not match this run ${runId}`)
    }
    if (record.run?.attempt !== runAttempt) {
      problems.push(`${record.variant}: attempt ${record.run?.attempt} does not match this run attempt ${runAttempt}`)
    }
    if (typeof record.version !== 'string' || record.version.length === 0) {
      problems.push(`${record.variant}: version is empty or invalid`)
    }
    const recordProfile = record.profile ?? 'full'
    if (!CANDIDATE_PROFILES.includes(recordProfile)) {
      problems.push(`${record.variant}: profile ${JSON.stringify(record.profile)} is not full or lean`)
    }
    const expectedAssetNames = VARIANTS[record.variant].assets(record.version, recordProfile).sort()
    const recordAssets = Array.isArray(record.assets) ? record.assets : []
    const actualAssetNames = recordAssets.map((asset) => asset?.name).sort()
    if (JSON.stringify(actualAssetNames) !== JSON.stringify(expectedAssetNames)) {
      problems.push(`${record.variant}: assets do not match configured asset names`)
    }
    for (const asset of recordAssets) {
      if (typeof asset?.name !== 'string') {
        problems.push(`${record.variant}: asset name is missing`)
      }
      if (!Number.isSafeInteger(asset?.size) || asset.size < 0) {
        problems.push(`${record.variant}: ${asset?.name ?? 'asset'} has an invalid byte size`)
      }
      if (!/^[0-9a-f]{64}$/.test(asset?.sha256 ?? '')) {
        problems.push(`${record.variant}: ${asset?.name ?? 'asset'} has an invalid sha256`)
      }
    }
  }
  const versions = new Set([...byVariant.values()].map((record) => record.version))
  if (versions.size > 1) {
    problems.push(`builds disagree on version: ${[...versions].join(', ')}`)
  }
  const profiles = new Set([...byVariant.values()].map((record) => record.profile ?? 'full'))
  if (profiles.size > 1) {
    problems.push(`builds disagree on package profile: ${[...profiles].join(', ')}`)
  }
  const ownerOfAsset = new Map()
  for (const record of byVariant.values()) {
    for (const asset of Array.isArray(record.assets) ? record.assets : []) {
      if (typeof asset?.name !== 'string') continue
      if (ownerOfAsset.has(asset.name)) {
        problems.push(`asset name ${asset.name} appears in both ${ownerOfAsset.get(asset.name)} and ${record.variant}`)
      } else {
        ownerOfAsset.set(asset.name, record.variant)
      }
    }
  }

  // One commit means one config: two variants that both list the same builder_config path must have
  // hashed the same bytes. A disagreement means at least one runner's checkout rewrote the file (for
  // example CRLF line endings on Windows), and the resulting provenance would misreport what config
  // built which asset.
  const configHashesByPath = new Map()
  for (const record of byVariant.values()) {
    for (const config of record.builder_config) {
      const seen = configHashesByPath.get(config.path)
      if (!seen) {
        configHashesByPath.set(config.path, { sha256: config.sha256, variant: record.variant })
      } else if (seen.sha256 !== config.sha256) {
        problems.push(
          `${config.path}: ${seen.variant} recorded sha256 ${seen.sha256} but ${record.variant} recorded ${config.sha256} — one commit means one config`
        )
      }
    }
  }

  if (problems.length) throw new Error(problems.join('\n'))

  const version = [...byVariant.values()][0].version
  const builds = [...byVariant.values()]
    .sort((a, b) => a.variant.localeCompare(b.variant))
    // commit, version and the exact run identity are hoisted to the top and dropped from every build.
    .map(({ commit, version: _version, run: _run, ...rest }) => rest)

  return {
    schema: 2,
    repository: env.GITHUB_REPOSITORY,
    commit: sha,
    version,
    run: {
      id: runId,
      attempt: runAttempt,
      url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${runId}`
    },
    builds
  }
}

/** Refuses malformed or legacy provenance before it is used to authorize promotion. */
export function provenanceProblems(provenance) {
  const problems = []
  if (typeof provenance !== 'object' || provenance === null || Array.isArray(provenance)) {
    return ['provenance is not a JSON object']
  }
  if (provenance.schema !== 2) problems.push(`provenance schema ${provenance.schema} is not supported (expected 2)`)
  if (typeof provenance.repository !== 'string' || provenance.repository.length === 0) {
    problems.push('provenance repository is empty or invalid')
  }
  if (!/^[0-9a-f]{40}$/.test(provenance.commit ?? '')) {
    problems.push('provenance commit is not a 40-character lowercase hash')
  }
  if (typeof provenance.version !== 'string' || provenance.version.length === 0) {
    problems.push('provenance version is empty or invalid')
  }
  if (!positiveInteger(provenance.run?.id)) problems.push('provenance run id is not a positive integer')
  if (!positiveInteger(provenance.run?.attempt)) problems.push('provenance run attempt is not a positive integer')
  if (!Array.isArray(provenance.builds)) return [...problems, 'provenance builds is not an array']

  const seenVariants = new Set()
  const seenAssets = new Set()
  for (const build of provenance.builds) {
    if (typeof build !== 'object' || build === null || Array.isArray(build)) {
      problems.push('provenance contains a build that is not a JSON object')
      continue
    }
    const variant = build.variant
    if (typeof variant !== 'string' || !Object.hasOwn(VARIANTS, variant)) {
      problems.push(`provenance contains unknown variant ${JSON.stringify(variant)}`)
      continue
    }
    if (seenVariants.has(variant)) problems.push(`provenance contains duplicate variant ${variant}`)
    seenVariants.add(variant)
    const config = VARIANTS[variant]
    if (build.platform !== config.platform) {
      problems.push(`${variant}: platform ${build.platform} does not match expected ${config.platform}`)
    }
    const assets = Array.isArray(build.assets) ? build.assets : []
    const expectedNames = config.assets(provenance.version, build.profile ?? 'full').sort()
    const actualNames = assets.map((asset) => asset?.name).sort()
    if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames)) {
      problems.push(`${variant}: provenance assets do not match the expected asset names`)
    }
    for (const asset of assets) {
      if (typeof asset?.name !== 'string') {
        problems.push(`${variant}: provenance asset name is missing`)
        continue
      }
      if (seenAssets.has(asset.name)) problems.push(`provenance contains duplicate asset ${asset.name}`)
      seenAssets.add(asset.name)
      if (!Number.isSafeInteger(asset.size) || asset.size < 0) {
        problems.push(`${asset.name}: provenance byte size is invalid`)
      }
      if (!/^[0-9a-f]{64}$/.test(asset.sha256 ?? '')) {
        problems.push(`${asset.name}: provenance sha256 is invalid`)
      }
    }
  }
  for (const variant of Object.keys(VARIANTS)) {
    if (!seenVariants.has(variant)) problems.push(`provenance has no build for variant ${variant}`)
  }
  return problems
}

/** `shasum -a 256 -c`'s format: one `<sha256>  <name>` line per asset, sorted by name. */
export function sha256Sums(assets) {
  return [...assets]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((asset) => `${asset.sha256}  ${asset.name}\n`)
    .join('')
}

/** Reports every way `dir` fails to hold exactly the named variants' assets. */
export async function directoryProblems(provenance, dir, variants) {
  const problems = []
  const expected = []
  for (const variant of variants) {
    const build = provenance.builds.find((b) => b.variant === variant)
    if (!build) {
      problems.push(`provenance has no build for variant ${variant}`)
      continue
    }
    expected.push(...build.assets)
  }
  if (problems.length) return problems

  const expectedByName = new Map(expected.map((asset) => [asset.name, asset]))
  const actualNames = existsSync(dir) ? readdirSync(dir) : []
  for (const name of actualNames) {
    if (!expectedByName.has(name)) problems.push(`unexpected file in ${dir}: ${name}`)
  }
  for (const asset of expected) {
    const path = join(dir, asset.name)
    if (!existsSync(path)) {
      problems.push(`missing file: ${asset.name}`)
      continue
    }
    const { size } = statSync(path)
    if (size !== asset.size) {
      problems.push(`${asset.name} is ${size} bytes; provenance records ${asset.size}`)
      continue
    }
    const sha256 = await sha256File(path)
    if (sha256 !== asset.sha256) {
      problems.push(`${asset.name} sha256 ${sha256} does not match provenance ${asset.sha256}`)
    }
  }
  return problems
}

/**
 * Checks that evidence text binds a PASS record to this candidate's run and to every promotable
 * asset's bytes — one record naming one asset never covers a different asset or platform. Trailing
 * newlines are ignored; an interior blank line is a problem. Only ticket, result, build_run_id and
 * artifact_sha256 are read — full record validation belongs to M2-0002's checker.
 */
export function evidenceProblems(evidenceText, provenance) {
  const assets = promotableAssets(provenance)
  const promotableHashes = new Set(assets.map((asset) => asset.sha256))
  const problems = []
  const coveredHashes = new Set()

  const lines = evidenceLines(evidenceText)
  lines.forEach((line, index) => {
    const n = index + 1
    if (line.trim() === '') {
      problems.push(`line ${n} is blank`)
      return
    }
    let record
    try {
      record = JSON.parse(line)
    } catch {
      problems.push(`line ${n} is not valid JSON`)
      return
    }
    if (typeof record !== 'object' || record === null || Array.isArray(record)) {
      problems.push(`line ${n} is not a JSON object`)
      return
    }
    if (!/^M2-\d{4}$/.test(record.ticket ?? '')) {
      problems.push(`line ${n} has no valid ticket id: ${JSON.stringify(record.ticket)}`)
      return
    }
    if (record.result !== 'PASS') {
      problems.push(`line ${n} (${record.ticket}) is ${record.result ?? 'not PASS'}, not PASS`)
      return
    }
    if (record.build_run_id !== provenance.run.id) {
      problems.push(
        `line ${n} (${record.ticket}) is bound to run ${record.build_run_id}, not this candidate's run ${provenance.run.id}`
      )
      return
    }
    if (!promotableHashes.has(record.artifact_sha256)) {
      problems.push(`line ${n} (${record.ticket}) names a sha256 that is not one of this candidate's promotable assets`)
      return
    }
    coveredHashes.add(record.artifact_sha256)
  })

  for (const asset of assets) {
    if (!coveredHashes.has(asset.sha256)) {
      problems.push(`no PASS record bound to run ${provenance.run.id} covers ${asset.name} (sha256 ${asset.sha256})`)
    }
  }

  return problems
}

/** The longest residuals text a release body accepts. */
export const RESIDUALS_MAX_LENGTH = 10000
// A user home path or an email address must never reach the public release body (INV-7).
const USER_PATH_RE = /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)/i
const EMAIL_RE = /[^\s@<>]+@[^\s@<>]+\.[A-Za-z]{2,}/

/** Why a residuals text cannot be published; empty means OK. `undefined` means none was given. */
export function residualsProblems(residuals) {
  if (residuals === undefined) return []
  const problems = []
  if (residuals.trim() === '') problems.push('residuals is empty; give the residual risks or omit it')
  if (residuals.length > RESIDUALS_MAX_LENGTH) {
    problems.push(`residuals is ${residuals.length} characters; the limit is ${RESIDUALS_MAX_LENGTH}`)
  }
  if (USER_PATH_RE.test(residuals)) problems.push('residuals contains a user-home path (INV-7)')
  if (EMAIL_RE.test(residuals)) problems.push('residuals contains an email address (INV-7)')
  return problems
}

/**
 * releaseNotes' shape is normative: version, commit, candidate run and attempt, promotion run, owner-channel/
 * hand-install framing (never Latest), signing mode, the evidence summary, the residuals section when
 * given (rendered verbatim) and the sha256 table. A release/1.9.x candidate adds one line naming it a
 * hotfix of 1.9.7.
 */
export function releaseNotes({ provenance, evidence, promotionRunUrl, residuals, candidateBranch = 'main' }) {
  const macBuild = provenance.builds.find((build) => build.variant === 'mac')
  const macSigning =
    macBuild.signing.mode === 'qa-identity'
      ? `The macOS app is signed with the program's self-signed QA certificate (SHA-1 \`${macBuild.signing.certificate_sha1}\`), not a Developer ID, and it is not notarized.`
      : 'The macOS app is ad-hoc signed and not notarized. After installing, grant Screen Recording and Microphone again once in System Settings > Privacy & Security, because macOS treats an ad-hoc build as a new app (Métis Settings > Repair helps).'

  const residualsSection = residuals === undefined ? '' : `## Residual risks and known limits\n\n${residuals}\n\n`

  const assets = promotableAssets(provenance).sort((a, b) => a.name.localeCompare(b.name))
  const rows = assets.map((asset) => `| \`${asset.name}\` | \`${asset.sha256}\` |`).join('\n')

  const hotfix =
    candidateBranch === 'release/1.9.x'
      ? `**Hotfix:** a hotfix of 1.9.7 built from release/1.9.x at commit \`${provenance.commit}\`.\n\n`
      : ''

  return `Owner-channel prerelease of Métis ${provenance.version}. These files are the exact bytes of QA candidate run [${provenance.run.id}](${provenance.run.url}) (attempt ${provenance.run.attempt}), built once from commit \`${provenance.commit}\` and promoted by [this run](${promotionRunUrl}) without rebuilding.

**This is not a signed customer release.** ${macSigning} The Windows installers carry no Authenticode signature. On macOS, allow the first launch in System Settings → Privacy & Security → Open Anyway; on Windows, choose More info → Run anyway. In-app update does not offer this build, so install it by hand.

${hotfix}**Evidence:** ${evidence.count} passing record(s) (${evidence.tickets.join(', ')}) bound to these bytes. Evidence file SHA-256: \`${evidence.sha256}\`.

${residualsSection}| File | SHA-256 |
|---|---|
${rows}

\`provenance.json\` records the commit, candidate run and attempt, platform, per-file byte size and SHA-256, runner images, Node, Electron and electron-builder versions, and builder configuration hashes of every build. Check a download with \`shasum -a 256 -c SHA256SUMS.txt\` on macOS or \`Get-FileHash\` on Windows.
`
}

/**
 * Never builds. Proves the candidate's provenance and the promotion evidence, then stages exactly the
 * promotable bytes plus SHA256SUMS.txt and the original provenance.json bytes for upload.
 */
export async function prepareRelease({
  provenancePath,
  evidencePath,
  downloadsDir,
  outDir,
  candidateRun,
  candidateAttempt,
  candidateCommit,
  residuals,
  candidateBranch,
  env
}) {
  const provenanceBytes = readFileSync(provenancePath)
  const provenance = JSON.parse(provenanceBytes.toString('utf8'))
  const evidenceBytes = readFileSync(evidencePath)
  const evidenceText = evidenceBytes.toString('utf8')

  const problems = provenanceProblems(provenance)
  if (problems.length) throw new Error(problems.join('\n'))
  if (provenance.repository !== env.GITHUB_REPOSITORY) {
    problems.push(
      `provenance repository ${provenance.repository} does not match this repository ${env.GITHUB_REPOSITORY}`
    )
  }
  const expectedRunUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${provenance.run.id}`
  if (provenance.run.url !== expectedRunUrl) {
    problems.push('provenance run URL does not match its repository and run id')
  }
  if (String(provenance.run.id) !== String(candidateRun)) {
    problems.push(`provenance run ${provenance.run.id} does not match the candidate run ${candidateRun}`)
  }
  const expectedAttempt = positiveInteger(candidateAttempt)
  if (expectedAttempt === null) {
    problems.push(`candidate attempt is not a positive integer: ${JSON.stringify(candidateAttempt)}`)
  } else if (provenance.run.attempt !== expectedAttempt) {
    problems.push(
      `provenance attempt ${provenance.run.attempt} does not match the candidate attempt ${expectedAttempt}`
    )
  }
  if (provenance.commit !== candidateCommit) {
    problems.push(`provenance commit ${provenance.commit} does not match the candidate commit ${candidateCommit}`)
  }
  problems.push(...evidenceProblems(evidenceText, provenance))
  problems.push(...residualsProblems(residuals))
  problems.push(...(await directoryProblems(provenance, downloadsDir, PROMOTABLE_VARIANTS)))

  if (problems.length) throw new Error(problems.join('\n'))

  const uploadDir = join(outDir, 'upload')
  mkdirSync(uploadDir, { recursive: true })

  const assets = promotableAssets(provenance)
  for (const asset of assets) {
    renameSync(join(downloadsDir, asset.name), join(uploadDir, asset.name))
  }
  writeFileSync(join(uploadDir, 'SHA256SUMS.txt'), sha256Sums(assets))
  writeFileSync(join(uploadDir, 'provenance.json'), provenanceBytes)

  const manifest = []
  for (const name of readdirSync(uploadDir)) {
    const path = join(uploadDir, name)
    const { size } = statSync(path)
    manifest.push({ name, size, sha256: await sha256File(path) })
  }
  manifest.sort((a, b) => a.name.localeCompare(b.name))
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  const evidenceRecords = evidenceLines(evidenceText).map((line) => JSON.parse(line))
  const tickets = [...new Set(evidenceRecords.map((record) => record.ticket))].sort()
  const evidence = { count: evidenceRecords.length, tickets, sha256: sha256Bytes(evidenceBytes) }
  const promotionRunUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`

  const notes = releaseNotes({ provenance, evidence, promotionRunUrl, residuals, candidateBranch })
  writeFileSync(join(outDir, 'notes.md'), notes)

  return { manifest, notes }
}

/** Checks GitHub's reported asset list against the local upload manifest before a draft is published. */
export function uploadProblems(manifest, uploaded) {
  const problems = []
  const manifestByName = new Map(manifest.map((asset) => [asset.name, asset]))
  const uploadedByName = new Map(uploaded.map((asset) => [asset.name, asset]))

  for (const name of manifestByName.keys()) {
    if (!uploadedByName.has(name)) problems.push(`${name} was not uploaded`)
  }
  for (const name of uploadedByName.keys()) {
    if (!manifestByName.has(name)) problems.push(`${name} was uploaded but is not in the manifest`)
  }
  for (const [name, expected] of manifestByName) {
    const actual = uploadedByName.get(name)
    if (!actual) continue
    if (actual.state !== 'uploaded') problems.push(`${name} is ${actual.state}, not uploaded`)
    if (actual.size !== expected.size) {
      problems.push(`${name} is ${actual.size} bytes on GitHub; the manifest expects ${expected.size}`)
    }
    if (!actual.digest) {
      problems.push(`GitHub reported no digest for ${name}; the uploaded bytes cannot be proven`)
    } else if (actual.digest !== `sha256:${expected.sha256}`) {
      problems.push(`${name} digest ${actual.digest} does not match the manifest's sha256:${expected.sha256}`)
    }
  }
  return problems
}

function flagValue(flags, name) {
  const index = flags.indexOf(name)
  return index === -1 ? undefined : flags[index + 1]
}

function usage() {
  console.error(
    'usage: provenance.mjs <stage|assemble|verify|prepare-release|check-release> ...\n' +
      '  stage <variant> <release-dir> <out-dir>\n' +
      '  assemble <records-dir> <out-dir>\n' +
      '  verify <provenance.json> <dir> <variant>...\n' +
      '  prepare-release <provenance.json> <evidence.jsonl> <downloads-dir> <out-dir> --candidate-run <id> ' +
      '--candidate-attempt <attempt> --candidate-commit <sha> [--candidate-branch <head_branch>] ' +
      '[--residuals-file <file>]\n' +
      '  check-release <manifest.json> <uploaded.json>'
  )
  process.exitCode = 2
}

async function main(argv) {
  const [command, ...rest] = argv
  try {
    switch (command) {
      case 'stage': {
        const [variant, releaseDir, outDir] = rest
        if (!variant || !releaseDir || !outDir) return usage()
        await stageBuild({
          variant,
          repoRoot: process.cwd(),
          releaseDir,
          outDir,
          env: process.env,
          nodeVersion: process.version
        })
        break
      }
      case 'assemble': {
        const [recordsDir, outDir] = rest
        if (!recordsDir || !outDir) return usage()
        const files = readdirSync(recordsDir).filter((name) => name.startsWith('build-') && name.endsWith('.json'))
        const records = files.map((name) => JSON.parse(readFileSync(join(recordsDir, name), 'utf8')))
        const provenance = assembleProvenance(records, process.env)
        mkdirSync(outDir, { recursive: true })
        writeFileSync(join(outDir, 'provenance.json'), `${JSON.stringify(provenance, null, 2)}\n`)
        writeFileSync(join(outDir, 'SHA256SUMS.txt'), sha256Sums(provenance.builds.flatMap((build) => build.assets)))
        break
      }
      case 'verify': {
        const [provenancePath, dir, ...variants] = rest
        if (!provenancePath || !dir || variants.length === 0) return usage()
        const provenance = JSON.parse(readFileSync(provenancePath, 'utf8'))
        const identityProblems = provenanceProblems(provenance)
        if (identityProblems.length) throw new Error(identityProblems.join('\n'))
        const problems = await directoryProblems(provenance, dir, variants)
        if (problems.length) throw new Error(problems.join('\n'))
        break
      }
      case 'prepare-release': {
        const [provenancePath, evidencePath, downloadsDir, outDir, ...flags] = rest
        if (!provenancePath || !evidencePath || !downloadsDir || !outDir) return usage()
        const candidateRun = flagValue(flags, '--candidate-run')
        const candidateAttempt = flagValue(flags, '--candidate-attempt')
        const candidateCommit = flagValue(flags, '--candidate-commit')
        const candidateBranch = flagValue(flags, '--candidate-branch')
        if (!candidateRun || !candidateAttempt || !candidateCommit) return usage()
        const residualsFile = flagValue(flags, '--residuals-file')
        const residuals = residualsFile === undefined ? undefined : readFileSync(residualsFile, 'utf8')
        await prepareRelease({
          provenancePath,
          evidencePath,
          downloadsDir,
          outDir,
          candidateRun,
          candidateAttempt,
          candidateCommit,
          residuals,
          candidateBranch,
          env: process.env
        })
        break
      }
      case 'check-release': {
        const [manifestPath, uploadedPath] = rest
        if (!manifestPath || !uploadedPath) return usage()
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
        const uploaded = JSON.parse(readFileSync(uploadedPath, 'utf8'))
        const problems = uploadProblems(manifest, uploaded)
        if (problems.length) throw new Error(problems.join('\n'))
        break
      }
      default:
        return usage()
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

// `node --input-type=module` reading stdin (the promotion workflow's heredocs) leaves argv[1] undefined.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2))
}
