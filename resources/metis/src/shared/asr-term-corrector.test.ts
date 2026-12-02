import { describe, expect, it } from 'vitest'
import { applyTermCorrector, BUILTIN_TERMS, compileTermCorrector } from './asr-term-corrector'

const fix = (text: string, extra: string[] = []): string => applyTermCorrector(compileTermCorrector(extra), text)

describe('asr term corrector — built-in product and company terms', () => {
  it('ships the Métis, Mantu, Azure DevOps and LATAM terms', () => {
    expect(BUILTIN_TERMS).toEqual(expect.arrayContaining(['Métis', 'Mantu', 'Azure DevOps', 'LATAM']))
  })

  it('repairs a trailing-letter slip and a lost accent', () => {
    expect(fix('We signed with Mantue on Friday.')).toBe('We signed with Mantu on Friday.')
    expect(fix('Le roteiro do Metis foi aprovado.')).toBe('Le roteiro do Métis foi aprovado.')
  })

  it('repairs the stable whole-word misses Matus and Pythme and leaves ordinary words', () => {
    expect(fix('Matus keeps the notes.')).toBe('Métis keeps the notes.')
    expect(fix('le Pythme de déploiement')).toBe('le pipeline de déploiement')
    expect(fix('the man who owns the shop')).toBe('the man who owns the shop')
    expect(fix('The project status is green.')).toBe('The project status is green.')
    expect(fix('le Pythme vers Azur e DVOps')).toBe('le pipeline vers Azure DevOps')
  })

  it('rejoins a term that the recognizer split or mis-spaced', () => {
    expect(fix('The migration to Azure Dev OPS costs money.')).toBe('The migration to Azure DevOps costs money.')
    expect(fix('A migração para o Azur e DVOps custa caro.')).toBe('A migração para o Azure DevOps custa caro.')
    expect(fix('We use azure dev ops daily.')).toBe('We use Azure DevOps daily.')
  })

  it('normalises acronym casing', () => {
    expect(fix('The Latam pipeline is late.')).toBe('The LATAM pipeline is late.')
  })

  it('keeps punctuation around the corrected term and never joins across it', () => {
    expect(fix('Ask Mantue, then Azure. Dev Ops is separate.')).toBe('Ask Mantu, then Azure. Dev Ops is separate.')
  })
})

describe('asr term corrector — meeting and customer names', () => {
  it('fixes a near miss of a supplied name within the edit threshold', () => {
    expect(fix('Maridu Pont will present the roadmap.', ['Marie Dupont'])).toBe(
      'Marie Dupont will present the roadmap.'
    )
    expect(fix('Jeanluc Morau joined late.', ['Jean-Luc Moreau'])).toBe('Jean-Luc Moreau joined late.')
    expect(fix('Jean Luc Moreau joined late.', ['Jean-Luc Moreau'])).toBe('Jean-Luc Moreau joined late.')
  })

  it('leaves a name that is too far away alone', () => {
    expect(fix('Marido Ponto will present.', ['Marie Dupont'])).toBe('Marido Ponto will present.')
    expect(fix('Maria Silva will present.', ['Marie Dupont'])).toBe('Maria Silva will present.')
  })
})

describe('asr term corrector — never changes ordinary words', () => {
  it.each([
    'We mantle the plan at ten.',
    'The mantua dress is old.',
    'La dame est partie hier.',
    'A metric is not a metier.',
    'Mantle and Mantra are different words.',
    'We can pipeline the latte order.',
    'The dust settled and the devs left.'
  ])('leaves %s unchanged', (text) => {
    expect(fix(text, ['Marie Dupont'])).toBe(text)
  })

  it('does not fuzzy-match a lowercase word against a proper noun', () => {
    expect(fix('we should mantu the thing', [])).toBe('we should Mantu the thing') // exact folded match is allowed
    expect(fix('we should mantue the thing', [])).toBe('we should mantue the thing') // fuzzy needs a capitalised token
  })

  it('ignores supplied terms shorter than four letters and empty input', () => {
    expect(fix('Bob and Liz met Tim.', ['Bob', 'Liz', 'Tim'])).toBe('Bob and Liz met Tim.')
    expect(fix('', ['Marie Dupont'])).toBe('')
    expect(fix('hello', [])).toBe('hello')
  })

  it('is idempotent', () => {
    const once = fix('Mantue uses Azure Dev OPS in Latam.')
    expect(fix(once)).toBe(once)
  })

  it('repairs four-token splits, phonetic vowel/double-letter slips, and preserves existing accents', () => {
    expect(fix('La migration vers Azure Dev au PS coûte cher.')).toBe('La migration vers Azure DevOps coûte cher.')
    expect(fix('O pipeline do Azure D Eve Ops falhou.')).toBe('O pipeline do Azure DevOps falhou.')
    expect(fix('El tablero de azure de Vox de Mantu.')).toBe('El tablero de Azure DevOps de Mantu.')
    expect(fix('Tailspin Energy veut un point vendredi.', ['Tailspinergy'])).toBe(
      'Tailspinergy veut un point vendredi.'
    )
    expect(fix('Priya from Woodgrve wants the rollout.', ['Woodgrove'])).toBe('Priya from Woodgrove wants the rollout.')
    // Unaccented duplicate before accented spelling must never strip an existing accent from the transcript.
    expect(fix('Jean-Luc y Sofía revisarán la propuesta.', ['Sofia', 'Sofía'])).toBe(
      'Jean-Luc y Sofía revisarán la propuesta.'
    )
    expect(fix('Jean-Luc y Sofía revisarán la propuesta.', ['Sofia'])).toBe(
      'Jean-Luc y Sofía revisarán la propuesta.'
    )
    // All-caps acronyms still normalise stray ASR accents ("Látam" -> "LATAM").
    expect(fix('O projeto Látam da Contoso depende da aprovação.', ['Contoso'])).toBe(
      'O projeto LATAM da Contoso depende da aprovação.'
    )
  })

  it('never swallows a leading or trailing article, preposition, or possessive adjacent to a term', () => {
    expect(fix('Our Fabrikam pipeline for Northwind failed.', ['Northwind'])).toBe(
      'Our Fabrikam pipeline for Northwind failed.'
    )
    expect(fix('A equipe da Contoso vai apresentar para a Fabrikam.', ['Fabrikam'])).toBe(
      'A equipe da Contoso vai apresentar para a Fabrikam.'
    )
    expect(fix('A Tailspin quer migrar o Woodgrove para o Northwind.', ['Tailspin', 'Woodgrove'])).toBe(
      'A Tailspin quer migrar o Woodgrove para o Northwind.'
    )
  })

  it('does not rewrite ordinary lowercase words that only match a name phonetically', () => {
    expect(fix('a holy day', ['Holly'])).toBe('a holy day')
    expect(fix('a rosy outlook', ['Rossi'])).toBe('a rosy outlook')
    expect(fix('na costa do Brasil', ['Kosta'])).toBe('na costa do Brasil')
    expect(fix('Holly joined', ['Holly'])).toBe('Holly joined')
  })
})
