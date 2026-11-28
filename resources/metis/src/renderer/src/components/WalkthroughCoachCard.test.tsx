import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { IDLE_WALKTHROUGH_VIEW, type WalkthroughView } from '@shared/walkthrough-view'
import { readModuleSource } from '../../../test-helpers/module-source'
import { WalkthroughCoachCard } from './WalkthroughCoachCard'

const render = (over: Partial<WalkthroughView>): string =>
  renderToStaticMarkup(<WalkthroughCoachCard view={{ ...IDLE_WALKTHROUGH_VIEW, ...over }} onAction={vi.fn()} />)

describe('WalkthroughCoachCard (G45)', () => {
  it('renders nothing while idle', () => {
    expect(render({})).toBe('')
  })

  it('shows the step, the instruction, the status and only working controls', () => {
    const html = render({
      runId: 'r',
      phase: 'awaiting',
      step: 1,
      stepCount: 3,
      instruction: 'Click Share in the toolbar.',
      status: 'Tell Métis when you have done it.',
      canCheck: true,
      canStop: true
    })
    expect(html).toContain('Step 1 of 3')
    expect(html).toContain('Click Share in the toolbar.')
    expect(html).toContain('I did it')
    expect(html).toContain('Stop')
    expect(html).not.toContain('Pause')
    expect(html).toContain('aria-live="polite"')
  })

  it('announces a pause assertively', () => {
    expect(
      render({ runId: 'r', phase: 'paused', step: 2, stepCount: 3, status: 'Paused while you are in a meeting.' })
    ).toContain('aria-live="assertive"')
  })
})

describe('WalkthroughCoachHost mounting (G45)', () => {
  it('sits in the right-edge dock and is absent from the chat sidecar and from onboarding', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const kind = 'tsx'
    const sidecar = readFileSync(resolve(__dirname, `RightEdgeSidecar.${kind}`), 'utf8')
    const dock = readFileSync(resolve(__dirname, `WalkthroughCoachDock.${kind}`), 'utf8')
    const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
    const app = parts
      .map((name) => readModuleSource(__dirname, `../features/bar/${name}`).text)
      .concat(readModuleSource(__dirname, '../App').text)
      .join('\n')
    expect(sidecar).not.toContain('<WalkthroughCoachHost />')
    expect(dock.indexOf('<WalkthroughCoachHost />')).toBeGreaterThan(0)
    expect(dock).toContain('data-coach-dock="right"')
    const boot = app.indexOf('if (onboardingBoot && DEMO == null)')
    expect(app.indexOf('<WalkthroughCoachDock')).toBeGreaterThan(boot)
  })
})
