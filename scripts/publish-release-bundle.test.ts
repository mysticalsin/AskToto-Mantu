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
  publishBundle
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

  it('stages and verifies both drafts before publishing source and then feed latest', async () => {
    const { client, events } = fakeClient()
    const result = await publishBundle({
      bundleDir: makeBundle(), tag, sourceSha, runnerRepo: SOURCE_REPO, client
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
    await expect(publishBundle({
      bundleDir: makeBundle(), tag, sourceSha, runnerRepo: SOURCE_REPO, client
    })).rejects.toThrow('feed tag')
    expect(events.some((event) => event.startsWith('draft:'))).toBe(false)
  })

  it('never publishes when either draft has corrupted bytes', async () => {
    const { client, events } = fakeClient({ corruptFeed: true })
    await expect(publishBundle({
      bundleDir: makeBundle(), tag, sourceSha, runnerRepo: SOURCE_REPO, client
    })).rejects.toThrow('remote digest')
    expect(events).not.toContain('publish:source')
    expect(events).not.toContain('publish:feed')
  })

  it('refuses to touch an already public release', async () => {
    const { client, events, releases } = fakeClient()
    releases.set(SOURCE_REPO, { tag_name: tag, draft: false, prerelease: false, assets: [] })
    await expect(publishBundle({
      bundleDir: makeBundle(), tag, sourceSha, runnerRepo: SOURCE_REPO, client
    })).rejects.toThrow('unexpected draft state')
    expect(events).not.toContain(`draft:${FEED_REPO}`)
    expect(events).not.toContain('publish:source')
  })

  it('stops before publication if the mirrored feed tag changes during staging', async () => {
    const { client, events } = fakeClient({ changeFeedTag: true })
    await expect(publishBundle({
      bundleDir: makeBundle(), tag, sourceSha, runnerRepo: SOURCE_REPO, client
    })).rejects.toThrow('tags changed before publication')
    expect(events).not.toContain('publish:source')
  })
})
