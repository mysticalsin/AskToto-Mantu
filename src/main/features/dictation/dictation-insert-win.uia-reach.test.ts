import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import type { DictationInsertRequest } from '../desktop-contract'
import type { ChordWatcherEvent } from '../../voice/chord-watcher'
import {
  axInsertRequestBody,
  parseAxInsert,
  type AxFocusSnapshot,
  type AxHelperClient,
  type AxInsertRequest,
  type AxInsertResult
} from '../../mac-ax-helper'
import { winAxServeLine } from '../../win-ax-server'
import { DictationSession } from './dictation-session'
import { targetFromSnapshot } from './dictation-insert-mac'
import { createDictationRuntime } from './dictation-runtime'
import {
  createWinDictationPorts,
  PASTE_RESTORE_FAST_MS,
  PASTE_RESTORE_SLOW_MS,
  SLOW_PASTE_HOSTS,
  trustWindowsAnswer,
  windowsPasteRestoreDelayMs,
  type WinInsertAudit
} from './dictation-insert-win'

// Synthetic fixtures only. No real window, process, clipboard, or dictated field text.
const TEXT = 'Synthetic dictated sentence'
const NOW = 9_000_000
const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const VALUE_HASH = sha('synthetic existing field text')
const OPAQUE_HASH = '0'.repeat(64)
const CLIPBOARDS = ['not_used', 'restored', 'kept_newer', 'left_unrestored'] as const

const winPortCalls = vi.hoisted(() => ({
  calls: [] as Array<{ allowPaste?: () => boolean; pasteApps?: () => readonly string[] }>
}))

vi.mock('../../logger', () => ({ auditLog: () => undefined }))
vi.mock('../../mac-helper', () => ({
  macHelperPresent: () => false,
  macHelperPath: () => '/synthetic/metis-mac-helper',
  runHelperOnce: async () => null
}))
vi.mock('../../win-ax-helper', () => ({
  winAxHelperPresent: () => true,
  winAxHelperClient: { snapshot: async () => null, insert: async () => null },
  warmWinAxHelper: () => undefined,
  stopWinAxHelper: () => undefined
}))
vi.mock('../../voice/chord-wiring', () => ({
  createVoiceChordWiring: () => ({
    start: () => undefined,
    refresh: () => undefined,
    onSignedIn: () => undefined,
    onInputSessionStop: () => undefined,
    stop: () => undefined,
    suspendedReason: () => null,
    status: () => 'running' as const
  })
}))
vi.mock('./dictation-insert-win', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./dictation-insert-win')>()
  return {
    ...actual,
    createWinDictationPorts: (deps: { allowPaste?: () => boolean; pasteApps?: () => readonly string[] } = {}) => {
      winPortCalls.calls.push(deps)
      return actual.createWinDictationPorts(deps)
    }
  }
})

const scriptSource = readFileSync(join(process.cwd(), 'resources', 'win-ax', 'metis-win-ax.ps1'), 'utf8').replace(
  /\r\n/g,
  '\n'
)
const code = scriptSource.replace(/^\s*#.*$/gm, '')

const snapshot = (patch: Partial<AxFocusSnapshot> = {}): AxFocusSnapshot => ({
  status: 'ok',
  pid: 5150,
  bundleId: 'win:notepad',
  processStartMs: 1_700_000_000_000,
  windowId: 'w263950',
  role: 'Edit',
  subrole: null,
  token: '42.263950.4.1',
  secure: false,
  editable: true,
  terminal: false,
  valueHash: VALUE_HASH,
  valueLength: 29,
  valueTooLarge: false,
  selection: { location: 29, length: 0 },
  ...patch
})

const inserted = (patch: Partial<AxInsertResult> = {}): AxInsertResult => ({
  outcome: 'verified',
  reason: null,
  method: 'ax',
  terminal: false,
  sanitized: false,
  textHash: sha(TEXT),
  textLength: TEXT.length,
  clipboard: 'not_used',
  attempted: (patch.outcome ?? 'verified') === 'verified' || patch.outcome === 'unverified',
  ...patch
})

function fakeClient(over: { insert?: AxInsertResult | null | Error } = {}) {
  const requests: AxInsertRequest[] = []
  const client: AxHelperClient = {
    snapshot: vi.fn(async () => snapshot()),
    insert: vi.fn(async (request: AxInsertRequest) => {
      requests.push(request)
      if (over.insert instanceof Error) throw over.insert
      return over.insert === undefined ? inserted() : over.insert
    })
  }
  return { client, requests }
}

const ports = (
  client: AxHelperClient,
  deps: {
    allowPaste?: () => boolean
    pasteApps?: () => readonly string[]
    audit?: (detail: WinInsertAudit) => void
  } = {}
) =>
  createWinDictationPorts({
    client,
    platform: 'win32',
    helperPresent: () => true,
    now: () => NOW,
    allowPaste: deps.allowPaste,
    pasteApps: deps.pasteApps,
    audit: deps.audit
  })

function requestFor(appId: string, text = TEXT): DictationInsertRequest {
  const observed = targetFromSnapshot(snapshot({ bundleId: appId }), NOW)
  if (observed.kind !== 'target') throw new Error('expected a target')
  return {
    kind: 'dictation.insert',
    argsHash: 'a'.repeat(64),
    args: {
      operationId: 'dictation:1',
      text,
      textHash: sha(text),
      target: observed.target,
      targetFingerprint: 'f'.repeat(64),
      transcriptRevision: 1
    }
  }
}

function pasteBody(): string {
  const start = code.indexOf('function Invoke-GuardedPaste')
  const end = code.indexOf('function Invoke-Ax')
  return start >= 0 && end > start ? code.slice(start, end) : ''
}

function fnBody(name: string, next: string): string {
  const start = code.indexOf(`function ${name}`)
  const end = code.indexOf(`function ${next}`)
  return start >= 0 && end > start ? code.slice(start, end) : ''
}

describe('Windows paste permission reaches the helper (OWN-VOX-03)', () => {
  beforeEach(() => {
    winPortCalls.calls.length = 0
  })

  it('on win32 the runtime reads allowPaste and pasteApps at insertion time', () => {
    let mode: 'auto' | 'type' = 'type'
    let apps = ['WINWORD']
    createDictationRuntime({
      platform: 'win32',
      qaIdentity: true,
      getSettings: () => ({
        voiceActions: {
          ...DEFAULT_VOICE_ACTIONS_SETTINGS,
          dictation: { ...DEFAULT_VOICE_ACTIONS_SETTINGS.dictation, insertMode: mode, pasteInApps: apps }
        }
      }),
      requireAuth: () => true,
      currentContext: () => ({ authSessionGeneration: 1, contextRevision: 1 }),
      authority: { activeLease: null, hasMeetingReservation: false, hardStop: () => undefined },
      activation: { mint: () => true, revoke: () => undefined },
      window: () => null,
      onboardingActive: () => false,
      availability: () => ({ ok: true }),
      parakeet: { ensure: async () => undefined },
      voiceChordMask: () => 1,
      voiceTurnBusy: () => false,
      chordRecorderActive: () => false,
      memory: () => null,
      now: () => NOW,
      newTurnId: () => 'turn-win',
      audit: () => undefined
    })
    const handed = winPortCalls.calls.at(-1)
    expect(typeof handed?.allowPaste).toBe('function')
    expect(handed?.allowPaste?.()).toBe(false)
    expect(handed?.pasteApps?.()).toEqual(['WINWORD'])
    mode = 'auto'
    apps = [' WINWORD ', 'chrome', 'chrome']
    expect(handed?.allowPaste?.()).toBe(true)
    expect(handed?.pasteApps?.()).toEqual(['WINWORD', 'chrome'])
  })

  it('never paste wins over a listed app: the helper request keeps the clipboard out', async () => {
    const { client, requests } = fakeClient()
    const win = ports(client, { allowPaste: () => false, pasteApps: () => ['WINWORD', 'OUTLOOK', 'chrome'] })
    await win.insertion.insert(requestFor('win:WINWORD'))
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ allowPaste: false, preferPaste: false })
    expect(requests.some((item) => item.allowPaste)).toBe(false)
  })

  it('auto mode pastes only for a listed Office, Teams, or Chromium app', async () => {
    for (const appId of ['win:WINWORD', 'win:OUTLOOK', 'win:ms-teams', 'win:chrome']) {
      const { client, requests } = fakeClient()
      await ports(client, {
        allowPaste: () => true,
        pasteApps: () => ['WINWORD', 'OUTLOOK', 'ms-teams', 'chrome']
      }).insertion.insert(requestFor(appId))
      expect(requests[0]).toMatchObject({ allowPaste: true, preferPaste: true })
    }
    const { client, requests } = fakeClient()
    await ports(client, { allowPaste: () => true, pasteApps: () => ['WINWORD'] }).insertion.insert(
      requestFor('win:notepad')
    )
    expect(requests[0]).toMatchObject({ allowPaste: true, preferPaste: false })
  })

  it('a throwing allowPaste reader is asked and does not call the helper', async () => {
    const allowPaste = vi.fn(() => {
      throw new Error('settings gone')
    })
    const { client } = fakeClient()
    const insertion = ports(client, { allowPaste, pasteApps: () => ['WINWORD'] }).insertion
    await expect(insertion.insert(requestFor('win:WINWORD'))).rejects.toThrow('settings gone')
    expect(allowPaste).toHaveBeenCalled()
    expect(client.insert).not.toHaveBeenCalled()
  })

  it('a throwing pasteApps reader is asked and types instead of pasting', async () => {
    const pasteApps = vi.fn((): readonly string[] => {
      throw new Error('settings gone')
    })
    const { client, requests } = fakeClient({
      insert: inserted({
        outcome: 'refused',
        reason: 'target_changed',
        method: 'none',
        textHash: null,
        attempted: false
      })
    })
    await ports(client, { allowPaste: () => true, pasteApps }).insertion.insert(requestFor('win:WINWORD'))
    expect(pasteApps).toHaveBeenCalled()
    expect(requests[0]).toMatchObject({ allowPaste: true, preferPaste: false })
  })
})

describe('Windows insertion outcomes stay inside the security invariants', () => {
  it('Notepad readback is verified only for an ax write that did not touch the clipboard', async () => {
    expect.soft(code).toContain(`$OpaqueHash = '${OPAQUE_HASH}'`)
    const { client } = fakeClient()
    const audits: WinInsertAudit[] = []
    const result = await ports(client, { audit: (detail) => audits.push(detail) }).insertion.insert(
      requestFor('win:notepad')
    )
    expect(result.outcome).toBe('verified')
    expect(audits[0]).toMatchObject({ outcome: 'inserted_verified', method: 'ax', clipboard: 'not_used' })
  })

  it.each([
    'restored',
    'kept_newer'
  ] as const)('Word, Outlook, Teams, and Chromium paste (%s) settles once and is never verified', async (clipboard) => {
    expect.soft(code).toContain(`'${clipboard}'`)
    const { client } = fakeClient({
      insert: inserted({ outcome: 'unverified', method: 'paste', clipboard, textHash: sha(TEXT) })
    })
    const audits: WinInsertAudit[] = []
    const result = await ports(client, { audit: (detail) => audits.push(detail) }).insertion.insert(
      requestFor('win:WINWORD')
    )
    expect(result).toEqual({ outcome: 'uncertain', evidenceId: 'ax:unverified:paste' })
    expect(client.insert).toHaveBeenCalledTimes(1)
    expect(audits[0]).toMatchObject({ outcome: 'inserted_unverified', method: 'paste', clipboard })
    const lying = trustWindowsAnswer(inserted({ outcome: 'verified', method: 'paste', clipboard }))
    expect(lying?.outcome).toBe('unverified')
  })

  it('a password field is refused before any clipboard use', async () => {
    expect.soft(code).toContain('function Invoke-GuardedPaste')
    expect.soft(code.indexOf('if ($s.secure)')).toBeLessThan(code.indexOf('Read-Field $element'))
    expect.soft(code).toContain('IsPassword')
    const { client } = fakeClient({
      insert: inserted({
        outcome: 'refused',
        reason: 'secure_field',
        method: 'none',
        textHash: null,
        textLength: 0,
        clipboard: 'not_used',
        attempted: false
      })
    })
    const audits: WinInsertAudit[] = []
    const win = ports(client, { allowPaste: () => true, audit: (detail) => audits.push(detail) })
    const result = await win.insertion.insert(requestFor('win:notepad'))
    expect(result).toEqual({ outcome: 'no_effect', evidenceId: 'ax:refused:secure_field' })
    expect(audits[0]).toMatchObject({ clipboard: 'not_used', outcome: 'refused' })
    expect(client.insert).toHaveBeenCalledTimes(1)
  })

  it('a terminal is never verified, even when a buggy script claims a verified paste', async () => {
    expect.soft(pasteBody()).toContain('-not $terminal')
    const { client } = fakeClient({
      insert: inserted({ outcome: 'verified', method: 'paste', terminal: true, clipboard: 'restored' })
    })
    const result = await ports(client).insertion.insert(requestFor('win:powershell'))
    expect(result).toEqual({ outcome: 'uncertain', evidenceId: 'ax:unverified:paste' })
    expect(trustWindowsAnswer(inserted({ outcome: 'verified', terminal: true }))?.outcome).toBe('unverified')
  })

  it('an elevated window is permission and does not become a paste', async () => {
    expect.soft(code).toContain('function Invoke-GuardedPaste')
    expect.soft(code).toContain('IntegrityRid')
    const { client } = fakeClient({
      insert: inserted({
        outcome: 'refused',
        reason: 'permission',
        method: 'none',
        textHash: null,
        clipboard: 'not_used',
        attempted: false
      })
    })
    expect(await ports(client, { allowPaste: () => true }).insertion.insert(requestFor('win:WINWORD'))).toEqual({
      outcome: 'no_effect',
      evidenceId: 'ax:refused:permission'
    })
  })

  it('a target that changed between snapshot and insert is refused without a second try', async () => {
    expect.soft(pasteBody().indexOf('Test-StillBound')).toBeGreaterThanOrEqual(0)
    const { client } = fakeClient({
      insert: inserted({
        outcome: 'refused',
        reason: 'target_changed',
        method: 'none',
        textHash: null,
        clipboard: 'not_used',
        attempted: false
      })
    })
    expect(await ports(client).insertion.insert(requestFor('win:notepad'))).toEqual({
      outcome: 'no_effect',
      evidenceId: 'ax:refused:target_changed'
    })
    expect(client.insert).toHaveBeenCalledTimes(1)
  })

  it('empty text and a helper that dies are not retried and do not claim a paste', async () => {
    expect.soft(code).toContain('function Invoke-GuardedPaste')
    const empty = fakeClient()
    const emptyPorts = ports(empty.client, { allowPaste: () => true })
    expect(await emptyPorts.insertion.insert(requestFor('win:notepad', ''))).toEqual({
      outcome: 'no_effect',
      evidenceId: 'ax:refused:target_changed'
    })
    expect(empty.client.insert).not.toHaveBeenCalled()
    for (const insert of [null, new Error('boom')] as const) {
      const { client } = fakeClient({ insert })
      expect(await ports(client).insertion.insert(requestFor('win:notepad'))).toEqual({
        outcome: 'uncertain',
        evidenceId: 'ax:helper-failed'
      })
      expect(client.insert).toHaveBeenCalledTimes(1)
    }
  })
})

describe('metis-win-ax.ps1 guarded paste contract', () => {
  it('pastes only after the security guards, and restores the clipboard by sequence number', () => {
    const paste = pasteBody()
    expect.soft(paste.length).toBeGreaterThan(0)
    expect.soft(paste).toContain('-not $terminal')
    expect.soft(paste).toContain('-not $first.secure')
    expect.soft(paste).toContain('$allowPaste')
    expect.soft(paste.indexOf('-not $terminal')).toBeLessThan(paste.indexOf('SaveClip'))
    expect.soft(paste.indexOf('$allowPaste')).toBeLessThan(paste.indexOf('SaveClip'))
    expect.soft(paste.indexOf('Test-StillBound')).toBeLessThan(paste.indexOf('SaveClip'))
    expect.soft(paste.indexOf('SaveClip')).toBeLessThan(paste.indexOf('SendCtrlV'))
    expect.soft(paste.indexOf('GetClipboardSequenceNumber')).toBeLessThan(paste.indexOf('SendCtrlV'))
    expect.soft(paste.indexOf('$seqAfterWrite')).toBeLessThan(paste.indexOf('SendCtrlV'))
    expect.soft(paste.indexOf('return $false')).toBeGreaterThan(-1)
    expect.soft(paste.indexOf('return $false')).toBeLessThan(paste.indexOf('WriteClipText'))
    expect.soft(code).toContain('$allowPaste = $false')
    expect.soft(code).toContain('$started -ne $reqStart')
    expect.soft(code).toContain('if ($pasted) { return }')
    const settle = fnBody('Get-PasteSettleMs', 'Test-PasteBusy')
    expect.soft(settle).toContain('return 120')
    expect.soft(settle).toContain('return 600')
    expect.soft(settle).toContain(".StartsWith('win:')")
    expect.soft(settle).toContain(".EndsWith('.exe')")
    const quoted = [...settle.matchAll(/'([a-z0-9][a-z0-9.-]*)'/g)].map((match) => match[1])
    expect.soft(quoted).toEqual([...SLOW_PASTE_HOSTS])
    const wait = fnBody('Wait-PasteSettle', 'Get-ClipDisposition')
    expect.soft(wait).toContain('Get-PasteSettleMs')
    expect.soft(wait).toContain('Test-PasteBusy')
    expect.soft(wait).toContain('1500')
    expect.soft(wait.indexOf('-or $busy')).toBeGreaterThan(-1)
    expect.soft(fnBody('Test-PasteBusy', 'Wait-PasteSettle')).toContain('0x800')
    expect.soft(wait).not.toContain('RestoreClip')
    const disposition = fnBody('Get-ClipDisposition', 'Invoke-GuardedPaste')
    expect.soft(disposition.indexOf("'kept_newer'")).toBeGreaterThan(-1)
    expect.soft(disposition.indexOf("'kept_newer'")).toBeLessThan(disposition.indexOf('RestoreClip'))
    expect.soft(disposition.indexOf('if ($hold)')).toBeLessThan(disposition.indexOf('RestoreClip'))
    expect.soft(disposition).toContain("'restored'")
    expect.soft(disposition).toContain("'left_unrestored'")
    const afterChord = paste.slice(paste.indexOf('SendCtrlV'))
    expect.soft(afterChord.indexOf('Wait-PasteSettle')).toBeGreaterThan(-1)
    expect.soft(afterChord.indexOf('Wait-PasteSettle')).toBeLessThan(afterChord.indexOf('Get-ClipDisposition'))
    expect.soft(afterChord).toContain('Get-ClipDisposition $seqAfterWrite $busy')
    expect.soft(code).toContain(`$OpaqueHash = '${OPAQUE_HASH}'`)
    expect.soft(code).toContain('IsTextPatternAvailableProperty')
    expect.soft(code).toContain('IsValuePatternAvailableProperty')
    expect.soft(code).toContain('IsTextEditPatternAvailableProperty')
    expect.soft(code).toContain('AriaRoleProperty')
    expect.soft(code).toContain('-is [bool]')
    expect.soft(code.indexOf('if ($s.secure)')).toBeLessThan(code.indexOf('Read-Field $element'))
    expect.soft(code).toContain('262144')
    expect.soft(code).not.toMatch(/Invoke-Expression|\biex\b|\[scriptblock\]::Create/)
    expect.soft(code).not.toMatch(/Set-Clipboard|Get-Clipboard|Windows\.Forms|SendKeys|VK_RETURN|\{ENTER\}|keybd_event/)
    expect.soft(code).not.toMatch(/wVk = (?!0;)/)
    expect.soft(code).toContain('wVk = 0;')
    const chord = /static uint SendCtrlV[\s\S]*?\n  \}/.exec(code)?.[0] ?? ''
    expect.soft(chord).toContain('0x11')
    expect.soft(chord).toContain('0x56')
    expect.soft(chord).not.toContain('0x0D')
    for (const clipboard of CLIPBOARDS) {
      expect.soft(code).toContain(`'${clipboard}'`)
      const parsed = parseAxInsert(
        JSON.stringify({
          outcome: 'unverified',
          reason: null,
          method: clipboard === 'not_used' ? 'ax' : 'paste',
          terminal: false,
          sanitized: false,
          textHash: null,
          textLength: 0,
          clipboard,
          attempted: clipboard !== 'not_used'
        })
      )
      expect.soft(parsed?.clipboard).toBe(clipboard)
    }
    const body = axInsertRequestBody({
      pid: 1,
      processStartMs: 2,
      windowId: 'w1',
      token: 't',
      valueHash: OPAQUE_HASH,
      valueLength: 0,
      selectionLocation: 0,
      selectionLength: 0,
      text: 'x',
      allowPaste: false,
      preferPaste: true
    })
    expect.soft(JSON.parse(body)).toMatchObject({ allowPaste: false, preferPaste: false })
    expect.soft(winAxServeLine('ax-insert', body)).toBe(`ax-insert ${body}`)
    expect.soft(winAxServeLine('ping')).toBe('ping')
    expect.soft(winAxServeLine('ax-focus-snapshot')).toBe('ax-focus-snapshot')
  })

  it('chooses 120 ms for a plain edit and 600 ms for Office, Teams, and Chromium', () => {
    expect(windowsPasteRestoreDelayMs('notepad')).toBe(PASTE_RESTORE_FAST_MS)
    expect(windowsPasteRestoreDelayMs('')).toBe(PASTE_RESTORE_FAST_MS)
    expect(windowsPasteRestoreDelayMs('  Notepad.EXE  ')).toBe(PASTE_RESTORE_FAST_MS)
    expect(windowsPasteRestoreDelayMs('Code')).toBe(PASTE_RESTORE_FAST_MS)
    for (const host of SLOW_PASTE_HOSTS) {
      expect(windowsPasteRestoreDelayMs(host)).toBe(PASTE_RESTORE_SLOW_MS)
      expect(windowsPasteRestoreDelayMs(`win:${host}`)).toBe(PASTE_RESTORE_SLOW_MS)
      expect(windowsPasteRestoreDelayMs(`${host.toUpperCase()}.EXE`)).toBe(PASTE_RESTORE_SLOW_MS)
    }
    expect(windowsPasteRestoreDelayMs(' win:WINWORD ')).toBe(PASTE_RESTORE_SLOW_MS)
    expect(windowsPasteRestoreDelayMs('win:Ms-Teams')).toBe(PASTE_RESTORE_SLOW_MS)
    expect(PASTE_RESTORE_FAST_MS).toBe(120)
    expect(PASTE_RESTORE_SLOW_MS).toBe(600)
    expect(new Set(SLOW_PASTE_HOSTS).size).toBe(SLOW_PASTE_HOSTS.length)
  })

  it('refuses a read-only TextPattern before paste so the session can copy the words', () => {
    const read = fnBody('Read-Field', 'Test-UiaFlag')
    expect(read).toContain('IsReadOnlyAttribute')
    expect(read.indexOf('IsReadOnlyAttribute')).toBeLessThan(read.indexOf('GetText('))
    expect(read).toContain('textOnly')
    expect(read).toContain('rangeReadOnly')
    const resolve = fnBody('Resolve-Focus', 'Test-StillBound')
    const editableAt = resolve.indexOf('$s.editable = $true')
    expect(resolve.indexOf('$f.textOnly -and $f.rangeReadOnly')).toBeGreaterThan(-1)
    expect(resolve.indexOf('$f.textOnly -and $f.rangeReadOnly')).toBeLessThan(editableAt)
    expect(resolve).toContain('$s.rangeReadOnly -and -not $s.terminal')
    const insert = code.slice(code.indexOf('function Invoke-Ax'))
    expect(insert).toContain('$first.rangeReadOnly -and -not $terminal')
    const paste = pasteBody()
    const clipAt = paste.indexOf('SaveClip')
    expect(paste.indexOf('$first.rangeReadOnly')).toBeGreaterThan(-1)
    expect(paste.indexOf('$first.rangeReadOnly')).toBeLessThan(clipAt)
  })
})

const armed: ChordWatcherEvent = { type: 'armed' }
const released: ChordWatcherEvent = { type: 'released', reason: 'release' }
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

describe('a dictation turn does not retry a guarded paste', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('an unverified paste fails the turn after one insert', async () => {
    expect.soft(code).toContain('function Invoke-GuardedPaste')
    const { client } = fakeClient({
      insert: inserted({ outcome: 'unverified', method: 'paste', clipboard: 'restored', textHash: sha(TEXT) })
    })
    const begins: string[] = []
    const session = new DictationSession({
      settings: () => ({ enabled: true }),
      gate: {
        signedIn: () => true,
        meetingReserved: () => false,
        onboardingActive: () => false,
        windowVisible: () => true,
        captureBusy: () => false,
        availability: () => ({ ok: true })
      },
      activation: { mint: () => true, revoke: () => undefined },
      stopLease: () => undefined,
      speech: { prewarm: async () => undefined },
      ports: ports(client, { allowPaste: () => true, pasteApps: () => ['WINWORD'] }),
      push: { begin: (payload) => begins.push(payload.turnId), end: () => undefined },
      newTurnId: () => 'turn-1',
      now: () => NOW,
      audit: () => undefined
    })
    session.refresh()
    session.onChordEvent(armed)
    await flush()
    session.report({ turnId: begins[0]!, phase: 'capturing' })
    session.onChordEvent(released)
    session.onTranscript(TEXT)
    await flush()
    expect(client.insert).toHaveBeenCalledTimes(1)
    expect(session.snapshot().state).toBe('failed')
  })

  it('a read-only refusal copies the words once and does not paste again', async () => {
    expect(code).toContain('IsReadOnlyAttribute')
    const copied: string[] = []
    const { client } = fakeClient({
      insert: inserted({
        outcome: 'unsupported',
        reason: 'unsupported',
        method: 'none',
        textHash: null,
        textLength: 0,
        clipboard: 'not_used',
        attempted: false
      })
    })
    const begins: string[] = []
    const session = new DictationSession({
      settings: () => ({ enabled: true }),
      gate: {
        signedIn: () => true,
        meetingReserved: () => false,
        onboardingActive: () => false,
        windowVisible: () => true,
        captureBusy: () => false,
        availability: () => ({ ok: true })
      },
      activation: { mint: () => true, revoke: () => undefined },
      stopLease: () => undefined,
      speech: { prewarm: async () => undefined },
      ports: ports(client, { allowPaste: () => true, pasteApps: () => ['WINWORD'] }),
      rescue: { copy: (text) => (copied.push(text), true) },
      push: { begin: (payload) => begins.push(payload.turnId), end: () => undefined },
      newTurnId: () => 'turn-1',
      now: () => NOW,
      audit: () => undefined
    })
    session.refresh()
    session.onChordEvent(armed)
    await flush()
    session.report({ turnId: begins[0]!, phase: 'capturing' })
    session.onChordEvent(released)
    session.onTranscript(TEXT)
    await flush()
    expect(copied).toEqual([TEXT])
    expect(session.snapshot()).toMatchObject({ state: 'failed', reason: 'copied_instead' })
    expect(client.insert).toHaveBeenCalledTimes(1)
  })
})
