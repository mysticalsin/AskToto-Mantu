import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { LOCAL_ONLY_ASK_UNAVAILABLE, LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE } from '@shared/intelligence-pass'
import { onDeviceSendRefusal } from './on-device-intent'
import { ON_DEVICE_CHOICES, writeStoredProfile } from './brain/__fixtures__/stored-on-device-profile'

vi.mock('electron')

describe('onDeviceSendRefusal', () => {
  let userData: string

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-send-refusal-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('is null for an ordinary profile', () => {
    writeStoredProfile(userData, {})

    expect(onDeviceSendRefusal()).toBeNull()
    expect(onDeviceSendRefusal('index')).toBeNull()
  })

  it('says the question was not sent for an ask, and that meetings are not indexed for an index job', () => {
    writeStoredProfile(userData, ON_DEVICE_CHOICES['local summaries'])

    expect(onDeviceSendRefusal()).toBe(LOCAL_ONLY_ASK_UNAVAILABLE)
    expect(onDeviceSendRefusal('ask')).toBe(LOCAL_ONLY_ASK_UNAVAILABLE)
    expect(onDeviceSendRefusal('index')).toBe(LOCAL_ONLY_INTELLIGENCE_UNAVAILABLE)
    expect(LOCAL_ONLY_ASK_UNAVAILABLE).toContain('did not send your question')
    expect(LOCAL_ONLY_ASK_UNAVAILABLE).toContain('Use Company AI instead in Settings')
    expect(LOCAL_ONLY_ASK_UNAVAILABLE).not.toContain('index')
  })

  it('refuses when the stored profile cannot be read', () => {
    writeFileSync(join(userData, 'settings.json'), '{ not json', 'utf8')

    expect(onDeviceSendRefusal()).toBe(LOCAL_ONLY_ASK_UNAVAILABLE)
  })
})
