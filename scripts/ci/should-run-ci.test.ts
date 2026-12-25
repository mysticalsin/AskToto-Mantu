import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findMatchingOpenPr, isProtectedRef, shouldRunCi } from './should-run-ci.mjs'

const NATIVE_CHANGES = join(__dirname, 'native-changes.sh')
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=CI Test', '-c', 'user.email=ci@local.invalid', ...args], {
    cwd,
    encoding: 'utf8'
  }).trim()
}

function makeGitFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'metis-native-changes-'))
  tempDirs.push(dir)
  git(dir, ['init', '-b', 'main'])
  mkdirSync(join(dir, 'native', 'mac-helper'), { recursive: true })
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'native', 'mac-helper', 'main.swift'), 'print("v1")\n')
  writeFileSync(join(dir, 'src', 'app.ts'), 'export const v = 1\n')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'old integration base'])
  // Simulate a stale origin/m2/integration branch from months ago before native edits landed on main.
  git(dir, ['update-ref', 'refs/remotes/origin/m2/integration', 'HEAD'])

  writeFileSync(join(dir, 'native', 'mac-helper', 'main.swift'), 'print("v2")\n')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'land native change on main'])
  const mainSha = git(dir, ['rev-parse', 'HEAD'])
  git(dir, ['update-ref', 'refs/remotes/origin/main', mainSha])
  return { dir, mainSha }
}

function runNativeChanges(cwd: string, env: Record<string, string>): string {
  const cleanEnv: Record<string, string | undefined> = { ...process.env }
  for (const key of Object.keys(cleanEnv)) {
    if (key.startsWith('GITHUB_')) delete cleanEnv[key]
  }
  return execFileSync('bash', [NATIVE_CHANGES], {
    cwd,
    env: { ...cleanEnv, ...env },
    encoding: 'utf8'
  }).trim()
}

describe('should-run-ci duplicate push deduplication', () => {
  it('treats protected branches and non-branch refs as always-run', () => {
    expect(isProtectedRef('refs/heads/main')).toBe(true)
    expect(isProtectedRef('refs/heads/master')).toBe(true)
    expect(isProtectedRef('refs/heads/m2/integration')).toBe(true)
    expect(isProtectedRef('refs/heads/release/2.21')).toBe(true)
    expect(isProtectedRef('refs/tags/v2.21.3')).toBe(true)
    expect(isProtectedRef('refs/heads/fix/ci-speedup')).toBe(false)
  })

  it('skips a feature-branch push when an open PR targets main or master', async () => {
    const mockFetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => [{ number: 774, state: 'open', base: { ref: 'main' } }]
      }) as Response

    const result = await shouldRunCi(
      {
        GITHUB_EVENT_NAME: 'push',
        GITHUB_REF: 'refs/heads/fix/ci-speedup',
        GITHUB_REF_NAME: 'fix/ci-speedup',
        GITHUB_REPOSITORY: 'mysticalsin/AskToto-Mantu',
        GITHUB_REPOSITORY_OWNER: 'mysticalsin'
      },
      mockFetch
    )
    expect(result.shouldRun).toBe(false)
    expect(result.reason).toContain('#774')
  })

  it('runs a feature-branch push when no open PR targets main or master', async () => {
    const mockFetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => [{ number: 500, state: 'open', base: { ref: 'm2/integration' } }]
      }) as Response

    const result = await shouldRunCi(
      {
        GITHUB_EVENT_NAME: 'push',
        GITHUB_REF: 'refs/heads/fix/standalone',
        GITHUB_REF_NAME: 'fix/standalone',
        GITHUB_REPOSITORY: 'mysticalsin/AskToto-Mantu',
        GITHUB_REPOSITORY_OWNER: 'mysticalsin'
      },
      mockFetch
    )
    expect(result.shouldRun).toBe(true)
    expect(findMatchingOpenPr([{ state: 'open', base: { ref: 'master' } }])).not.toBeNull()
  })

  it('always runs on pull_request, workflow_dispatch, main pushes, and API errors (fail-open)', async () => {
    const failingFetch = async () => {
      throw new Error('network down')
    }
    const httpErrorFetch = async () => ({ ok: false, status: 502 }) as Response

    expect((await shouldRunCi({ GITHUB_EVENT_NAME: 'pull_request' }, failingFetch)).shouldRun).toBe(true)
    expect((await shouldRunCi({ GITHUB_EVENT_NAME: 'workflow_dispatch' }, failingFetch)).shouldRun).toBe(true)
    expect(
      (await shouldRunCi({ GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main' }, failingFetch)).shouldRun
    ).toBe(true)

    const baseEnv = {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/fix/x',
      GITHUB_REF_NAME: 'fix/x',
      GITHUB_REPOSITORY: 'mysticalsin/AskToto-Mantu',
      GITHUB_REPOSITORY_OWNER: 'mysticalsin'
    }
    expect((await shouldRunCi(baseEnv, failingFetch)).shouldRun).toBe(true)
    expect((await shouldRunCi(baseEnv, httpErrorFetch)).shouldRun).toBe(true)
  })
})

describe('native-changes.sh macOS Native job gating', () => {
  it('emits native=false for a TS-only PR and branch push even when origin/m2/integration is stale', () => {
    const { dir, mainSha } = makeGitFixture()
    git(dir, ['checkout', '-b', 'fix/ts-only'])
    writeFileSync(join(dir, 'src', 'app.ts'), 'export const v = 2\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', 'ts only edit'])

    expect(
      runNativeChanges(dir, {
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_BASE_REF: 'main',
        GITHUB_PR_BASE_SHA: mainSha
      })
    ).toBe('native=false')

    expect(
      runNativeChanges(dir, {
        GITHUB_EVENT_NAME: 'push',
        GITHUB_REF: 'refs/heads/fix/ts-only'
      })
    ).toBe('native=false')
  })

  it('emits native=true when native/mac-helper changes, on protected branches, or on workflow_dispatch', () => {
    const { dir, mainSha } = makeGitFixture()
    git(dir, ['checkout', '-b', 'fix/native-edit'])
    writeFileSync(join(dir, 'native', 'mac-helper', 'main.swift'), 'print("v3")\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', 'edit mac helper'])

    expect(
      runNativeChanges(dir, {
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_BASE_REF: 'main',
        GITHUB_PR_BASE_SHA: mainSha
      })
    ).toBe('native=true')

    expect(
      runNativeChanges(dir, {
        GITHUB_EVENT_NAME: 'push',
        GITHUB_REF: 'refs/heads/main'
      })
    ).toBe('native=true')

    expect(
      runNativeChanges(dir, {
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_REF: 'refs/heads/fix/ts-only'
      })
    ).toBe('native=true')
  })
})
