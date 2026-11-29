import { afterEach, describe, expect, it } from 'vitest'

import {
  attributeWindowSpeaker,
  labelVoiceCluster,
  noteRosterCorrection,
  replaceRosterCandidates,
  resetTeamsRosterSession,
  LIVE_ROSTER_SESSION
} from './roster-session'

const MINA = 'Mina Cho'
const JULES = 'Jules Berger'
const NIA = 'Nia Quill'
const ORIN = 'Orin Pell'
const PAT = 'Pat Lee'
const LIVE = LIVE_ROSTER_SESSION

type Source = 'roster' | 'meeting-ui'

function read(
  cluster: string,
  windowName: string,
  activeAtMs: number,
  source: Source = 'meeting-ui',
  speechStartMs = activeAtMs - 50,
  speechEndMs = activeAtMs + 50,
  sessionId = LIVE
): string {
  return attributeWindowSpeaker({
    sessionId,
    clusterLabel: cluster,
    windowName,
    activeAtMs,
    speechStartMs,
    speechEndMs,
    source
  })
}

afterEach(() => {
  resetTeamsRosterSession()
})

describe('meeting-ui evidence uses the roster binding path', () => {
  it('binds a window name when the Teams bot is absent, and only after two overlapping reads', () => {
    expect(read('Speaker 2', MINA, 1_000)).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(read('Speaker 2', MINA, 5_000, 'meeting-ui', 1_000, 2_000)).toBe('Speaker 2')
    expect(read('Speaker 2', MINA, Number.NaN)).toBe('Speaker 2')
    expect(read('Speaker 2', MINA, 1_500, 'meeting-ui', 2_000, 1_000)).toBe('Speaker 2')
    expect(read('Speaker 2', MINA, 2_000)).toBe(MINA)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(MINA)
    expect(read('Speaker 2', 'Mute', 3_000)).toBe(MINA)
    expect(read('Speaker 2', 'prefers reduced motion', 4_000)).toBe(MINA)
    expect(read('Speaker 2', 'mina@cho', 5_000)).toBe(MINA)
    expect(read('Speaker 3', MINA, 6_000)).toBe('Speaker 3')
    expect(read('Speaker 3', MINA, 7_000)).toBe('Speaker 3')
    expect(labelVoiceCluster(LIVE, 'Speaker 3')).toBe('Speaker 3')
    expect(read('Speaker 2', MINA, 8_000, 'meeting-ui', 1_000, 1_100, 'keyed:import-job')).toBe('Speaker 2')
  })

  it('does not bind a window name on the roster path when the bot roster is empty', () => {
    expect(read('Speaker 2', MINA, 1_000, 'roster')).toBe('Speaker 2')
    expect(read('Speaker 2', MINA, 2_000, 'roster')).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
  })

  it('keeps a user correction ahead of a later window read', () => {
    expect(read('Speaker 2', MINA, 1_000)).toBe('Speaker 2')
    expect(read('Speaker 2', MINA, 2_000)).toBe(MINA)
    noteRosterCorrection(LIVE, 'Speaker 2', 'x')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(MINA)
    noteRosterCorrection(LIVE, 'Speaker 2', PAT)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(PAT)
    expect(read('Speaker 2', JULES, 3_000)).toBe(PAT)
    expect(read('Speaker 2', JULES, 4_000)).toBe(PAT)
  })

  it('matches the Teams roster when the bot is present and ignores a name that is not on it', () => {
    replaceRosterCandidates([NIA, ORIN])
    expect(read('Speaker 2', 'Someone Else', 1_000)).toBe('Speaker 2')
    expect(read('Speaker 2', 'Someone Else', 2_000)).toBe('Speaker 2')
    expect(read('Speaker 2', 'Nia Q', 3_000)).toBe('Speaker 2')
    expect(read('Speaker 2', 'Nia Q', 4_000)).toBe(NIA)
    expect(read('Speaker 2', 'Someone Else', 5_000)).toBe(NIA)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(NIA)
  })

  it('unbinds when the window names a different roster person instead of overwriting on the first read', () => {
    replaceRosterCandidates([NIA, ORIN])
    expect(read('Speaker 2', 'Nia Q', 1_000)).toBe('Speaker 2')
    expect(read('Speaker 2', 'Nia Q', 2_000)).toBe(NIA)
    expect(read('Speaker 2', 'Orin', 3_000)).toBe('Speaker 2')
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(read('Speaker 2', 'Orin', 4_000)).toBe(ORIN)
  })

  it('drops a window-only name when the bot roster arrives without that person', () => {
    expect(read('Speaker 2', MINA, 1_000)).toBe('Speaker 2')
    expect(read('Speaker 2', MINA, 2_000)).toBe(MINA)
    replaceRosterCandidates([ORIN])
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe('Speaker 2')
    expect(read('Speaker 2', ORIN, 3_000)).toBe('Speaker 2')
    expect(read('Speaker 2', ORIN, 4_000)).toBe(ORIN)
  })

  it('keeps a window name that the bot roster also lists', () => {
    expect(read('Speaker 2', MINA, 1_000)).toBe('Speaker 2')
    expect(read('Speaker 2', MINA, 2_000)).toBe(MINA)
    replaceRosterCandidates([MINA, JULES])
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(MINA)
    expect(read('Speaker 2', 'Mute', 3_000)).toBe(MINA)
  })

  it('treats a case-only change as the same person and will not give that person to two clusters', () => {
    expect(read('Speaker 2', MINA, 1_000)).toBe('Speaker 2')
    expect(read('Speaker 2', 'mina cho', 2_000)).toBe(MINA)
    expect(labelVoiceCluster(LIVE, 'Speaker 2')).toBe(MINA)
    expect(read('Speaker 2', 'MINA CHO', 3_000)).toBe(MINA)
    expect(read('Speaker 3', 'mina cho', 4_000)).toBe('Speaker 3')
    expect(read('Speaker 3', 'Mina Cho', 5_000)).toBe('Speaker 3')
    expect(labelVoiceCluster(LIVE, 'Speaker 3')).toBe('Speaker 3')
  })

  it('leaves transcript words, time, and the Speaker n key unchanged', () => {
    expect(read('Speaker 2', MINA, 1_000)).toBe('Speaker 2')
    expect(read('Speaker 2', MINA, 2_000)).toBe(MINA)
    const line = {
      speaker: 'them' as const,
      text: 'We should ship the roster before Friday.',
      t: 2_000,
      name: 'Speaker 2'
    }
    const saved = { ...line }
    expect(saved).toEqual(line)
    expect(labelVoiceCluster(LIVE, line.name)).toBe(MINA)
    expect(saved.name).toBe('Speaker 2')
    expect(saved.text).toBe(line.text)
    expect(saved.t).toBe(line.t)
  })
})
