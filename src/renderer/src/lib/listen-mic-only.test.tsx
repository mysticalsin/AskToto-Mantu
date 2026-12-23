import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OperatorGateToast } from '../components/OperatorGateToast'
import {
  createMicOnlyOnce,
  LISTEN_RIGHTS_MSG,
  micOnlyBarred,
  RIGHTS_START_TTL_MS,
  stillAsksFor
} from './listen-preflight'
import { CLOUD_SPEECH_DISCLOSURE_VERSION, cloudSpeechConsentMatches } from './cloud-speech-listen'

describe('Meeting audio off: one press starts with the microphone alone', () => {
  it('the rights message offers it', () => {
    const html = renderToStaticMarkup(
      createElement(OperatorGateToast, { message: LISTEN_RIGHTS_MSG, onDismiss: () => undefined })
    )
    expect(html).toContain('Use microphone only')
    // Main refuses a start that no trusted click on a meeting-start control preceded.
    expect(html).toMatch(/<button[^>]*data-metis-meeting-start[^>]*>Use microphone only</)
  })

  it('applies to one start and never changes the saved choice', () => {
    let now = 1_000
    const once = createMicOnlyOnce(() => now)
    expect(once.sourceFor('both')).toBe('both')
    once.arm()
    expect(once.sourceFor('both')).toBe('mic')
    expect(once.spend('mic')).toBe('mic')
    expect(once.sourceFor('both')).toBe('both')
    // The session keeps a saved "both": main checks the requested tracks against the saved choice, and the
    // failed system side shows that only the microphone is heard.
    once.arm()
    expect(once.forMeeting({ audioSource: 'both' })).toEqual({ audioSource: 'both' })
    expect(once.forMeeting({ audioSource: 'system' })).toEqual({ audioSource: 'mic' })
    expect(once.forMeeting(null)).toBeNull()
    once.spend('both')
    expect(once.forMeeting({ audioSource: 'system' })).toEqual({ audioSource: 'system' })
    once.arm()
    now += RIGHTS_START_TTL_MS + 1
    expect(once.sourceFor(undefined)).toBe('both')
  })
})

describe('a given-up "Use microphone only"', () => {
  it('is over at once, so the next press follows the saved choice', () => {
    const once = createMicOnlyOnce()
    once.arm()
    once.disarm()
    expect(once.sourceFor('both')).toBe('both')
    expect(once.forMeeting({ audioSource: 'system' })).toEqual({ audioSource: 'system' })
    const app = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
    expect(app).toContain('() => rightsStart.disarm()')
  })
})

describe('"them only" saved: "Use microphone only" still starts a meeting', () => {
  const saved = { audioSource: 'system', brokerSpeech: { transport: 'broker-v1', engine: 'deepgram-nova3' } }

  it('asks consent for the microphone alone, captures the same, and leaves the saved choice', () => {
    const once = createMicOnlyOnce()
    once.arm()
    const meeting = once.forMeeting(saved)
    const consent = {
      engine: 'deepgram-nova3' as const,
      requestedTracks: ['microphone' as const],
      disclosureVersion: CLOUD_SPEECH_DISCLOSURE_VERSION
    }
    expect(meeting.audioSource).toBe('mic')
    expect(cloudSpeechConsentMatches('deepgram-nova3', meeting.audioSource, consent)).toBe(true)
    expect(saved.audioSource).toBe('system')
    // The readiness check re-reads the saved settings: this pair is the same choice, not a change.
    expect(stillAsksFor('system', 'mic')).toBe(true)
    expect(stillAsksFor('system', 'system')).toBe(true)
    expect(stillAsksFor(undefined, 'both')).toBe(true)
    expect(stillAsksFor('both', 'mic')).toBe(false)
    expect(stillAsksFor('mic', 'system')).toBe(false)
  })

  it('offers no button when the company fixed "them only"', () => {
    expect(micOnlyBarred({ audioSource: 'system', managedKeys: ['audioSource'] })).toBe(true)
    expect(micOnlyBarred({ audioSource: 'system', managedKeys: [] })).toBe(false)
    expect(micOnlyBarred({ audioSource: 'both', managedKeys: ['audioSource'] })).toBe(false)
    expect(micOnlyBarred(null)).toBe(false)
    const html = renderToStaticMarkup(
      createElement(OperatorGateToast, {
        message: LISTEN_RIGHTS_MSG,
        onDismiss: () => undefined,
        micOnlyBarred: true
      })
    )
    expect(html).not.toContain('Use microphone only')
  })
})
