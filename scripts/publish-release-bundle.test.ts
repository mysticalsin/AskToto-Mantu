import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  FEED_REPO,
  SOURCE_REPO,
  compareRelease,
  expectedAssets,
  localManifest,
  publishBundle,
  stageBundle
} from './publish-release-bundle.mjs'

const version = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')).version as string
const tag = `v${version}`
const sourceSha = 'a'.repeat(40)
const feedSha = 'b'.repeat(40)
const scratch: string[] = []

function makeBundle() {
  const root = mkdtempSync(join(tmpdir(), 'metis-release-bundle-'))
  scratch.push(root)
  for (const platform of ['macos', 'native', 'windows']) mkdirSync(join(root, platform))
  for (const asset of expectedAssets(version)) {
    writeFileSync(join(root, asset.platform, asset.name), `verified bytes: ${asset.name}\n`)
  }
  return root
}

async function qaApproval(bundleDir: string) {
  const native = (await localManifest(bundleDir, tag)).find((asset) => asset.name === `Metis-Native-${version}.zip`)
  return JSON.stringify({
    tag,
    sourceSha,
    nativeDigest: native!.digest,
    evidenceUrl: 'https://example.test/native-release-qa/evidence',
    checks: {
      screenContext: true,
      systemAudio: true,
      offlineTranscription: true,
      voiceTrigger: true,
      onboarding: true
    }
  })
}

function fakeClient({ missingFeedTag = false, corruptFeed = false, changeFeedTag = false } = {}) {
  const events: string[] = []
  const releases = new Map<string, any>()
  let feedTagReads = 0
  const client = {
    tagCommit(repo: string) {
      events.push(`tag:${repo}`)
      if (repo === SOURCE_REPO) return sourceSha
      feedTagReads++
      return missingFeedTag ? '' : changeFeedTag && feedTagReads > 1 ? 'c'.repeat(40) : feedSha
    },
    release(repo: string) {
      events.push(`read:${repo}`)
      return releases.get(repo) ?? null
    },
    latest(repo: string) {
      events.push(`latest:${repo}`)
      return { tag_name: tag }
    },
    createDraft(repo: string) {
      events.push(`draft:${repo}`)
      releases.set(repo, { tag_name: tag, draft: true, prerelease: false, assets: [] })
    },
    upload(repo: string, _tag: string, files: string[]) {
      events.push(`upload:${repo}`)
      const release = releases.get(repo)!
      for (const path of files) {
        const bytes = readFileSync(path)
        release.assets.push({
          name: path.split('/').at(-1),
          size: bytes.length,
          digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
          state: 'uploaded'
        })
      }
      if (corruptFeed && repo === FEED_REPO) release.assets[0].digest = 'sha256:' + '0'.repeat(64)
    },
    publishSource() {
      events.push('publish:source')
      releases.get(SOURCE_REPO)!.draft = false
    },
    publishFeed() {
      events.push('publish:feed')
      releases.get(FEED_REPO)!.draft = false
    }
  }
  return { client, events, releases }
}

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('dual-repository release bundle', () => {
  it('requires exactly ten nonempty allowlisted assets, including native ZIP', async () => {
    const bundle = makeBundle()
    const manifest = await localManifest(bundle, tag)
    expect(manifest).toHaveLength(10)
    expect(manifest.map((asset) => asset.name)).toContain(`Metis-Native-${version}.zip`)
    expect(manifest.every((asset) => asset.digest.startsWith('sha256:'))).toBe(true)
    writeFileSync(join(bundle, 'native', 'unexpected.zip'), 'unreviewed')
    await expect(localManifest(bundle, tag)).rejects.toThrow('asset set differs')
  })

  it('rejects a remote asset with matching name and size but changed digest', async () => {
    const manifest = await localManifest(makeBundle(), tag)
    const release = {
      tag_name: tag,
      draft: true,
      prerelease: false,
      assets: manifest.map((asset) => ({ ...asset, state: 'uploaded' }))
    }
    release.assets[0].digest = 'sha256:' + '0'.repeat(64)
    expect(() => compareRelease(release, manifest, FEED_REPO, tag, { draft: true }))
      .toThrow('remote digest, size, or upload state differs')
  })

  it('stages both drafts without publication, then publishes source before feed latest after QA', async () => {
    const { client, events } = fakeClient()
    const bundleDir = makeBundle()
    const staged = await stageBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client })
    expect(staged.nativeDigest).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(events).not.toContain('publish:source')
    expect(events).not.toContain('publish:feed')
    const result = await publishBundle({
      bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client,
      approvalJson: await qaApproval(bundleDir)
    })
    expect(result.assets).toBe(10)
    const sourcePublish = events.indexOf('publish:source')
    const feedPublish = events.indexOf('publish:feed')
    expect(events.indexOf(`upload:${SOURCE_REPO}`)).toBeLessThan(sourcePublish)
    expect(events.indexOf(`upload:${FEED_REPO}`)).toBeLessThan(sourcePublish)
    expect(sourcePublish).toBeLessThan(feedPublish)
    expect(events.indexOf(`latest:${FEED_REPO}`)).toBeGreaterThan(feedPublish)
  })

  it('makes no remote mutation when the feed tag is absent', async () => {
    const { client, events } = fakeClient({ missingFeedTag: true })
    await expect(stageBundle({
      bundleDir: makeBundle(), tag, sourceSha, runnerRepo: SOURCE_REPO, client
    })).rejects.toThrow('feed tag')
    expect(events.some((event) => event.startsWith('draft:'))).toBe(false)
  })

  it('never publishes when either draft has corrupted bytes', async () => {
    const { client, events } = fakeClient({ corruptFeed: true })
    await expect(stageBundle({
      bundleDir: makeBundle(), tag, sourceSha, runnerRepo: SOURCE_REPO, client
    })).rejects.toThrow('remote digest')
    expect(events).not.toContain('publish:source')
    expect(events).not.toContain('publish:feed')
  })

  it('refuses to touch an already public release', async () => {
    const { client, events, releases } = fakeClient()
    releases.set(SOURCE_REPO, { tag_name: tag, draft: false, prerelease: false, assets: [] })
    await expect(stageBundle({
      bundleDir: makeBundle(), tag, sourceSha, runnerRepo: SOURCE_REPO, client
    })).rejects.toThrow('unexpected draft state')
    expect(events).not.toContain(`draft:${FEED_REPO}`)
    expect(events).not.toContain('publish:source')
  })

  it('stops before publication if the mirrored feed tag changes during staging', async () => {
    const { client, events } = fakeClient({ changeFeedTag: true })
    await expect(stageBundle({
      bundleDir: makeBundle(), tag, sourceSha, runnerRepo: SOURCE_REPO, client
    })).rejects.toThrow('tags changed during staging')
    expect(events).not.toContain('publish:source')
  })

  it('keeps staged drafts private without approval for the exact native ZIP', async () => {
    const { client, events, releases } = fakeClient()
    const bundleDir = makeBundle()
    await stageBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client })
    await expect(publishBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client }))
      .rejects.toThrow('NATIVE_RELEASE_QA_APPROVAL is required')
    const wrongDigest = JSON.parse(await qaApproval(bundleDir))
    wrongDigest.nativeDigest = 'sha256:' + '0'.repeat(64)
    await expect(publishBundle({
      bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client,
      approvalJson: JSON.stringify(wrongDigest)
    })).rejects.toThrow('native QA approval must match')
    const untestedCapture = JSON.parse(await qaApproval(bundleDir))
    untestedCapture.checks.systemAudio = false
    await expect(publishBundle({
      bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client,
      approvalJson: JSON.stringify(untestedCapture)
    })).rejects.toThrow('native QA approval must match')
    expect(events).not.toContain('publish:source')
    expect(events).not.toContain('publish:feed')
    expect(releases.get(SOURCE_REPO)?.draft).toBe(true)
    expect(releases.get(FEED_REPO)?.draft).toBe(true)
  })

  it('refuses approval if staged bytes changed after live QA', async () => {
    const { client, events } = fakeClient()
    const bundleDir = makeBundle()
    await stageBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client })
    const approvalJson = await qaApproval(bundleDir)
    writeFileSync(join(bundleDir, 'native', `Metis-Native-${version}.zip`), 'different native archive')
    await expect(publishBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client, approvalJson }))
      .rejects.toThrow('native QA approval must match')
    expect(events).not.toContain('publish:source')
  })

  it('resumes a verified source-public, feed-draft release after a transient feed publish failure', async () => {
    const { client, events, releases } = fakeClient()
    const bundleDir = makeBundle()
    await stageBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client })
    const approvalJson = await qaApproval(bundleDir)
    const publishFeed = client.publishFeed
    let failOnce = true
    client.publishFeed = () => {
      if (failOnce) {
        failOnce = false
        throw new Error('transient GitHub API failure')
      }
      publishFeed()
    }
    await expect(publishBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client, approvalJson }))
      .rejects.toThrow('transient GitHub API failure')
    expect(releases.get(SOURCE_REPO)?.draft).toBe(false)
    expect(releases.get(FEED_REPO)?.draft).toBe(true)

    await publishBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client, approvalJson })
    expect(events.filter((event) => event === 'publish:source')).toHaveLength(1)
    expect(events.filter((event) => event === 'publish:feed')).toHaveLength(1)
    expect(releases.get(FEED_REPO)?.draft).toBe(false)
  })

  it('can reverify both public releases after the final latest read-back fails once', async () => {
    const { client, events } = fakeClient()
    const bundleDir = makeBundle()
    await stageBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client })
    const approvalJson = await qaApproval(bundleDir)
    const latest = client.latest
    let failOnce = true
    client.latest = (repo) => {
      if (failOnce) {
        failOnce = false
        throw new Error('transient latest read-back failure')
      }
      return latest(repo)
    }
    await expect(publishBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client, approvalJson }))
      .rejects.toThrow('transient latest read-back failure')
    await publishBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client, approvalJson })
    expect(events.filter((event) => event === 'publish:source')).toHaveLength(1)
    expect(events.filter((event) => event === 'publish:feed')).toHaveLength(1)
  })

  it('rejects an impossible public-feed, draft-source state', async () => {
    const { client, events, releases } = fakeClient()
    const bundleDir = makeBundle()
    await stageBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client })
    releases.get(FEED_REPO)!.draft = false
    await expect(publishBundle({ bundleDir, tag, sourceSha, runnerRepo: SOURCE_REPO, client, approvalJson: await qaApproval(bundleDir) }))
      .rejects.toThrow('feed cannot be public')
    expect(events).not.toContain('publish:source')
  })
})
