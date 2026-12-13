import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  AccountEntitySchema,
  BandSchema,
  BrainIndexSchema,
  ConfidenceSchema,
  DealEntitySchema,
  PersonEntitySchema,
  ProvenanceStateSchema,
  SectorSchema,
  type AccountEntity,
  type BrainGraph,
  type BrainRead,
  type DealEntity,
  type PersonEntity
} from '@shared/brain'
import { excludeConfidentialFromEntity } from '../brain/context-retention'
import { buildOntologyPayloadFromBrain } from '../brain/ontology-engine'

const SECTORS = SectorSchema.options
const BANDS = BandSchema.options
const CONFIDENCES = ConfidenceSchema.options
const PROV_STATES = ProvenanceStateSchema.options
const VELOCITY_SIGNALS = ['hard-calendar-gate', 'soft-organizational-gate', 'no-hard-date-found'] as const

const slugTokenArb = fc.stringMatching(/^[a-z][a-z0-9-]{2,14}$/)
const dateArb = fc
  .tuple(fc.integer({ min: 2024, max: 2027 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }))
  .map(([y, m, d]) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`)

const publicFileArb = fc.integer({ min: 1, max: 40 }).map((n) => `public-meeting-${n}.md`)
const secretFileArb = fc.integer({ min: 1, max: 40 }).map((n) => `confidential-meeting-${n}.md`)

function makeMeetingFilePoolArb() {
  return fc.record({
    publicFiles: fc.uniqueArray(publicFileArb, { minLength: 1, maxLength: 4 }),
    secretFiles: fc.uniqueArray(secretFileArb, { minLength: 1, maxLength: 4 })
  })
}

function makeSupersededArb<T>(valueArb: fc.Arbitrary<T>, files: readonly string[]) {
  return fc.array(
    fc.record({
      value: valueArb,
      date: dateArb,
      source_file: fc.constantFrom(...files),
      confidence: fc.constantFrom(...CONFIDENCES)
    }),
    { maxLength: 5 }
  )
}

function makeProvenantArb<T>(valueArb: fc.Arbitrary<T>, files: readonly string[]) {
  return fc.record({
    value: valueArb,
    source_file: fc.constantFrom(...files),
    date: dateArb,
    confidence: fc.constantFrom(...CONFIDENCES),
    state: fc.constantFrom(...PROV_STATES),
    superseded: makeSupersededArb(valueArb, files)
  })
}

function makeDealArb(
  publicFiles: readonly string[],
  secretFiles: readonly string[],
  mode: 'secret-only' | 'mixed'
): fc.Arbitrary<DealEntity> {
  const allFiles = mode === 'secret-only' ? [...secretFiles] : [...publicFiles, ...secretFiles]
  const meetingFilesArb =
    mode === 'secret-only'
      ? fc.uniqueArray(fc.constantFrom(...secretFiles), { minLength: 1, maxLength: secretFiles.length })
      : fc
          .tuple(
            fc.uniqueArray(fc.constantFrom(...publicFiles), { minLength: 1, maxLength: publicFiles.length }),
            fc.uniqueArray(fc.constantFrom(...secretFiles), { minLength: 0, maxLength: secretFiles.length })
          )
          .map(([p, s]) => [...p, ...s])

  const velocityArb = fc.record({
    signal: fc.constantFrom(...VELOCITY_SIGNALS),
    evidence: slugTokenArb.map((t) => `vel-evidence-${t}`)
  })

  return fc
    .record({
      slug: slugTokenArb,
      account: slugTokenArb,
      stage: slugTokenArb.map((s) => `stage-${s}`),
      stageProv: fc.option(
        makeProvenantArb(
          slugTokenArb.map((s) => `stage-${s}`),
          allFiles
        ),
        { nil: undefined }
      ),
      band: fc.constantFrom(...BANDS),
      bandEvidence: slugTokenArb.map((t) => `band-ev-${t}`),
      bandProv: fc.option(makeProvenantArb(fc.constantFrom(...BANDS), allFiles), { nil: undefined }),
      velocity: velocityArb,
      velocityProv: fc.option(makeProvenantArb(velocityArb, allFiles), { nil: undefined }),
      amount: fc.option(
        makeProvenantArb(
          fc.record({ value: fc.integer({ min: 1000, max: 5_000_000 }), currency: fc.constantFrom('EUR', 'USD') }),
          allFiles
        ),
        { nil: undefined }
      ),
      closeDate: fc.option(makeProvenantArb(dateArb, allFiles), { nil: undefined }),
      meetingFiles: meetingFilesArb,
      commitments: fc.array(
        fc.record({
          text: slugTokenArb.map((t) => `commit-${t}`),
          by: slugTokenArb,
          due_hint: fc.constantFrom('Friday', 'Q2', ''),
          quote: slugTokenArb.map((t) => `quote-${t}`),
          confidence: fc.constantFrom(...CONFIDENCES),
          meeting: fc.constantFrom(...allFiles),
          date: dateArb,
          status: fc.constantFrom('open', 'kept', 'broken', 'rejected')
        }),
        { maxLength: 6 }
      ),
      signals: fc.array(
        fc.record({
          kind: fc.constantFrom('positive', 'objection', 'neutral'),
          statement: slugTokenArb.map((t) => `sig-${t}`),
          quote: slugTokenArb.map((t) => `sig-quote-${t}`),
          confidence: fc.constantFrom(...CONFIDENCES),
          meeting: fc.constantFrom(...allFiles)
        }),
        { maxLength: 5 }
      ),
      missedSignals: fc.array(
        fc.record({
          statement: slugTokenArb.map((t) => `missed-${t}`),
          why_it_matters: slugTokenArb,
          quote: slugTokenArb.map((t) => `missed-q-${t}`),
          confidence: fc.constantFrom(...CONFIDENCES),
          meeting: fc.constantFrom(...allFiles)
        }),
        { maxLength: 4 }
      ),
      feedback: fc.array(
        fc.record({
          note: slugTokenArb.map((t) => `fb-${t}`),
          quote: slugTokenArb.map((t) => `fb-q-${t}`),
          confidence: fc.constantFrom(...CONFIDENCES),
          meeting: fc.constantFrom(...allFiles)
        }),
        { maxLength: 4 }
      )
    })
    .map((raw) =>
      DealEntitySchema.parse({
        id: `deal:${raw.slug}`,
        name: `Deal ${raw.slug}`,
        account: raw.account,
        stage: raw.stageProv ? raw.stageProv.value : raw.stage,
        stage_provenance: raw.stageProv,
        win_likelihood_band: raw.bandProv ? raw.bandProv.value : raw.band,
        band_evidence: raw.bandEvidence,
        win_likelihood_band_provenance: raw.bandProv,
        velocity: raw.velocityProv ? raw.velocityProv.value : raw.velocity,
        velocity_provenance: raw.velocityProv,
        amount: raw.amount,
        close_date: raw.closeDate,
        meetings: raw.meetingFiles.map((file, idx) => ({
          file,
          date: `2026-11-${String((idx % 28) + 1).padStart(2, '0')}`,
          title: `Call ${file}`
        })),
        commitments: raw.commitments,
        signals: raw.signals,
        missed_signals: raw.missedSignals,
        feedback: raw.feedback
      })
    )
}

function makeAccountArb(
  publicFiles: readonly string[],
  secretFiles: readonly string[],
  mode: 'secret-only' | 'mixed'
): fc.Arbitrary<AccountEntity> {
  const allFiles = mode === 'secret-only' ? [...secretFiles] : [...publicFiles, ...secretFiles]
  const meetingFilesArb =
    mode === 'secret-only'
      ? fc.uniqueArray(fc.constantFrom(...secretFiles), { minLength: 1, maxLength: secretFiles.length })
      : fc
          .tuple(
            fc.uniqueArray(fc.constantFrom(...publicFiles), { minLength: 1, maxLength: publicFiles.length }),
            fc.uniqueArray(fc.constantFrom(...secretFiles), { minLength: 0, maxLength: secretFiles.length })
          )
          .map(([p, s]) => [...p, ...s])

  return fc
    .record({
      slug: slugTokenArb,
      sector: fc.constantFrom(...SECTORS),
      sectorProv: fc.option(makeProvenantArb(fc.constantFrom(...SECTORS), allFiles), { nil: undefined }),
      meetingFiles: meetingFilesArb,
      deals: fc.uniqueArray(slugTokenArb, { maxLength: 3 }),
      winReasons: fc.array(
        fc.record({
          statement: slugTokenArb.map((t) => `win-${t}`),
          quote: slugTokenArb.map((t) => `win-q-${t}`),
          meeting: fc.constantFrom(...allFiles)
        }),
        { maxLength: 4 }
      ),
      lossReasons: fc.array(
        fc.record({
          statement: slugTokenArb.map((t) => `loss-${t}`),
          quote: slugTokenArb.map((t) => `loss-q-${t}`),
          meeting: fc.constantFrom(...allFiles)
        }),
        { maxLength: 4 }
      )
    })
    .map((raw) =>
      AccountEntitySchema.parse({
        id: `account:${raw.slug}`,
        name: `Account ${raw.slug}`,
        sector: raw.sectorProv ? raw.sectorProv.value : raw.sector,
        sector_provenance: raw.sectorProv,
        deals: raw.deals,
        meetings: raw.meetingFiles.map((file, idx) => ({
          file,
          date: `2026-11-${String((idx % 28) + 1).padStart(2, '0')}`,
          title: `Call ${file}`
        })),
        win_reasons: raw.winReasons,
        loss_reasons: raw.lossReasons
      })
    )
}

function makePersonArb(
  publicFiles: readonly string[],
  secretFiles: readonly string[],
  mode: 'secret-only' | 'mixed'
): fc.Arbitrary<PersonEntity> {
  const allFiles = mode === 'secret-only' ? [...secretFiles] : [...publicFiles, ...secretFiles]
  const meetingFilesArb =
    mode === 'secret-only'
      ? fc.uniqueArray(fc.constantFrom(...secretFiles), { minLength: 1, maxLength: secretFiles.length })
      : fc
          .tuple(
            fc.uniqueArray(fc.constantFrom(...publicFiles), { minLength: 1, maxLength: publicFiles.length }),
            fc.uniqueArray(fc.constantFrom(...secretFiles), { minLength: 0, maxLength: secretFiles.length })
          )
          .map(([p, s]) => [...p, ...s])

  return fc
    .record({
      slug: slugTokenArb,
      role: slugTokenArb.map((t) => `role-${t}`),
      roleProv: fc.option(
        makeProvenantArb(
          slugTokenArb.map((t) => `role-${t}`),
          allFiles
        ),
        { nil: undefined }
      ),
      account: slugTokenArb,
      orgProv: fc.option(makeProvenantArb(slugTokenArb, allFiles), { nil: undefined }),
      meetingFiles: meetingFilesArb,
      quotes: fc.array(
        fc.record({
          quote: slugTokenArb.map((t) => `pquote-${t}`),
          meeting: fc.constantFrom(...allFiles)
        }),
        { maxLength: 5 }
      ),
      stanceTrail: fc.array(
        fc.record({
          meeting: fc.constantFrom(...allFiles),
          kind: fc.constantFrom('positive', 'objection', 'risk'),
          statement: slugTokenArb.map((t) => `stance-${t}`)
        }),
        { maxLength: 5 }
      ),
      commitments: fc.array(
        fc.record({
          text: slugTokenArb.map((t) => `pcommit-${t}`),
          by: slugTokenArb,
          due_hint: fc.constantFrom('Monday', ''),
          quote: slugTokenArb.map((t) => `pcquote-${t}`),
          confidence: fc.constantFrom(...CONFIDENCES),
          meeting: fc.constantFrom(...allFiles),
          date: dateArb,
          status: fc.constantFrom('open', 'kept', 'broken', 'rejected')
        }),
        { maxLength: 5 }
      )
    })
    .map((raw) =>
      PersonEntitySchema.parse({
        id: `person:${raw.slug}`,
        name: `Person ${raw.slug}`,
        role: raw.roleProv ? raw.roleProv.value : raw.role,
        role_provenance: raw.roleProv,
        account: raw.orgProv ? raw.orgProv.value : raw.account,
        org_provenance: raw.orgProv,
        meetings: raw.meetingFiles.map((file, idx) => ({
          file,
          date: `2026-11-${String((idx % 28) + 1).padStart(2, '0')}`,
          title: `Call ${file}`
        })),
        quotes: raw.quotes,
        stance_trail: raw.stanceTrail,
        commitments: raw.commitments
      })
    )
}

describe('confidentiality noninterference invariants (fast-check)', () => {
  it('always returns null when every meeting on a Deal, Account, or Person is confidential', () => {
    fc.assert(
      fc.property(
        makeMeetingFilePoolArb().chain(({ publicFiles, secretFiles }) =>
          fc.record({
            secretFiles: fc.constant(secretFiles),
            deal: makeDealArb(publicFiles, secretFiles, 'secret-only'),
            account: makeAccountArb(publicFiles, secretFiles, 'secret-only'),
            person: makePersonArb(publicFiles, secretFiles, 'secret-only')
          })
        ),
        ({ secretFiles, deal, account, person }) => {
          const conf = new Set(secretFiles)
          expect(excludeConfidentialFromEntity(deal, conf)).toBeNull()
          expect(excludeConfidentialFromEntity(account, conf)).toBeNull()
          expect(excludeConfidentialFromEntity(person, conf)).toBeNull()
        }
      ),
      { numRuns: 250 }
    )
  })

  it('strips all confidential meeting refs, commitments, quotes, signals, provenance values, and superseded entries', () => {
    fc.assert(
      fc.property(
        makeMeetingFilePoolArb().chain(({ publicFiles, secretFiles }) =>
          fc.record({
            secretFiles: fc.constant(secretFiles),
            deal: makeDealArb(publicFiles, secretFiles, 'mixed'),
            account: makeAccountArb(publicFiles, secretFiles, 'mixed'),
            person: makePersonArb(publicFiles, secretFiles, 'mixed')
          })
        ),
        ({ secretFiles, deal, account, person }) => {
          const conf = new Set(secretFiles)

          const sDeal = excludeConfidentialFromEntity(deal, conf)
          expect(sDeal).not.toBeNull()
          if (sDeal) {
            expect(sDeal.meetings.every((m) => !conf.has(m.file))).toBe(true)
            expect(sDeal.commitments.every((c) => !conf.has(c.meeting))).toBe(true)
            expect(sDeal.signals.every((s) => !conf.has(s.meeting))).toBe(true)
            expect(sDeal.missed_signals.every((s) => !conf.has(s.meeting))).toBe(true)
            expect(sDeal.feedback.every((f) => !conf.has(f.meeting))).toBe(true)

            if (deal.win_likelihood_band_provenance && conf.has(deal.win_likelihood_band_provenance.source_file)) {
              expect(sDeal.win_likelihood_band).toBeUndefined()
              expect(sDeal.band_evidence).toBeUndefined()
              expect(sDeal.win_likelihood_band_provenance).toBeUndefined()
            } else if (sDeal.win_likelihood_band_provenance) {
              expect(sDeal.win_likelihood_band_provenance.superseded.every((e) => !conf.has(e.source_file))).toBe(true)
            }

            if (deal.velocity_provenance && conf.has(deal.velocity_provenance.source_file)) {
              expect(sDeal.velocity).toBeUndefined()
              expect(sDeal.velocity_provenance).toBeUndefined()
            } else if (sDeal.velocity_provenance) {
              expect(sDeal.velocity_provenance.superseded.every((e) => !conf.has(e.source_file))).toBe(true)
            }

            if (deal.stage_provenance && conf.has(deal.stage_provenance.source_file)) {
              expect(sDeal.stage).toBeUndefined()
              expect(sDeal.stage_provenance).toBeUndefined()
            } else if (sDeal.stage_provenance) {
              expect(sDeal.stage_provenance.superseded.every((e) => !conf.has(e.source_file))).toBe(true)
            }

            if (deal.amount && conf.has(deal.amount.source_file)) {
              expect(sDeal.amount).toBeUndefined()
            } else if (sDeal.amount) {
              expect(sDeal.amount.superseded.every((e) => !conf.has(e.source_file))).toBe(true)
            }

            if (deal.close_date && conf.has(deal.close_date.source_file)) {
              expect(sDeal.close_date).toBeUndefined()
            } else if (sDeal.close_date) {
              expect(sDeal.close_date.superseded.every((e) => !conf.has(e.source_file))).toBe(true)
            }

            const serializedDeal = JSON.stringify(sDeal)
            for (const sf of secretFiles) {
              expect(serializedDeal).not.toContain(sf)
            }
          }

          const sAccount = excludeConfidentialFromEntity(account, conf)
          expect(sAccount).not.toBeNull()
          if (sAccount) {
            expect(sAccount.meetings.every((m) => !conf.has(m.file))).toBe(true)
            expect(sAccount.win_reasons.every((w) => !conf.has(w.meeting))).toBe(true)
            expect(sAccount.loss_reasons.every((l) => !conf.has(l.meeting))).toBe(true)
            if (account.sector_provenance && conf.has(account.sector_provenance.source_file)) {
              expect(sAccount.sector).toBeUndefined()
              expect(sAccount.sector_provenance).toBeUndefined()
            } else if (sAccount.sector_provenance) {
              expect(sAccount.sector_provenance.superseded.every((e) => !conf.has(e.source_file))).toBe(true)
            }
            const serializedAcc = JSON.stringify(sAccount)
            for (const sf of secretFiles) {
              expect(serializedAcc).not.toContain(sf)
            }
          }

          const sPerson = excludeConfidentialFromEntity(person, conf)
          expect(sPerson).not.toBeNull()
          if (sPerson) {
            expect(sPerson.meetings.every((m) => !conf.has(m.file))).toBe(true)
            expect(sPerson.quotes.every((q) => !conf.has(q.meeting))).toBe(true)
            expect(sPerson.stance_trail.every((st) => !conf.has(st.meeting))).toBe(true)
            expect(sPerson.commitments.every((c) => !conf.has(c.meeting))).toBe(true)
            if (person.role_provenance && conf.has(person.role_provenance.source_file)) {
              expect(sPerson.role).toBeUndefined()
              expect(sPerson.role_provenance).toBeUndefined()
            } else if (sPerson.role_provenance) {
              expect(sPerson.role_provenance.superseded.every((e) => !conf.has(e.source_file))).toBe(true)
            }
            if (person.org_provenance && conf.has(person.org_provenance.source_file)) {
              expect(sPerson.account).toBeUndefined()
              expect(sPerson.org_provenance).toBeUndefined()
            } else if (sPerson.org_provenance) {
              expect(sPerson.org_provenance.superseded.every((e) => !conf.has(e.source_file))).toBe(true)
            }
            const serializedPerson = JSON.stringify(sPerson)
            for (const sf of secretFiles) {
              expect(serializedPerson).not.toContain(sf)
            }
          }
        }
      ),
      { numRuns: 300 }
    )
  })

  it('buildOntologyPayloadFromBrain emits 0 nodes, 0 edges, and 0 readings referencing excludedIds or confidential-only meetings', () => {
    fc.assert(
      fc.property(
        makeMeetingFilePoolArb().chain(({ publicFiles, secretFiles }) =>
          fc.record({
            publicFiles: fc.constant(publicFiles),
            secretFiles: fc.constant(secretFiles),
            pubDeal: makeDealArb(publicFiles, secretFiles, 'mixed'),
            secDeal: makeDealArb(publicFiles, secretFiles, 'secret-only'),
            pubAcc: makeAccountArb(publicFiles, secretFiles, 'mixed'),
            secAcc: makeAccountArb(publicFiles, secretFiles, 'secret-only'),
            pubPerson: makePersonArb(publicFiles, secretFiles, 'mixed'),
            secPerson: makePersonArb(publicFiles, secretFiles, 'secret-only'),
            extraExcludedSlug: slugTokenArb
          })
        ),
        ({ publicFiles, secretFiles, pubDeal, secDeal, pubAcc, secAcc, pubPerson, secPerson, extraExcludedSlug }) => {
          // Ensure distinct IDs between public and secret entities so exclusion assertions are unambiguous.
          const pubDealSafe = { ...pubDeal, id: `deal:pub-${pubDeal.id.replace(/^deal:/, '')}` }
          const secDealSafe = { ...secDeal, id: `deal:sec-${secDeal.id.replace(/^deal:/, '')}` }
          const pubAccSafe = {
            ...pubAcc,
            id: `account:pub-${pubAcc.id.replace(/^account:/, '')}`,
            deals: [...pubAcc.deals, secDealSafe.id.replace(/^deal:/, '')]
          }
          const secAccSafe = { ...secAcc, id: `account:sec-${secAcc.id.replace(/^account:/, '')}` }
          const pubPersonSafe = {
            ...pubPerson,
            id: `person:pub-${pubPerson.id.replace(/^person:/, '')}`
          }
          const secPersonSafe = { ...secPerson, id: `person:sec-${secPerson.id.replace(/^person:/, '')}` }
          const extExcludedId = `account:ext-${extraExcludedSlug}`

          const conf = new Set(secretFiles)
          const excludedIds = new Set<string>([
            extExcludedId,
            secAccSafe.id,
            secPersonSafe.id,
            secDealSafe.id,
            ...secretFiles.map((f) => `meeting:${f}`)
          ])

          const graph: BrainGraph = {
            nodes: [
              { id: secAccSafe.id, type: 'account', label: secAccSafe.name },
              { id: secPersonSafe.id, type: 'person', label: secPersonSafe.name },
              { id: secDealSafe.id, type: 'deal', label: secDealSafe.name },
              { id: extExcludedId, type: 'account', label: 'Externally Excluded' },
              ...secretFiles.map((f) => ({ id: `meeting:${f}`, type: 'meeting' as const, label: f })),
              { id: pubAccSafe.id, type: 'account', label: pubAccSafe.name },
              { id: `meeting:${publicFiles[0]}`, type: 'meeting', label: publicFiles[0] }
            ],
            edges: [
              { from: secPersonSafe.id, to: secAccSafe.id, rel: 'works-at', confidence: 'EXTRACTED' },
              { from: `meeting:${secretFiles[0]}`, to: pubAccSafe.id, rel: 'mentions', confidence: 'EXTRACTED' },
              { from: pubPersonSafe.id, to: extExcludedId, rel: 'works-at', confidence: 'EXTRACTED' },
              { from: pubPersonSafe.id, to: pubAccSafe.id, rel: 'works-at', confidence: 'EXTRACTED' }
            ]
          }

          const brain: BrainRead = {
            index: BrainIndexSchema.parse({ revision: 1 }),
            people: [pubPersonSafe, secPersonSafe],
            accounts: [pubAccSafe, secAccSafe],
            deals: [pubDealSafe, secDealSafe],
            meetings: [],
            graph
          }

          const payload = buildOntologyPayloadFromBrain(brain, conf, excludedIds)

          for (const node of payload.nodes) {
            expect(excludedIds.has(node.id)).toBe(false)
            for (const sf of secretFiles) {
              expect(node.id).not.toContain(sf)
              expect(node.meetings).not.toContain(sf)
            }
          }

          for (const edge of payload.edges) {
            expect(excludedIds.has(edge.from)).toBe(false)
            expect(excludedIds.has(edge.to)).toBe(false)
            for (const sf of secretFiles) {
              expect(edge.from).not.toContain(sf)
              expect(edge.to).not.toContain(sf)
              expect(edge.meetings).not.toContain(sf)
            }
          }

          for (const reading of payload.readings) {
            expect(excludedIds.has(reading.subjectId)).toBe(false)
            expect(conf.has(reading.sourceFile)).toBe(false)
          }
        }
      ),
      { numRuns: 250 }
    )
  })

  it('regression: public account referencing a confidential-only deal never emits an edge to the confidential deal', () => {
    const brain: BrainRead = {
      index: BrainIndexSchema.parse({ revision: 1 }),
      people: [],
      accounts: [
        AccountEntitySchema.parse({
          id: 'account:pub-acme',
          name: 'Acme Public',
          deals: ['sec-erp'],
          meetings: [{ file: 'public-meeting-1.md', date: '2026-11-01', title: 'Public Call' }]
        })
      ],
      deals: [
        DealEntitySchema.parse({
          id: 'deal:sec-erp',
          name: 'Secret ERP',
          account: 'pub-acme',
          meetings: [{ file: 'confidential-meeting-1.md', date: '2026-11-02', title: 'Secret Call' }]
        })
      ],
      meetings: [],
      graph: { nodes: [], edges: [] }
    }

    const payload = buildOntologyPayloadFromBrain(
      brain,
      new Set(['confidential-meeting-1.md']),
      new Set(['deal:sec-erp'])
    )

    expect(payload.nodes.some((n) => n.id === 'deal:sec-erp')).toBe(false)
    expect(payload.edges.some((e) => e.from === 'deal:sec-erp' || e.to === 'deal:sec-erp')).toBe(false)
  })
})
