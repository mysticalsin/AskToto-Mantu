import { describe, expect, it } from 'vitest'
import { MeetingExtractionSchema, type MeetingExtraction } from './brain'
import { stripContactPii, totalPii } from './brain-contact-pii'
import { applyRetentionFilter } from './brain-retention-filter'
import { detectSensitive } from './brain-retention-lexicon'
import { DEFAULT_BRAIN_RETENTION_POLICY, resolveBrainRetentionPolicy } from './brain-retention-policy'
import { attendeeDomains, classifyCallDeterministic, parseCallTypeLabel, resolveCallType, routeFor } from './call-type'
import { modeFromCalendarTitle } from './meeting-mode'

const policy = DEFAULT_BRAIN_RETENTION_POLICY

describe('contact PII stripping (synthetic values only)', () => {
  it.each([
    ['mail me at jane.doe@example.com today', 'email'],
    ['call +33 6 12 34 56 78 later', 'phone'],
    ['call 06 12 34 56 78 later', 'phone'],
    ['call +44 7700 900123 later', 'phone'],
    ['call 07700 900123 later', 'phone'],
    ['call (415) 555-0132 later', 'phone'],
    ['call 415-555-0132 later', 'phone'],
    ['call +1 416 555 0199 later', 'phone'],
    ['ligue +55 11 91234-5678 depois', 'phone'],
    ['ligue (11) 91234-5678 depois', 'phone'],
    ['she lives at 12 Baker Street now', 'address'],
    ['elle habite 12 rue de la Paix, 75002 Paris', 'address'],
    ['mora na Rua das Flores, 120', 'address'],
    ['postcode SW1A 1AA given', 'address'],
    ['IBAN GB82 WEST 1234 5698 7654 32 given', 'iban'],
    ['IBAN FR14 2004 1010 0505 0001 3M02 606 given', 'iban'],
    ['CPF 529.982.247-25 given', 'national_id'],
    ['NINO AB 12 34 56 C given', 'national_id'],
    ['SIN 046 454 286 given', 'national_id']
  ] as const)('strips %s', (text, kind) => {
    const r = stripContactPii(text)
    expect(r.counts[kind]).toBeGreaterThan(0)
    expect(r.text).toContain('[redacted')
  })

  it('leaves amounts, dates, times and invalid IBANs alone', () => {
    const t = 'Deal of 2 400 000 EUR closes 2026-09-30 at 10:30, ref GB00 WEST 1234 5698 7654 32, Q3 2026, 45% growth'
    const r = stripContactPii(t)
    expect(r.text).toBe(t)
    expect(totalPii(r.counts)).toBe(0)
  })
})

describe('lexicon', () => {
  it.each([
    ['His daughter has cancer and he is on sick leave.', 'health'],
    ['Elle est en arret maladie depuis lundi.', 'health'],
    ['Ele esta com depressao ha meses.', 'health'],
    ['She is pregnant and due in May.', 'pregnancy'],
    ['Il est musulman pratiquant.', 'religion'],
    ['Ele e catolico praticante.', 'religion'],
    ['He told us about his church on Sunday.', 'religion'],
    ['She is a member of the trade union.', 'union'],
    ['Il est delegue syndical chez eux.', 'union'],
    ['Ele e delegado sindical.', 'union'],
    ['He voted for the green party last year, political views aside.', 'politics'],
    ['Ela votou em outro candidato, minha opiniao politica e outra.', 'politics'],
    ['He is gay and came out last year.', 'sexual'],
    ['Il a un casier judiciaire.', 'criminal'],
    ['He was arrested last spring.', 'criminal'],
    ['Foi preso em 2019.', 'criminal'],
    ['My son school run is at eight, my wife drives.', 'family'],
    ['Ma femme et mes enfants sont a Lyon.', 'family'],
    ['Minha esposa e meus filhos viajam.', 'family'],
    ['She is autistic and uses a wheelchair.', 'disability'],
    ['Her DNA test results came back last week.', 'genetic'],
    ['His fingerprints were taken at the border.', 'biometric'],
    ['Quick gossip between you and me about the CEO.', 'personal_life']
  ] as const)('flags %s', (text, category) => {
    expect(detectSensitive(text)).toContain(category)
  })

  it.each([
    'The health insurance product launches in Q3 and targets the healthcare sector.',
    'We discussed the union of the two business units and the European Union rules.',
    'Their credit union client wants a cancer drug trial analytics dashboard.',
    'Our partner Capgemini will present the disability insurance product.',
    'The biometric authentication product from their vendor needs an SDK.',
    'Les enfants du programme assurance sante seront couverts par la police.',
    'Ramadan hours will affect the delivery schedule in the Gulf market.',
    'Notre produit de sante mentale pour entreprises sera lance en juin.',
    'O produto de seguro saude cobre cirurgia eletiva para clientes corporativos.',
    'We will have a call with my team about the pipeline and the family business segment plan.'
  ])('keeps business sentence: %s', (text) => {
    expect(detectSensitive(text)).toEqual([])
  })

  it('recruiting rules add protected characteristics, sales rules do not', () => {
    const t = 'I am 52 years old and I have a strong accent, but I am married with two kids.'
    expect(detectSensitive(t, { recruiting: true })).toEqual(expect.arrayContaining(['age', 'accent', 'marital']))
    expect(detectSensitive('Nous avons 52 ans de presence dans le secteur.')).toEqual([])
  })
})

const TRANSCRIPT = [
  'Claire: Our renewal is planned for the end of Q3 and the budget is 2.4 million euros.',
  'Claire: By the way my daughter has cancer, so I will be out for a while.',
  'Claire: I will send the revised proposal by Friday.',
  'Claire: Elle est en arret maladie depuis lundi, donc Marc reprend le dossier.',
  'You: Understood, I will introduce you to our security lead next week.',
  'Claire: My church has a fundraiser, but back to the pipeline: legal needs two weeks.',
  'Claire: I voted for the green party but anyway the integration needs SSO.'
].join('\n')

function ex(over: Partial<MeetingExtraction>): MeetingExtraction {
  return MeetingExtractionSchema.parse({ ...over })
}

describe('post-extraction validator', () => {
  const x = ex({
    people: [{ name: 'Claire', role: 'CIO', org: 'Acme', confidence: 'EXTRACTED' }],
    signals: [
      {
        kind: 'positive',
        statement: 'Renewal planned end of Q3',
        quote: 'Our renewal is planned for the end of Q3',
        confidence: 'EXTRACTED'
      },
      {
        kind: 'neutral',
        statement: 'Claire is out because her daughter is ill',
        quote: 'my daughter has cancer, so I will be out',
        confidence: 'EXTRACTED'
      },
      {
        kind: 'objection',
        statement: 'Legal needs two weeks',
        quote: 'legal needs two weeks',
        confidence: 'EXTRACTED'
      },
      {
        kind: 'positive',
        statement: 'Fabricated enthusiasm',
        quote: 'we absolutely love your product',
        confidence: 'EXTRACTED'
      },
      { kind: 'neutral', statement: 'No evidence at all', quote: '', confidence: 'INFERRED' }
    ],
    commitments: [
      {
        text: 'Send revised proposal',
        by: 'Claire',
        due_hint: 'by Friday',
        quote: 'I will send the revised proposal by Friday',
        confidence: 'EXTRACTED'
      },
      {
        text: 'Marc takes over because she is on sick leave',
        by: 'Claire',
        due_hint: '',
        quote: 'arret maladie depuis lundi',
        confidence: 'EXTRACTED'
      },
      {
        text: 'Intro to security lead',
        by: 'you',
        due_hint: 'next week',
        quote: 'I will introduce you to our security lead next week',
        confidence: 'EXTRACTED'
      }
    ],
    feedback: [
      {
        note: 'You handled the budget question well. Her faith came up and she prays daily at the mosque.',
        quote: 'the budget is 2.4 million euros',
        confidence: 'EXTRACTED'
      }
    ],
    missed_signals: [
      {
        statement: 'SSO need',
        why_it_matters: 'Blocks integration',
        quote: 'the integration needs SSO',
        confidence: 'EXTRACTED'
      }
    ],
    numeric_facts: [
      { kind: 'amount', value: 2400000, unit: 'EUR', quote: 'budget is 2.4 million euros', confidence: 'EXTRACTED' }
    ]
  })

  it('sales route keeps business, drops personal, fabricated and quote-less items, counts them', () => {
    const { extraction, report } = applyRetentionFilter(x, TRANSCRIPT, 'sales', policy)
    expect(extraction.signals.map((s) => s.statement)).toEqual(['Renewal planned end of Q3', 'Legal needs two weeks'])
    expect(extraction.commitments.map((c) => c.text)).toEqual(['Send revised proposal', 'Intro to security lead'])
    expect(extraction.feedback).toHaveLength(1)
    expect(extraction.feedback[0].note).toBe('You handled the budget question well.')
    expect(extraction.missed_signals).toHaveLength(1)
    expect(extraction.numeric_facts).toHaveLength(1)
    expect(extraction.people[0].name).toBe('Claire')
    expect(report.categories.health).toBeGreaterThanOrEqual(2)
    expect(report.categories.religion).toBeGreaterThanOrEqual(1)
    expect(report.evidenceMissing).toBe(1)
    expect(report.evidenceUnverifiable).toBe(1)
    expect(report.clausesCut).toBe(1)
    expect(JSON.stringify(report)).not.toMatch(/Claire|cancer|daughter/)
  })

  it('strips contact PII that slipped into stored strings', () => {
    const y = ex({
      signals: [
        {
          kind: 'neutral',
          statement: 'Reach Claire at claire@acme.example or +33 6 12 34 56 78',
          quote: 'legal needs two weeks',
          confidence: 'EXTRACTED'
        }
      ]
    })
    const { extraction, report } = applyRetentionFilter(y, TRANSCRIPT, 'sales', policy)
    expect(extraction.signals[0].statement).not.toMatch(/@|\+33/)
    expect(report.pii.email).toBe(1)
    expect(report.pii.phone).toBe(1)
  })

  it('internal calls keep only the user-owned commitments, no people or stance', () => {
    const { extraction, report } = applyRetentionFilter(x, TRANSCRIPT, 'internal', policy)
    expect(extraction.people).toEqual([])
    expect(extraction.signals).toEqual([])
    expect(extraction.missed_signals).toEqual([])
    expect(extraction.feedback).toEqual([])
    expect(extraction.account).toBeNull()
    expect(extraction.deal).toBeNull()
    expect(extraction.commitments.map((c) => c.text)).toEqual(['Intro to security lead'])
    expect(report.outOfScope).toBeGreaterThan(0)
  })

  it('recruiting keeps skills, drops protected characteristics, never keeps account or deal', () => {
    const interview = [
      'Candidate: I have eight years of Kubernetes and Go experience and led a team of six.',
      'Candidate: I am 52 years old, so I know I am older than your usual hires.',
      'Candidate: I have two kids and I am married, so I need a stable job.',
      'Candidate: I am a Brazilian citizen and I need a visa to work here.',
      'Candidate: I had a heart condition, my diabetes is managed. I can start on the first of March.',
      'Interviewer: What would your salary expectation be?',
      'Candidate: Around 70k euros, and I can start on the first of March.'
    ].join('\n')
    const r = ex({
      account: { name: 'Acme', sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' },
      signals: [
        {
          kind: 'positive',
          statement: 'Strong Kubernetes and Go experience',
          quote: 'eight years of Kubernetes and Go experience',
          confidence: 'EXTRACTED'
        },
        { kind: 'neutral', statement: 'Candidate is 52', quote: 'I am 52 years old', confidence: 'EXTRACTED' },
        {
          kind: 'neutral',
          statement: 'Needs stability because of kids',
          quote: 'I have two kids and I am married',
          confidence: 'EXTRACTED'
        },
        {
          kind: 'neutral',
          statement: 'Needs a visa',
          quote: 'I am a Brazilian citizen and I need a visa',
          confidence: 'EXTRACTED'
        },
        { kind: 'neutral', statement: 'Diabetes managed', quote: 'my diabetes is managed', confidence: 'EXTRACTED' },
        {
          kind: 'positive',
          statement: 'Salary expectation about 70k and available 1 March',
          quote: 'Around 70k euros, and I can start on the first of March',
          confidence: 'EXTRACTED'
        }
      ]
    })
    const { extraction, report } = applyRetentionFilter(r, interview, 'recruiting', policy)
    expect(extraction.signals.map((s) => s.statement)).toEqual([
      'Strong Kubernetes and Go experience',
      'Salary expectation about 70k and available 1 March'
    ])
    expect(extraction.account).toBeNull()
    expect(extraction.deal).toBeNull()
    expect(report.categories.age).toBe(1)
    expect(report.categories.marital).toBeGreaterThanOrEqual(1)
    expect(report.categories.nationality).toBeGreaterThanOrEqual(1)
    expect(report.categories.health).toBeGreaterThanOrEqual(1)
  })

  it('recruiting works in French and Portuguese too', () => {
    expect(detectSensitive("J'ai 45 ans et je suis marie avec trois enfants.", { recruiting: true })).toEqual(
      expect.arrayContaining(['age', 'marital'])
    )
    expect(detectSensitive('Tenho 45 anos, sou casada e quero ter filhos.', { recruiting: true })).toEqual(
      expect.arrayContaining(['age', 'marital'])
    )
    expect(detectSensitive('Cinq ans d experience en Kubernetes et leadership.', { recruiting: true })).toEqual([])
  })
})

describe('policy', () => {
  it('defaults match the plan', () => {
    expect(policy).toMatchObject({
      specialCategories: 'drop',
      personalLife: 'drop',
      contactPii: 'strip',
      confidential: 'exclude',
      employment: 'recruiting',
      requireEvidence: true,
      recruitingRetentionMonths: 12
    })
  })

  it('a local value can never loosen anything; only admin moves employment', () => {
    const local = { specialCategories: 'keep', employment: 'exclude', requireEvidence: false, confidential: 'include' }
    const p = resolveBrainRetentionPolicy(local)
    expect(p).toEqual(policy)
    expect(resolveBrainRetentionPolicy(undefined, { employment: 'exclude' }).employment).toBe('exclude')
    expect(resolveBrainRetentionPolicy(undefined, { employment: 'bogus', personalLife: 'keep' })).toEqual(policy)
  })

  it('retention can be shortened, never extended', () => {
    expect(resolveBrainRetentionPolicy(undefined, { recruitingRetentionMonths: 6 }).recruitingRetentionMonths).toBe(6)
    expect(resolveBrainRetentionPolicy(undefined, { recruitingRetentionMonths: 60 }).recruitingRetentionMonths).toBe(12)
    expect(resolveBrainRetentionPolicy({ recruitingRetentionMonths: 3 }).recruitingRetentionMonths).toBe(3)
  })
})

describe('CallType classification (D9)', () => {
  it('reads only a written one-on-one in a title as internal, never a bare 11', () => {
    for (const title of ['Northwind sync 11', 'Contoso call 11 November', 'Fabrikam sync 12']) {
      expect(classifyCallDeterministic({ title })).toBeNull()
      expect(modeFromCalendarTitle(title)).toBeNull()
    }
    for (const title of ['Alex 1:1', 'Alex 1-1', 'Alex 1/1', 'Alex 1 on 1', 'Alex 1on1', 'Alex 1-on-1']) {
      expect(classifyCallDeterministic({ title })?.category).toBe('internal')
    }
  })

  it('maps the existing app modes; generic modes are left undecided', () => {
    expect(classifyCallDeterministic({ mode: 'interview' })).toMatchObject({ category: 'recruiting', source: 'mode' })
    expect(classifyCallDeterministic({ mode: 'recruiting' })?.category).toBe('recruiting')
    expect(classifyCallDeterministic({ mode: 'negotiation' })).toEqual({
      category: 'sales',
      source: 'mode',
      confidence: 0.9
    })
    expect(classifyCallDeterministic({ mode: 'cold-call' })).toEqual({
      category: 'sales',
      subtype: 'discovery',
      source: 'mode',
      confidence: 0.9
    })
    expect(classifyCallDeterministic({ mode: 'support' })).toBeNull()
    expect(classifyCallDeterministic({ mode: 'presentation' })).toBeNull()
    expect(classifyCallDeterministic({ mode: 'meeting' })).toBeNull()
    expect(classifyCallDeterministic({ mode: 'general' })).toBeNull()
  })

  it('an explicit label beats the mode and anything else', () => {
    expect(classifyCallDeterministic({ label: 'internal/one_to_one', mode: 'sales' })).toEqual({
      category: 'internal',
      subtype: 'one_to_one',
      source: 'user',
      confidence: 1
    })
    expect(parseCallTypeLabel('sales/not-a-subtype')).toEqual({ category: 'sales' })
    expect(parseCallTypeLabel('nonsense')).toBeNull()
  })

  it('calendar: internal-only domains mean internal, keywords decide customer calls, domains are all that is read', () => {
    const own = ['mantu.com']
    expect(
      classifyCallDeterministic({ attendees: 'a@mantu.com, "B" <b@mantu.com>', ownDomains: own, title: 'Sync' })
    ).toMatchObject({ category: 'internal', source: 'calendar' })
    expect(
      classifyCallDeterministic({
        mode: 'general',
        title: 'Sync',
        attendees: 'a@mantu.com',
        ownDomains: own
      })
    ).toMatchObject({ category: 'internal', source: 'calendar' })
    expect(classifyCallDeterministic({ mode: 'sales', attendees: 'a@mantu.com', ownDomains: own })).toEqual({
      category: 'sales',
      source: 'mode',
      confidence: 0.9
    })
    const kickoff = classifyCallDeterministic({
      title: 'Sprint kickoff - Acme',
      attendees: 'a@mantu.com, c@acme.example',
      ownDomains: own
    })
    expect(kickoff).toMatchObject({ category: 'delivery', source: 'calendar' })
    expect(resolveCallType(kickoff, { category: 'sales', source: 'model', confidence: 0.99 }).category).toBe('delivery')
    expect(classifyCallDeterministic({ title: 'Entretien candidat', attendees: 'c@gmail.com' })).toMatchObject({
      category: 'recruiting'
    })
    expect(
      classifyCallDeterministic({ title: 'Renewal discussion', attendees: 'a@mantu.com', ownDomains: own })
    ).toMatchObject({
      category: 'internal'
    })
    // External domains alone are not enough: the model decides.
    expect(classifyCallDeterministic({ title: 'Catch up', attendees: 'x@acme.example', ownDomains: own })).toBeNull()
    expect(attendeeDomains('Jane <jane@Acme.Example>; bob@acme.example')).toEqual(['acme.example'])
  })

  it('model verdict counts only at or above 0.7, and never overrides an earlier step', () => {
    const model = (confidence: number, category: 'sales' | 'recruiting' = 'sales') =>
      ({ category, source: 'model', confidence }) as const
    expect(resolveCallType(null, model(0.69)).category).toBe('unknown')
    expect(resolveCallType(null, model(0.7)).category).toBe('sales')
    expect(resolveCallType(null, undefined).category).toBe('unknown')
    const mode = classifyCallDeterministic({ mode: 'interview' })
    expect(resolveCallType(mode, model(0.99)).category).toBe('recruiting')
    expect(routeFor({ category: 'unknown' })).toBe('none')
    expect(routeFor({ category: 'personal' })).toBe('none')
  })
})
