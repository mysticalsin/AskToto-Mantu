import { describe, it, expect } from 'vitest'
import {
  detectLanguage,
  detectLanguages,
  LANGUAGE_NAMES,
  LANGUAGE_OPTIONS,
  WHISPER_LANGUAGE_TOKENS,
  APPLE_LOCALES
} from './lang-id'

describe('detectLanguage — script-based (unambiguous writing systems)', () => {
  it('detects each non-Latin script', () => {
    expect(detectLanguage('я не знаю, что это очень хорошо').lang).toBe('Russian')
    expect(detectLanguage('هذا جيد جدا شكرا لكم').lang).toBe('Arabic')
    expect(detectLanguage('这是一个很好的会议我们明天继续').lang).toBe('Chinese')
    expect(detectLanguage('これはとても良い会議ですね').lang).toBe('Japanese')
    expect(detectLanguage('이것은 아주 좋은 회의입니다').lang).toBe('Korean')
    expect(detectLanguage('यह बहुत अच्छी बैठक है').lang).toBe('Hindi')
    expect(detectLanguage('นี่คือการประชุมที่ดีมากขอบคุณครับ').lang).toBe('Thai')
    expect(detectLanguage('זה פגישה טובה מאוד תודה רבה').lang).toBe('Hebrew')
    expect(detectLanguage('αυτή είναι μια καλή συνάντηση').lang).toBe('Greek')
  })

  it('reads Japanese as Japanese even when kanji (Han) dominates, as long as kana is present', () => {
    expect(detectLanguage('会議は明日ですね、ありがとうございます').lang).toBe('Japanese')
  })
})

describe('detectLanguage — stopword-based (Latin scripts)', () => {
  it('detects each Latin-script language from a realistic transcript line', () => {
    expect(detectLanguage('então a gente vai ver isso com você, não é? vamos fechar o contrato').lang).toBe(
      'Portuguese'
    )
    expect(detectLanguage('entonces vamos a ver esto con usted, pero no es para hoy').lang).toBe('Spanish')
    expect(detectLanguage("alors nous allons voir ça avec vous, mais pas pour aujourd'hui").lang).toBe('French')
    expect(detectLanguage('so we are going to look at this with you, but not for today').lang).toBe('English')
    expect(detectLanguage('wir haben das nicht mit der neuen Version gemacht, aber das ist gut').lang).toBe('German')
    expect(detectLanguage('allora non è per oggi, ma possiamo vedere questo con il team').lang).toBe('Italian')
    expect(detectLanguage('we hebben dat niet met de nieuwe versie gedaan, maar het is ook goed').lang).toBe('Dutch')
    expect(detectLanguage('nie wiem czy to jest bardzo dobre, ale tak myślę').lang).toBe('Polish')
    expect(detectLanguage('evet bu çok iyi ama daha fazla zaman var mı bilmiyorum').lang).toBe('Turkish')
    expect(detectLanguage('jag är inte säker men vi kan titta på det tillsammans').lang).toBe('Swedish')
    expect(detectLanguage('ini tidak bisa untuk kami dan saya sudah ada waktu').lang).toBe('Indonesian')
  })

  it('discriminates Portuguese from Spanish on their distinctive function words', () => {
    expect(detectLanguage('não sei se você já falou com a gente sobre isso').lang).toBe('Portuguese')
    expect(detectLanguage('no sé si usted ya habló con nosotros pero es muy importante').lang).toBe('Spanish')
  })
})

describe('detectLanguage — conservative nulls (a wrong guess steers the ASR decoder)', () => {
  it('returns null on short, ambiguous, or gibberish text', () => {
    expect(detectLanguage('').lang).toBeNull()
    expect(detectLanguage('ok').lang).toBeNull()
    expect(detectLanguage('de que para').lang).toBeNull()
    expect(detectLanguage('xyzzy blorp fnord glarb').lang).toBeNull()
    expect(detectLanguage('12345 67890 !!!').lang).toBeNull()
  })

  it('requires at least two stopword hits — one shared word is not evidence', () => {
    expect(detectLanguage('contrato assinado ontem à tarde').lang).toBeNull()
  })
})

describe('detectLanguages — mid-utterance code-switch', () => {
  it('flags a window that contains two confident languages', () => {
    const mixed = detectLanguages(
      'então a gente vai ver isso com você, não é? so we are going to look at this with you, but not for today'
    )
    expect(mixed.mixed).toBe(true)
    expect(mixed.langs).toEqual(expect.arrayContaining(['Portuguese', 'English']))
  })

  it('is not mixed on a monoglot French line', () => {
    const one = detectLanguages("alors nous allons voir ça avec vous, mais pas pour aujourd'hui")
    expect(one.primary).toBe('French')
    expect(one.mixed).toBe(false)
  })
})

describe('LANGUAGE_NAMES contract — 60+ Whisper tokens, one list', () => {
  it('covers 60+ spoken languages', () => {
    expect(LANGUAGE_NAMES.length).toBeGreaterThanOrEqual(60)
  })

  it('every name lowercased is a valid Whisper language token', () => {
    for (const name of LANGUAGE_NAMES) {
      expect(WHISPER_LANGUAGE_TOKENS.has(name.toLowerCase()), name).toBe(true)
    }
  })

  it('Settings and Apple Speech consume the same list (no parallel copies)', () => {
    expect(LANGUAGE_OPTIONS).toBe(LANGUAGE_NAMES)
    for (const name of LANGUAGE_NAMES) {
      expect(APPLE_LOCALES[name], name).toMatch(/^[a-z]{2,3}-[A-Z]{2}$/)
    }
  })
})

describe('detectLanguage: near-neighbour discriminators', () => {
  it('reads ordinary Portuguese as Portuguese, never Galician', () => {
    expect(detectLanguage('A Maria vai apresentar o roteiro do projeto no dia doze de março').lang).toBe('Portuguese')
    expect(detectLanguage('Nós precisamos revisar o relatório que a equipe enviou para o cliente').lang).toBe(
      'Portuguese'
    )
    expect(detectLanguage('O contrato custa muito e a migração foi para o próximo mês').lang).toBe('Portuguese')
  })

  it('reads ordinary Spanish as Spanish, never Catalan or Galician', () => {
    expect(detectLanguage('Tenemos que revisar el informe del cuarto trimestre antes del viernes').lang).toBe('Spanish')
    expect(detectLanguage('La migración cuesta mucho y el equipo no tiene tiempo').lang).toBe('Spanish')
    expect(detectLanguage('Es un buen plan para la reunión de mañana').lang).toBe('Spanish')
  })

  it('still identifies real Galician and real Catalan from their distinctive words', () => {
    expect(detectLanguage('Non temos unha resposta e moi pouco tempo tamén').lang).toBe('Galician')
    expect(detectLanguage('Els clients tenen molt interès però també volen això amb temps').lang).toBe('Catalan')
  })
})

describe('detectLanguages: candidate restriction', () => {
  const pt = 'Nós precisamos revisar o relatório que a equipe enviou para o cliente'

  it('only ever returns a language the user speaks when candidates are given', () => {
    const galician = detectLanguage('Non temos unha resposta e moi pouco tempo tamén', {
      candidates: ['Portuguese', 'English']
    })
    expect(galician.lang).not.toBe('Galician')
    expect(detectLanguages(pt, { candidates: ['English', 'French'] }).langs).not.toContain('Portuguese')
  })

  it('is a no-op for an empty or absent candidate list', () => {
    expect(detectLanguage(pt, { candidates: [] }).lang).toBe('Portuguese')
    expect(detectLanguage(pt).lang).toBe('Portuguese')
  })

  it('matches candidate names case-insensitively and keeps a candidate that wins', () => {
    expect(detectLanguage(pt, { candidates: ['portuguese', 'ENGLISH'] }).lang).toBe('Portuguese')
  })
})

describe('detectLanguages: expanded EN/FR/PT/ES coverage and strong switch confidence', () => {
  it('identifies short realistic meeting utterances that rely on common prepositions and verbs', () => {
    expect(detectLanguage('Send the proposal before Monday morning from Paris.').lang).toBe('English')
    expect(detectLanguage('Tailspinergy veut un point sur la migration vendredi.').lang).toBe('French')
    expect(detectLanguage('A equipe precisa revisar tudo antes de amanhã.').lang).toBe('Portuguese')
    expect(detectLanguage('Nuestro equipo tiene que revisar cada entrega mañana.').lang).toBe('Spanish')
  })

  it('marks an unmistakable single-language switch window as strong, but leaves thin detections non-strong', () => {
    const clearFr = detectLanguages('Nous devons revoir le pipeline du quatrième trimestre avec vous avant vendredi.')
    expect(clearFr.primary).toBe('French')
    expect(clearFr.strong).toBe(true)

    const clearPt = detectLanguages('A equipe vai apresentar o roteiro do projeto às 10 e meia.')
    expect(clearPt.primary).toBe('Portuguese')
    expect(clearPt.strong).toBe(true)

    const thin = detectLanguages('de la migration')
    expect(thin.strong).toBe(false)
  })

  it('keeps Portuguese and French when the words are also used in Spanish', () => {
    const portuguese = 'Esta é a nossa reunião de hoje, todos estão aqui desde cedo.'
    expect(detectLanguage(portuguese).lang).toBe('Portuguese')
    expect(detectLanguages(portuguese).mixed).toBe(false)
    const french = detectLanguages('Son équipe présente le projet avec nous.')
    expect(french.primary).toBe('French')
    expect(french.mixed).toBe(false)
  })

  it('keeps everyday spoken French with "on", "il", "non", "en", "bien", and Franglais loanwords strictly French', () => {
    const frenchMeetingLines = [
      'On va voir le client et on fait la démo demain matin.',
      'On a dit qu on lançait le projet lundi et on envoie le devis.',
      'Il faut qu il vienne en réunion demain, non, bien sûr.',
      'Non, non, on ne peut pas faire ça en deux jours.',
      'On partage la roadmap et le pricing sur Teams vendredi.',
      'Okay thanks pour le suivi, on se parle demain matin.'
    ]
    for (const line of frenchMeetingLines) {
      const detected = detectLanguages(line)
      expect(detected.primary, line).toBe('French')
      expect(detected.mixed, line).toBe(false)
    }
  })
})
