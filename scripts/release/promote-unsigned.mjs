#!/usr/bin/env node
// Verify one unsigned candidate set and, when asked, publish those exact bytes as prereleases.
// Never rebuilds. Never marks Latest. Never uploads latest*.yml or blockmaps.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sha256File } from '../qa/provenance.mjs'
import {
  provenanceProblems,
  UNSIGNED_CHANNEL,
  UNSIGNED_PROFILE,
  UNSIGNED_SCHEMA,
  unsignedSetProblems
} from './unsigned-installers.mjs'

export const SOURCE_REPO = 'mysticalsin/AskToto-Mantu'
export const FEED_REPO = 'mysticalsin/Metis-Releases'
export const CANDIDATE_WORKFLOW = '.github/workflows/unsigned-release-candidate.yml'
export const SOURCE_TAG_PREFIX = 'metis-unsigned-v'
export const NOTES_FILE = 'docs/RELEASE-NOTES-2.22.md'
export const REQUIRED_CANDIDATE_JOBS = Object.freeze([
  'Unsigned macOS lean (arm64)',
  'Unsigned Windows lean (x64)',
  'Assemble unsigned customer set'
])

const SHA256 = /^[0-9a-f]{64}$/
const COMMIT = /^[0-9a-f]{40}$/

export function sourceTag(version) {
  return `${SOURCE_TAG_PREFIX}${version}`
}

export function feedTag(version) {
  return `v${version}`
}

export function forbiddenAssetProblems(names) {
  const problems = []
  for (const name of names) {
    if (/^latest.*\.ya?ml$/i.test(name)) {
      problems.push(`${name} is an auto-update feed file and must not be published`)
    }
    if (/\.blockmap$/i.test(name)) problems.push(`${name} is a blockmap and must not be published`)
    if (/^Metis-Portable-/i.test(name)) {
      problems.push(`${name} is QA-only Portable and must not be published`)
    }
  }
  return problems
}

export function publishedNotesProblems(text) {
  const problems = []
  const body = String(text ?? '')
  if (!body.trim()) problems.push('published notes are empty')
  if (/Status:\s*not published/i.test(body)) {
    problems.push('published notes must not say Status: not published')
  }
  for (const match of body.matchAll(/\]\(([^)\s]+)\)/g)) {
    const href = match[1]
    if (/^(?:https?:\/\/|#|mailto:)/i.test(href)) continue
    problems.push(`relative link ${href} will not work on the feed`)
  }
  return problems
}

export function wrapReleaseNotes({
  version,
  candidateRunId,
  candidateRunUrl,
  candidateAttempt,
  candidateCommit,
  promotionRunUrl,
  notes
}) {
  const header = [
    `Métis ${version}, unsigned manual-install release. These files are the exact bytes of unsigned candidate run [${candidateRunId}](${candidateRunUrl}) (attempt ${candidateAttempt}), built once from commit \`${candidateCommit}\` and promoted by [this run](${promotionRunUrl}) without rebuilding.`,
    '',
    '**This is not a signed customer release.** In-app update does not offer this build, so install it by hand.'
  ].join('\n')
  return `${header}\n\n${String(notes ?? '').trim()}\n`
}

export function sha256Table(assets) {
  const rows = assets.map((asset) => `| \`${asset.name}\` | \`${asset.sha256}\` |`).join('\n')
  return `\n| File | SHA-256 |\n|---|---|\n${rows}\n`
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function candidateRunProblems(run, jobs, { expectedWorkflow = CANDIDATE_WORKFLOW } = {}) {
  const problems = []
  if (!object(run)) return ['candidate run is not a JSON object']
  if (run.path !== expectedWorkflow) {
    problems.push(`candidate workflow is ${JSON.stringify(run.path)}, not ${expectedWorkflow}`)
  }
  if (run.event !== 'workflow_dispatch') {
    problems.push('only a workflow_dispatch candidate on main can be promoted (a pull_request self-test cannot)')
  }
  if (run.head_branch !== 'main') problems.push(`candidate branch is ${JSON.stringify(run.head_branch)}, not main`)
  if (run.status !== 'completed' || run.conclusion !== 'success') {
    problems.push(`candidate run is ${run.status}/${run.conclusion}, not completed/success`)
  }
  if (!COMMIT.test(run.head_sha ?? '')) problems.push('candidate head_sha is not a 40-character lowercase hash')
  const list = Array.isArray(jobs) ? jobs : []
  for (const name of REQUIRED_CANDIDATE_JOBS) {
    const job = list.find((entry) => entry?.name === name)
    if (!job) problems.push(`candidate job ${JSON.stringify(name)} is missing`)
    else if (job.conclusion !== 'success') {
      problems.push(`candidate job ${JSON.stringify(name)} is ${job.conclusion}, not success`)
    }
  }
  return problems
}

export function greenCiProblems(runs) {
  const list = Array.isArray(runs) ? runs : []
  const ok = list.some(
    (run) =>
      run?.status === 'completed' &&
      run?.conclusion === 'success' &&
      (run?.name === 'Build & Test' || run?.path === '.github/workflows/build.yml')
  )
  return ok ? [] : ['Build & Test has no successful completed run on this commit']
}

/**
 * Hash every file provenance lists, refuse feed/auto-update junk, and require the notes that will
 * be published. Throws one Error listing every problem.
 */
export async function verifyStagedUnsignedSet({ dir, notes, expectedCommit, expectedRunId, expectedVersion }) {
  const names = readdirSync(dir)
  const problems = [...forbiddenAssetProblems(names), ...publishedNotesProblems(notes)]
  let provenance
  try {
    provenance = JSON.parse(readFileSync(join(dir, 'provenance.json'), 'utf8'))
  } catch (error) {
    throw new Error(`cannot read provenance.json: ${error.message}`)
  }
  problems.push(...provenanceProblems(provenance, { GITHUB_SHA: expectedCommit }))
  if (provenance.schema !== UNSIGNED_SCHEMA) {
    problems.push(`provenance schema is ${JSON.stringify(provenance.schema)}`)
  }
  if (provenance.channel !== UNSIGNED_CHANNEL || provenance.signed !== false) {
    problems.push('provenance is not the unsigned-manual channel')
  }
  if (provenance.profile !== UNSIGNED_PROFILE) problems.push('provenance profile is not lean')
  if (expectedVersion && provenance.version !== expectedVersion) {
    problems.push(`provenance version ${provenance.version} is not ${expectedVersion}`)
  }
  if (expectedRunId && String(provenance.run?.id) !== String(expectedRunId)) {
    problems.push(`provenance run ${provenance.run?.id} is not candidate ${expectedRunId}`)
  }
  const assets = Array.isArray(provenance.assets) ? provenance.assets : []
  if (/^\d+\.\d+\.\d+$/.test(provenance.version ?? '')) {
    problems.push(
      ...unsignedSetProblems(
        assets.map((asset) => asset.name),
        provenance.version
      )
    )
  }
  problems.push(...forbiddenAssetProblems(assets.map((asset) => asset.name)))
  const hashed = []
  for (const asset of assets) {
    if (!object(asset) || typeof asset.name !== 'string') {
      problems.push('provenance asset is missing a name')
      continue
    }
    const path = join(dir, asset.name)
    try {
      const st = statSync(path)
      if (!st.isFile()) {
        problems.push(`${asset.name} is not a regular file`)
        continue
      }
      if (st.size !== asset.size) problems.push(`${asset.name} is ${st.size} bytes, provenance says ${asset.size}`)
    } catch (error) {
      problems.push(`cannot stat ${asset.name}: ${error.message}`)
      continue
    }
    const digest = await sha256File(path)
    if (!SHA256.test(asset.sha256 ?? '')) problems.push(`${asset.name} provenance sha256 is not 64 hex chars`)
    else if (digest !== asset.sha256) {
      problems.push(`${asset.name} sha256 ${digest} does not match provenance ${asset.sha256}`)
    }
    hashed.push({ name: asset.name, size: asset.size, sha256: digest })
  }
  const sumsPath = join(dir, 'SHA256SUMS.txt')
  try {
    const expected = hashed.map((asset) => `${asset.sha256}  ${asset.name}`).join('\n') + '\n'
    const actual = readFileSync(sumsPath, 'utf8')
    if (actual !== expected) problems.push('SHA256SUMS.txt does not match the hashed customer installers')
  } catch (error) {
    problems.push(`cannot read SHA256SUMS.txt: ${error.message}`)
  }
  if (problems.length) throw new Error(problems.join('\n'))
  return { provenance, assets: hashed }
}

export function writePublishedNotes(path, { notes, assets, ...rest }) {
  const body = wrapReleaseNotes({ ...rest, notes }) + sha256Table(assets)
  const problems = publishedNotesProblems(body)
  if (problems.length) throw new Error(problems.join('\n'))
  writeFileSync(path, body)
  return body
}

export function manifestSha256(assets) {
  const canonical = JSON.stringify(
    assets.map((asset) => ({ name: asset.name, sha256: asset.sha256, size: asset.size }))
  )
  return createHash('sha256').update(canonical).digest('hex')
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [command, dir, notesPath] = process.argv.slice(2)
  if (command !== 'verify' || !dir || !notesPath) {
    console.error('usage: node scripts/release/promote-unsigned.mjs verify <set-dir> <notes.md>')
    process.exit(2)
  }
  try {
    const notes = readFileSync(notesPath, 'utf8')
    const { provenance, assets } = await verifyStagedUnsignedSet({
      dir,
      notes,
      expectedCommit: process.env.CANDIDATE_COMMIT,
      expectedRunId: process.env.CANDIDATE_RUN,
      expectedVersion: process.env.CONFIRM_VERSION || undefined
    })
    const out = process.env.PUBLISHED_NOTES_PATH
    if (out) {
      writePublishedNotes(out, {
        version: provenance.version,
        candidateRunId: provenance.run.id,
        candidateRunUrl: provenance.run.url,
        candidateAttempt: provenance.run.attempt,
        candidateCommit: provenance.commit,
        promotionRunUrl: process.env.PROMOTION_RUN_URL || '',
        notes,
        assets
      })
    }
    console.log(`[promote-unsigned] OK - ${provenance.version} ${provenance.commit}`)
    for (const asset of assets) console.log(`  ${asset.name}  ${asset.size}  ${asset.sha256}`)
  } catch (error) {
    console.error(`[promote-unsigned] FAIL\n${error.message}`)
    process.exit(1)
  }
}
