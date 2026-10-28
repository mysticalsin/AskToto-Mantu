import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import {
  canProjectFreshLeanSpeechDefaults,
  projectFreshLeanSpeechDefaults,
  type FreshLeanSpeechDefaultContext
} from '../fresh-lean-speech-defaults'
import { normalizeSpeechOperatorOrigin } from '../cloud-stt/broker-client'
import { OperatorMeetingClient } from '../features/meeting-participant/client'

const root = join(__dirname, '..', '..', '..')
const doc = readFileSync(join(root, 'docs', 'NETWORK-EGRESS.md'), 'utf8')
const rowStarting = (prefix: string): string => doc.split('\n').find((line) => line.startsWith(prefix)) ?? ''

function freshLean(overrides: Partial<FreshLeanSpeechDefaultContext> = {}): FreshLeanSpeechDefaultContext {
  return {
    settings: { ...DEFAULT_SETTINGS },
    compiledPackageProfile: 'lean',
    verifiedPackageProfile: 'lean',
    freshProfile: true,
    speechRouteExplicit: false,
    managedKeys: [],
    lockedKeys: [],
    authorityReadable: true,
    ...overrides
  }
}

describe('NETWORK-EGRESS.md Operator speech relay contract', () => {
  it('code: a fresh verified unmanaged lean profile defaults to the broker-v1 Operator relay', () => {
    expect(projectFreshLeanSpeechDefaults(freshLean()).brokerSpeech).toMatchObject({ transport: 'broker-v1' })
  })

  it('code: the documented off switches stop the default', () => {
    expect(canProjectFreshLeanSpeechDefaults(freshLean())).toBe(true)
    expect(canProjectFreshLeanSpeechDefaults(freshLean({ managedKeys: ['allowedProviders'] }))).toBe(false)
    expect(canProjectFreshLeanSpeechDefaults(freshLean({ lockedKeys: ['brokerSpeech'] }))).toBe(false)
    expect(canProjectFreshLeanSpeechDefaults(freshLean({ lockedKeys: ['cloudSttProvider'] }))).toBe(false)
    expect(canProjectFreshLeanSpeechDefaults(freshLean({ speechRouteExplicit: true }))).toBe(false)
    expect(normalizeSpeechOperatorOrigin('')).toBeNull()
  })

  it('doc: has the Operator speech relay row', () => {
    const row = rowStarting('| Operator speech relay')
    expect(row).not.toBe('')
    expect(row).toContain('`operatorUrl`')
    expect(row).toContain('broker-v1')
    expect(row).toMatch(/audio/i)
  })

  it('doc: names the managed admin off switch (brokerSpeech / cloudSttProvider)', () => {
    const row = rowStarting('| Operator speech relay')
    expect(row).toContain('brokerSpeech')
    expect(row).toContain('cloudSttProvider')
    expect(row).toMatch(/managed/i)
  })

  it('doc: makes no unqualified claim that listen audio never reaches Mantu', () => {
    expect(doc).not.toMatch(/Listen audio, live transcripts, screen captures and API keys are never sent to Mantu/)
    const section = doc.slice(doc.indexOf('## What never leaves'), doc.indexOf('## Hosts by purpose'))
    expect(section).toContain('Operator speech relay')
  })
})

/** CAP41-D1: every note-taker egress is listed, and nothing claims more than the code does. */
describe('NETWORK-EGRESS.md CAP-41 note-taker contract', () => {
  const desktopRow = rowStarting('| Operator meeting-participant note-taker')
  const botRow = rowStarting('| Operator note-taker bot')

  it('doc: lists every desktop seat route the real client calls (observed by running each client method)', async () => {
    const seen: string[] = []
    const client = new OperatorMeetingClient(
      {
        baseUrl: 'https://operator.example.test',
        secret: 'test-only-seat-secret-for-egress-doc',
        deviceId: 'device-doc-test-0001'
      },
      (async (input: unknown, init?: RequestInit) => {
        seen.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)
        return new Response('{}', { status: 500 })
      }) as typeof fetch
    )
    const calls: Record<string, () => Promise<unknown>> = {
      intent: () => client.intent({} as never),
      status: () => client.status('claim-doc-0001'),
      withdraw: () => client.withdraw('claim-doc-0001'),
      deleteMeeting: () => client.deleteMeeting('claim-doc-0001'),
      listPackages: () => client.listPackages(),
      fetchPackage: () => client.fetchPackage('pkg-doc-0001'),
      ackPackage: () => client.ackPackage('pkg-doc-0001'),
      eraseServerData: () => client.eraseServerData(),
      exportServerData: () => client.exportServerData()
    }
    // A new client method must be added here (and so to the doc row), or this fails.
    const methods = Object.getOwnPropertyNames(OperatorMeetingClient.prototype).filter(
      (name) => name !== 'constructor' && name !== 'call'
    )
    expect(methods.sort()).toEqual(Object.keys(calls).sort())
    for (const run of Object.values(calls)) await run()
    const routes = [...new Set(seen.map((s) => s.split(' ')[1]!))]
    expect(routes).toHaveLength(9)
    for (const route of routes) expect(desktopRow, route).toContain(route)
  })

  it('doc: lists every Operator bot route (pod to Operator) and the sender and provider egress', () => {
    // The seven routes of operator/src/routes/meeting-bot.ts (kept as a list: a test must not read source paths, FF-07).
    const names = ['acquire', 'heartbeat', 'in-meeting', 'chunks', 'leave', 'objection', 'summary']
    expect(botRow).not.toBe('')
    for (const name of names) expect(botRow, name).toContain(`/v1/meeting-bot/${name}`)
    expect(botRow).toMatch(/meeting provider/i)
    expect(botRow).toMatch(/mail/i)
  })

  it('doc: is honest about scope (fake provider, no real adapters, no production mail sender)', () => {
    expect(botRow).toMatch(/fake provider/i)
    expect(botRow).toMatch(/no (real|production)/i)
  })

  it('doc: names the opt-in setting, the off switches and what stays sealed or is kept', () => {
    expect(desktopRow).toContain('meetingParticipantOptIn')
    expect(botRow).toMatch(/kill switch/i)
    expect(botRow).toMatch(/sealed/i)
    expect(botRow).toMatch(/retention/i)
  })

  it('doc: each note-taker row is a well-formed four-column table row', () => {
    for (const row of [desktopRow, botRow]) expect(row.split(/ \| /).length, row.slice(0, 40)).toBe(4)
  })

  it('doc: makes no EU data-residency claim (needs an EU-jurisdiction database)', () => {
    expect(doc).not.toMatch(/EU[- ]resid|resid\w+ in the EU|stored in the EU|EU-hosted|EU data/i)
  })

  it('AUDIT3-N2: the key-restore row names no network host, because restoring is a local keystore write', () => {
    const src = readFileSync(join(root, 'src', 'main', 'embedded-cloudflare-key.ts'), 'utf8')
    expect(/\bfetch\(|net\.request|https?\.request|axios|WebSocket/.test(src)).toBe(false)
    const row = rowStarting('| Cloudflare key restore')
    expect(row).not.toBe('')
    expect(row).not.toMatch(/api\.cloudflare\.com/)
    expect(row).toMatch(/none|local/i)
  })

  it('AUDIT3-N9: the operations runbook does not tell admins to "keep on" a signature check that is off by default', () => {
    const ops = readFileSync(join(root, 'docs', 'runbooks', 'operations.md'), 'utf8')
    expect(ops).not.toMatch(/keep the Windows candidates' publisher signature check on/i)
    expect(ops).toMatch(
      /WINDOWS_SIGNING_REQUIRED[^.]*\.?[^.]*off by default|off by default[^.]*WINDOWS_SIGNING_REQUIRED/is
    )
  })
})
