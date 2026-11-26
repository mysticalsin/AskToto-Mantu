import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { SpeechBackupSnapshot } from '@shared/speech-pack'
import { SpeechBackupView, liveBackup } from './SpeechBackupStatus'

const STATES: SpeechBackupSnapshot['state'][] = [
  'not-applicable',
  'waiting',
  'downloading',
  'verifying',
  'ready',
  'retrying',
  'failed',
  'needs-space',
  'blocked-by-policy',
  'off'
]
const html = (state: SpeechBackupSnapshot['state'], message: string | null = null): string =>
  renderToStaticMarkup(
    createElement(SpeechBackupView, {
      backup: { state, bytesDone: 10, bytesTotal: 100, nextAttemptAt: 1_000, requiredBytes: 1024 ** 3 },
      busy: false,
      message,
      onControl: vi.fn()
    })
  )
const text = (markup: string): string => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('SpeechBackupView', () => {
  it('renders nothing when there is no backup to describe', () => {
    expect(html('not-applicable')).toBe('')
  })

  it('shows a labelled progress bar only while downloading', () => {
    expect(html('downloading')).toContain('aria-label="On-device backup download progress"')
    for (const state of STATES.filter((s) => s !== 'downloading')) expect(html(state)).not.toContain('<progress')
  })

  it('offers Try again when the backup needs more disk space', () => {
    expect(text(html('needs-space'))).toContain('Try again')
  })

  it('renders the controls for each state as buttons with their labels', () => {
    expect(text(html('failed'))).toContain('Try again')
    expect(text(html('failed'))).toContain('Turn off')
    expect(text(html('off'))).toContain('Turn on')
    expect(text(html('off'))).not.toContain('Turn off')
    expect(html('blocked-by-policy')).not.toContain('<button')
  })

  it('announces the status politely and shows an action error', () => {
    expect(html('ready')).toContain('role="status"')
    expect(text(html('ready', 'This action is not available right now.'))).toContain(
      'This action is not available right now.'
    )
  })

  it('HARD RULE: no rendered string says on-device speech is ready or available unless the state is ready', () => {
    for (const state of STATES.filter((s) => s !== 'ready' && s !== 'not-applicable')) {
      const rendered = text(html(state))
      expect(rendered, state).not.toMatch(/\bready\b/i)
      expect(rendered, state).not.toMatch(/on-device[^.!?]*\bavailable\b/i)
      expect(rendered, state).not.toMatch(/continue on this computer/i)
    }
    expect(text(html('ready'))).toMatch(/ready/)
  })

  it('does not use an exclamation mark or the word Error', () => {
    for (const state of STATES) expect(text(html(state))).not.toMatch(/!|\bError\b/)
  })
})

describe('liveBackup', () => {
  const snapshot = (state: SpeechBackupSnapshot['state']): SpeechBackupSnapshot => ({
    state,
    bytesDone: 157_000_000,
    bytesTotal: 670_000_000,
    nextAttemptAt: null
  })
  const live = { bytesDone: 600_000_000, bytesTotal: 670_000_000 }

  it('moves a waiting snapshot with live ticks instead of freezing at the queued value', () => {
    expect(liveBackup(snapshot('waiting'), live)).toMatchObject({ state: 'downloading', bytesDone: 600_000_000 })
    expect(liveBackup(snapshot('downloading'), live)).toMatchObject({ state: 'downloading', bytesDone: 600_000_000 })
  })

  it('leaves every other state exactly as main reported it', () => {
    for (const state of ['retrying', 'failed', 'verifying', 'ready', 'off'] as const)
      expect(liveBackup(snapshot(state), live)).toEqual(snapshot(state))
    expect(liveBackup(snapshot('waiting'), null)).toEqual(snapshot('waiting'))
    expect(liveBackup(undefined, live)).toBeUndefined()
  })
})
