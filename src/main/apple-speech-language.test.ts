import { beforeEach, describe, expect, it } from 'vitest'
import {
  appleSpeechLocaleForWindow,
  noteAppleSpeechTranscript,
  resetAppleSpeechLanguage
} from './apple-speech-language'

const pt = 'a gente vai ver isso com você, não é, para o contrato'
const en = 'we are going to talk about the budget and the plan for the team'
const uncertain = 'alpha bravo charlie delta echo foxtrot golf hotel'

describe('Apple Speech session language', () => {
  beforeEach(() => resetAppleSpeechLanguage())

  it('keeps the system locale until auto has heard the language twice', () => {
    expect(appleSpeechLocaleForWindow('auto')).toBeUndefined()
    noteAppleSpeechTranscript('auto', pt)
    expect(appleSpeechLocaleForWindow('auto')).toBeUndefined()
    noteAppleSpeechTranscript('auto', pt)
    expect(appleSpeechLocaleForWindow('auto')).toBe('pt-BR')
  })

  it('adapts after a sustained switch and does not drop the pending switch on an uncertain window', () => {
    noteAppleSpeechTranscript('auto', pt)
    noteAppleSpeechTranscript('auto', pt)
    noteAppleSpeechTranscript('auto', en)
    noteAppleSpeechTranscript('auto', uncertain)
    expect(appleSpeechLocaleForWindow('auto')).toBe('pt-BR')
    noteAppleSpeechTranscript('auto', en)
    expect(appleSpeechLocaleForWindow('auto')).toBe('en-US')
  })

  it('an explicit Settings language stays put', () => {
    noteAppleSpeechTranscript('Portuguese', en)
    noteAppleSpeechTranscript('Portuguese', en)
    expect(appleSpeechLocaleForWindow('Portuguese')).toBe('pt-BR')
  })

  it('a new Listen drops the previous meeting language', () => {
    noteAppleSpeechTranscript('auto', pt)
    noteAppleSpeechTranscript('auto', pt)
    resetAppleSpeechLanguage()
    expect(appleSpeechLocaleForWindow('auto')).toBeUndefined()
  })
})
