#!/usr/bin/env node
/**
 * Decides whether a `Build & Test` workflow run should execute or short-circuit as a duplicate.
 *
 * `build.yml` listens to both `push` (`branches: ['**']`) and `pull_request` (`branches: [main, master]`)
 * so standalone branches without an open PR still receive CI before a PR is opened. When an open PR
 * targeting `main` or `master` already exists for the pushed branch, GitHub fires BOTH `push` and
 * `pull_request` for the exact same commit — doubling compute and starving the macOS runner pool.
 *
 * This helper checks GitHub's open-PR API only for non-protected feature-branch `push` events. If an
 * open PR targeting `main` or `master` already exists for `<owner>:<branch>`, it emits
 * `should_run=false` so the duplicate `push` run exits cleanly while the `pull_request` run (which
 * also runs packaging) carries the full verification. Any ambiguity or API error fails open (`true`).
 */
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const PROTECTED_EXACT_REFS = new Set(['refs/heads/main', 'refs/heads/master', 'refs/heads/m2/integration'])
const PR_TRIGGER_BASE_BRANCHES = new Set(['main', 'master'])

/** Protected branches and non-branch refs always run CI on push. */
export function isProtectedRef(ref) {
  if (typeof ref !== 'string' || !ref.startsWith('refs/heads/')) return true
  if (PROTECTED_EXACT_REFS.has(ref)) return true
  if (ref.startsWith('refs/heads/release/')) return true
  return false
}

/** True when at least one open PR targets a base branch that triggers `pull_request` in build.yml. */
export function findMatchingOpenPr(pulls, targetBases = PR_TRIGGER_BASE_BRANCHES) {
  if (!Array.isArray(pulls)) return null
  for (const pr of pulls) {
    if (
      pr &&
      typeof pr === 'object' &&
      pr.state === 'open' &&
      pr.base &&
      typeof pr.base.ref === 'string' &&
      targetBases.has(pr.base.ref)
    ) {
      return pr
    }
  }
  return null
}

/**
 * Determine whether this workflow invocation should run (`shouldRun: true`) or skip as a duplicate
 * of an open PR's `pull_request` run (`shouldRun: false`). Always fails open (`true`) on error.
 */
export async function shouldRunCi(env = process.env, fetchImpl = globalThis.fetch) {
  const eventName = env.GITHUB_EVENT_NAME ?? ''
  if (eventName !== 'push') {
    return { shouldRun: true, reason: `event ${eventName || 'unknown'} always runs` }
  }

  const ref = env.GITHUB_REF ?? ''
  if (isProtectedRef(ref)) {
    return { shouldRun: true, reason: `protected or non-branch ref ${ref || 'unknown'} always runs` }
  }

  const repo = env.GITHUB_REPOSITORY ?? ''
  const owner = env.GITHUB_REPOSITORY_OWNER || repo.split('/')[0] || ''
  const branch = env.GITHUB_REF_NAME || ref.slice('refs/heads/'.length)
  if (!repo || !owner || !branch || typeof fetchImpl !== 'function') {
    return { shouldRun: true, reason: 'missing repository context or fetch; failing open' }
  }

  const apiBase = (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '')
  const head = encodeURIComponent(`${owner}:${branch}`)
  const url = `${apiBase}/repos/${repo}/pulls?head=${head}&state=open&per_page=20`
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'metis-ci-dedup'
  }
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10_000)
    try {
      const res = await fetchImpl(url, { headers, signal: controller.signal })
      if (!res.ok) {
        return { shouldRun: true, reason: `GitHub API returned HTTP ${res.status}; failing open` }
      }
      const pulls = await res.json()
      const match = findMatchingOpenPr(pulls)
      if (match) {
        return {
          shouldRun: false,
          reason: `open PR #${match.number ?? '?'} targeting ${match.base.ref} already runs Build & Test`
        }
      }
      return { shouldRun: true, reason: 'no open PR targeting main/master for this branch' }
    } finally {
      clearTimeout(timer)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { shouldRun: true, reason: `GitHub API query failed (${message}); failing open` }
  }
}

async function main() {
  const result = await shouldRunCi(process.env)
  const value = result.shouldRun ? 'true' : 'false'
  console.log(`[ci-dedup] should_run=${value} (${result.reason})`)
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `should_run=${value}\n`, 'utf8')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
