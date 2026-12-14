import { describe, expect, it } from 'vitest'
import { microsoftSignInErrorLine } from './lib/microsoft-account'
import { containsMarkdownTable, parseActionItems, parseQaEntries } from './components/recap-section-parser'
import { rowStatus } from './components/history/hydration'
import { isPlausibleOcrPersonName } from '@shared/speaker-screen-names'
import { meetingStatusBadgeLabel, readRecapStatus } from '@shared/recap-status'
import { stepStickyDecodedLanguage } from './lib/listen-language-probe'
import { detectCommitment } from '@shared/live-coach/commitments'
import type { TranscriptLine } from '@shared/transcript-line'

describe('Beta feedback regressions (MET-001..MET-027)', () => {
  it('MET-001: explains unauthorized Entra / AADSTS50105 errors with a clear next step', () => {
    const msg = microsoftSignInErrorLine('AADSTS50105: Your administrator has configured the application Metis to block users unless they are specifically granted access.', 'mantu.com')
    expect(msg).toMatch(/isn't authorized for Métis/i)
    expect(msg).toMatch(/IT admin|Mantu AI/i)
  })

  it('MET-018: parses GFM markdown tables cleanly in Key Q&A, Action Items, and Default sections', () => {
    const qaTable = [
      '| Question | Réponse donnée |',
      '| --- | --- |',
      '| Quel est le budget Q4 ? | 120 k€ validés avec Amaris. |',
      '| Qui valide le contrat ? | En suspens |'
    ].join('\n')
    expect(containsMarkdownTable(qaTable)).toBe(true)
    const qa = parseQaEntries(qaTable)
    expect(qa).toHaveLength(2)
    expect(qa[0]).toMatchObject({ kind: 'qa', question: 'Quel est le budget Q4 ?', answer: '120 k€ validés avec Amaris.', unresolved: false })
    expect(qa[1]).toMatchObject({ kind: 'qa', question: 'Qui valide le contrat ?', unresolved: true })

    const actionTable = [
      '| # | Tâche | Responsable | Échéance | Priorité |',
      '| --- | --- | --- | --- | --- |',
      '| 1 | Envoyer la proposition tarifaire | Sarah Poncet | Vendredi | Haute |',
      '| 2 | Planifier la démo client | Benjamin | Lundi | Moyenne |'
    ].join('\n')
    const items = parseActionItems(actionTable)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ task: 'Envoyer la proposition tarifaire (Haute)', owner: 'Sarah Poncet', due: 'Vendredi' })
    expect(items[1]).toMatchObject({ task: 'Planifier la démo client (Moyenne)', owner: 'Benjamin', due: 'Lundi' })
  })

  it('MET-021: rejects OCR noise # X¥Wp tsp Part of PONCET Sarah, Part of, and Descend', () => {
    expect(isPlausibleOcrPersonName('# X¥Wp tsp Part of PONCET Sarah')).toBe(false)
    expect(isPlausibleOcrPersonName('# X¥Wp tsp')).toBe(false)
    expect(isPlausibleOcrPersonName('Part of')).toBe(false)
    expect(isPlausibleOcrPersonName('Descend', 1)).toBe(false)
    expect(isPlausibleOcrPersonName('PONCET Sarah')).toBe(true)
  })

  it('MET-022: holds a confirmed French session pin across noisy English mic misreads', () => {
    const state = {
      asrLanguage: 'auto',
      pinned: true,
      pinnedLang: 'fr',
      windowCount: 4,
      switchRun: null as { lang: string; count: number; stray?: number; strayLang?: string } | null
    }
    const w1 = stepStickyDecodedLanguage({
      ...state,
      partial: false,
      text: "Well you know what I'll tell you what guys this is how we do it"
    })
    expect(w1.pinnedLang).toBe('fr')
    expect(w1.changed).toBe(false)
    const w2 = stepStickyDecodedLanguage({
      ...state,
      windowCount: w1.windowCount,
      switchRun: w1.switchRun,
      partial: false,
      text: 'It is because of the way you do it every single week in the meeting'
    })
    expect(w2.pinnedLang).toBe('fr')
    expect(w2.changed).toBe(false)
  })

  it('MET-026: exposes localized muted status badges for no_consent meetings in History', () => {
    expect(readRecapStatus('no_consent')).toBe('no_consent')
    expect(meetingStatusBadgeLabel('no_consent', 'en-US')).toBe('Not recorded · A participant did not consent')
    expect(meetingStatusBadgeLabel('no_consent', 'fr-FR')).toBe("Non enregistré · Un participant n'a pas consenti")
    const chip = rowStatus({ recapStatus: 'no_consent' }, undefined)
    expect(chip).not.toBeNull()
    expect(chip?.tone).toBe('muted')
  })

  it('MET-020: filters Benjamin real French fragments while keeping genuine actionable commitments with named owners', () => {
    const mk = (speaker: 'you' | 'them', text: string, name?: string) =>
      ({ speaker, text, t: 1_700_000_000_000, ...(name ? { name } : {}) }) as TranscriptLine
    expect(detectCommitment(mk('them', 'Ce que je vous partage.', 'Sarah Poncet'))).toBeNull()
    expect(
      detectCommitment(
        mk('you', "Juste pour ça, je vais leur dire que j'avais fait des accès à moi, mais je vais leur envoyer un message en leur disant c'est")
      )
    ).toBeNull()
    expect(detectCommitment(mk('you', 'Je vais faire la licence, etc.'))).toBeNull()
    expect(detectCommitment(mk('you', 'Je vais leur envoyer un message for.'))).toBeNull()

    const real = detectCommitment(
      mk('them', 'Je vais faire un point avec Eliana au niveau de toutes les factures qui sont encore en cours.', 'Sarah Poncet')
    )
    expect(real).toMatchObject({
      by: 'them',
      ownerName: 'Sarah Poncet'
    })
    expect(real?.text).toContain('point avec Eliana')
  })
})
