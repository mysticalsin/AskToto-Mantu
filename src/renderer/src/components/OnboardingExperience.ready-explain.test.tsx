import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readAppCss } from '../../../../scripts/lib/read-app-css.mjs'
import { readModuleSource } from '../../../test-helpers/module-source'

const NAME_LINE = 'Add your name to continue.'

type ReadyProps = {
  mode: string
  onFinish: (destination: 'answer' | 'settings') => Promise<boolean>
  asrReady: boolean
  aiReady: boolean
  asrHint: string
  showAsrRetry: boolean
  onRetryAsr: () => void
  authReady?: boolean
  operatorName: string
}

async function readyMarkup(name: string, authReady = true): Promise<string> {
  const mod = await import('./OnboardingExperience')
  const ActReady = (mod as { ActReady?: ComponentType<ReadyProps> }).ActReady
  if (!ActReady) return ''
  return renderToStaticMarkup(
    createElement(ActReady, {
      mode: 'general',
      onFinish: async () => false,
      asrReady: true,
      aiReady: true,
      asrHint: '',
      showAsrRetry: false,
      onRetryAsr: () => undefined,
      authReady,
      operatorName: name
    })
  )
}

describe('Ready explains an empty name (MF-36)', () => {
  it('shows Add your name to continue until the name is typed', async () => {
    const source = readModuleSource(__dirname, './OnboardingExperience').text
    expect(source).toContain(NAME_LINE)
    const empty = await readyMarkup('')
    const blank = await readyMarkup('   ')
    const digits = await readyMarkup('123')
    const typed = await readyMarkup('Ada')
    const waiting = await readyMarkup('', false)
    expect(empty).toContain(NAME_LINE)
    expect(blank).toContain(NAME_LINE)
    expect(digits).toContain(NAME_LINE)
    expect(typed).not.toContain(NAME_LINE)
    expect(empty).toContain('onboard-cta--muted')
    expect(typed).not.toContain('onboard-cta--muted')
    expect(waiting).toContain(NAME_LINE)
    expect(waiting).toContain('Checking your organization access before setup can finish')
  }, 120_000)
})

describe('Ready shows a rejected relaunch (MF-62)', () => {
  it('does not swallow the relaunch rejection', () => {
    const source = readModuleSource(__dirname, './OnboardingExperience').text
    expect(source).not.toMatch(/relaunch\(\)\.catch\(\(\) => \{\}\)/)
    expect(source).toContain('Restart did not start.')
  })
})

describe('KineticGrid sits behind the scene (MF-8)', () => {
  it('uses pointer-events none and a lower z-index than the scene layer', () => {
    const css = readAppCss()
    const marker = '.onboard-root > .onboard-kinetic-grid'
    const at = css.indexOf(marker)
    const rule = at < 0 ? '' : css.slice(at, css.indexOf('}', at))
    expect(rule).toMatch(/position:\s*absolute/)
    expect(rule).toMatch(/pointer-events:\s*none/)
    expect(rule).toMatch(/z-index:\s*0/)
    const layerAt = css.indexOf('.onboard-scene-layer {')
    const layer = layerAt < 0 ? '' : css.slice(layerAt, css.indexOf('}', layerAt))
    expect(layer).toMatch(/position:\s*relative/)
    expect(layer).toMatch(/z-index:\s*2/)
    const experience = readModuleSource(__dirname, './OnboardingExperience').text
    expect(experience).toContain('onboard-scene-layer')
    expect(experience).toContain('onboard-setup-speech')
    expect(experience).toContain('onboard-tell-stack')
    expect(readModuleSource(__dirname, './OnboardingCoachScene').text).toContain('onboard-coach')
  })
})
