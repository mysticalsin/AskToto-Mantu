import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'
import { createListenTranscriptPipeline } from './listen-transcript-pipeline'
import { followWarmingSpeaker } from './listen-speaker-follow-up'
import { rememberFeedVoice, requestSpeakerCorrection, resetVoiceMemory } from './speaker-voice-memory'

function pipelineHost() {
  const lines: TranscriptLine[] = []
  const host: Record<string, unknown> = {}
  host.linesRef = { current: lines }
  host.setLines = (next: TranscriptLine[]) => {
    lines.splice(0, lines.length, ...next)
    ;(host.linesRef as { current: TranscriptLine[] }).current = lines
  }
  host.themRunRef = { current: '' }
  host.repeatRunRef = { current: { key: '', speaker: '', count: 0 } }
  host.provisionalRef = { current: null }
  host.onQRef = { current: undefined }
  host.cloudSttFinalizingRef = { current: false }
  host.cloudSegmentLinesRef = { current: new Map() }
  host.sessionStartedAtRef = { current: undefined }
  host.liveNow = () => true
  return { host, lines, pipeline: createListenTranscriptPipeline(() => host) }
}

afterEach(() => {
  resetVoiceMemory()
})

describe('one-click voice correction', () => {
  it('returns false until a transcript pipeline is bound', async () => {
    vi.resetModules()
    const fresh = await import('./speaker-voice-memory')
    expect(fresh.requestSpeakerCorrection('Speaker 1', 'Nia Quill')).toBe(false)
  })

  it('renames every line of that voice and keeps the click over a later guess', () => {
    const { pipeline, lines } = pipelineHost()
    pipeline.commitLine('first point', 'them', 'Speaker 1')
    pipeline.commitLine('second point', 'them', 'Speaker 1')
    pipeline.commitLine('other voice', 'them', 'Orin Pell')
    expect(requestSpeakerCorrection('Speaker 1', 'Mute')).toBe(false)
    expect(requestSpeakerCorrection('Speaker 1', 'Nia Quill')).toBe(true)
    expect(lines.map((line) => line.name)).toEqual(['Nia Quill', 'Nia Quill', 'Orin Pell'])
    expect(lines[0]?.nameState).toBe('corrected-by-user')
    pipeline.commitLine('third point', 'them', 'Speaker 1')
    expect(lines.at(-1)?.name).toBe('Nia Quill')
  })

  it('rewrites a Speaker A line when that cluster receives its name', () => {
    const { pipeline, lines } = pipelineHost()
    pipeline.commitLine('first point', 'them', 'Speaker A')
    rememberFeedVoice({ name: 'Nia Quill', cluster: 'Speaker 1' })
    expect(lines[0]?.name).toBe('Nia Quill')
  })

  it('locks a click on Speaker A so a later automatic name stays on the click', () => {
    const { pipeline, lines } = pipelineHost()
    pipeline.commitLine('first point', 'them', 'Speaker A')
    expect(requestSpeakerCorrection('Speaker A', 'Orin Pell')).toBe(true)
    expect(lines[0]?.name).toBe('Orin Pell')
    expect(lines[0]?.nameState).toBe('corrected-by-user')
    rememberFeedVoice({ name: 'Nia Quill', cluster: 'Speaker 1' })
    pipeline.commitLine('second point', 'them', 'Nia Quill')
    expect(lines.map((line) => line.name)).toEqual(['Orin Pell', 'Orin Pell'])
  })

  it('keeps Speaker A attached to Speaker 2 when that cluster showed the letter', () => {
    const { pipeline, lines } = pipelineHost()
    rememberFeedVoice({ name: 'Speaker A', cluster: 'Speaker 2' })
    pipeline.commitLine('first point', 'them', 'Speaker A')
    pipeline.commitLine('other voice', 'them', 'Speaker 1')
    rememberFeedVoice({ name: 'Nia Quill', cluster: 'Speaker 1' })
    expect(lines.map((line) => line.name)).toEqual(['Speaker A', 'Nia Quill'])
    rememberFeedVoice({ name: 'Orin Pell', cluster: 'Speaker 2' })
    expect(lines.map((line) => line.name)).toEqual(['Orin Pell', 'Nia Quill'])
  })

  it('locks Speaker 2 when the user clicks the Speaker A face it showed', () => {
    const { pipeline, lines } = pipelineHost()
    rememberFeedVoice({ name: 'Speaker A', cluster: 'Speaker 2' })
    pipeline.commitLine('first point', 'them', 'Speaker A')
    expect(requestSpeakerCorrection('Speaker A', 'Orin Pell')).toBe(true)
    rememberFeedVoice({ name: 'Nia Quill', cluster: 'Speaker 2' })
    pipeline.commitLine('second point', 'them', 'Nia Quill')
    rememberFeedVoice({ name: 'Sera Voss', cluster: 'Speaker 1' })
    pipeline.commitLine('third point', 'them', 'Sera Voss')
    expect(lines.map((line) => line.name)).toEqual(['Orin Pell', 'Orin Pell', 'Sera Voss'])
  })

  it('remembers the letter face when a warming label settles on Speaker 2', async () => {
    const { pipeline, lines } = pipelineHost()
    pipeline.commitLine('first point', 'them', 'Speaker A')
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 5,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve({ name: 'Speaker 2', displayName: 'Speaker A' }),
      attach: () => undefined,
      drop: () => undefined
    })
    await Promise.resolve()
    await Promise.resolve()
    rememberFeedVoice({ name: 'Orin Pell', cluster: 'Speaker 2' })
    expect(lines[0]?.name).toBe('Orin Pell')
  })

  it('rewrites Speaker B when Speaker 2 is named and nothing else claimed that letter', () => {
    const { pipeline, lines } = pipelineHost()
    pipeline.commitLine('first point', 'them', 'Speaker B')
    pipeline.commitLine('other voice', 'them', 'Speaker A')
    rememberFeedVoice({ name: 'Nia Quill', cluster: 'Speaker 2' })
    expect(lines.map((line) => line.name)).toEqual(['Nia Quill', 'Speaker A'])
  })

  it('ignores an empty feed and does not replace a name with a letter or a notice', () => {
    const { pipeline, lines } = pipelineHost()
    pipeline.commitLine('first point', 'them', 'Nia Quill')
    rememberFeedVoice(null)
    rememberFeedVoice({ name: 'Nia Quill' })
    rememberFeedVoice({ cluster: 'Speaker 1' })
    rememberFeedVoice({ name: '   ', cluster: 'Speaker 1' })
    rememberFeedVoice({ name: 'Speaker A', cluster: 'Speaker 1' })
    rememberFeedVoice({ name: 'You', cluster: 'Speaker 1' })
    rememberFeedVoice({ name: 'Speaker separation is warming up', cluster: 'Speaker 1' })
    expect(lines.map((line) => line.name)).toEqual(['Nia Quill'])
    expect(requestSpeakerCorrection('Speaker A', 'Orin Pell')).toBe(true)
    pipeline.commitLine('second point', 'them', 'Speaker 1')
    expect(lines.map((line) => line.name)).toEqual(['Nia Quill', 'Orin Pell'])
  })

  it('clears the remembered voice when the meeting transcript is cleared', () => {
    const { pipeline, lines } = pipelineHost()
    pipeline.commitLine('first point', 'them', 'Speaker 1')
    expect(requestSpeakerCorrection('Speaker 1', 'Nia Quill')).toBe(true)
    pipeline.clear()
    expect(lines).toEqual([])
    pipeline.commitLine('next meeting', 'them', 'Speaker 1')
    expect(lines[0]?.name).toBe('Speaker 1')
  })
})

describe('stable anonymous letters', () => {
  it('keeps Speaker B after Speaker A binds, then rewrites every B line when B binds', () => {
    const { pipeline, lines } = pipelineHost()
    rememberFeedVoice({ name: 'Speaker A', cluster: 'Speaker 1' })
    rememberFeedVoice({ name: 'Speaker B', cluster: 'Speaker 2' })
    pipeline.commitLine('a one', 'them', 'Speaker A')
    pipeline.commitLine('b one', 'them', 'Speaker B')
    rememberFeedVoice({ name: 'Nia Quill', cluster: 'Speaker 1' })
    rememberFeedVoice({ name: 'Speaker A', cluster: 'Speaker 2' })
    pipeline.commitLine('b two', 'them', 'Speaker B')
    expect(lines.map((line) => line.name)).toEqual(['Nia Quill', 'Speaker B', 'Speaker B'])
    rememberFeedVoice({ name: 'Orin Pell', cluster: 'Speaker 2' })
    expect(lines.map((line) => line.name)).toEqual(['Nia Quill', 'Orin Pell', 'Orin Pell'])
  })

  it('leaves other voices alone when three voices bind out of order', () => {
    const { pipeline, lines } = pipelineHost()
    for (const [i, l] of ['A', 'B', 'C'].entries()) {
      rememberFeedVoice({ name: `Speaker ${l}`, cluster: `Speaker ${i + 1}` })
      pipeline.commitLine(`line ${l}`, 'them', `Speaker ${l}`)
    }
    rememberFeedVoice({ name: 'Cleo Vane', cluster: 'Speaker 3' })
    expect(lines.map((line) => line.name)).toEqual(['Speaker A', 'Speaker B', 'Cleo Vane'])
    rememberFeedVoice({ name: 'Nia Quill', cluster: 'Speaker 1' })
    expect(lines.map((line) => line.name)).toEqual(['Nia Quill', 'Speaker B', 'Cleo Vane'])
    rememberFeedVoice({ name: 'Orin Pell', cluster: 'Speaker 2' })
    expect(lines.map((line) => line.name)).toEqual(['Nia Quill', 'Orin Pell', 'Cleo Vane'])
  })
})

describe('letters belong to the first voice', () => {
  it('does not give Speaker A to a second voice and rewrites Speaker 1 lines on its name', () => {
    const { pipeline, lines } = pipelineHost()
    rememberFeedVoice({ name: 'Speaker A', cluster: 'Speaker 1' })
    pipeline.commitLine('first point', 'them', 'Speaker A')
    rememberFeedVoice({ name: 'Speaker A', cluster: 'Speaker 2' })
    rememberFeedVoice({ name: 'Nia Quill', cluster: 'Speaker 1' })
    expect(lines[0]?.name).toBe('Nia Quill')
  })
})
