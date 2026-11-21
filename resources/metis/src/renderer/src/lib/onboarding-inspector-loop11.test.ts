import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { OnboardingClose } from '../components/OnboardingClose'
import { SignInWall } from '../components/SignInWall'
import { OnboardingProfileConfirm } from '../components/OnboardingProfileConfirm'
import { mountComponent } from '../test-helpers/hook-runtime'
import { onboardingSpeechLine } from './onboarding-setup-rows'
import { plainProfileText } from '../../../main/graph-profile'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const experience = readFileSync(join(__dirname, '../components/OnboardingExperience.tsx'), 'utf8')
const wall = readFileSync(join(__dirname, '../components/SignInWall.tsx'), 'utf8')
const auth = readFileSync(join(__dirname, '../../../main/auth.ts'), 'utf8')
const index = readFileSync(join(__dirname, '../../../main/index.ts'), 'utf8')
const logo = readFileSync(join(__dirname, '../tokens.css'), 'utf8')

describe('inspector loop 8 items still open on this head', () => {
  it('keeps the job title synced until the person edits it', async () => {
    const step = mountComponent(OnboardingProfileConfirm, { name: 'Ada', title: 'Guide', onSave: () => undefined })
    await step.settle()
    step.update({ title: 'Director' })
    await step.settle()
    const title = step.one((el) => el.type === 'input' && el.props['aria-label'] === 'Job title', 'title')
    expect(title.props.value).toBe('Director')
  })

  it('does not finish the tour from Close with recording consent off', () => {
    const close = experience.slice(
      experience.indexOf('bindEscape={false}'),
      experience.indexOf('bindEscape={false}') + 240
    )
    expect(close).not.toMatch(/recordingConsent:\s*false/)
    expect(close).toMatch(/hide\?\.\(\)/)
  })

  it('hides the name field when skip is off', () => {
    const hidden = mountComponent(SignInWall, {
      status: { configured: true, signedIn: false, enforced: true, domain: 'example.com' },
      allowSkip: false,
      onSignIn: async () => ({ ok: false, configured: true })
    } as never)
    expect(hidden.all().some((el) => el.props['aria-label'] === 'Name')).toBe(false)
  })

  it('does not persist the session display name and does not send it to live cloud speech', () => {
    const save = auth.slice(
      auth.indexOf('const json = JSON.stringify'),
      auth.indexOf('const json = JSON.stringify') + 80
    )
    expect(save).toMatch(/name: undefined/)
    const speech = index.slice(index.indexOf('startCloudSttLive'), index.indexOf('startCloudSttLive') + 700)
    expect(speech).not.toMatch(/settings\.profile\?\.name/)
    expect(speech).not.toMatch(/settings\.profile\?\.role/)
  })

  it('plain Escape closes and Alt alone does not', async () => {
    const calls: string[] = []
    const listeners: Array<(event: { key: string; altKey: boolean; metaKey: boolean; ctrlKey: boolean }) => void> = []
    vi.stubGlobal('window', {
      addEventListener: (
        _type: string,
        fn: (event: { key: string; altKey: boolean; metaKey: boolean; ctrlKey: boolean }) => void
      ) => {
        listeners.push(fn)
      },
      removeEventListener: () => undefined
    })
    const mounted = mountComponent(OnboardingClose, { onClose: () => calls.push('close') })
    try {
      await mounted.settle()
      for (const fn of listeners) fn({ key: 'Escape', altKey: false, metaKey: false, ctrlKey: false })
      for (const fn of listeners) fn({ key: 'x', altKey: true, metaKey: false, ctrlKey: false })
      expect(calls).toEqual(['close'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rewrites NVIDIA and huggingface.co status lines', () => {
    expect(onboardingSpeechLine('loading', 'NVIDIA')).toBe('Getting the speech model ready')
    expect(onboardingSpeechLine('loading', 'huggingface.co')).toBe('Getting the speech model ready')
  })

  it('decodes a stored HTML entity title', () => {
    expect(plainProfileText('VP &amp; Head')).toBe('VP & Head')
  })

  it('keeps the Mantu mark visible on the light sign-in wall', () => {
    expect(logo).toMatch(/prefers-color-scheme:\s*light/)
    expect(wall).toMatch(/focus-ring/)
  })
})
