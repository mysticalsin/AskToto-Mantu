import { describe, expect, it } from 'vitest'
import { moreMenuItems } from './MoreMenu'

// Feature 003 US3 (owner 2026-11-19): the bar keeps Capture screen and Listen; everything else is in a labelled More
// menu, switches show their state in words.
describe('moreMenuItems', () => {
  const base = {
    mode: 'general' as const,
    thinkingOn: false,
    spotlightReady: true,
    stealth: true,
    stealthLocked: false,
    canOpenAgenda: true
  }

  it('lists every former bar tool plus History, agenda and Settings, in that order', () => {
    expect(moreMenuItems(base).map((i) => i.id)).toEqual([
      'mode',
      'thinking',
      'spotlight',
      'share',
      'history',
      'agenda',
      'settings'
    ])
  })

  it('every item has a plain label; switches say On or Off', () => {
    const items = moreMenuItems(base)
    expect(items.every((i) => i.label.length > 0)).toBe(true)
    expect(items.find((i) => i.id === 'mode')?.value).toBe('General')
    expect(items.find((i) => i.id === 'thinking')?.value).toBe('Off')
    expect(moreMenuItems({ ...base, thinkingOn: true }).find((i) => i.id === 'thinking')?.value).toBe('On')
    // stealth (hidden) = "Show in screen share: Off"
    expect(items.find((i) => i.id === 'share')?.value).toBe('Off')
    expect(moreMenuItems({ ...base, stealth: false }).find((i) => i.id === 'share')?.value).toBe('On')
  })

  it('screen-share visibility locked by IT is shown but cannot be changed', () => {
    const share = moreMenuItems({ ...base, stealthLocked: true }).find((i) => i.id === 'share')
    expect(share).toMatchObject({ disabled: true, hint: 'Set by your organization' })
  })

  it('names the reference action Find similar past deals', () => {
    const ready = moreMenuItems(base).find((i) => i.id === 'spotlight')
    const signedOut = moreMenuItems({ ...base, spotlightReady: false }).find((i) => i.id === 'spotlight')
    expect(ready?.label).toBe('Find similar past deals')
    expect(signedOut?.label).toBe('Find similar past deals')
    expect(signedOut?.hint).toBe('Needs Dust sign-in')
  })

  it('no agenda entry where the agenda cannot open', () => {
    expect(moreMenuItems({ ...base, canOpenAgenda: false }).map((i) => i.id)).not.toContain('agenda')
  })

  it('no technical wording (sample rates, engines, codes)', () => {
    const text = JSON.stringify(moreMenuItems(base))
    expect(text).not.toMatch(/kHz|Hz\b|engine|sherpa|whisper|HTTP|\bAPI\b|CLI/i)
  })
})
