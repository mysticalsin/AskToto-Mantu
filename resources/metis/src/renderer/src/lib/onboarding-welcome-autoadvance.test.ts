/**
 * L1 / B13: the welcome scene must stay until the person presses Next.
 * A Mac capture moved to the demo by itself after about 40 seconds. This test
 * fails if a timer on the welcome path calls onBegin or setScene.
 */
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readText } from '../test-helpers/read-text'
import { HeroWelcome } from '../components/OnboardingWelcomeScene'
import { mountComponent } from '../test-helpers/hook-runtime'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const ROOT = join(__dirname, '../../../..')

function slice(text: string, start: string, end: string): string {
  const from = text.indexOf(start)
  const to = text.indexOf(end, from + start.length)
  return text.slice(from, to === -1 ? undefined : to)
}

describe('welcome does not advance by itself', () => {
  const priorWindow = (globalThis as { window?: unknown }).window
  const priorDocument = (globalThis as { document?: unknown }).document

  afterEach(() => {
    vi.useRealTimers()
    ;(globalThis as { document?: unknown }).document = priorDocument
    ;(globalThis as { window?: unknown }).window = priorWindow
  })

  it('does not call onBegin after about 40 seconds without a click', () => {
    const welcome = readText(join(ROOT, 'src/renderer/src/components/OnboardingWelcomeScene.tsx'), 'utf8')
    const experience = readText(join(ROOT, 'src/renderer/src/components/OnboardingExperience.tsx'), 'utf8')
    const hero = slice(experience, "{scene === 'hero' && (", "{scene === 'problem' && (")
    const boot = readText(join(ROOT, 'src/renderer/public/act1-boot.js'), 'utf8')

    expect(welcome).not.toMatch(/setTimeout\([\s\S]{0,240}onBegin/)
    expect(welcome).not.toMatch(/setInterval\(/)
    expect(hero).not.toMatch(/setTimeout|setInterval/)
    expect(hero).toMatch(/onBegin=\{\(\) => \{[\s\S]*setScene\('problem'\)/)
    expect(boot).not.toMatch(/setTimeout|setInterval/)

    vi.useFakeTimers()
    const g = globalThis as {
      document?: { getElementById: () => null; querySelector: () => null }
      window?: { addEventListener: () => void; removeEventListener: () => void }
    }
    g.document = { getElementById: () => null, querySelector: () => null }
    g.window = { addEventListener: () => undefined, removeEventListener: () => undefined }
    const begins: number[] = []
    mountComponent(HeroWelcome, { onBegin: () => begins.push(Date.now()) })
    vi.advanceTimersByTime(45_000)
    expect(begins).toEqual([])
  })
})
