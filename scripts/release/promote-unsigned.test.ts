import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
