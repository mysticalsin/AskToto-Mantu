#!/usr/bin/env node
// The release tag is created before this workflow runs. Never create a GitHub-only tag: both
// repositories are Forgejo mirrors, so an unmirrored tag can be deleted on the next sync.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createReadStream, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SOURCE_REPO = 'mysticalsin/AskToto-Mantu'
export const FEED_REPO = 'mysticalsin/Metis-Releases'
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function expectedAssets(version) {
  return [
    ['macos', `Metis-${version}.dmg`],
    ['macos', `Metis-${version}.dmg.blockmap`],
    ['macos', `Metis-${version}.zip`],
    ['macos', `Metis-${version}.zip.blockmap`],
    ['macos', 'latest-mac.yml'],
    ['windows', `Metis-Setup-${version}.exe`],
    ['windows', `Metis-Setup-${version}.exe.blockmap`],
    ['windows', `Metis-Portable-${version}.exe`],
    ['windows', 'latest.yml'],
    ['native', `Metis-Native-${version}.zip`]
  ].map(([platform, name]) => ({ platform, name }))
}

function requireTag(tag) {
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
  if (tag !== `v${version}`) throw new Error(`tag ${tag} does not match package.json version ${version}`)
  return version
}

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export async function localManifest(bundleDir, tag) {
  const expected = expectedAssets(requireTag(tag))
  const platforms = ['macos', 'native', 'windows']
  const actualPlatforms = readdirSync(bundleDir).sort()
  if (JSON.stringify(actualPlatforms) !== JSON.stringify(platforms)) {
    throw new Error(`release bundle directories differ from ${platforms.join(', ')}: ${actualPlatforms.join(', ')}`)
  }
  const result = []
  for (const platform of platforms) {
    if (!lstatSync(join(bundleDir, platform)).isDirectory()) {
      throw new Error(`release bundle platform is not a directory: ${platform}`)
    }
    const names = readdirSync(join(bundleDir, platform)).sort()
    const allowed = expected.filter((entry) => entry.platform === platform).map((entry) => entry.name).sort()
    if (JSON.stringify(names) !== JSON.stringify(allowed)) {
      throw new Error(`${platform} asset set differs from manifest: ${names.join(', ')}`)
    }
    for (const name of names) {
      const path = join(bundleDir, platform, name)
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.size === 0 || stat.size >= 2 * 1024 ** 3) {
        throw new Error(`release asset is not a nonempty regular file below 2 GiB: ${path}`)
      }
      result.push({ name, path, size: stat.size, digest: `sha256:${await sha256(path)}` })
    }
  }
  if (new Set(result.map((asset) => asset.name)).size !== result.length) {
    throw new Error('release asset names must be unique across platforms')
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, 'en'))
}

/**
 * @param {any} release
 * @param {Array<{name: string, size: number, digest: string}>} manifest
 * @param {string} repo
 * @param {string} tag
 * @param {{ exact?: boolean, draft?: boolean }} [options]
 */
export function compareRelease(release, manifest, repo, tag, options = {}) {
  const { exact = true, draft } = options
  if (!release || release.tag_name !== tag || release.prerelease) {
    throw new Error(`unexpected release identity or prerelease state on ${repo}`)
  }
  if (draft !== undefined && release.draft !== draft) {
    throw new Error(`release ${tag} on ${repo} has unexpected draft state`)
  }
  if (!Array.isArray(release.assets)) throw new Error(`release assets unavailable on ${repo}`)
  const expected = new Map(manifest.map((asset) => [asset.name, asset]))
  const seen = new Set()
  for (const asset of release.assets) {
    const local = expected.get(asset.name)
    if (!local || seen.has(asset.name)) throw new Error(`unexpected or duplicate asset ${asset.name} on ${repo}`)
    seen.add(asset.name)
    if (asset.state !== 'uploaded' || asset.size !== local.size || asset.digest !== local.digest) {
      throw new Error(`remote digest, size, or upload state differs for ${asset.name} on ${repo}`)
    }
  }
  if (exact && seen.size !== manifest.length) {
    throw new Error(`release ${tag} on ${repo} has ${seen.size}/${manifest.length} verified assets`)
  }
  return seen
}

function gh(args, { allow404 = false } = {}) {
  const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) {
    if (allow404 && /HTTP 404\b/.test(result.stderr || '')) return null
    throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`)
  }
  return result.stdout.trim()
}

export const github = {
  tagCommit(repo, tag) {
    return gh(['api', `repos/${repo}/commits/${tag}`, '--jq', '.sha'])
  },
  release(repo, tag) {
    const json = gh(['api', `repos/${repo}/releases/tags/${tag}`], { allow404: true })
    return json === null ? null : JSON.parse(json)
  },
  latest(repo) {
    return JSON.parse(gh(['api', `repos/${repo}/releases/latest`]))
  },
  createDraft(repo, tag) {
    gh(['release', 'create', tag, '--repo', repo, '--verify-tag', '--draft',
      '--title', `Métis ${tag}`,
      '--notes', 'Verified Métis desktop installers: notarized Electron macOS, signed Windows, and notarized native macOS.'])
  },
  upload(repo, tag, files) {
    gh(['release', 'upload', tag, ...files, '--repo', repo])
  },
  publishSource(tag) {
    gh(['release', 'edit', tag, '--repo', SOURCE_REPO, '--draft=false', '--latest=false'])
  },
  publishFeed(tag) {
    gh(['release', 'edit', tag, '--repo', FEED_REPO, '--draft=false', '--latest'])
  }
}

async function prepareBundle({ bundleDir, tag, sourceSha, runnerRepo, client }) {
  if (runnerRepo !== SOURCE_REPO) throw new Error(`release workflow must run in ${SOURCE_REPO}`)
  if (!/^[a-f0-9]{40}$/i.test(sourceSha || '')) throw new Error('GITHUB_SHA must be a commit SHA')
  const manifest = await localManifest(bundleDir, tag)
  // Preflight both tags before the first remote mutation. The feed tag must be mirrored in advance.
  if ((await client.tagCommit(SOURCE_REPO, tag)) !== sourceSha) {
    throw new Error(`source tag ${tag} does not resolve to the triggering commit`)
  }
  const feedSha = await client.tagCommit(FEED_REPO, tag)
  if (!/^[a-f0-9]{40}$/i.test(feedSha || '')) {
    throw new Error(`feed tag ${tag} must exist before draft creation`)
  }
  return { manifest, feedSha }
}

const QA_ASSETS = {
  macDmg: (version) => `Metis-${version}.dmg`,
  macZip: (version) => `Metis-${version}.zip`,
  windowsSetup: (version) => `Metis-Setup-${version}.exe`,
  windowsPortable: (version) => `Metis-Portable-${version}.exe`,
  nativeMacZip: (version) => `Metis-Native-${version}.zip`
}
const DESKTOP_QA_CHECKS = [
  'onboarding', 'liveMeeting', 'audioImport', 'automaticRecap', 'intelligenceIndex',
  'transcriptQuality', 'speakerAttribution', 'recapFactuality', 'performance',
  'licenseAndPortal', 'screenCapture', 'rightEdge', 'voiceTrigger', 'updates'
]
const QA_CHECKS = {
  macos: [...DESKTOP_QA_CHECKS, 'systemAudio', 'dmgInstall', 'zipInstall'],
  windows: [...DESKTOP_QA_CHECKS, 'systemAudio', 'setupInstall', 'portableLaunch'],
  nativeMac: [...DESKTOP_QA_CHECKS, 'systemAudio', 'offlineTranscription', 'zipInstall']
}

function qaDigests(manifest, tag) {
  const version = tag.slice(1)
  const byName = new Map(manifest.map((asset) => [asset.name, asset.digest]))
  return Object.fromEntries(Object.entries(QA_ASSETS).map(([key, name]) => [key, byName.get(name(version))]))
}

export function assertReleaseQaApproval(approvalJson, { tag, sourceSha, manifest }) {
  if (!approvalJson) throw new Error('RELEASE_QA_APPROVAL is required; drafts remain unpublished')
  let approval
  try { approval = JSON.parse(approvalJson) } catch { throw new Error('RELEASE_QA_APPROVAL must be valid JSON') }
  const digests = qaDigests(manifest, tag)
  if (approval?.tag !== tag || approval?.sourceSha !== sourceSha ||
      Object.entries(digests).some(([key, digest]) => !digest || approval?.artifacts?.[key] !== digest) ||
      typeof approval?.evidenceUrl !== 'string' || !/^https:\/\/[^\s/]+\//.test(approval.evidenceUrl) ||
      Object.entries(QA_CHECKS).some(([platform, checks]) =>
        checks.some((check) => approval?.checks?.[platform]?.[check] !== true))) {
    throw new Error('release QA approval must match this tag, commit, all installer digests, HTTPS evidence, and every platform check')
  }
}

export async function stageBundle({ bundleDir, tag, sourceSha, runnerRepo, client = github }) {
  const { manifest, feedSha } = await prepareBundle({ bundleDir, tag, sourceSha, runnerRepo, client })
  for (const repo of [SOURCE_REPO, FEED_REPO]) {
    let release = await client.release(repo, tag)
    if (!release) {
      await client.createDraft(repo, tag)
      release = await client.release(repo, tag)
    }
    const present = compareRelease(release, manifest, repo, tag, { exact: false, draft: true })
    const missing = manifest.filter((asset) => !present.has(asset.name))
    if (missing.length) await client.upload(repo, tag, missing.map((asset) => asset.path))
    compareRelease(await client.release(repo, tag), manifest, repo, tag, { draft: true })
  }
  // Recheck both drafts and tags after staging. Public state is never changed by this phase.
  for (const repo of [SOURCE_REPO, FEED_REPO]) {
    compareRelease(await client.release(repo, tag), manifest, repo, tag, { draft: true })
  }
  if ((await client.tagCommit(SOURCE_REPO, tag)) !== sourceSha ||
      (await client.tagCommit(FEED_REPO, tag)) !== feedSha) {
    throw new Error('release tags changed during staging')
  }
  return { tag, assets: manifest.length, repos: [SOURCE_REPO, FEED_REPO], qaDigests: qaDigests(manifest, tag) }
}

export async function publishBundle({ bundleDir, tag, sourceSha, runnerRepo, approvalJson = '', client = github }) {
  const { manifest, feedSha } = await prepareBundle({ bundleDir, tag, sourceSha, runnerRepo, client })
  // A reviewer must approve live QA of every exact installer, not merely this version.
  assertReleaseQaApproval(approvalJson, { tag, sourceSha, manifest })
  // Publication crosses two repositories and cannot be atomic. A retry after a network failure may
  // find the source already public while the feed is still private. Verify the exact bytes and resume
  // from that state; never require a human to bypass the QA gate with an untracked release edit.
  const source = await client.release(SOURCE_REPO, tag)
  const feed = await client.release(FEED_REPO, tag)
  compareRelease(source, manifest, SOURCE_REPO, tag, { draft: source?.draft })
  compareRelease(feed, manifest, FEED_REPO, tag, { draft: feed?.draft })
  if (source?.draft !== true && source?.draft !== false) throw new Error('source release draft state is unavailable')
  if (feed?.draft !== true && feed?.draft !== false) throw new Error('feed release draft state is unavailable')
  if (source.draft && !feed.draft) throw new Error('feed cannot be public while the source release is a draft')
  if ((await client.tagCommit(SOURCE_REPO, tag)) !== sourceSha ||
      (await client.tagCommit(FEED_REPO, tag)) !== feedSha) {
    throw new Error('release tags changed before publication')
  }
  if (source.draft) await client.publishSource(tag)
  compareRelease(await client.release(SOURCE_REPO, tag), manifest, SOURCE_REPO, tag, { draft: false })
  if (feed.draft) await client.publishFeed(tag)
  compareRelease(await client.release(FEED_REPO, tag), manifest, FEED_REPO, tag, { draft: false })
  if ((await client.latest(FEED_REPO)).tag_name !== tag) {
    throw new Error(`feed /releases/latest does not point to ${tag}`)
  }
  if ((await client.tagCommit(SOURCE_REPO, tag)) !== sourceSha ||
      (await client.tagCommit(FEED_REPO, tag)) !== feedSha) {
    throw new Error('release tags changed during publication')
  }
  // Final read-back after the latest pointer is changed.
  for (const repo of [SOURCE_REPO, FEED_REPO]) {
    compareRelease(await client.release(repo, tag), manifest, repo, tag, { draft: false })
  }
  return { tag, assets: manifest.length, repos: [SOURCE_REPO, FEED_REPO] }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  try {
    if (!process.env.GH_TOKEN) throw new Error('GH_TOKEN is required for both release repositories')
    const [mode, directory] = process.argv.slice(2)
    if (!['stage', 'publish'].includes(mode) || !directory || process.argv.length !== 4) {
      throw new Error('usage: node scripts/publish-release-bundle.mjs <stage|publish> <bundle-directory>')
    }
    const result = await (mode === 'stage' ? stageBundle : publishBundle)({
      bundleDir: resolve(directory),
      tag: process.env.GITHUB_REF_NAME,
      sourceSha: process.env.GITHUB_SHA,
      runnerRepo: process.env.GITHUB_REPOSITORY,
      approvalJson: process.env.RELEASE_QA_APPROVAL
    })
    console.log(`${mode === 'stage' ? 'Staged drafts' : 'Published'} for ${result.tag}: ${result.assets} identical assets on both repositories.`)
    if (mode === 'stage') console.log(`Release QA approval must bind to ${JSON.stringify(result.qaDigests)}.`)
  } catch (error) {
    console.error(`[publish-release-bundle] FAIL: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
