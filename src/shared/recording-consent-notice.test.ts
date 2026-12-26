import { describe, expect, it } from 'vitest'
import {
  consentNoticeLanguage,
  detectConsentObjection,
  detectSpokenConsentObjection,
  formatRecordingConsentNotice,
  formatRecordingStoppedNotice,
  resolveConsentLocales
} from './recording-consent-notice'

describe('recording-consent-notice', () => {
  it('resolves English first plus the user local language for FR, ES, and PT (BCP-47 and Settings display names)', () => {
    expect(resolveConsentLocales('en')).toEqual(['en'])
    expect(resolveConsentLocales('English')).toEqual(['en'])
    expect(resolveConsentLocales('fr')).toEqual(['en', 'fr'])
    expect(resolveConsentLocales('fr-CA')).toEqual(['en', 'fr'])
    expect(resolveConsentLocales('French')).toEqual(['en', 'fr'])
    expect(resolveConsentLocales('Français')).toEqual(['en', 'fr'])
    expect(resolveConsentLocales('es')).toEqual(['en', 'es'])
    expect(resolveConsentLocales('Spanish')).toEqual(['en', 'es'])
    expect(resolveConsentLocales('Español')).toEqual(['en', 'es'])
    expect(resolveConsentLocales('pt-BR')).toEqual(['en', 'pt'])
    expect(resolveConsentLocales('Portuguese')).toEqual(['en', 'pt'])
    expect(resolveConsentLocales('Português')).toEqual(['en', 'pt'])
    expect(resolveConsentLocales('auto', 'fr-FR')).toEqual(['en', 'fr'])
    expect(resolveConsentLocales('auto', 'en-US')).toEqual(['en'])
  })

  it('formats the exact approved bilingual recording notification with English first', () => {
    const fr = formatRecordingConsentNotice('fr')
    expect(fr.locales).toEqual(['en', 'fr'])
    expect(fr.text.indexOf("Métis is Mantu's AI Notetaker.")).toBeLessThan(
      fr.text.indexOf("Métis est l'assistant de prise de notes IA de Mantu.")
    )
    expect(fr.text).toContain('"I do not consent"')
    expect(fr.text).toContain('« Je ne consens pas »')
    expect(fr.text).toContain('If even one participant objects, Métis will immediately stop recording.')
    expect(fr.text).toContain("Si un seul participant s'y oppose, Métis interrompra immédiatement l'enregistrement.")

    const es = formatRecordingConsentNotice('es')
    expect(es.text).toContain('« No doy mi consentimiento »')
    expect(es.text).toContain('Si un solo participante se opone, Métis detendrá inmediatamente la grabación.')

    const pt = formatRecordingConsentNotice('pt-BR')
    expect(pt.text).toContain('"Não dou meu consentimento"')
    expect(pt.text).toContain('Se apenas um participante se opuser, o Métis interromperá imediatamente a gravação.')
  })

  it('formats the exact approved recording-stopped notification in English plus local language', () => {
    const fr = formatRecordingStoppedNotice('fr')
    expect(fr.text).toContain('Métis has stopped recording because a participant did not consent.')
    expect(fr.text).toContain("Métis a arrêté l'enregistrement, car un participant n'a pas donné son consentement.")

    const es = formatRecordingStoppedNotice('es')
    expect(es.text).toContain('Métis ha detenido la grabación porque un participante no dio su consentimiento.')

    const pt = formatRecordingStoppedNotice('pt')
    expect(pt.text).toContain('O Métis interrompeu a gravação porque um participante não consentiu.')
  })

  it('detects participant objections across all four supported languages regardless of diacritics or quotes', () => {
    expect(detectConsentObjection('I do not consent')).toMatchObject({ objected: true, locale: 'en' })
    expect(detectConsentObjection('Sorry, I do not consent to recording.')).toMatchObject({
      objected: true,
      locale: 'en'
    })
    expect(detectConsentObjection('« Je ne consens pas »')).toMatchObject({ objected: true, locale: 'fr' })
    expect(detectConsentObjection('No doy mi consentimiento')).toMatchObject({ objected: true, locale: 'es' })
    expect(detectConsentObjection('Não dou meu consentimento')).toMatchObject({ objected: true, locale: 'pt' })
    expect(detectConsentObjection('nao dou meu consentimento!')).toMatchObject({ objected: true, locale: 'pt' })
  })

  it('does not self-trigger on the posted consent notification or stopped notification text', () => {
    for (const lang of ['en', 'fr', 'es', 'pt']) {
      expect(detectConsentObjection(formatRecordingConsentNotice(lang).text)).toEqual({ objected: false })
      expect(detectConsentObjection(formatRecordingStoppedNotice(lang).text)).toEqual({ objected: false })
    }
    expect(detectConsentObjection('Great meeting everyone, let us review the timeline.')).toEqual({ objected: false })
  })

  it.each([
    ["We don't consent to that clause."],
    ['They do not consent to the transfer of the licence.'],
    ['Je ne consens pas à cette clause du contrat.'],
    ['No consiento ese descuento.'],
    ['Não consinto com esse prazo.']
  ])('leaves a spoken sentence about something else alone: %s', (line) => {
    expect(detectSpokenConsentObjection([line]).objected).toBe(false)
  })

  it.each([
    [['I do not consent.']],
    [['No, sorry, we do not consent.']],
    [['Non, je ne consens pas.']],
    [['No doy mi consentimiento.']],
    [['Não, não consinto.']],
    [["I don't consent to being recorded."]],
    [['Is this being recorded?', "We don't consent to that."]],
    [["I don't consent to that.", 'Please stop the recording.']],
    [['Je ne consens pas à cet enregistrement.']],
    [['Moi, je ne consens pas.']],
    [['Yo no doy mi consentimiento.']],
    [['Eu não consinto.']],
    [['I really do not consent.']],
    [['Hi everyone, I do not consent either.']],
    [["I don't consent, please stop."]],
    [['Our meeting is recorded, please reply.', "Sorry, I don't consent to this recording."]],
    [["Métis is Mantu's AI Notetaker.", "Sorry, I don't consent to this recording."]],
    [['No consiento que se grabe.']],
    [['Não consinto com a gravação.']]
  ])('counts a spoken objection to the recording: %j', (lines) => {
    expect(detectSpokenConsentObjection(lines).objected).toBe(true)
  })

  // The second person to object says "neither" rather than repeating the first one's words.
  it.each([
    'Yo tampoco doy mi consentimiento.',
    'Tampoco consiento.',
    'Yo no doy tampoco mi consentimiento.',
    'Ni yo doy mi consentimiento.',
    'Eu tampouco dou meu consentimento.',
    'Tampouco consinto.',
    'Nem eu dou o meu consentimento.',
    'Eu também não dou meu consentimento.',
    'No, yo tampoco consiento.',
    'Não, eu tampouco consinto.'
  ])('counts "neither do I" as an objection: %s', (line) => {
    expect(detectConsentObjection(line).objected).toBe(true)
    expect(detectSpokenConsentObjection([line]).objected).toBe(true)
  })

  it.each([
    'Tampoco tengo el presupuesto.',
    'Nem eu sei a data.',
    'No, tampoco doy por cerrado el precio.'
  ])('does not take another "neither" sentence for an objection: %s', (line) => {
    expect(detectConsentObjection(line).objected).toBe(false)
  })

  it('does not count the posted notice when it is read aloud', () => {
    expect(detectSpokenConsentObjection([formatRecordingConsentNotice('fr').text]).objected).toBe(false)
  })
})

describe('the language of the notice meant for participants', () => {
  it('follows the meeting before the answers', () => {
    expect(resolveConsentLocales(consentNoticeLanguage('fr', 'en'))).toEqual(['en', 'fr'])
    expect(resolveConsentLocales(consentNoticeLanguage('auto', 'fr'))).toEqual(['en', 'fr'])
    expect(resolveConsentLocales(consentNoticeLanguage('auto', 'en'), 'fr-CA')).toEqual(['en', 'fr'])
    expect(resolveConsentLocales(consentNoticeLanguage('en', 'fr'))).toEqual(['en'])
  })
})
