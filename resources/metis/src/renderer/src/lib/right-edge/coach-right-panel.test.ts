/**
 * Tony t835u, updated from the 22:49 BRT relay.
 * The coach is a right-screen panel: a thin edge strip when coaching is on,
 * expanding left on hover or when toggled, never inside the top bar.
 * These fail because the coach is still a 280px flex sibling of the bar.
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
    const dock = app.slice(
      app.indexOf('data-coach-dock="screen-right"'),
      app.indexOf('data-coach-dock="screen-right"') + 800
    )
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

  it('the strip appears only when coaching is enabled, by toggle or by right-edge hover', () => {
    expect(app).toContain('data-coach-toggle')
    expect(app).toMatch(/coachingEnabled && \(/)
    expect(app).toContain('data-coach-edge="hover"')
    const callAt = app.indexOf('<RightEdgeSidecar')
    const call = app.slice(callAt, app.indexOf('/>', callAt))
    expect(call).not.toContain('open={!overlayPeeked}')
    expect(call).toContain('open={coachPanelOpen}')
  })

  it('hover folds after 450ms, a peek folds after 6s, and pin holds it open', () => {
    expect(app).toMatch(/COACH_EDGE_GRACE_MS = 450/)
    expect(app).toMatch(/COACH_PEEK_FOLD_MS = 6000/)
    expect(app).toContain('data-coach-pin')
    expect(css).toMatch(/coach-edge-unfold[\s\S]{0,80}0\.42s/)
    expect(css).toMatch(/coach-edge-contents[\s\S]{0,80}0\.36s/)
  })

  it('the panel does not take focus and clicks outside it pass through', () => {
    expect(app).toMatch(/data-coach-dock="screen-right"[\s\S]{0,400}tabIndex=\{-1\}/)
    expect(css).toMatch(/\.coach-edge-passthrough\s*\{[^}]*pointer-events:\s*none/)
    expect(app).not.toMatch(/data-coach-dock="screen-right"[\s\S]{0,200}\.focus\(\)/)
  })

  it('the privacy line names the cloud model and keeps the consent line', () => {
    const sidecar = readFileSync(join(__dirname, '../../components/RightEdgeSidecar.tsx'), 'utf8')
    expect(sidecar).toContain('Recording consent stays visible while coaching is on.')
    expect(sidecar).toContain('data-route-model')
    expect(sidecar).not.toContain('Claude Haiku, or Sonnet when Extra hard thinking is on.')
    expect(sidecar).not.toContain('Uses your cloud model.')
    expect(sidecar).not.toContain('Coaching stays on this device.')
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
