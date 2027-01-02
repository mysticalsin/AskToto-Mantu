import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import type { Settings } from '@shared/ipc'
import { PROVIDER_IDS } from '@shared/providers'
import { clearApiKey, getSettings, setApiKey, setSettings } from '../store'
import { recordExhausted, resetAllProviderHealth } from '../llm/provider-health'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'
import {
  ensureDeterministicMeetingGraph,
  extractMeetingDeterministically,
  syncDeterministicMeetingsIfNoProvider
} from './deterministic-extraction'
import { ingestExtraction, pickProviderCandidates } from './ingest'
import { pickIntelligencePassCandidates } from './intelligence-pass-route'
import { listEntities, readAccount, readDeal, readGraph, readIndex, readPerson } from './store'
import { relatedNotes, syncGraphFromBrain } from '../graphify'
import { deleteMeeting } from '../recall'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'

vi.mock('electron')

const SALES_MEETING_MD = [
  '---',
  'type: meeting-transcript',
  'mode: "sales"',
  'date: 2026-11-28T14:00:00.000Z',
  'title: "Acme Corp Q4 Renewal & RFP Review"',
  'attendees:',
  '  - Tony Lead <tony@mantu.com>',
  '  - Claire Dupont <claire.dupont@acmecorp.com>',
  '  - Marc Leroy <marc@acmecorp.com>',
  '---',
  '',
  '# Acme Corp Q4 Renewal & RFP Review',
  '',
  '## Notes & follow-ups',
  '',
  '## Overview',
  'Reviewed the banking cloud migration RFP and Q4 renewal timeline with Acme Corp.',
  '',
  '## Topics',
  '- Cloud migration scope',
  '- Security review',
  '',
  '## Decisions',
  '- Proceed to proposal stage for Phase 1 migration',
  '',
  '## Action items',
  '- Send the updated pricing proposal by Friday (Claire Dupont)',
  '- Share the SOC 2 compliance pack by Tuesday - Tony Lead',
  '',
  '## Open questions',
  '- Procurement delay risk if security review slips past December',
  '',
  '## Full transcript',
  '',
  '**[14:00:10] Claire Dupont:** Thanks for walking through the RFP scope.',
  '**[14:01:05] You:** We will share the compliance pack by Tuesday.',
  '**[14:02:00] Speaker 1:** Sounds good on the renewal timeline.',
  ''
].join('\n')

const FOLLOWUP_MEETING_MD = [
  '---',
  'type: meeting-transcript',
  'mode: "sales"',
  'date: 2026-11-29T10:00:00.000Z',
  'title: "Acme Corp Security Sign-Off"',
  'attendees: [Claire Dupont <claire.dupont@acmecorp.com>, Nadia Ben <nadia@acmecorp.com>]',
  '---',
  '',
  '# Acme Corp Security Sign-Off',
  '',
  '## Notes & follow-ups',
  '',
  '## Overview',
  'Cleared security architecture questions with Acme Corp for the banking migration.',
  '',
  '## Topics',
  '- Security review',
  '- Contract sign-off',
  '',
  '## Decisions',
  '- Security team approved the deployment architecture',
  '',
  '## Action items',
  '- Finalize SOW redlines by Thursday (Nadia Ben)',
  '',
  '## Full transcript',
  '',
  '**[10:00:05] Nadia Ben:** Architecture looks solid for contract sign-off.',
  ''
].join('\n')

const INTERNAL_MEETING_MD = [
  '---',
  'type: meeting-transcript',
  'mode: "meeting"',
  'date: 2026-11-28T09:00:00.000Z',
  'title: "Weekly Standup"',
  'attendees: [Tony <tony@mantu.com>, Alex <alex@mantu.com>]',
  '---',
  '',
  '# Weekly Standup',
  '',
  '## Notes & follow-ups',
  '',
  '## Summary',
  'Aligned on sprint tasks and release readiness.',
  '',
  '## Action items',
  '- Ship the release notes by Monday (Alex)',
  '',
  '## Full transcript',
  '',
  '**[09:00:10] Alex:** I will finish the release notes today.',
  ''
].join('\n')

describe('extractMeetingDeterministically (pure)', () => {
  it('extracts people, external account (excluding own domains), deal, commitments, decisions, and objections', () => {
    const x = extractMeetingDeterministically(SALES_MEETING_MD, '2026-11-28_140000-acme-renewal.md', {
      ownDomains: ['mantu.com']
    })
    expect(x.title24).toContain('Acme Corp')
    expect(x.account?.name).toBe('Acmecorp')
    expect(x.account?.sector).toBe('banking')
    expect(x.people.map((p) => p.name)).toEqual(expect.arrayContaining(['Claire Dupont', 'Marc Leroy', 'Tony Lead']))
    expect(x.people.map((p) => p.name)).not.toContain('You')
    expect(x.people.map((p) => p.name)).not.toContain('Speaker 1')
    expect(x.deal).not.toBeNull()
    expect(x.deal?.stage).toBe('proposal')
    expect(x.deal?.velocity.signal).toBe('hard-calendar-gate')
    expect(x.commitments.length).toBeGreaterThanOrEqual(2)
    expect(x.signals.some((s) => s.kind === 'positive' && s.statement.includes('Phase 1 migration'))).toBe(true)
    expect(x.signals.some((s) => s.kind === 'objection' && /delay risk/i.test(s.statement))).toBe(true)
    expect(x.topics).toEqual(expect.arrayContaining(['Cloud migration scope', 'Security review']))
  })

  it('does not create a fake external account or deal for an internal standup', () => {
    const x = extractMeetingDeterministically(INTERNAL_MEETING_MD, '2026-11-28_090000-weekly-standup.md', {
      ownDomains: ['mantu.com']
    })
    expect(x.account).toBeNull()
    expect(x.deal).toBeNull()
    expect(x.people.map((p) => p.name)).toEqual(expect.arrayContaining(['Tony', 'Alex']))
    expect(x.commitments.some((c) => c.text.includes('release notes'))).toBe(true)
  })
})

describe('capped provider skipping in brain extraction routing', () => {
  let userData: string
  let meetingsFolder: string

  beforeEach(() => {
    resetAllProviderHealth()
    userData = mkdtempSync(join(tmpdir(), 'metis-capped-route-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'metis-capped-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    for (const p of PROVIDER_IDS) clearApiKey(p)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    setSettings({
      meetingsFolder,
      provider: 'claude-cli',
      cliConnected: { 'claude-cli': true, 'codex-cli': true }
    })
    setApiKey('anthropic', 'sk-ant-test')
  })

  afterEach(() => {
    resetAllProviderHealth()
    vi.unstubAllEnvs()
    rmSync(userData, { recursive: true, force: true })
    rmSync(meetingsFolder, { recursive: true, force: true })
  })

  it('skips usage-capped CLIs in pickProviderCandidates and pickIntelligencePassCandidates', () => {
    const s = getSettings()
    expect(pickProviderCandidates(s).map((c) => c.provider)).toContain('claude-cli')
    expect(pickIntelligencePassCandidates(s).map((c) => c.provider)).toContain('claude-cli')

    const resetAt = Date.now() + 3 * 60 * 60 * 1000
    recordExhausted('claude-cli', 'usage-cap', { resetAt, message: 'Claude usage limit reached' })
    recordExhausted('codex-cli', 'usage-cap', { resetAt, message: 'Codex usage limit reached' })

    const candidates = pickProviderCandidates(s)
    expect(candidates.map((c) => c.provider)).not.toContain('claude-cli')
    expect(candidates.map((c) => c.provider)).not.toContain('codex-cli')
    expect(candidates[0]?.provider).toBe('anthropic')

    const passCandidates = pickIntelligencePassCandidates(s)
    expect(passCandidates.map((c) => c.provider)).toEqual(['anthropic'])

    clearApiKey('anthropic')
    expect(pickProviderCandidates(s)).toEqual([])
    expect(pickIntelligencePassCandidates(s)).toEqual([])
  })
})

describe('end-to-end deterministic intelligence build, incremental improvement, and full graph deletion', () => {
  let userData: string
  let meetingsFolder: string
  let restorePolicy: () => void = () => {}

  beforeEach(() => {
    resetAllProviderHealth()
    restorePolicy = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'metis-det-e2e-ud-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'metis-det-e2e-m-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    for (const p of PROVIDER_IDS) clearApiKey(p)
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    }
    setSettings({
      meetingsFolder,
      encryptTranscripts: false,
      publishBrainPages: true,
      graphifyEnabled: true,
      graphifyAutoRebuild: true,
      cliConnected: { 'claude-cli': false, 'codex-cli': false }
    })
  })

  afterEach(async () => {
    await settleBrainWritesForTests()
    restorePolicy()
    resetAllProviderHealth()
    vi.unstubAllEnvs()
    rmSync(userData, { recursive: true, force: true })
    rmSync(meetingsFolder, { recursive: true, force: true })
  })

  it('builds intelligence and both graphs on meeting 1, improves them on meeting 2, and removes meeting 1 cleanly on delete', async () => {
    const s = getSettings()
    const file1Name = '2026-11-28_140000-acme-renewal.md'
    const file2Name = '2026-11-29_100000-acme-security.md'
    const file1 = join(meetingsFolder, file1Name)
    const file2 = join(meetingsFolder, file2Name)
    writeFileSync(file1, SALES_MEETING_MD, 'utf8')

    // Meeting 1 builds Mantu Intelligence + .brain/graph.json + userData/graph/graph.json + graph.html
    const r1 = await ensureDeterministicMeetingGraph(s, file1, { ownDomains: ['mantu.com'] })
    expect(r1).toEqual({ ok: true, applied: true })
    // With no model the meeting is only waiting: nothing about it is stored as a fact.
    expect(listEntities(s, 'person')).toEqual([])
    expect(readIndex(s).ingested[file1Name]?.ok).toBe(false)
    // Stands in for the model's read, which is what may fill the entities and the graph.
    const read = (file: string, md: string) =>
      ingestExtraction(s, extractMeetingDeterministically(md, file, { ownDomains: ['mantu.com'] }), md, file)
    await read(file1, SALES_MEETING_MD)
    expect(await syncGraphFromBrain(s)).toBe(true)

    expect(listEntities(s, 'person')).toEqual(expect.arrayContaining(['claire-dupont', 'marc-leroy']))
    expect(readAccount(s, 'acmecorp')?.meetings.map((m) => m.file)).toEqual([file1Name])
    expect(listEntities(s, 'deal').length).toBe(1)

    const brainGraphAfter1 = readGraph(s)
    expect(brainGraphAfter1.nodes.some((n) => n.id === `meeting:2026-11-28-140000-acme-renewal-md`)).toBe(true)
    const graphJsonPath = join(userData, 'graph', 'graph.json')
    const graphHtmlPath = join(userData, 'graph', 'graph.html')
    expect(existsSync(graphJsonPath)).toBe(true)
    expect(existsSync(graphHtmlPath)).toBe(true)
    const countAfter1 = JSON.parse(readFileSync(graphJsonPath, 'utf8')).nodes.length
    expect(countAfter1).toBeGreaterThan(3)

    // Meeting 2 improves Mantu Intelligence + connects both meetings in the Knowledge Graph
    writeFileSync(file2, FOLLOWUP_MEETING_MD, 'utf8')
    const syncRes = await syncDeterministicMeetingsIfNoProvider(s, { ownDomains: ['mantu.com'] })
    expect(syncRes.indexed).toBe(1)
    await read(file2, FOLLOWUP_MEETING_MD)
    expect(await syncGraphFromBrain(s)).toBe(true)

    expect(readPerson(s, 'claire-dupont')?.meetings.map((m) => m.file)).toEqual(
      expect.arrayContaining([file1Name, file2Name])
    )
    expect(readPerson(s, 'nadia-ben')?.meetings.map((m) => m.file)).toEqual([file2Name])
    const related = relatedNotes(file1Name)
    expect(related.ok).toBe(true)
    expect(related.notes.map((n) => n.file)).toContain(file2Name)

    // Deleting Meeting 1 via deleteMeeting removes it from BOTH .brain/graph.json AND userData/graph/graph.json + graph.html while keeping Meeting 2
    expect(await deleteMeeting(file1Name)).toEqual({ ok: true })
    expect(existsSync(file1)).toBe(false)

    const brainGraphAfterDelete1 = readGraph(s)
    expect(brainGraphAfterDelete1.nodes.some((n) => n.id.includes('acme-renewal'))).toBe(false)
    expect(readPerson(s, 'marc-leroy')).toBeNull()
    expect(readPerson(s, 'claire-dupont')?.meetings.map((m) => m.file)).toEqual([file2Name])
    expect(readPerson(s, 'nadia-ben')?.meetings.map((m) => m.file)).toEqual([file2Name])

    const userGraphTextAfterDelete1 = readFileSync(graphJsonPath, 'utf8')
    expect(userGraphTextAfterDelete1).not.toContain(file1Name)
    expect(userGraphTextAfterDelete1).not.toContain('Marc Leroy')
    expect(userGraphTextAfterDelete1).toContain(file2Name)
    expect(userGraphTextAfterDelete1).toContain('Nadia Ben')
    const htmlAfterDelete1 = readFileSync(graphHtmlPath, 'utf8')
    expect(htmlAfterDelete1).not.toContain(file1Name)
    expect(htmlAfterDelete1).not.toContain('Marc Leroy')
    expect(htmlAfterDelete1).toContain('Nadia Ben')

    // Deleting the last meeting removes graph.json and graph.html completely
    expect(await deleteMeeting(file2Name)).toEqual({ ok: true })
    expect(readGraph(s).nodes).toEqual([])
    expect(existsSync(graphJsonPath)).toBe(false)
    expect(existsSync(graphHtmlPath)).toBe(false)
  })

  it('never ingests a confidential meeting into Mantu Intelligence', async () => {
    const s = getSettings()
    const confidentialFile = join(meetingsFolder, '2026-11-30_120000-secret.md')
    writeFileSync(
      confidentialFile,
      SALES_MEETING_MD.replace('mode: "sales"', 'mode: "sales"\nconfidential: true'),
      'utf8'
    )
    const res = await ensureDeterministicMeetingGraph(s, confidentialFile, { ownDomains: ['mantu.com'] })
    expect(res).toEqual({ ok: false, applied: false, reason: 'retention-skipped' })
    expect(readGraph(s).nodes).toEqual([])
    expect(readDeal(s, 'acme-corp-q4-renewal-rfp-review')).toBeNull()
  })
})

describe('extractMeetingDeterministically gives nobody a task that is not theirs', () => {
  const owners = (rows: string[], attendees: string[] = []): string[] => {
    const md = [
      '---',
      `attendees: [${attendees.join(', ')}]`,
      '---',
      '',
      '## Action items',
      ...rows.map((row) => `- ${row}`),
      ''
    ].join('\n')
    return extractMeetingDeterministically(md, 'owners.md').commitments.map((c) => `${c.by}: ${c.text}`)
  }

  it('lists a task once, under the owner its row names', () => {
    expect(owners(['Send the offer | Owner: Sam Reed', 'Book the room (Alex)'])).toEqual([
      'Sam Reed: Send the offer',
      'Alex: Book the room'
    ])
    expect(owners(['None'])).toEqual([])
  })

  it('reads a first name in front of a task only when one person there has it', () => {
    expect(owners(['alex to send the offer'], ['Alex Martin', 'Sam Reed'])).toEqual([
      'Alex Martin: alex to send the offer'
    ])
    expect(owners(['alex to send the offer'], ['Alex Martin', 'Alex Chen'])).toEqual(['you: alex to send the offer'])
  })

  it('gives a task that opens with a team to the team', () => {
    expect(owners(['Sales team: send the offer'])).toEqual(['Sales team: Sales team: send the offer'])
  })
})
