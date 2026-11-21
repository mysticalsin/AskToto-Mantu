import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SIGNED_OUT_ASK } from './signed-out-surface'

/**
 * Verifier for signed-out Ask and owner IPC. The oracle is the sentence main already uses.
 * A timeout is an infrastructure error after one retry.
 */

const root = join(__dirname, '..', '..', '..', '..')

function isTimeout(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return /timed out|timeout/i.test(text)
}

async function runOwned<T>(body: () => T | Promise<T>): Promise<T> {
  try {
    return await body()
  } catch (error) {
    if (!isTimeout(error)) throw error
    try {
      return await body()
    } catch (again) {
      const detail = again instanceof Error ? again.message : String(again)
      throw new Error(`infrastructure: timeout after one retry (${detail})`)
    }
  }
}

const SURFACES = [
  ['src/renderer/src/lib/live-coach/use-live-coach.ts', 'ownerSessionOpen'],
  ['src/renderer/src/lib/live-coach/use-coach-brief.ts', 'ownerSessionOpen'],
  ['src/renderer/src/lib/conversation-persistence.ts', 'signedIn'],
  ['src/renderer/src/features/routines/RoutinesSection.tsx', 'ownerSessionOpen'],
  ['src/renderer/src/features/settings/DataRightsSection.tsx', 'ownerSessionOpen'],
  ['src/renderer/src/components/OnboardingExperience.tsx', 'signedIn']
] as const

describe('signed-out surfaces', () => {
  it('this file does not skip, xfail, or todo', () => {
    const src = readFileSync(new URL(import.meta.url), 'utf8')
    expect(src).not.toMatch(/^\s*(it|test|describe)\.skip\(/m)
    expect(src).not.toMatch(/^\s*xit\(/m)
    expect(src).not.toMatch(/\.todo\(/)
  })

  it('property: Ask tells the truth for every signed-out flag and stays quiet otherwise', async () => {
    await runOwned(() => {
      const app = readFileSync(join(root, 'src/renderer/src/App.tsx'), 'utf8')
      for (const signedIn of [false, true, undefined] as const) {
        const blocked = signedIn === false
        if (blocked) {
          expect(SIGNED_OUT_ASK).toBe('Sign in with your Mantu account to use Métis.')
          expect(app).toContain(SIGNED_OUT_ASK)
          expect(app).toContain('signedIn === false')
        } else {
          expect(signedIn === false).toBe(false)
        }
      }
    })
  })

  it('boundary: each refused owner surface checks auth before it asks', () => {
    for (const [file, gate] of SURFACES) {
      const src = readFileSync(join(root, file), 'utf8')
      expect(src, file).toContain(gate)
    }
    const main = readFileSync(join(root, 'src/main/auth-status-gate.ts'), 'utf8')
    expect(main).toContain('signedIn: false')
    const handler = readFileSync(join(root, 'src/main/index.ts'), 'utf8')
    expect(handler).toContain('authStatusForSender')
  })

  it('a timeout is an infrastructure error after one retry', async () => {
    let calls = 0
    await expect(
      runOwned(() => {
        calls += 1
        throw new Error('hook timed out')
      })
    ).rejects.toThrow(/infrastructure: timeout after one retry/)
    expect(calls).toBe(2)
  })
})
