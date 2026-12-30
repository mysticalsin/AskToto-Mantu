#!/usr/bin/env node
// Assemble the unsigned manual-install set: one macOS DMG, one Windows Setup EXE, one Windows MSI.
// Never publishes. Never tags. Copies the three customer installers, writes SHA-256 sums and
// provenance, and fails if any required installer is missing, misnamed, a Portable EXE, or over
// GitHub's 2 GiB asset cap.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sha256File } from '../qa/provenance.mjs'

export const UNSIGNED_SCHEMA = 'unsigned-manual-1'
export const UNSIGNED_CHANNEL = 'unsigned-manual'
export const UNSIGNED_PROFILE = 'lean'
export const UNSIGNED_MAC_ARCH = 'arm64'

const GIB = 1024 ** 3
export const ARTIFACT_FAIL_BYTES = 1.9 * GIB
const ARTIFACT_WARN_BYTES = 1.7 * GIB

const positiveInteger = (value) => {
  if (!/^[1-9]\d*$/.test(String(value ?? ''))) return null
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : null
}

/** Customer installer names for one unsigned lean set. Zip is optional; Portable is never a customer asset. */
export function requiredAssetNames(version, macArch = UNSIGNED_MAC_ARCH) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`package version is not x.y.z: ${JSON.stringify(version)}`)
  }
  if (macArch !== 'arm64' && macArch !== 'x64') {
    throw new Error(`unsigned macOS arch must be arm64 or x64; got ${JSON.stringify(macArch)}`)
  }
  return Object.freeze({
    dmg: `Metis-${version}-${macArch}.dmg`,
    exe: `Metis-Setup-${version}.exe`,
    msi: `Metis-${version}.msi`
  })
}

export function optionalAssetNames(version, macArch = UNSIGNED_MAC_ARCH) {
  return Object.freeze({
    zip: `Metis-${version}-${macArch}.zip`
  })
}

/**
 * Why a directory cannot be the unsigned customer set. Empty means the required three are present
 * under their expected names, Portable is absent, and every required file is a regular file.
 */
export function unsignedSetProblems(names, version, macArch = UNSIGNED_MAC_ARCH) {
  const problems = []
  const list = Array.isArray(names) ? names : []
  const required = requiredAssetNames(version, macArch)
  const optional = optionalAssetNames(version, macArch)
  const allowed = new Set([...Object.values(required), ...Object.values(optional)])
  for (const name of Object.values(required)) {
    if (!list.includes(name)) problems.push(`missing required installer: ${name}`)
  }
  for (const name of list) {
    if (/^Metis-Portable-/i.test(name)) {
      problems.push(`${name} is QA-only Portable and must not be in the unsigned customer set`)
    } else if (/\.(dmg|exe|msi|zip)$/i.test(name) && !allowed.has(name)) {
      problems.push(`unexpected installer name: ${name}`)
    }
  }
  return problems
}

function formatGib(bytes) {
  return (bytes / GIB).toFixed(2)
}

export function sizeProblems(assets) {
  const problems = []
  for (const asset of assets) {
    if (!Number.isSafeInteger(asset.size) || asset.size < 0) {
      problems.push(`${asset.name} has an invalid byte size`)
      continue
    }
    if (asset.size >= ARTIFACT_FAIL_BYTES) {
      problems.push(
        `${asset.name} is ${formatGib(asset.size)} GiB, at or over the ${(ARTIFACT_FAIL_BYTES / GIB).toFixed(1)} GiB gate (GitHub's hard per-asset limit is 2 GiB)`
      )
    }
  }
  return problems
}

export function provenanceProblems(provenance, env = {}) {
  const problems = []
  if (typeof provenance !== 'object' || provenance === null || Array.isArray(provenance)) {
    return ['provenance is not a JSON object']
  }
  if (provenance.schema !== UNSIGNED_SCHEMA) {
    problems.push(`provenance schema ${JSON.stringify(provenance.schema)} is not ${UNSIGNED_SCHEMA}`)
  }
  if (provenance.channel !== UNSIGNED_CHANNEL) problems.push('provenance channel is not unsigned-manual')
  if (provenance.signed !== false) problems.push('unsigned provenance must set signed=false')
  if (provenance.profile !== UNSIGNED_PROFILE) problems.push('unsigned provenance profile must be lean')
  if (typeof provenance.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(provenance.version)) {
    problems.push('provenance version is not x.y.z')
  }
  if (!/^[0-9a-f]{40}$/.test(provenance.commit ?? '')) {
    problems.push('provenance commit is not a 40-character lowercase hash')
  }
  if (env.GITHUB_SHA && provenance.commit !== env.GITHUB_SHA) {
    problems.push(`provenance commit ${provenance.commit} does not match this run ${env.GITHUB_SHA}`)
  }
  if (typeof provenance.repository !== 'string' || provenance.repository.length === 0) {
    problems.push('provenance repository is empty')
  }
  if (!positiveInteger(provenance.run?.id)) problems.push('provenance run id is not a positive integer')
  if (!positiveInteger(provenance.run?.attempt)) problems.push('provenance run attempt is not a positive integer')
  if (typeof provenance.run?.url !== 'string' || provenance.run.url.length === 0) {
    problems.push('provenance run url is empty')
  }
  if (!Array.isArray(provenance.assets) || provenance.assets.length < 3) {
    problems.push('provenance assets must list the three customer installers')
  }
  return problems
}

function sha256SumsText(assets) {
  return `${assets.map((asset) => `${asset.sha256}  ${asset.name}`).join('\n')}\n`
}

/**
 * Copy the required (and optional zip) installers into outDir, hash them, and write SHA256SUMS.txt
 * plus provenance.json. Throws one Error listing every problem; outDir is still created.
 */
export async function assembleUnsignedInstallers({
  sourceDir,
  outDir,
  version,
  macArch = UNSIGNED_MAC_ARCH,
  env = process.env
}) {
  const names = existsSyncDir(sourceDir)
  const problems = unsignedSetProblems(names, version, macArch)
  const required = requiredAssetNames(version, macArch)
  const optional = optionalAssetNames(version, macArch)
  const selected = [...Object.values(required), optional.zip].filter((name) => names.includes(name))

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
  if (!env.GITHUB_REPOSITORY) problems.push('GITHUB_REPOSITORY is empty')
  if (!env.GITHUB_SERVER_URL) problems.push('GITHUB_SERVER_URL is empty')

  mkdirSync(outDir, { recursive: true })
  const assets = []
  for (const name of selected) {
    const from = join(sourceDir, name)
    let size
    try {
      const st = statSync(from)
      if (!st.isFile()) {
        problems.push(`${name} is not a regular file`)
        continue
      }
      size = st.size
    } catch (error) {
      problems.push(`cannot stat ${name}: ${error.message}`)
      continue
    }
    const to = join(outDir, name)
    copyFileSync(from, to)
    assets.push({ name, size, sha256: await sha256File(to) })
  }

  problems.push(...sizeProblems(assets))
  if (problems.length) throw new Error(problems.join('\n'))

  for (const asset of assets) {
    if (asset.size >= ARTIFACT_WARN_BYTES) {
      console.warn(
        `[unsigned-installers] WARN - ${asset.name} is ${formatGib(asset.size)} GiB, approaching GitHub's 2 GiB per-asset limit.`
      )
    }
  }

  const provenance = {
    schema: UNSIGNED_SCHEMA,
    channel: UNSIGNED_CHANNEL,
    signed: false,
    profile: UNSIGNED_PROFILE,
    version,
    commit: sha,
    repository: env.GITHUB_REPOSITORY,
    run: {
      id: runId,
      attempt: runAttempt,
      url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${runId}`
    },
    assets
  }
  const provenanceIssues = provenanceProblems(provenance, env)
  if (provenanceIssues.length) throw new Error(provenanceIssues.join('\n'))

  writeFileSync(join(outDir, 'SHA256SUMS.txt'), sha256SumsText(assets))
  writeFileSync(join(outDir, 'provenance.json'), `${JSON.stringify(provenance, null, 2)}\n`)
  return provenance
}

function existsSyncDir(dir) {
  try {
    return readdirSync(dir)
  } catch (error) {
    throw new Error(`cannot read installer directory ${dir}: ${error.message}`)
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [sourceDir, outDir] = process.argv.slice(2)
  if (!sourceDir || !outDir) {
    console.error('usage: node scripts/release/unsigned-installers.mjs <source-dir> <out-dir>')
    process.exit(2)
  }
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    const macArch = process.env.METIS_UNSIGNED_MAC_ARCH || UNSIGNED_MAC_ARCH
    const provenance = await assembleUnsignedInstallers({
      sourceDir,
      outDir,
      version: pkg.version,
      macArch
    })
    console.log(`[unsigned-installers] OK - unsigned lean ${provenance.version} (${provenance.commit.slice(0, 12)})`)
    for (const asset of provenance.assets) {
      console.log(`  ${asset.name}  ${asset.size}  ${asset.sha256}`)
    }
  } catch (error) {
    console.error(`[unsigned-installers] FAIL - ${error.message}`)
    process.exit(1)
  }
}
