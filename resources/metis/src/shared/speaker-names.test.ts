import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyConfirmedSpeakerNames,
  canUpgradeSpeakerLabel,
  isOverlapSpeakerLabel,
  isReservedSpeakerName,
  isSessionSpeakerLabel,
  isUnknownSpeakerLabel,
  micSpeakerLabel,
  OVERLAP_SPEAKER_LABEL,
  remapTranscriptSpeakerNames,
  sessionLabelFromCloudCluster,
  sessionSpeakerLabels,
  systemSpeakerFeed,
  transcriptDisplayName,
  unknownSpeakerLabel
} from './speaker-names'

describe('isReservedSpeakerName', () => {
  it('matches the stored operator key and its case, space, zero-width, and confusable forms', () => {
    const source = readFileSync(join(__dirname, '../main/speaker-id.ts'), 'utf8')
    expect(source).toMatch(/const OPERATOR_PROFILE_NAME = '__operator__'/)
    const bold = [...'operator'].map((ch) => String.fromCodePoint(0x1d41a + ch.charCodeAt(0) - 97)).join('')
    const reserved = [
      '__operator__',
      '__OPERATOR__',
      '__Operator__',
      ' __operator__ ',
      '__ operator __',
      '__\toperator\t__',
      '__operator__\n',
      '__operator__\u0000',
      '__operator__\u200b',
      '\u200b__operator__',
      '__operator__\ufeff',
      '__operator__\u00ad',
      '__o\u200dperator__',
      '__\u043eperator__',
      '__oper\u0430tor__',
      '__op\u0435rator__',
      '__o\u0440erator__',
      '__\u03bfperator__',
      '--operator--',
      '__0perator__',
      `\uff3f\uff3foperator\uff3f\uff3f`,
      `__${bold}__`
    ]
    for (const name of reserved) expect(isReservedSpeakerName(name), name).toBe(true)
  })

  it('does not reserve an ordinary name or a near miss', () => {
    for (const name of ['', '   ', 'operator', 'Jane Doe', '__operators__', 'Jane __operator__', 'Speaker 1']) {
      expect(isReservedSpeakerName(name), name).toBe(false)
    }
  })
})

describe('isSessionSpeakerLabel', () => {
  it('accepts Speaker N forms', () => {
    expect(isSessionSpeakerLabel('Speaker 1')).toBe(true)
    expect(isSessionSpeakerLabel('Speaker 12')).toBe(true)
    expect(isSessionSpeakerLabel(' speaker 3 ')).toBe(true)
    expect(isSessionSpeakerLabel('Speaker A')).toBe(true)
    expect(isSessionSpeakerLabel('Speaker AB')).toBe(false)
  })
  it('rejects enrolled or empty names', () => {
    expect(isSessionSpeakerLabel('Jane Doe')).toBe(false)
    expect(isSessionSpeakerLabel('Them')).toBe(false)
    expect(isSessionSpeakerLabel('')).toBe(false)
    expect(isSessionSpeakerLabel(null)).toBe(false)
  })
})

describe('remapTranscriptSpeakerNames', () => {
  it('rewrites matching names and leaves others alone', () => {
    const lines = [
      { speaker: 'them' as const, text: 'a', t: 1, name: 'Speaker 1' },
      { speaker: 'them' as const, text: 'b', t: 2, name: 'Speaker 2' },
      { speaker: 'you' as const, text: 'c', t: 3 },
      { speaker: 'them' as const, text: 'd', t: 4, name: 'Speaker 1' }
    ]
    const out = remapTranscriptSpeakerNames(
      lines,
      new Map([
        ['Speaker 1', 'Ada'],
        ['Speaker 2', 'Speaker 1']
      ])
    )
    expect(out.map((l) => l.name)).toEqual(['Ada', 'Speaker 1', undefined, 'Ada'])
  })
  it('returns the same array for an empty map', () => {
    const lines = [{ speaker: 'them' as const, text: 'a', t: 1, name: 'Speaker 1' }]
    expect(remapTranscriptSpeakerNames(lines, new Map())).toBe(lines)
  })

  it('refuses a rename into the reserved operator name', () => {
    const lines = [{ speaker: 'them' as const, text: 'a', t: 1, name: 'Speaker 1' }]
    for (const to of ['__operator__', '__OPERATOR__', ' __operator__\u200b', '__\u043eperator__']) {
      expect(remapTranscriptSpeakerNames(lines, new Map([['Speaker 1', to]])), to).toBe(lines)
      expect(applyConfirmedSpeakerNames(lines, { 'Speaker 1': to })[0]?.name, to).toBe('Speaker 1')
    }
  })
})

describe('sessionSpeakerLabels', () => {
  it('lists unique Speaker N labels in numeric order', () => {
    expect(
      sessionSpeakerLabels([{ name: 'Speaker 2' }, { name: 'Ada' }, { name: 'Speaker 10' }, { name: 'Speaker 2' }, {}])
    ).toEqual(['Speaker 2', 'Speaker 10'])
  })
})

describe('transcriptDisplayName / unknown / overlap', () => {
  it('keeps confirmed names primary', () => {
    expect(transcriptDisplayName({ speaker: 'them', name: 'Ada Lovelace' })).toBe('Ada Lovelace')
  })
  it('keeps Speaker N and Unknown honest', () => {
    expect(transcriptDisplayName({ speaker: 'unknown', name: 'Speaker 2' })).toBe('Speaker 2')
    expect(transcriptDisplayName({ speaker: 'unknown' })).toBe('Unknown speaker 1')
    expect(isUnknownSpeakerLabel(unknownSpeakerLabel(3))).toBe(true)
  })
  it('marks overlap explicitly', () => {
    expect(transcriptDisplayName({ speaker: 'them', overlap: true })).toBe(OVERLAP_SPEAKER_LABEL)
    expect(isOverlapSpeakerLabel(OVERLAP_SPEAKER_LABEL)).toBe(true)
  })
})

describe('applyConfirmedSpeakerNames', () => {
  it('maps clusters to people and leaves unmapped as Unknown speaker N', () => {
    const lines = [
      { speaker: 'them' as const, name: 'Speaker 1', text: 'a', t: 1 },
      { speaker: 'them' as const, name: 'Speaker 2', text: 'b', t: 2 },
      { speaker: 'them' as const, name: 'Speaker 1', text: 'c', t: 3 },
      { speaker: 'them' as const, overlap: true, text: 'd', t: 4 }
    ]
    const out = applyConfirmedSpeakerNames(lines, { 'Speaker 1': 'Ada' })
    expect(out.map((l) => l.name)).toEqual(['Ada', 'Unknown speaker 1', 'Ada', OVERLAP_SPEAKER_LABEL])
  })
})

describe('systemSpeakerFeed', () => {
  it('prefers a roster name, then the cluster, then an honest notice', () => {
    expect(systemSpeakerFeed({ name: 'Speaker 1', displayName: '  Nia Moss  ' }, false)).toEqual({
      kind: 'name',
      name: 'Nia Moss'
    })
    expect(systemSpeakerFeed({ name: 'Speaker 2', displayName: 'Speaker separation is warming up' }, false)).toEqual({
      kind: 'name',
      name: 'Speaker 2'
    })
    expect(systemSpeakerFeed({ name: 'Speaker 1', displayName: 4 as unknown as string }, true)).toEqual({
      kind: 'name',
      name: 'Speaker 1'
    })
    expect(systemSpeakerFeed(null, true)).toEqual({
      kind: 'notice',
      name: 'Speaker separation is warming up',
      separation: 'warming'
    })
    expect(systemSpeakerFeed({ name: '   ' }, false)).toEqual({
      kind: 'notice',
      name: 'Speaker separation unavailable',
      separation: 'unavailable'
    })
    expect(transcriptDisplayName({ speaker: 'them', name: 'Speaker separation unavailable' })).toBe(
      'Speaker separation unavailable'
    )
  })
})

describe('canUpgradeSpeakerLabel', () => {
  it('allows empty, Speaker N, and Unknown speaker N', () => {
    expect(canUpgradeSpeakerLabel(undefined)).toBe(true)
    expect(canUpgradeSpeakerLabel(null)).toBe(true)
    expect(canUpgradeSpeakerLabel('')).toBe(true)
    expect(canUpgradeSpeakerLabel('Speaker 3')).toBe(true)
    expect(canUpgradeSpeakerLabel('Unknown speaker 2')).toBe(true)
  })
  it('treats bare Unknown speaker as an unconfirmed unknown label across upgrade and numbering', () => {
    expect(isUnknownSpeakerLabel('Unknown speaker')).toBe(true)
    expect(canUpgradeSpeakerLabel('Unknown speaker')).toBe(true)
    const out = applyConfirmedSpeakerNames(
      [{ speaker: 'them' as const, name: 'Unknown speaker', text: 'hello', t: 1 }],
      {}
    )
    expect(out.map((l) => l.name)).toEqual(['Unknown speaker 1'])
  })
  it('never upgrades a confirmed person name', () => {
    expect(canUpgradeSpeakerLabel('Ada Lovelace')).toBe(false)
    expect(canUpgradeSpeakerLabel('Metis Maintainers')).toBe(false)
    expect(canUpgradeSpeakerLabel('Speaker separation is warming up')).toBe(true)
    expect(canUpgradeSpeakerLabel('Speaker separation unavailable')).toBe(true)
  })
})

describe('micSpeakerLabel / profile you label', () => {
  it('uses profile display name when filled', () => {
    expect(micSpeakerLabel({ name: '  Ada  ' })).toBe('Ada')
  })
  it('appends role (or title) as Name · role when present', () => {
    expect(micSpeakerLabel({ name: 'Metis Maintainers', role: 'CEO' })).toBe('Metis Maintainers · CEO')
    expect(micSpeakerLabel({ name: 'Ada', title: 'Engineer' })).toBe('Ada · Engineer')
    expect(micSpeakerLabel({ name: 'Ada', role: 'CEO', title: 'ignored' })).toBe('Ada · CEO')
  })
  it('honest fallback to You when name empty', () => {
    expect(micSpeakerLabel({ name: '', role: 'Engineer' })).toBe('You')
    expect(micSpeakerLabel({ name: '   ' })).toBe('You')
    expect(micSpeakerLabel(null)).toBe('You')
    expect(micSpeakerLabel(undefined)).toBe('You')
  })
  it('transcriptDisplayName prefers youLabel over generic You', () => {
    expect(transcriptDisplayName({ speaker: 'you' }, { youLabel: 'Metis Maintainers' })).toBe('Metis Maintainers')
    expect(transcriptDisplayName({ speaker: 'you' }, { youLabel: '' })).toBe('You')
    expect(transcriptDisplayName({ speaker: 'you', name: 'Override' }, { youLabel: 'Example' })).toBe('Override')
  })
})

describe('sessionLabelFromCloudCluster', () => {
  it('maps numeric provider clusters to Speaker N without inventing people', () => {
    expect(sessionLabelFromCloudCluster('0')).toBe('Speaker 1')
    expect(sessionLabelFromCloudCluster('1')).toBe('Speaker 2')
    expect(sessionLabelFromCloudCluster('unknown')).toBe(unknownSpeakerLabel(1))
    expect(sessionLabelFromCloudCluster('Speaker 3')).toBe('Speaker 3')
  })
})
