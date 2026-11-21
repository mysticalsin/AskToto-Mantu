/**
 * Tony t835u: the coach is its own panel on the right of the screen.
 * The top bar keeps the width it had before 30c34997 inlined the coach beside it.
 * These fail on e9d65dfa because the coach is a 280px flex sibling of the bar.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const app = readFileSync(join(__dirname, '../../App.tsx'), 'utf8')
const css = readFileSync(join(__dirname, '../../styles/right-edge-sidecar.css'), 'utf8')
const onboarding = readFileSync(join(__dirname, '../../components/OnboardingAppearance.tsx'), 'utf8')

const TOP_BAR_BASELINE_PX = 880

function stage(): string {
  const at = app.indexOf('data-overlay-stage')
  return at === -1 ? '' : app.slice(at, at + 2500)
}

describe('coach panel is docked on the screen, not in the top bar', () => {
  it('the coach is a separate right dock, not a column inside the bar stage', () => {
    expect(app).not.toContain('metis-chat-coach')
    expect(app).not.toContain('data-overlay-stage="chat-and-coach"')
    expect(stage()).not.toContain('<RightEdgeSidecar')
    expect(app).toContain('data-coach-dock="screen-right"')
    const dock = app.slice(app.indexOf('data-coach-dock="screen-right"'), app.indexOf('data-coach-dock="screen-right"') + 800)
    expect(dock).toContain('<RightEdgeSidecar')
    expect(dock).not.toContain('<Bar')
  })

  it('the top bar keeps the 880px baseline and is not shortened by a coach column', () => {
    expect(css).not.toMatch(/\.metis-chat-coach__coach\s*\{[^}]*width:\s*280px/)
    expect(css).not.toMatch(/\.metis-chat-coach__chat\s*\{[^}]*flex:\s*1\s+1\s+auto/)
    expect(app).toContain(`data-top-bar-width="${TOP_BAR_BASELINE_PX}"`)
    const barAt = app.indexOf('<Bar')
    const barHost = app.slice(Math.max(0, barAt - 400), barAt)
    expect(barHost).not.toContain('metis-chat-coach__chat')
  })

  it('the coach stays hidden until the user toggles it on', () => {
    expect(app).toContain('data-coach-toggle')
    expect(app).toMatch(/coachPanelOpen\s*&&\s*\(\s*<RightEdgeSidecar/)
    const callAt = app.indexOf('<RightEdgeSidecar')
    const call = app.slice(callAt, app.indexOf('/>', callAt))
    expect(call).toContain('open={coachPanelOpen}')
    expect(call).not.toContain('open={!overlayPeeked}')
  })

  it('onboarding never mounts the coach dock', () => {
    const boot = app.indexOf('if (onboardingBoot')
    const afterBoot = app.indexOf('const panelOpen', boot)
    expect(app.slice(boot, afterBoot)).not.toContain('RightEdgeSidecar')
    expect(app.slice(boot, afterBoot)).not.toContain('data-coach-dock')
    expect(onboarding).not.toContain('<RightEdgeSidecar')
    expect(onboarding).not.toContain('data-coach-dock')
  })
})
