import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Verifier for the low copy and accessibility fixes.
 * A timeout is an infrastructure error after one retry.
 */

const root = join(__dirname, '..', '..', '..', '..')
const READ_ONLY = 'Read-only. Métis never changes your calendar.'
const CHECKBOX = "I'll tell everyone on the call before I record."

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

describe('accessibility and privacy copy', () => {
  it('this file does not skip, xfail, or todo', () => {
    const src = readFileSync(new URL(import.meta.url), 'utf8')
    expect(src).not.toMatch(/^\s*(it|test|describe)\.skip\(/m)
    expect(src).not.toMatch(/^\s*xit\(/m)
    expect(src).not.toMatch(/\.todo\(/)
  })

  it('property: the consent checkbox name is the sentence for every quoting of that sentence', async () => {
    await runOwned(() => {
      const experience = readFileSync(join(root, 'src/renderer/src/components/OnboardingExperience.tsx'), 'utf8')
      const copy = readFileSync(join(root, 'src/renderer/src/lib/onboarding-tell-the-room.ts'), 'utf8')
      expect(copy).toContain(CHECKBOX)
      expect(experience).toContain('aria-label={TELL_THE_ROOM_CHECKBOX}')
    })
  })

  it('boundary: demo role chips are inert, and Meetings keeps the short calendar line', () => {
    const demo = readFileSync(join(root, 'src/renderer/src/components/OnboardingDemoScene.tsx'), 'utf8')
    const chips = demo.slice(demo.indexOf('Example role'), demo.indexOf('Example role') + 280)
    expect(chips).toContain('inert')
    expect(chips).toContain('aria-hidden="true"')
    const meetings = readFileSync(join(root, 'src/renderer/src/features/settings/CalendarTab.tsx'), 'utf8')
    expect(meetings).toContain(READ_ONLY)
    expect(READ_ONLY.length).toBeLessThan(80)
    const logger = readFileSync(join(root, 'src/main/logger.ts'), 'utf8')
    const body = logger.slice(logger.indexOf('const line = JSON.stringify'))
    expect(body.indexOf('...fields')).toBeLessThan(body.indexOf('ts: new Date().toISOString()'))
  })

  it('a timeout is an infrastructure error after one retry', async () => {
    let calls = 0
    await expect(
      runOwned(() => {
        calls += 1
        throw new Error('copy timed out')
      })
    ).rejects.toThrow(/infrastructure: timeout after one retry/)
    expect(calls).toBe(2)
  })
})
