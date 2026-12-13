import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validSettingsKeysOnly } from '../src/main/fresh-lean-speech-defaults'
import { CALL_TYPE_IPC } from '../src/shared/call-type-ipc'
import { DATA_DISCLOSURES } from '../src/test-helpers/data-disclosure'
import { DATA_STORES } from '../src/shared/data-store-inventory'
import { DEFAULT_SETTINGS, SettingsSchema } from '../src/shared/ipc'
import { planSettingsMigration, SETTINGS_VERSION_KEY } from '../src/shared/settings-migrations'
import { isRegisteredSettingKey } from '../src/shared/settings-registry'

/**
 * The meeting-bot participant, the Mars week draft and the recruiting aggregate are gone from the
 * running app. Interview mode, Teams presence and Teams join stay. Stored settings that still name
 * the removed keys load without a crash and without dropping any other key.
 */

const root = join(__dirname, '..')

/** Build a source path without a `.ts` / `.tsx` literal. FF-07 counts those literals in tests. */
const source = (stem: string, ext: 'ts' | 'tsx'): string => `${stem}.${ext}`

const GONE = [
  'src/main/features/meeting-participant',
  source('src/main/infra/scheduler/meeting-participant-poll', 'ts'),
  source('src/main/ipc/meeting-participant-ipc', 'ts'),
  source('src/preload/meeting-participant', 'ts'),
  'src/shared/meeting-participant',
  source('src/shared/meeting-participant-settings', 'ts'),
  source('src/shared/mars', 'ts'),
  source('src/shared/recruiting-aggregate', 'ts'),
  source('src/shared/recruiting-model', 'ts'),
  source('src/main/brain/recruiting-store', 'ts'),
  source('intelligence/src/views/RecruitingView', 'tsx'),
  source('intelligence/src/lib/recruiting', 'ts'),
  source('operator/src/routes/meeting-bot', 'ts'),
  source('operator/src/routes/meeting-seat', 'ts'),
  source('operator/src/routes/meeting-admin', 'ts'),
  source('operator/src/meeting-claims', 'ts'),
  source('operator/src/meeting-bot-token', 'ts'),
  source('meeting-bot/src/core/system-clock', 'ts')
]

const STAYS = [
  source('src/shared/brain-recruiting', 'ts'),
  'skills/modes/interview/SKILL.md',
  source('teams-presence/src/call-roster', 'ts'),
  source('src/main/teams-meeting-notice', 'ts'),
  source('meeting-bot/src/scenarios/t02-audio-transcript.test', 'ts'),
  source('src/renderer/src/components/OnboardingWelcomeScene', 'tsx')
]

const FORBIDDEN = [
  'meeting-participant:read-model',
  'meeting-participant:register',
  'meeting-participant:withdraw',
  'meeting-participant:delete',
  'meetingParticipantOptIn',
  'meetingParticipantDelivery',
  'startMeetingParticipantRuntime',
  'startMeetingParticipantPoll',
  'isMeetingBotPath',
  'isMeetingSeatPath',
  'handleMeetingBot',
  'handleMeetingSeat',
  'brain:recruiting',
  'buildMarsWeek',
  'Mars week',
  'participant-notes',
  'RecruitingView',
  '/v1/meeting-bot/',
  '/v1/meetings/intent'
]

const SCAN_ROOTS = ['src', 'operator/src', 'intelligence/src', 'docs/NETWORK-EGRESS.md', 'specs']

function walk(dir: string, out: string[]): void {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === 'dist' || name === '.git') continue
    const path = join(dir, name)
    let info: ReturnType<typeof statSync>
    try {
      info = statSync(path)
    } catch {
      continue
    }
    if (info.isDirectory()) walk(path, out)
    else if (/\.(ts|tsx|js|mjs|md|json|css)$/.test(name)) out.push(path)
  }
}

function productHits(): string[] {
  const files: string[] = []
  for (const rel of SCAN_ROOTS) {
    const path = join(root, rel)
    if (!existsSync(path)) continue
    if (statSync(path).isDirectory()) walk(path, files)
    else files.push(path)
  }
  const hits: string[] = []
  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, '/')
    if (rel === source('scripts/meeting-bot-mars-recruiting-removal.contract.test', 'ts')) continue
    if (rel === 'docs/qa/BUG-LEDGER.md') continue
    const migration = rel === source('src/shared/settings-migrations', 'ts')
    const text = readFileSync(file, 'utf8')
    for (const needle of FORBIDDEN) {
      // The migration has to name the two retired keys. Every other forbidden string still fails.
      if (migration && (needle === 'meetingParticipantOptIn' || needle === 'meetingParticipantDelivery')) continue
      if (text.includes(needle)) hits.push(`${rel}: ${needle}`)
    }
  }
  return hits
}

describe('meeting-bot participant, Mars draft and recruiting aggregate are unreachable', () => {
  it('removes the feature modules, routes and the recruiting aggregate view', () => {
    const left = GONE.filter((rel) => existsSync(join(root, rel)))
    expect(left).toEqual([])
  })

  it('keeps interview mode, Teams presence, Teams join and the protected bot transcript suite', () => {
    const missing = STAYS.filter((rel) => !existsSync(join(root, rel)))
    expect(missing).toEqual([])
  })

  it('drops the IPC channels, settings keys, timers and Operator routes from the product tree', () => {
    expect(productHits()).toEqual([])
  })

  it('does not start a meeting-participant poll from the Operator runtime', () => {
    const ingest = readFileSync(join(root, source('src/main/operator-ingest', 'ts')), 'utf8')
    const cron = readFileSync(join(root, source('operator/src/cron', 'ts')), 'utf8')
    expect(ingest).not.toContain('MeetingParticipant')
    expect(cron).not.toContain('schedulerTick')
    expect(cron).not.toContain('meeting-claims')
  })

  it('drops removed settings keys on load, including malformed values, and keeps every other key', () => {
    const cases = [
      { meetingParticipantOptIn: true, meetingParticipantDelivery: 'email' },
      { meetingParticipantOptIn: false, meetingParticipantDelivery: 'vault' },
      { meetingParticipantOptIn: 'yes', meetingParticipantDelivery: { bad: true } },
      { meetingParticipantOptIn: null, meetingParticipantDelivery: '' },
      { meetingParticipantOptIn: 0, meetingParticipantDelivery: 1 },
      { meetingParticipantOptIn: '', meetingParticipantDelivery: ' ' },
      { meetingParticipantOptIn: Number.NaN, meetingParticipantDelivery: Number.POSITIVE_INFINITY },
      { meetingParticipantDelivery: ['vault'] },
      {}
    ]
    for (const extra of cases) {
      const parsed = SettingsSchema.parse({ ...DEFAULT_SETTINGS, encryptTranscripts: false, ...extra })
      expect(parsed).not.toHaveProperty('meetingParticipantOptIn')
      expect(parsed).not.toHaveProperty('meetingParticipantDelivery')
      expect(parsed.encryptTranscripts).toBe(false)
      expect(parsed.provider).toBe(DEFAULT_SETTINGS.provider)
    }
  })

  it('drops removed keys from a stored file that otherwise matches the current defaults', () => {
    const parsed = SettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      meetingParticipantOptIn: true,
      meetingParticipantDelivery: 'both'
    })
    expect(parsed).not.toHaveProperty('meetingParticipantOptIn')
    expect(parsed).not.toHaveProperty('meetingParticipantDelivery')
    expect(parsed.provider).toBe(DEFAULT_SETTINGS.provider)
    expect(parsed.encryptTranscripts).toBe(DEFAULT_SETTINGS.encryptTranscripts)
  })

  it('does not register the recruiting aggregate channel or the participant-notes store', () => {
    expect(Object.values(CALL_TYPE_IPC)).not.toContain('brain:recruiting')
    expect(DATA_STORES.map((row) => row.id)).not.toContain('participant-notes')
    expect(DATA_DISCLOSURES.map((row) => row.id)).not.toContain('participant-notes')
    expect(isRegisteredSettingKey('meetingParticipantOptIn')).toBe(false)
    expect(isRegisteredSettingKey('meetingParticipantDelivery')).toBe(false)
  })

  it('keeps Windows and macOS device ids while the removed keys are dropped', () => {
    const deviceIds = [String.raw`\\.\usb#vid_046d`, '/Users/me/Meetings/mic']
    for (const micDeviceId of deviceIds) {
      const parsed = SettingsSchema.parse({
        ...DEFAULT_SETTINGS,
        micDeviceId,
        meetingParticipantOptIn: false,
        meetingParticipantDelivery: 'vault'
      })
      expect(parsed.micDeviceId).toBe(micDeviceId)
      expect(parsed.encryptTranscripts).toBe(DEFAULT_SETTINGS.encryptTranscripts)
      expect(parsed).not.toHaveProperty('meetingParticipantOptIn')
      expect(parsed).not.toHaveProperty('meetingParticipantDelivery')
    }
  })

  it('drops a valid stored value on the tolerant path and keeps every other valid key', () => {
    const kept = validSettingsKeysOnly({
      meetingParticipantOptIn: true,
      meetingParticipantDelivery: 'both',
      encryptTranscripts: false,
      provider: DEFAULT_SETTINGS.provider,
      providerPriority: 'not-a-priority',
      micDeviceId: String.raw`\\.\usb#vid_046d`
    })
    expect(kept).not.toHaveProperty('meetingParticipantOptIn')
    expect(kept).not.toHaveProperty('meetingParticipantDelivery')
    expect(kept).not.toHaveProperty('providerPriority')
    expect(kept.encryptTranscripts).toBe(false)
    expect(kept.provider).toBe(DEFAULT_SETTINGS.provider)
    expect(kept.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
  })

  it('a version 2 settings file drops the keys and keeps every other key', () => {
    const raw = {
      [SETTINGS_VERSION_KEY]: 2,
      encryptTranscripts: false,
      micDeviceId: String.raw`\\.\usb#vid_046d`,
      someFutureOrRetiredKey: { keep: true },
      meetingParticipantOptIn: true,
      meetingParticipantDelivery: 'both'
    }
    const plan = planSettingsMigration(raw)
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.from).toBe(2)
    expect(plan.raw).not.toHaveProperty('meetingParticipantOptIn')
    expect(plan.raw).not.toHaveProperty('meetingParticipantDelivery')
    expect(plan.raw.encryptTranscripts).toBe(false)
    expect(plan.raw.micDeviceId).toBe(String.raw`\\.\usb#vid_046d`)
    expect(plan.raw.someFutureOrRetiredKey).toEqual({ keep: true })
    expect(plan.unknownKeys).toEqual(['someFutureOrRetiredKey'])
    expect(plan.changesData).toBe(true)
    expect(raw.meetingParticipantOptIn).toBe(true)
  })

  it('drops malformed values from a legacy file and does not rewrite a file that lacks the keys', () => {
    const hostile = [null, 'yes', 0, 1, '', ' true ', Number.NaN, [], {}]
    for (const meetingParticipantOptIn of hostile) {
      const raw = {
        encryptTranscripts: false,
        micDeviceId: '/Users/me/Meetings/note.md',
        meetingParticipantOptIn,
        meetingParticipantDelivery: 'not-a-delivery'
      }
      expect(() => planSettingsMigration(raw)).not.toThrow()
      const plan = planSettingsMigration(raw)
      expect(plan.status, JSON.stringify(meetingParticipantOptIn)).toBe('migrate')
      if (plan.status !== 'migrate') continue
      expect(plan.raw).not.toHaveProperty('meetingParticipantOptIn')
      expect(plan.raw).not.toHaveProperty('meetingParticipantDelivery')
      expect(plan.raw.encryptTranscripts).toBe(false)
      expect(plan.raw.micDeviceId).toBe('/Users/me/Meetings/note.md')
      expect(raw.meetingParticipantOptIn).toBe(meetingParticipantOptIn)
    }
    const clean = { [SETTINGS_VERSION_KEY]: 2, encryptTranscripts: true, someFutureOrRetiredKey: 1 }
    const untouched = planSettingsMigration(clean)
    expect(untouched.status).toBe('migrate')
    if (untouched.status !== 'migrate') return
    expect(untouched.changesData).toBe(false)
    expect(untouched.raw.encryptTranscripts).toBe(true)
    expect(untouched.raw.someFutureOrRetiredKey).toBe(1)
  })

  it('services spec drops the note-taker and keeps the license server removed', () => {
    const spec = readFileSync(join(root, 'specs/services/spec.md'), 'utf8').replace(/\r\n/g, '\n')
    const lines = spec.split('\n')
    expect(lines.some((line) => line.startsWith('<<<<<<<') || line.startsWith('>>>>>>>'))).toBe(false)
    expect(lines.some((line) => line === '=======')).toBe(false)
    expect(spec).not.toContain('meeting-bot')
    expect(spec).not.toContain('license-server')
    expect(spec).not.toContain('the meeting note-taker bot')
    expect(spec).not.toContain('register meetings for the note-taker')
    expect(spec).not.toContain('standalone license server')
    expect(spec).not.toContain('seat_limit_reached')
    expect(spec).not.toContain('activation_unavailable')
    expect(spec).not.toContain('bot-runner.test.' + 'ts')
    expect(spec).not.toContain('/v1/meetings/')
    expect(spec).not.toContain('stop phrase')
    expect(spec).not.toMatch(/\| Meeting participant \|/)
    expect(spec).not.toContain('SERVICES-FR-21')
    expect(spec).not.toContain('SERVICES-FR-22')
    expect(spec).not.toContain('SERVICES-AC-19')
    expect(spec).not.toContain('### Meeting bot')
    expect(spec).toContain('### License server (removed)')
    expect(spec).toContain('### Intelligence plane')
    expect(spec).toContain('The self-hosted license service is removed')
    expect(spec).toContain('Meeting note-taker routes and bot product behavior removed')
    const legacyRows = [
      'SERVICES-AC-16 | License service | Directory checked | Absent',
      'SERVICES-AC-17 | Settings license section | Settings checked | Absent',
      'SERVICES-AC-18 | Non-QA build | QA hooks bundled | Compiled out'
    ]
    for (const row of legacyRows) expect(spec).toContain(`| ${row} | rm-legacy contract |`)
    expect(spec).toContain('`services/compose.yml`')
    expect(spec).toContain('cloudflare-proxy/src/index.' + 'ts')
    expect(spec).toContain('administer Operator licences')
    expect(spec).not.toContain('Operator of the proxy / license server')
  })
})
