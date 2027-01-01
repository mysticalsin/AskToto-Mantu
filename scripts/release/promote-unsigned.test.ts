import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { residualsProblems } from '../qa/provenance.mjs'
import {
  QUALITY_GATE_JOB,
  candidateRunProblems,
  dualPublishPlan,
  dualReleasePreflightProblems,
  feedTag,
  forbiddenAssetProblems,
  greenCiProblems,
  listCompletedWorkflowRuns,
  observeReleaseSide,
  publishedNotesProblems,
  sourceTag,
  uploadedDigestProblems,
  verifyStagedUnsignedSet,
  wrapReleaseNotes,
  writePublishedNotes
} from './promote-unsigned.mjs'
import { assembleUnsignedInstallers, requiredAssetNames } from './unsigned-installers.mjs'

const VERSION = '2.22.0'
const env = {
  GITHUB_SHA: 'b'.repeat(40),
  GITHUB_RUN_ID: '99',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_REPOSITORY: 'mysticalsin/AskToto-Mantu',
  GITHUB_SERVER_URL: 'https://github.com'
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function scratch(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

describe('unsigned promotion gates', () => {
  it('names the source metis-unsigned-v* tag and the feed v* tag', () => {
    expect(sourceTag(VERSION)).toBe('metis-unsigned-v2.22.0')
    expect(feedTag(VERSION)).toBe('v2.22.0')
  })

  it('refuses latest.yml, blockmaps and Portable', () => {
    expect(forbiddenAssetProblems(['latest.yml', 'Metis-2.22.0.exe.blockmap', 'Metis-Portable-2.22.0.exe'])).toEqual([
      'latest.yml is an auto-update feed file and must not be published',
      'Metis-2.22.0.exe.blockmap is a blockmap and must not be published',
      'Metis-Portable-2.22.0.exe is QA-only Portable and must not be published'
    ])
  })

  it('refuses published notes that still say they are not published, or that use relative links', () => {
    expect(publishedNotesProblems('Status: not published\n')).toEqual([
      'published notes must not say Status: not published'
    ])
    expect(publishedNotesProblems('See [guide](ADMIN-GUIDE.md).')).toEqual([
      'relative link ADMIN-GUIDE.md will not work on the feed'
    ])
    expect(
      publishedNotesProblems('See [guide](https://github.com/mysticalsin/AskToto-Mantu/blob/main/docs/ADMIN-GUIDE.md).')
    ).toEqual([])
  })

  it('accepts only a successful unsigned candidate dispatch on main', () => {
    const run = {
      path: '.github/workflows/unsigned-release-candidate.yml',
      event: 'workflow_dispatch',
      head_branch: 'main',
      status: 'completed',
      conclusion: 'success',
      head_sha: 'c'.repeat(40)
    }
    const jobs = [
      { name: 'Unsigned macOS lean (arm64)', conclusion: 'success' },
      { name: 'Unsigned Windows lean (x64)', conclusion: 'success' },
      { name: 'Assemble unsigned customer set', conclusion: 'success' }
    ]
    expect(candidateRunProblems(run, jobs)).toEqual([])
    expect(candidateRunProblems({ ...run, event: 'pull_request' }, jobs)[0]).toMatch(/workflow_dispatch/)
    expect(candidateRunProblems({ ...run, head_branch: 'cursor/unsigned-release-installers-db67' }, jobs)[0]).toMatch(
      /not main/
    )
  })

  it('requires a successful Build & Test push on main whose Quality gate job is success, not skipped', () => {
    expect(QUALITY_GATE_JOB).toBe('Quality gate (all platforms)')
    expect(greenCiProblems([])).toEqual(['Build & Test has no successful completed push run on main for this commit'])
    const prRun = {
      id: 1,
      event: 'pull_request',
      head_branch: 'cursor/unsigned-release-installers-db67',
      name: 'Build & Test',
      path: '.github/workflows/build.yml',
      status: 'completed',
      conclusion: 'success'
    }
    expect(greenCiProblems([prRun], { '1': [{ name: QUALITY_GATE_JOB, conclusion: 'success' }] })).toEqual([
      'Build & Test has no successful completed push run on main for this commit'
    ])
    const pushMain = {
      id: 52758888538,
      event: 'push',
      head_branch: 'main',
      name: 'Build & Test',
      path: '.github/workflows/build.yml',
      status: 'completed',
      conclusion: 'success'
    }
    expect(greenCiProblems([pushMain], { '52758888538': [{ name: QUALITY_GATE_JOB, conclusion: 'skipped' }] })).toEqual(
      ['Build & Test push run 52758888538 job "Quality gate (all platforms)" is skipped, not success']
    )
    expect(greenCiProblems([pushMain], { '52758888538': [{ name: QUALITY_GATE_JOB, conclusion: 'success' }] })).toEqual(
      []
    )
  })

  it('preflights that neither tag nor release exists, and compares uploaded digests to SHA256SUMS.txt', () => {
    const empty = { tag: 'metis-unsigned-v2.22.0', tagExists: false, release: null }
    expect(dualReleasePreflightProblems(empty, { tag: 'v2.22.0', tagExists: false, release: null })).toEqual([])
    const existing = {
      tag: 'v2.22.0',
      tagExists: true,
      release: { draft: false, prerelease: true, html_url: 'https://example.test/v2.22.0', assets: [] }
    }
    const preflight = dualReleasePreflightProblems(empty, existing)
    expect(preflight.join('\n')).toMatch(/feed already has a record/)
    expect(preflight.join('\n')).toMatch(/existing records/)

    const sums = 'aa'.repeat(32) + '  Metis-2.22.0.msi\n'
    expect(uploadedDigestProblems(sums, [])).toEqual(['Metis-2.22.0.msi was not uploaded'])
    expect(
      uploadedDigestProblems(sums, [
        { name: 'Metis-2.22.0.msi', state: 'uploaded', digest: `sha256:${'aa'.repeat(32)}` }
      ])
    ).toEqual([])
    expect(
      uploadedDigestProblems(sums, [
        { name: 'Metis-2.22.0.msi', state: 'uploaded', digest: `sha256:${'bb'.repeat(32)}` }
      ])
    ).toEqual([
      `Metis-2.22.0.msi digest sha256:${'bb'.repeat(32)} does not match SHA256SUMS.txt sha256:${'aa'.repeat(32)}`
    ])
    expect(
      uploadedDigestProblems(sums, [
        { name: 'Metis-2.22.0.msi', state: 'uploaded', digest: `sha256:${'aa'.repeat(32)}` },
        { name: 'latest.yml', state: 'uploaded', digest: `sha256:${'dd'.repeat(32)}` }
      ])
    ).toEqual(['latest.yml is not in SHA256SUMS.txt'])
  })

  it('lets a publish rerun finish identical bytes and refuses a mismatched partial publish', () => {
    const sums = 'aa'.repeat(32) + '  Metis-2.22.0.msi\n'
    const matching = [{ name: 'Metis-2.22.0.msi', state: 'uploaded', digest: `sha256:${'aa'.repeat(32)}` }]
    const empty = { tag: 'metis-unsigned-v2.22.0', tagExists: false, release: null }
    const published = {
      tag: 'metis-unsigned-v2.22.0',
      tagExists: true,
      release: { draft: false, prerelease: true, html_url: 'https://example.test/source', assets: matching }
    }
    const feedEmpty = { tag: 'v2.22.0', tagExists: false, release: null }
    expect(dualPublishPlan({ source: empty, feed: feedEmpty, sha256sums: sums })).toMatchObject({
      action: 'create',
      source: 'create',
      feed: 'create',
      problems: []
    })
    const finish = dualPublishPlan({ source: published, feed: feedEmpty, sha256sums: sums })
    expect(finish.action).toBe('finish')
    expect(finish.source).toBe('keep')
    expect(finish.feed).toBe('create')
    expect(finish.problems).toEqual([])

    const both = dualPublishPlan({
      source: published,
      feed: {
        tag: 'v2.22.0',
        tagExists: true,
        release: { ...published.release, html_url: 'https://example.test/feed' }
      },
      sha256sums: sums
    })
    expect(both.action).toBe('already-published')

    const mismatched = dualPublishPlan({
      source: {
        tag: 'metis-unsigned-v2.22.0',
        tagExists: true,
        release: {
          draft: false,
          prerelease: true,
          html_url: 'https://example.test/source',
          assets: [{ name: 'Metis-2.22.0.msi', state: 'uploaded', digest: `sha256:${'cc'.repeat(32)}` }]
        }
      },
      feed: feedEmpty,
      sha256sums: sums
    })
    expect(mismatched.action).toBe('refuse')
    expect(mismatched.problems.join('\n')).toMatch(/cannot proceed/)
    expect(mismatched.report).toMatch(/source:/)
    expect(mismatched.report).toMatch(/feed:/)
  })

  it('verifies the staged bytes against provenance and writes notes without Status: not published', async () => {
    const source = scratch('promote-src-')
    const out = scratch('promote-out-')
    for (const name of Object.values(requiredAssetNames(VERSION))) {
      writeFileSync(join(source, name), 'metis')
    }
    await assembleUnsignedInstallers({ sourceDir: source, outDir: out, version: VERSION, env })
    const notes = [
      '# Métis 2.22.0 (unsigned lean)',
      '',
      'On macOS, allow the first launch in System Settings. On Windows, choose More info then Run anyway.',
      'See [install](https://github.com/mysticalsin/AskToto-Mantu/blob/main/docs/INSTALL.md).'
    ].join('\n')
    const { provenance } = await verifyStagedUnsignedSet({
      dir: out,
      notes,
      expectedCommit: env.GITHUB_SHA,
      expectedRunId: env.GITHUB_RUN_ID,
      expectedVersion: VERSION
    })
    expect(provenance.commit).toBe(env.GITHUB_SHA)
    const published = scratch('promote-notes-')
    const body = writePublishedNotes(join(published, 'notes.md'), {
      version: VERSION,
      candidateRunId: 99,
      candidateRunUrl: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/99',
      candidateAttempt: 1,
      candidateCommit: env.GITHUB_SHA,
      promotionRunUrl: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/100',
      notes,
      assets: provenance.assets
    })
    expect(body).not.toMatch(/Status:\s*not published/i)
    expect(body).toContain('exact bytes of unsigned candidate run')
    expect(createHash('sha256').update('metis').digest('hex')).toBe(provenance.assets[0].sha256)
    expect(readFileSync(join(published, 'notes.md'), 'utf8')).toContain('Metis-2.22.0.msi')

    const withResiduals = writePublishedNotes(join(published, 'notes-residuals.md'), {
      version: VERSION,
      candidateRunId: 99,
      candidateRunUrl: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/99',
      candidateAttempt: 1,
      candidateCommit: env.GITHUB_SHA,
      promotionRunUrl: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/100',
      notes,
      assets: provenance.assets,
      residuals: 'Unsigned lean. No auto-update.'
    })
    const residualsAt = withResiduals.indexOf('## Residual risks and known limits')
    const tableAt = withResiduals.indexOf('| File | SHA-256 |')
    expect(residualsAt).toBeGreaterThan(-1)
    expect(tableAt).toBeGreaterThan(residualsAt)
    expect(() =>
      writePublishedNotes(join(published, 'notes-bad.md'), {
        version: VERSION,
        candidateRunId: 99,
        candidateRunUrl: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/99',
        candidateAttempt: 1,
        candidateCommit: env.GITHUB_SHA,
        promotionRunUrl: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/100',
        notes,
        assets: provenance.assets,
        residuals: 'x'.repeat(10001)
      })
    ).toThrow(/10000/)
    expect(() =>
      writePublishedNotes(join(published, 'notes-home.md'), {
        version: VERSION,
        candidateRunId: 99,
        candidateRunUrl: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/99',
        candidateAttempt: 1,
        candidateCommit: env.GITHUB_SHA,
        promotionRunUrl: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/100',
        notes,
        assets: provenance.assets,
        residuals: 'see /Users/owner/notes.md'
      })
    ).toThrow(/user-home path/)
    expect(residualsProblems('/Users/\n')).toEqual(expect.arrayContaining([expect.stringMatching(/user-home path/)]))
    expect(residualsProblems('/Users/')).toEqual(expect.arrayContaining([expect.stringMatching(/user-home path/)]))
    expect(residualsProblems('C:\\Users\\')).toEqual(expect.arrayContaining([expect.stringMatching(/user-home path/)]))
    expect(residualsProblems('C:\\Users\\\nnext')).toEqual(
      expect.arrayContaining([expect.stringMatching(/user-home path/)])
    )
    expect(publishedNotesProblems('see /Users/\n')).toEqual(
      expect.arrayContaining([expect.stringMatching(/user-home path/)])
    )
    expect(() =>
      writePublishedNotes(join(published, 'notes-email.md'), {
        version: VERSION,
        candidateRunId: 99,
        candidateRunUrl: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/99',
        candidateAttempt: 1,
        candidateCommit: env.GITHUB_SHA,
        promotionRunUrl: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/100',
        notes,
        assets: provenance.assets,
        residuals: 'ask owner@example.com'
      })
    ).toThrow(/email address/)
  })

  it('finds a draft that exists only in GET /releases when GET /releases/tags/{tag} is 404', async () => {
    const sums = 'aa'.repeat(32) + '  Metis-2.22.0.msi\n'
    const draftAssets = [{ name: 'Metis-2.22.0.msi', state: 'uploaded', digest: `sha256:${'aa'.repeat(32)}` }]
    const draft = {
      id: 198,
      tag_name: 'v1.9.8',
      draft: true,
      prerelease: true,
      html_url: 'https://github.com/mysticalsin/Metis-Releases/releases/tag/v1.9.8',
      assets: draftAssets
    }
    const request = async (path: string) => {
      if (path.includes('/releases/tags/')) {
        return { status: 404, json: { message: 'Not Found' } }
      }
      if (path.includes('/git/ref/tags/')) {
        return { status: 404, json: { message: 'Not Found' } }
      }
      if (path.startsWith('repos/mysticalsin/Metis-Releases/releases?')) {
        const page = Number(new URL('https://api.github.com/' + path).searchParams.get('page') || '1')
        return { status: 200, json: page === 1 ? [draft] : [] }
      }
      throw new Error(`unexpected ${path}`)
    }
    expect((await request('repos/mysticalsin/Metis-Releases/releases/tags/v1.9.8')).status).toBe(404)
    const observeCalls: string[] = []
    const side = await observeReleaseSide(
      async (path) => {
        observeCalls.push(path)
        return request(path)
      },
      { repo: 'mysticalsin/Metis-Releases', tag: 'v1.9.8' }
    )
    expect(observeCalls.some((path) => path.includes('/releases/tags/'))).toBe(false)
    expect(observeCalls.some((path) => /\/releases\?/.test(path))).toBe(true)
    expect(side.tagExists).toBe(false)
    expect(side.release?.id).toBe(198)
    expect(side.release?.draft).toBe(true)
    expect(uploadedDigestProblems(sums, side.release?.assets)).toEqual([])
  })

  it('recovers a half-finished publish when the leftover side is a matching draft with no git tag', async () => {
    const sums = 'aa'.repeat(32) + '  Metis-2.22.0.msi\n'
    const matching = [{ name: 'Metis-2.22.0.msi', state: 'uploaded', digest: `sha256:${'aa'.repeat(32)}` }]
    const published = {
      id: 10,
      tag_name: 'metis-unsigned-v2.22.0',
      draft: false,
      prerelease: true,
      html_url: 'https://github.com/mysticalsin/AskToto-Mantu/releases/tag/metis-unsigned-v2.22.0',
      assets: matching
    }
    const leftoverDraft = {
      id: 11,
      tag_name: 'v2.22.0',
      draft: true,
      prerelease: true,
      html_url: 'https://github.com/mysticalsin/Metis-Releases/releases/tag/v2.22.0',
      assets: matching
    }
    const requestFor = (repo: string, listed: unknown[], tagExists: boolean) => async (path: string) => {
      if (path.includes('/releases/tags/')) return { status: 404, json: { message: 'Not Found' } }
      if (path.includes('/git/ref/tags/')) {
        return { status: tagExists ? 200 : 404, json: tagExists ? { ref: `refs/tags/${path.split('/').pop()}` } : {} }
      }
      if (path.startsWith(`repos/${repo}/releases?`)) {
        return { status: 200, json: listed }
      }
      throw new Error(`unexpected ${path}`)
    }
    const source = await observeReleaseSide(requestFor('mysticalsin/AskToto-Mantu', [published], true), {
      repo: 'mysticalsin/AskToto-Mantu',
      tag: 'metis-unsigned-v2.22.0'
    })
    const feed = await observeReleaseSide(requestFor('mysticalsin/Metis-Releases', [leftoverDraft], false), {
      repo: 'mysticalsin/Metis-Releases',
      tag: 'v2.22.0'
    })
    expect(source.release?.draft).toBe(false)
    expect(feed.release?.draft).toBe(true)
    expect(feed.tagExists).toBe(false)
    const plan = dualPublishPlan({ source, feed, sha256sums: sums })
    expect(plan.action).toBe('finish')
    expect(plan.source).toBe('keep')
    expect(plan.feed).toBe('publish-draft')
    expect(plan.problems).toEqual([])
  })

  it('paginates the CI-green lookup and still finds a push on main past the first page', async () => {
    const green = {
      id: 52758888538,
      event: 'push',
      head_branch: 'main',
      name: 'Build & Test',
      path: '.github/workflows/build.yml',
      status: 'completed',
      conclusion: 'success',
      head_sha: 'c'.repeat(40)
    }
    const filler = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      event: 'pull_request',
      head_branch: 'other',
      name: 'Build & Test',
      path: '.github/workflows/build.yml',
      status: 'completed',
      conclusion: 'success'
    }))
    const request = async (path: string) => {
      expect(path).toContain('head_sha=')
      const page = Number(new URL('https://api.github.com/' + path).searchParams.get('page') || '1')
      if (page === 1) return { status: 200, json: { workflow_runs: filler } }
      if (page === 2) return { status: 200, json: { workflow_runs: [green] } }
      return { status: 200, json: { workflow_runs: [] } }
    }
    const runs = await listCompletedWorkflowRuns(request, {
      repo: 'mysticalsin/AskToto-Mantu',
      headSha: 'c'.repeat(40),
      perPage: 100
    })
    expect(runs).toHaveLength(101)
    expect(greenCiProblems(runs, { '52758888538': [{ name: QUALITY_GATE_JOB, conclusion: 'success' }] })).toEqual([])
  })

  it('wraps notes with the candidate commit actually built', () => {
    const body = wrapReleaseNotes({
      version: VERSION,
      candidateRunId: 1,
      candidateRunUrl: 'https://example.test/1',
      candidateAttempt: 1,
      candidateCommit: 'd'.repeat(40),
      promotionRunUrl: 'https://example.test/2',
      notes: '# Métis 2.22.0\n'
    })
    expect(body).toContain('d'.repeat(40))
    expect(publishedNotesProblems(body)).toEqual([])
  })
})

const REPO_ROOT = resolve(__dirname, '..', '..')
const PROMOTE_WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'promote-unsigned.yml')

/** Every inline `node --input-type=module <<'EOF'` heredoc in a workflow, dedented like the runner does. */
function writeSelectionScript(dir: string, selectionScript: string) {
  const path = join(dir, 'select-uploads.sh')
  writeFileSync(path, ['set -euo pipefail', selectionScript, 'printf "%s\\n" "${files[@]}"', ''].join('\n'))
  return path
}

function inlineNodeBlocks(workflow: string) {
  const lines = workflow.split('\n')
  const blocks: { header: string; body: string; closer: string }[] = []
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i]
    if (!/node --input-type=module(?: -)? <<'EOF'\s*$/.test(header)) continue
    const indent = header.match(/^\s*/)?.[0].length ?? 0
    const body: string[] = []
    let j = i + 1
    for (; j < lines.length && lines[j].trim() !== 'EOF'; j++) body.push(lines[j].slice(indent))
    const closer = /^\s*\)\s*$/.test(lines[j + 1] ?? '') ? ')' : ''
    blocks.push({ header: header.trim(), body: `${body.join('\n')}\n`, closer })
    i = j
  }
  return blocks
}

/** Run one heredoc exactly as the workflow writes it: bash feeds the body to node on stdin. */
function runInlineBlock(block: { header: string; body: string; closer: string }, env: Record<string, string>) {
  const script = `${block.header}\n${block.body}EOF\n${block.closer}\n`
  return spawnSync('bash', ['-c', script], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8'
  })
}

describe('promotion workflow inline Node imports (F-REL-1)', () => {
  it('runs every inline import in promote-unsigned.yml the way the workflow does', async () => {
    const blocks = inlineNodeBlocks(readFileSync(PROMOTE_WORKFLOW, 'utf8'))
    expect(blocks.length).toBe(5)

    const runnerTemp = scratch('promote-runner-temp-')
    const commit = env.GITHUB_SHA
    const candidateRun = {
      path: '.github/workflows/unsigned-release-candidate.yml',
      event: 'workflow_dispatch',
      head_branch: 'main',
      status: 'completed',
      conclusion: 'success',
      head_sha: commit
    }
    const candidateJobs = {
      jobs: ['Unsigned macOS lean (arm64)', 'Unsigned Windows lean (x64)', 'Assemble unsigned customer set'].map(
        (name) => ({ name, conclusion: 'success' })
      )
    }
    writeFileSync(join(runnerTemp, 'candidate-run.json'), JSON.stringify(candidateRun))
    writeFileSync(join(runnerTemp, 'candidate-jobs.json'), JSON.stringify(candidateJobs))
    writeFileSync(
      join(runnerTemp, 'ci-runs.json'),
      JSON.stringify({
        workflow_runs: [
          {
            id: 52758888538,
            name: 'Build & Test',
            path: '.github/workflows/build.yml',
            event: 'push',
            head_branch: 'main',
            status: 'completed',
            conclusion: 'success'
          }
        ]
      })
    )
    mkdirSync(join(runnerTemp, 'ci-jobs'))
    writeFileSync(
      join(runnerTemp, 'ci-jobs', '52758888538.json'),
      JSON.stringify({ jobs: [{ name: QUALITY_GATE_JOB, conclusion: 'success' }] })
    )
    const emptySide = (tag: string) => JSON.stringify({ tag, tagExists: false, release: null })
    writeFileSync(join(runnerTemp, 'source-release.json'), emptySide('metis-unsigned-v2.22.0'))
    writeFileSync(join(runnerTemp, 'feed-release.json'), emptySide('v2.22.0'))

    writeFileSync(join(runnerTemp, 'unsigned-upload-manifest.txt'), 'aa'.repeat(32) + '  SHA256SUMS.txt\n')
    const setDir = join(REPO_ROOT, 'unsigned-set')
    const createdSet = !existsSync(setDir)
    if (createdSet) {
      const source = scratch('promote-inline-src-')
      for (const name of Object.values(requiredAssetNames(VERSION))) writeFileSync(join(source, name), 'metis')
      await assembleUnsignedInstallers({ sourceDir: source, outDir: setDir, version: VERSION, env })
    }
    try {
      const results = blocks.map((block, index) => {
        const result = runInlineBlock(block, {
          RUNNER_TEMP: runnerTemp,
          PUBLISH: index === 3 ? 'false' : 'true'
        })
        return { index: index + 1, status: result.status, stderr: result.stderr, stdout: result.stdout }
      })
      for (const result of results) {
        expect(result.stderr, `inline block ${result.index} stderr`).not.toMatch(/ERR_INVALID_ARG_TYPE/)
        expect(result.status, `inline block ${result.index} exit; stderr: ${result.stderr}`).toBe(0)
      }
    } finally {
      if (createdSet) rmSync(setDir, { recursive: true, force: true })
    }
  })
})

/**
 * The complete upload set promotion publishes, driven by the workflow text itself: the verify step's
 * environment, the file-selection command, and the manifest each plan and proof reads. Whatever the
 * workflow selects and compares against is what this returns, so the test follows the workflow.
 */
async function workflowUpload(setDir: string, runnerTemp: string) {
  const workflow = readFileSync(PROMOTE_WORKFLOW, 'utf8')
  const lines = workflow.split('\n')
  const verifyAt = lines.findIndex((line) =>
    line.includes('node scripts/release/promote-unsigned.mjs verify unsigned-set')
  )
  expect(verifyAt).toBeGreaterThan(-1)
  const stepEnv: Record<string, string> = {}
  for (let i = verifyAt; i >= 0 && !/^\s*- name:/.test(lines[i]); i--) {
    const match = lines[i].match(/^\s+([A-Z_]+): (.*)$/)
    if (!match) continue
    const value = match[2].trim()
    if (value.includes('${{') && !/^\$\{\{ runner\.temp \}\}\/[^\s]+$/.test(value)) continue
    stepEnv[match[1]] = value.replace(/\$\{\{ runner\.temp \}\}/g, runnerTemp)
  }
  const notes = join(runnerTemp, 'candidate-notes.md')
  writeFileSync(
    notes,
    '# Métis 2.22.0 (unsigned lean)\n\nSee [install](https://github.com/mysticalsin/AskToto-Mantu/blob/main/docs/INSTALL.md).\n'
  )
  const verify = spawnSync(process.execPath, ['scripts/release/promote-unsigned.mjs', 'verify', setDir, notes], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      ...stepEnv,
      RUNNER_TEMP: runnerTemp,
      CANDIDATE_COMMIT: env.GITHUB_SHA,
      CANDIDATE_RUN: env.GITHUB_RUN_ID,
      PUBLISH: 'true',
      RESIDUALS: 'Unsigned lean. No auto-update.',
      PROMOTION_RUN_URL: 'https://github.com/mysticalsin/AskToto-Mantu/actions/runs/100',
      PUBLISHED_NOTES_PATH: join(runnerTemp, 'published-notes.md')
    }
  })

  const selection = lines.find((line) => /mapfile -t files </.test(line) || /^\s*files=\(\)\s*$/.test(line))
  expect(selection, 'workflow upload selection').toBeDefined()
  let selectionScript: string
  if (/mapfile -t files </.test(selection ?? '')) {
    selectionScript = `${selection}\n`
  } else {
    let start = lines.indexOf(selection ?? '')
    while (start > 0 && !/^\s*(set -euo pipefail|run: \|)$/.test(lines[start - 1])) start--
    const end = lines.findIndex((line, i) => i > start && /^\s*done\b/.test(line))
    selectionScript = `${lines.slice(start, end + 1).join('\n')}\n`
  }
  const selectionRoot = scratch('promote-selection-')
  cpSync(setDir, join(selectionRoot, 'unsigned-set'), { recursive: true })
  const selected = spawnSync('bash', [writeSelectionScript(selectionRoot, selectionScript)], {
    cwd: selectionRoot,
    encoding: 'utf8',
    env: { ...process.env, RUNNER_TEMP: runnerTemp, GH_TOKEN: 'offline-fixture' }
  })

  const proveLine = lines.find((line) => line.includes('promote-unsigned.mjs prove '))
  const manifestArg = proveLine?.trim().split(/\s+/)[5] ?? ''
  const manifestPath = manifestArg
    .replace(/^"|"$/g, '')
    .replace(/\$RUNNER_TEMP|\$\{RUNNER_TEMP\}/g, runnerTemp)
    .replace(/^unsigned-set/, setDir)
  const manifest = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : ''

  const planReads = [...workflow.matchAll(/const sha256sums = readFileSync\(([^,]+), 'utf8'\)/g)].map((m) => m[1])
  const uploaded = (selected.stdout ?? '')
    .split('\n')
    .filter((line) => line.startsWith('unsigned-set/'))
    .map((path) => ({
      name: path.replace(/^.*\//, ''),
      state: 'uploaded',
      digest: `sha256:${createHash('sha256')
        .update(readFileSync(resolve(selectionRoot, path)))
        .digest('hex')}`,
      path
    }))
  return { verify, selected, manifest, manifestArg, planReads, uploaded }
}

async function assembleCandidate(withZip: boolean) {
  const source = scratch('promote-cand-src-')
  const out = scratch('promote-cand-out-')
  const names = [...Object.values(requiredAssetNames(VERSION)), ...(withZip ? [`Metis-${VERSION}-arm64.zip`] : [])]
  for (const name of names) writeFileSync(join(source, name), `bytes of ${name}`)
  await assembleUnsignedInstallers({ sourceDir: source, outDir: out, version: VERSION, env })
  return out
}

function observed(tag: string, draft: boolean, assets: { name: string; state: string; digest: string }[]) {
  return {
    tag,
    tagExists: !draft,
    release: { id: 7, draft, prerelease: true, html_url: `https://example.test/${tag}`, assets }
  }
}

describe('promotion publishes the complete candidate upload set (F-REL-2)', () => {
  for (const withZip of [false, true]) {
    it(`proves and recovers a fresh publication of the assembled candidate${withZip ? ' with zip' : ''}`, async () => {
      const setDir = await assembleCandidate(withZip)
      const runnerTemp = scratch('promote-upload-temp-')
      const upload = await workflowUpload(setDir, runnerTemp)
      expect(upload.verify.status, upload.verify.stderr).toBe(0)
      expect(upload.selected.status, upload.selected.stderr).toBe(0)

      const names = upload.uploaded.map((asset) => asset.name).sort()
      const installers = [
        ...Object.values(requiredAssetNames(VERSION)),
        ...(withZip ? [`Metis-${VERSION}-arm64.zip`] : [])
      ]
      expect(names).toEqual([...installers, 'SHA256SUMS.txt', 'provenance.json'].sort())

      // Every plan and proof reads the same complete manifest.
      expect(upload.planReads.length).toBe(2)
      for (const read of upload.planReads) expect(read).not.toContain('SHA256SUMS.txt')
      expect(upload.manifestArg).not.toContain('SHA256SUMS.txt')
      const manifestNames = upload.manifest
        .split('\n')
        .filter(Boolean)
        .map((line) => line.slice(66))
        .sort()
      expect(manifestNames).toEqual(names)

      expect(uploadedDigestProblems(upload.manifest, upload.uploaded)).toEqual([])

      const empty = (tag: string) => ({ tag, tagExists: false, release: null })
      const fresh = dualPublishPlan({
        source: empty('metis-unsigned-v2.22.0'),
        feed: empty('v2.22.0'),
        sha256sums: upload.manifest
      })
      expect(fresh.action).toBe('create')

      // Interrupted publication: source published, feed left as a draft, both with the full upload set.
      const recovery = dualPublishPlan({
        source: observed('metis-unsigned-v2.22.0', false, upload.uploaded),
        feed: observed('v2.22.0', true, upload.uploaded),
        sha256sums: upload.manifest
      })
      expect(recovery.action).toBe('finish')
      expect(recovery.source).toBe('keep')
      expect(recovery.feed).toBe('publish-draft')

      const drafts = dualPublishPlan({
        source: observed('metis-unsigned-v2.22.0', true, upload.uploaded),
        feed: observed('v2.22.0', true, upload.uploaded),
        sha256sums: upload.manifest
      })
      expect(drafts.action).toBe('finish')
    })
  }

  it('still refuses an asset outside the candidate allowlist, in the set and on a release', async () => {
    const setDir = await assembleCandidate(false)
    const runnerTemp = scratch('promote-extra-temp-')
    const clean = await workflowUpload(setDir, runnerTemp)
    expect(clean.verify.status, clean.verify.stderr).toBe(0)
    const manifest = clean.manifest

    for (const extra of ['latest.yml', 'Metis-Setup-2.22.0.exe.blockmap', 'Metis-Portable-2.22.0.exe', 'notes.txt']) {
      const uploaded = [...clean.uploaded, { name: extra, state: 'uploaded', digest: `sha256:${'ee'.repeat(32)}` }]
      expect(uploadedDigestProblems(manifest, uploaded), extra).toEqual([`${extra} is not in SHA256SUMS.txt`])
      const refused = dualPublishPlan({
        source: observed('metis-unsigned-v2.22.0', true, uploaded),
        feed: { tag: 'v2.22.0', tagExists: false, release: null },
        sha256sums: manifest
      })
      expect(refused.action, extra).toBe('refuse')
    }

    // A tampered metadata file changes its digest and is refused.
    const tampered = clean.uploaded.map((asset) =>
      asset.name === 'provenance.json' ? { ...asset, digest: `sha256:${'ff'.repeat(32)}` } : asset
    )
    expect(uploadedDigestProblems(manifest, tampered).join('\n')).toMatch(/provenance\.json digest/)

    // An unexpected file inside the candidate set itself is refused before anything is uploaded.
    writeFileSync(join(setDir, 'notes.txt'), 'unexpected')
    const dirtyTemp = scratch('promote-dirty-temp-')
    const dirty = await workflowUpload(setDir, dirtyTemp)
    expect(dirty.verify.status).not.toBe(0)
    expect(dirty.verify.stderr).toMatch(/notes\.txt/)
    expect(readdirSync(setDir)).toContain('notes.txt')
  })
})

describe("recovery publishes this run's verified notes (F-REL-3)", () => {
  it('rewrites a draft body, and the source target, with the verified notes before publishing it', () => {
    const workflow = readFileSync(PROMOTE_WORKFLOW, 'utf8')
    const lines = workflow.split('\n')
    const start = lines.findIndex((line) => /^\s*publish_draft\(\) \{/.test(line))
    expect(start).toBeGreaterThan(-1)
    const end = lines.findIndex((line, i) => i > start && /^ {10}\}\s*$/.test(line))
    const fn = lines.slice(start, end + 1).join('\n')
    const runnerTemp = scratch('promote-publish-temp-')
    const notes = join(runnerTemp, 'published-notes.md')
    const verified =
      'Métis 2.22.0, unsigned manual-install release.\n\n## Residual risks and known limits\n\nUnsigned.\n'
    writeFileSync(notes, verified)
    const calls = join(runnerTemp, 'gh-calls.jsonl')
    const stub = join(runnerTemp, 'bin')
    mkdirSync(stub)
    writeFileSync(
      join(stub, 'gh'),
      [
        '#!/usr/bin/env bash',
        'n=$(cat "$GH_CALLS_DIR/n" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$GH_CALLS_DIR/n"',
        'printf "%s\\n" "$@" > "$GH_CALLS_DIR/$n.args"',
        'prev=""',
        'for arg in "$@"; do',
        '  if [ "$prev" = "--input" ]; then cp "$arg" "$GH_CALLS_DIR/$n.json"; fi',
        '  prev="$arg"',
        'done',
        ''
      ].join(String.fromCharCode(10)),
      { mode: 0o755 }
    )
    const commit = env.GITHUB_SHA
    const script = [
      'set -euo pipefail',
      fn,
      `publish_draft mysticalsin/AskToto-Mantu 41 ${commit}`,
      'publish_draft mysticalsin/Metis-Releases 42',
      ''
    ].join('\n')
    const result = spawnSync('bash', ['-c', script], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${stub}:${process.env.PATH}`,
        RUNNER_TEMP: runnerTemp,
        NOTES: notes,
        GH_CALLS_DIR: stub
      }
    })
    expect(result.status, result.stderr).toBe(0)
    const call = (n: number) => ({
      args: readFileSync(join(stub, `${n}.args`), 'utf8')
        .split('\n')
        .filter(Boolean),
      input: readFileSync(join(stub, `${n}.json`), 'utf8')
    })
    expect(readFileSync(join(stub, 'n'), 'utf8').trim()).toBe('2')
    const first = call(1)
    const second = call(2)
    const source = JSON.parse(first.input)
    expect(first.args).toContain('repos/mysticalsin/AskToto-Mantu/releases/41')
    expect(source).toEqual({
      draft: false,
      prerelease: true,
      make_latest: 'false',
      body: verified,
      target_commitish: commit
    })
    const feed = JSON.parse(second.input)
    expect(second.args).toContain('repos/mysticalsin/Metis-Releases/releases/42')
    expect(feed).toEqual({ draft: false, prerelease: true, make_latest: 'false', body: verified })
    expect(workflow).toContain('publish_draft "$GITHUB_REPOSITORY" "$source_id" "$COMMIT"')
  })
})
