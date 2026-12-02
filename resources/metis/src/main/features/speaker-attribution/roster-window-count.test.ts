import { beforeEach, describe, expect, it } from 'vitest'
import {
  attributeWindowSpeaker,
  labelVoiceCluster,
  noteRosterCorrection,
  replaceRosterCandidates,
  resetTeamsRosterSession,
  LIVE_ROSTER_SESSION,
  type WindowSpeakerRead
} from './roster-bindings'

const NIA = 'Nia Quill'
const ORIN = 'Orin Pell'
const PAT = 'Pat Lee'
const LIVE = LIVE_ROSTER_SESSION

function read(over: Partial<WindowSpeakerRead> & Pick<WindowSpeakerRead, 'speechStartMs' | 'speechEndMs'>): string {
  const row: WindowSpeakerRead = {
    sessionId: LIVE,
    clusterLabel: 'Speaker 2',
    windowName: 'Nia Q',
    activeAtMs: over.speechStartMs,
    ...over
  }
  return attributeWindowSpeaker(row)
}

beforeEach(() => {
  resetTeamsRosterSession()
  replaceRosterCandidates([NIA, ORIN, PAT])
})

describe('attributeWindowSpeaker distinct speech windows', () => {
  it('does not bind when the same speech window is read again', () => {
    expect(read({ speechStartMs: 900, speechEndMs: 1_100 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 900, speechEndMs: 1_100, activeAtMs: 1_000 })).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(read({ speechStartMs: 900, speechEndMs: 1_101, activeAtMs: 1_000 })).toBe(NIA)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
  })

  it('keeps counting at one across repeats, then binds on a second window', () => {
    for (let i = 0; i < 5; i += 1) {
      expect(read({ speechStartMs: 900, speechEndMs: 1_100, activeAtMs: 900 + i })).toBe('Speaker 2')
    }
    expect(read({ speechStartMs: 2_000, speechEndMs: 2_400, activeAtMs: 2_200 })).toBe(NIA)
    expect(read({ speechStartMs: 900, speechEndMs: 1_100, activeAtMs: 1_050 })).toBe(NIA)
  })

  it('needs two distinct windows again after the bound name changes', () => {
    expect(read({ speechStartMs: 900, speechEndMs: 1_100 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 2_000, speechEndMs: 2_200 })).toBe(NIA)
    expect(read({ windowName: 'Orin', speechStartMs: 3_000, speechEndMs: 3_200 })).toBe('Speaker 2')
    expect(read({ windowName: 'Orin', speechStartMs: 3_000, speechEndMs: 3_200, activeAtMs: 3_100 })).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(read({ windowName: 'Orin', speechStartMs: 4_000, speechEndMs: 4_200 })).toBe(ORIN)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(ORIN)
  })

  it('counts each cluster on its own windows', () => {
    expect(read({ speechStartMs: 900, speechEndMs: 1_100 })).toBe('Speaker 2')
    expect(read({ clusterLabel: 'Speaker 3', speechStartMs: 900, speechEndMs: 1_100 })).toBe('Speaker 3')
    expect(read({ clusterLabel: 'Speaker 3', speechStartMs: 900, speechEndMs: 1_100, activeAtMs: 1_000 })).toBe(
      'Speaker 3'
    )
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(read({ clusterLabel: 'Speaker 3', speechStartMs: 2_000, speechEndMs: 2_200 })).toBe(NIA)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 3')).toBe(NIA)
  })

  it('ignores a read that misses the window, then still requires two overlapping windows', () => {
    expect(read({ speechStartMs: 900, speechEndMs: 1_100, activeAtMs: 50 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 900, speechEndMs: 1_100, activeAtMs: 1_000 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 900, speechEndMs: 1_100, activeAtMs: 1_050 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 2_000, speechEndMs: 2_200, activeAtMs: 2_100 })).toBe(NIA)
  })

  it('counts one window once when the active time sits on either edge', () => {
    expect(read({ speechStartMs: 900, speechEndMs: 1_100, activeAtMs: 1_100 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 900, speechEndMs: 1_100, activeAtMs: 900 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 1_100, speechEndMs: 1_300, activeAtMs: 1_100 })).toBe(NIA)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
  })

  it('treats a repeated point window as one read', () => {
    expect(read({ speechStartMs: 1_000, speechEndMs: 1_000, activeAtMs: 1_000 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 1_000, speechEndMs: 1_000, activeAtMs: 1_000 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 2_000, speechEndMs: 2_000, activeAtMs: 2_000 })).toBe(NIA)
  })

  it('does not count a reversed span, a non-finite time, an unknown name, or a keyed session', () => {
    expect(read({ speechStartMs: 2_000, speechEndMs: 1_000, activeAtMs: 1_500 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 2_000, speechEndMs: 1_000, activeAtMs: 1_500 })).toBe('Speaker 2')
    expect(read({ speechStartMs: Number.NaN, speechEndMs: 1_100, activeAtMs: 1_000 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 900, speechEndMs: Number.POSITIVE_INFINITY, activeAtMs: 1_000 })).toBe('Speaker 2')
    expect(read({ windowName: 'Mute', speechStartMs: 900, speechEndMs: 1_100 })).toBe('Speaker 2')
    expect(read({ windowName: 'Mute', speechStartMs: 2_000, speechEndMs: 2_200 })).toBe('Speaker 2')
    expect(read({ sessionId: 'keyed:import-job', speechStartMs: 900, speechEndMs: 1_100 })).toBe('Speaker 2')
    expect(read({ sessionId: 'keyed:import-job', speechStartMs: 2_000, speechEndMs: 2_200 })).toBe('Speaker 2')
    expect(labelVoiceCluster('keyed:import-job', 'Speaker 2')).toBe('Speaker 2')
  })

  it('does not bind when no roster name is published', () => {
    replaceRosterCandidates([])
    expect(read({ speechStartMs: 900, speechEndMs: 1_100 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 2_000, speechEndMs: 2_200 })).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
  })

  it('keeps a user correction over later windows of another roster name', () => {
    expect(read({ speechStartMs: 900, speechEndMs: 1_100 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 2_000, speechEndMs: 2_200 })).toBe(NIA)
    noteRosterCorrection(LIVE, 'Speaker 2', PAT)
    expect(read({ windowName: 'Orin', speechStartMs: 3_000, speechEndMs: 3_200 })).toBe(PAT)
    expect(read({ windowName: 'Orin', speechStartMs: 4_000, speechEndMs: 4_200 })).toBe(PAT)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(PAT)
  })

  it('does not give a second cluster a name that is already bound', () => {
    expect(read({ speechStartMs: 900, speechEndMs: 1_100 })).toBe('Speaker 2')
    expect(read({ speechStartMs: 2_000, speechEndMs: 2_200 })).toBe(NIA)
    expect(read({ clusterLabel: 'Speaker 3', speechStartMs: 3_000, speechEndMs: 3_200 })).toBe('Speaker 3')
    expect(read({ clusterLabel: 'Speaker 3', speechStartMs: 4_000, speechEndMs: 4_200 })).toBe('Speaker 3')
    expect(labelVoiceCluster(LIVE, 'Speaker 3')).toBe('Speaker 3')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
  })
})
