import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  candidateRunProblems,
  feedTag,
  forbiddenAssetProblems,
  greenCiProblems,
  publishedNotesProblems,
  sourceTag,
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

  it('requires a successful Build & Test run on the candidate commit', () => {
    expect(greenCiProblems([])).toEqual(['Build & Test has no successful completed run on this commit'])
    expect(
      greenCiProblems([
        { name: 'Build & Test', path: '.github/workflows/build.yml', status: 'completed', conclusion: 'success' }
      ])
    ).toEqual([])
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
