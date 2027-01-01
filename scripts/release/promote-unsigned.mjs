#!/usr/bin/env node
// Verify one unsigned candidate set and, when asked, publish those exact bytes as prereleases.
// Never rebuilds. Never marks Latest. Never uploads latest*.yml or blockmaps.
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { residualsProblems, sha256File } from '../qa/provenance.mjs'
import {
  optionalAssetNames,
  provenanceProblems,
  UNSIGNED_CHANNEL,
  UNSIGNED_PROFILE,
  UNSIGNED_SCHEMA,
  requiredAssetNames,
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
/** Job name on a green main push, e.g. run 52758888538. */
export const QUALITY_GATE_JOB = 'Quality gate (all platforms)'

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
  if (/(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)/i.test(body)) {
    problems.push('published notes contain a user-home path')
  }
  if (/[^\s@<>]+@[^\s@<>]+\.[A-Za-z]{2,}/.test(body)) {
    problems.push('published notes contain an email address')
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

export function qualifyingCiRuns(runs) {
  return (Array.isArray(runs) ? runs : []).filter(
    (run) =>
      run?.event === 'push' &&
      run?.head_branch === 'main' &&
      run?.status === 'completed' &&
      run?.conclusion === 'success' &&
      (run?.name === 'Build & Test' || run?.path === '.github/workflows/build.yml')
  )
}

export function qualityGateProblems(jobs, runId) {
  const list = Array.isArray(jobs) ? jobs : []
  const gate = list.find((job) => job?.name === QUALITY_GATE_JOB)
  if (!gate) {
    return [`Build & Test push run ${runId} is missing job ${JSON.stringify(QUALITY_GATE_JOB)}`]
  }
  if (gate.conclusion !== 'success') {
    return [`Build & Test push run ${runId} job ${JSON.stringify(QUALITY_GATE_JOB)} is ${gate.conclusion}, not success`]
  }
  return []
}

export function greenCiProblems(runs, jobsByRunId = {}) {
  const qualifying = qualifyingCiRuns(runs)
  if (!qualifying.length) {
    return ['Build & Test has no successful completed push run on main for this commit']
  }
  const problems = []
  for (const run of qualifying) {
    const jobs = jobsByRunId[run.id] ?? jobsByRunId[String(run.id)]
    if (!Array.isArray(jobs)) {
      problems.push(`Build & Test push run ${run.id} has no jobs payload`)
      continue
    }
    const gateProblems = qualityGateProblems(jobs, run.id)
    if (!gateProblems.length) return []
    problems.push(...gateProblems)
  }
  return problems
}

export function parseSha256Sums(text) {
  const assets = []
  const problems = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line)
    if (!match) {
      problems.push(`SHA256SUMS.txt has a malformed line: ${JSON.stringify(line)}`)
      continue
    }
    assets.push({ name: match[2], sha256: match[1] })
  }
  return { assets, problems }
}

/** Compare GitHub's reported asset digests to SHA256SUMS.txt before a draft is published. */
export function uploadedDigestProblems(sha256sumsText, uploaded) {
  const { assets: expected, problems } = parseSha256Sums(sha256sumsText)
  const list = Array.isArray(uploaded) ? uploaded : []
  const uploadedByName = new Map(list.map((asset) => [asset?.name, asset]))
  const expectedNames = new Set(expected.map((asset) => asset.name))
  for (const asset of expected) {
    const actual = uploadedByName.get(asset.name)
    if (!actual) {
      problems.push(`${asset.name} was not uploaded`)
      continue
    }
    if (actual.state && actual.state !== 'uploaded') {
      problems.push(`${asset.name} is ${actual.state}, not uploaded`)
    }
    if (!actual.digest) {
      problems.push(`GitHub reported no digest for ${asset.name}; the uploaded bytes cannot be proven`)
    } else if (actual.digest !== `sha256:${asset.sha256}`) {
      problems.push(`${asset.name} digest ${actual.digest} does not match SHA256SUMS.txt sha256:${asset.sha256}`)
    }
  }
  for (const actual of list) {
    if (!actual?.name) continue
    if (!expectedNames.has(actual.name)) {
      problems.push(`${actual.name} is not in SHA256SUMS.txt`)
    }
  }
  return problems
}

/** GET /releases includes drafts; GET /releases/tags/{tag} does not. */
export function findReleaseByTagName(releases, tag) {
  const matches = (Array.isArray(releases) ? releases : []).filter((release) => release?.tag_name === tag)
  return { release: matches[0] ?? null, matches }
}

export function summarizeObservedRelease(release) {
  if (!release) return null
  return {
    id: release.id ?? null,
    draft: release.draft === true,
    prerelease: release.prerelease !== false,
    html_url: release.html_url ?? '',
    tag_name: release.tag_name ?? '',
    assets: (Array.isArray(release.assets) ? release.assets : []).map((asset) => ({
      name: asset?.name,
      size: asset?.size,
      state: asset?.state,
      digest: asset?.digest
    }))
  }
}

/**
 * Paginated GET /repos/{repo}/releases. Drafts are in this list and missing from /releases/tags/{tag}.
 * @param {(path: string) => Promise<{ status: number, json: unknown }>} request
 */
export async function listReleases(request, repo, { perPage = 100 } = {}) {
  const all = []
  for (let page = 1; page <= 100; page++) {
    const { status, json } = await request(`repos/${repo}/releases?per_page=${perPage}&page=${page}`)
    if (status !== 200) {
      throw new Error(`listing releases on ${repo} failed: HTTP ${status}`)
    }
    if (!Array.isArray(json)) throw new Error(`listing releases on ${repo} did not return a list`)
    all.push(...json)
    if (json.length < perPage) break
  }
  return all
}

/**
 * @param {(path: string) => Promise<{ status: number, json: unknown }>} request
 */
export async function gitTagExists(request, repo, tag) {
  const { status } = await request(`repos/${repo}/git/ref/tags/${encodeURIComponent(tag)}`)
  if (status === 200) return true
  if (status === 404) return false
  throw new Error(`reading git tag ${tag} on ${repo} failed: HTTP ${status}`)
}

/**
 * Observe one repo's tag and release, including drafts that only appear in GET /releases.
 * Never uses GET /releases/tags/{tag}.
 * @param {(path: string) => Promise<{ status: number, json: unknown }>} request
 */
export async function observeReleaseSide(request, { repo, tag }) {
  const tagExists = await gitTagExists(request, repo, tag)
  const listed = await listReleases(request, repo)
  const { release, matches } = findReleaseByTagName(listed, tag)
  const side = { tag, tagExists, release: summarizeObservedRelease(release) }
  if (matches.length > 1) {
    side.ambiguous = true
    side.releaseIds = matches.map((entry) => entry?.id).filter(Boolean)
  }
  return side
}

/**
 * Paginated GET of completed Build & Test runs for one commit. Filters by head_sha and walks every page.
 * @param {(path: string) => Promise<{ status: number, json: unknown }>} request
 */
export async function listCompletedWorkflowRuns(request, { repo, workflow = 'build.yml', headSha, perPage = 100 }) {
  const runs = []
  for (let page = 1; page <= 100; page++) {
    const path =
      `repos/${repo}/actions/workflows/${workflow}/runs` +
      `?head_sha=${encodeURIComponent(headSha)}&status=completed&per_page=${perPage}&page=${page}`
    const { status, json } = await request(path)
    if (status !== 200) {
      throw new Error(`listing Build & Test runs for ${headSha} failed: HTTP ${status}`)
    }
    const pageRuns = json && typeof json === 'object' ? json.workflow_runs : null
    if (!Array.isArray(pageRuns)) throw new Error('workflow runs payload is not a list')
    runs.push(...pageRuns)
    if (pageRuns.length < perPage) break
  }
  return runs
}

export async function githubGet(
  path,
  { fetchImpl = globalThis.fetch, token = process.env.GH_TOKEN, baseUrl = 'https://api.github.com' } = {}
) {
  if (!token) throw new Error('GH_TOKEN is required')
  const url = `${String(baseUrl).replace(/\/$/, '')}/${String(path).replace(/^\//, '')}`
  const res = await fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'metis-promote-unsigned'
    }
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return { status: res.status, json, url }
}

function githubRequestFromEnv() {
  const token = process.env.GH_TOKEN
  if (!token) throw new Error('GH_TOKEN is required')
  return (path) => githubGet(path, { token })
}

export function describeReleaseSide(label, side) {
  const tag = side?.tag ? String(side.tag) : '(no tag)'
  if (!side?.tagExists && !side?.release) return `${label}: nothing (${tag})`
  const parts = []
  if (side.tagExists) parts.push(`tag ${tag}`)
  if (!side.release) {
    parts.push('no release')
  } else {
    const draft = side.release.draft ? 'draft' : 'published'
    const channel = side.release.prerelease === false ? 'full release' : 'prerelease'
    const url = side.release.html_url ? ` ${side.release.html_url}` : ''
    parts.push(`${draft} ${channel}${url}`)
  }
  return `${label}: ${parts.join(', ')}`
}

function classifySide(side, sha256sumsText) {
  if (side?.ambiguous) return 'mismatch'
  if (!side?.tagExists && !side?.release) return 'empty'
  if (side.tagExists && !side.release) return 'tag-only'
  if (side.release?.prerelease === false && side.release?.draft === false) return 'full-release'
  const digestProblems = uploadedDigestProblems(sha256sumsText, side.release?.assets ?? [])
  if (digestProblems.length) return 'mismatch'
  if (side.release?.draft) return 'draft-match'
  return 'published-match'
}

const SAFE_SIDE = new Set(['empty', 'draft-match', 'published-match'])
const sideAction = (kind) => (kind === 'empty' ? 'create' : kind === 'draft-match' ? 'publish-draft' : 'keep')

/**
 * Dry-run preflight: neither tag nor release may exist on either repo. A publish rerun uses
 * dualPublishPlan instead, so identical bytes can finish a partial delivery.
 */
export function dualReleasePreflightProblems(source, feed) {
  const report = `${describeReleaseSide('source', source)}\n${describeReleaseSide('feed', feed)}`
  const problems = []
  if (source?.tagExists || source?.release) {
    problems.push(`source already has a record: ${describeReleaseSide('source', source)}`)
  }
  if (feed?.tagExists || feed?.release) {
    problems.push(`feed already has a record: ${describeReleaseSide('feed', feed)}`)
  }
  if (problems.length) problems.push(`existing records:\n${report}`)
  return problems
}

/**
 * Publish plan. Empty sides are created as drafts. A published or draft side whose GitHub digests
 * match SHA256SUMS.txt can be kept or finished. Anything else is refused, with the exact records.
 */
export function dualPublishPlan({ source, feed, sha256sums }) {
  const sourceKind = classifySide(source, sha256sums)
  const feedKind = classifySide(feed, sha256sums)
  const report = `${describeReleaseSide('source', source)}\n${describeReleaseSide('feed', feed)}`
  if (sourceKind === 'published-match' && feedKind === 'published-match') {
    return { action: 'already-published', source: 'keep', feed: 'keep', problems: [], report }
  }
  if (SAFE_SIDE.has(sourceKind) && SAFE_SIDE.has(feedKind)) {
    return {
      action: sourceKind === 'empty' && feedKind === 'empty' ? 'create' : 'finish',
      source: sideAction(sourceKind),
      feed: sideAction(feedKind),
      problems: [],
      report
    }
  }
  return {
    action: 'refuse',
    source: 'refuse',
    feed: 'refuse',
    problems: [`cannot proceed; existing records:\n${report}`],
    report
  }
}

/** The two metadata files the candidate assembler writes beside the installers. Both are published. */
export const UNSIGNED_METADATA_ASSETS = Object.freeze(['SHA256SUMS.txt', 'provenance.json'])

/**
 * Names allowed in an unsigned candidate set: the three customer installers, the optional zip, and the
 * two metadata files. Anything else is unexpected.
 */
export function unsignedUploadAllowlist(version) {
  const names = new Set(UNSIGNED_METADATA_ASSETS)
  for (const macArch of ['arm64', 'x64']) {
    for (const name of Object.values(requiredAssetNames(version, macArch))) names.add(name)
    for (const name of Object.values(optionalAssetNames(version, macArch))) names.add(name)
  }
  return names
}

/**
 * The complete upload manifest: every verified installer hash plus independently computed hashes of
 * SHA256SUMS.txt and provenance.json, in SHA256SUMS.txt format. Upload selection, digest proof and
 * recovery all compare against this manifest, so the metadata files the candidate writes are proven
 * rather than rejected, and any other uploaded name is still refused.
 */
export async function unsignedUploadManifest(dir, installers) {
  const entries = installers.map((asset) => ({ name: asset.name, sha256: asset.sha256 }))
  for (const name of UNSIGNED_METADATA_ASSETS) {
    entries.push({ name, sha256: await sha256File(join(dir, name)) })
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return `${entries.map((asset) => `${asset.sha256}  ${asset.name}`).join('\n')}\n`
}

/**
 * Hash every file provenance lists, refuse feed/auto-update junk, and require the notes that will
 * be published. Throws one Error listing every problem.
 */
export async function verifyStagedUnsignedSet({ dir, notes, expectedCommit, expectedRunId, expectedVersion }) {
  const names = readdirSync(dir)
  const problems = [...forbiddenAssetProblems(names), ...publishedNotesProblems(notes)]
  for (const name of names) {
    if (!lstatSync(join(dir, name)).isFile()) problems.push(`${name} is not a regular file`)
  }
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
  if (/^\d+\.\d+\.\d+$/.test(provenance.version ?? '')) {
    const allowlist = unsignedUploadAllowlist(provenance.version)
    for (const name of names) {
      if (!allowlist.has(name)) problems.push(`${name} is not part of the unsigned candidate set`)
    }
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
  const uploadManifest = await unsignedUploadManifest(dir, hashed)
  return { provenance, assets: hashed, uploadManifest }
}

/**
 * @param {string} path
 * @param {{ notes: string, assets: { name: string, sha256: string }[], residuals?: string } & Record<string, unknown>} opts
 */
export function writePublishedNotes(path, { notes, assets, residuals, ...rest }) {
  const residualProblems = residualsProblems(residuals)
  if (residualProblems.length) throw new Error(residualProblems.join('\n'))
  const residualsSection = residuals === undefined ? '' : `## Residual risks and known limits\n\n${residuals}\n`
  const body = wrapReleaseNotes({ ...rest, notes }) + residualsSection + sha256Table(assets)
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
  const [command, ...rest] = process.argv.slice(2)
  try {
    if (command === 'observe') {
      const [repo, tag] = rest
      if (!repo || !tag) {
        console.error('usage: node scripts/release/promote-unsigned.mjs observe <owner/repo> <tag>')
        process.exit(2)
      }
      const side = await observeReleaseSide(githubRequestFromEnv(), { repo, tag })
      process.stdout.write(JSON.stringify(side))
    } else if (command === 'prove') {
      const [repo, tag, sumsPath] = rest
      if (!repo || !tag || !sumsPath) {
        console.error('usage: node scripts/release/promote-unsigned.mjs prove <owner/repo> <tag> <SHA256SUMS.txt>')
        process.exit(2)
      }
      const side = await observeReleaseSide(githubRequestFromEnv(), { repo, tag })
      if (!side.release) {
        throw new Error(
          `no release with tag ${tag} on ${repo} (drafts are found by listing /releases, not /releases/tags/${tag})`
        )
      }
      if (side.ambiguous) {
        throw new Error(`more than one release on ${repo} uses tag ${tag}: ${side.releaseIds.join(', ')}`)
      }
      const problems = uploadedDigestProblems(readFileSync(sumsPath, 'utf8'), side.release.assets)
      if (problems.length) throw new Error(problems.join('\n'))
      process.stdout.write(JSON.stringify(side))
    } else if (command === 'list-ci') {
      const [repo, headSha] = rest
      if (!repo || !headSha) {
        console.error('usage: node scripts/release/promote-unsigned.mjs list-ci <owner/repo> <head_sha>')
        process.exit(2)
      }
      const runs = await listCompletedWorkflowRuns(githubRequestFromEnv(), { repo, headSha })
      process.stdout.write(JSON.stringify({ workflow_runs: runs }))
    } else if (command === 'verify') {
      const [dir, notesPath] = rest
      if (!dir || !notesPath) {
        console.error('usage: node scripts/release/promote-unsigned.mjs verify <set-dir> <notes.md>')
        process.exit(2)
      }
      const notes = readFileSync(notesPath, 'utf8')
      const { provenance, assets, uploadManifest } = await verifyStagedUnsignedSet({
        dir,
        notes,
        expectedCommit: process.env.CANDIDATE_COMMIT,
        expectedRunId: process.env.CANDIDATE_RUN,
        expectedVersion: process.env.CONFIRM_VERSION || undefined
      })
      const out = process.env.PUBLISHED_NOTES_PATH
      if (out) {
        const residualsRaw = process.env.RESIDUALS
        const residuals = residualsRaw === undefined || String(residualsRaw).trim() === '' ? undefined : residualsRaw
        if (process.env.PUBLISH === 'true' && residuals === undefined) {
          throw new Error('To publish, pass the residuals input; the release body must state the residual risks.')
        }
        writePublishedNotes(out, {
          version: provenance.version,
          candidateRunId: provenance.run.id,
          candidateRunUrl: provenance.run.url,
          candidateAttempt: provenance.run.attempt,
          candidateCommit: provenance.commit,
          promotionRunUrl: process.env.PROMOTION_RUN_URL || '',
          notes,
          assets,
          residuals
        })
      }
      if (process.env.UPLOAD_MANIFEST_PATH) writeFileSync(process.env.UPLOAD_MANIFEST_PATH, uploadManifest)
      console.log(`[promote-unsigned] OK - ${provenance.version} ${provenance.commit}`)
      for (const asset of assets) console.log(`  ${asset.name}  ${asset.size}  ${asset.sha256}`)
    } else {
      console.error('usage: node scripts/release/promote-unsigned.mjs verify|observe|prove|list-ci ...')
      process.exit(2)
    }
  } catch (error) {
    console.error(`[promote-unsigned] FAIL\n${error.message}`)
    process.exit(1)
  }
}
