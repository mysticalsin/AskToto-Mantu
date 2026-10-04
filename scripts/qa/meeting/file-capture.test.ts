import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CAPTURE_SAMPLE_RATE,
  CAPTURE_WAV_NAME,
  MAX_SECONDS,
  MIN_SECONDS,
  afconvertArgs,
  buildCaptureWav,
  captureWavSummary,
  englishSentences,
  normalizePcmPeak,
  pcmOf,
  sayArgs,
  wavFromPcm,
  writeCaptureWav
} from './capture-wav.mjs'
import {
  EXPAND_CLICK,
  ASR_ENGINE,
  LINE_COUNT,
  LISTEN_CLICK,
  LISTEN_PRESENT,
  PIN_FAKE_MIC_DEVICE,
  STOP_PRESENT,
  STOP_CLICK,
  TRANSCRIPT_PRESENT,
  TRANSCRIPT_CLICK,
  appSpawnOptions,
  auditHasEvent,
  createCaptureCdpClient,
  createCaptureProfile,
  countTokenMatches,
  describeOverlayPoll,
  distinctiveTokens,
  driveLiveCapture,
  harvestCaptureArtifacts,
  launchSpec,
  meetingFiles,
  reduceCdpTarget,
  revealCollapsedOverlay,
  runWithCaptureProfile,
  runPostReadySteps,
  withTimeout,
  seedProfile
} from './file-capture.mjs'
import { buildReport, diagnosticLine, judge, preconditionReason, smokeWorkDir } from './file-capture-smoke.mjs'

const dirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'file-capture-test-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A stand-in for say + afconvert: records each call and writes a 3 s tone-free WAV where afconvert would. */
function fakeTools() {
  const calls: Array<{ command: string; args: string[] }> = []
  const run = (command: string, args: string[]): void => {
    calls.push({ command, args })
    if (command === '/usr/bin/afconvert') writeFileSync(args[args.length - 1], wavFromPcm(Buffer.alloc(3 * CAPTURE_SAMPLE_RATE * 2)))
  }
  return { calls, run }
}

const observed = (over: Record<string, unknown> = {}) => ({
  ready: true,
  asrEngine: 'whisper',
  auditEvent: true,
  linesReachedMs: 20_000,
  maxLines: 6,
  meetingFilesBefore: 2,
  meetingFilesAfter: 3,
  savedBytes: 900,
  tokenMatches: 5,
  tokenTotal: 12,
  diagnostics: {
    engine: 'ready',
    source: 'fake-file',
    fakeDevice: true,
    getUserMediaFailed: false,
    framesFed: 20,
    peakRms: 0.12,
    firstLineMs: 20_000,
    stderrFakeDeviceInput: true,
    fakeMicPinned: true,
    whisperEngineMessages: 1,
    asrLoadFailedMessages: 0,
    microphoneCaptureFailedMessages: 0,
    backpressureMessages: 0,
    loadingModel: false
  },
  totalMs: 150_000,
  ...over
})

function evalClickExpression(
  expression: string,
  elements: Array<{ label?: string; text?: string; matches?: string[] }> = [],
  options: { transcriptVisible?: boolean } = {}
): { clicked: string[]; result: boolean; selector: string | null } {
  const clicked: string[] = []
  let selector: string | null = null
  const buttonFor = (element: { label?: string; text?: string; matches?: string[] }) => ({
    getAttribute: (name: string) => (name === 'aria-label' ? element.label ?? '' : null),
    textContent: element.text ?? '',
    click: () => { clicked.push(element.label ?? element.text ?? 'button') }
  })
  const document = {
    querySelector: (value: string) => {
      selector = value
      if (value.includes('button[aria-label=')) {
        const labels = [...value.matchAll(/button\[aria-label="([^"]+)"\]/g)].map((match) => match[1])
        const button = elements.find((candidate) => labels.includes(candidate.label ?? ''))
        return button ? buttonFor(button) : null
      }
      const element = elements.find((candidate) => candidate.matches?.includes(value))
      return element ? buttonFor(element) : null
    },
    querySelectorAll: (value: string) => {
      selector = value
      if (value === 'section' && options.transcriptVisible) {
        return [{ firstElementChild: { textContent: 'Transcript' } }]
      }
      if (value === 'section') return []
      return value === 'button' ? elements.map(buttonFor) : []
    }
  }
  const result = Function('document', `return ${expression}`)(document) as boolean
  return { clicked, result, selector }
}

describe('capture WAV: command construction', () => {
  it('speaks with say after a -- guard and converts with afconvert to 16-bit PCM mono', () => {
    expect(sayArgs('Hello there', '/t/a.aiff')).toEqual(['-o', '/t/a.aiff', '--', 'Hello there'])
    expect(afconvertArgs('/t/a.aiff', '/t/a.wav')).toEqual(['-f', 'WAVE', '-d', `LEI16@${CAPTURE_SAMPLE_RATE}`, '-c', '1', '/t/a.aiff', '/t/a.wav'])
  })

  it('uses only the English sentences of the fixture manifest, one say + afconvert pair each', () => {
    const sentences = englishSentences()
    expect(sentences.length).toBeGreaterThan(0)
    const { calls, run } = fakeTools()
    buildCaptureWav({ sentences, run })
    expect(calls.filter((c) => c.command === '/usr/bin/say').map((c) => c.args[3])).toEqual(sentences)
    expect(calls.filter((c) => c.command === '/usr/bin/afconvert')).toHaveLength(sentences.length)
  })

  it('builds a 16-bit PCM mono WAV of 60-180 s with pauses', () => {
    const { run } = fakeTools()
    const { wav, durationSeconds } = buildCaptureWav({ sentences: ['one', 'two'], run })
    expect(durationSeconds).toBeGreaterThanOrEqual(MIN_SECONDS)
    expect(durationSeconds).toBeLessThanOrEqual(MAX_SECONDS)
    expect(wav.toString('latin1', 0, 4)).toBe('RIFF')
    expect(wav.readUInt16LE(20)).toBe(1)
    expect(wav.readUInt16LE(22)).toBe(1)
    expect(wav.readUInt32LE(24)).toBe(CAPTURE_SAMPLE_RATE)
    expect(wav.readUInt16LE(34)).toBe(16)
    expect(pcmOf(wav).length / 2 / CAPTURE_SAMPLE_RATE).toBeCloseTo(durationSeconds, 5)
    // The synthetic speech here is silence, so the pause check is on length: each sentence is followed by more.
    expect(pcmOf(wav).length).toBeGreaterThan(2 * 3 * CAPTURE_SAMPLE_RATE * 2)
  })

  it('reads the PCM through extra chunks before data', () => {
    const pcm = Buffer.from([1, 0, 2, 0])
    const plain = wavFromPcm(pcm)
    const list = Buffer.concat([Buffer.from('LIST'), Buffer.from([4, 0, 0, 0]), Buffer.from('abcd')])
    const withList = Buffer.concat([plain.subarray(0, 36), list, plain.subarray(36)])
    expect(pcmOf(withList)).toEqual(pcm)
  })

  it('normalizes each synthetic speech clip to a VAD-robust peak without clipping', () => {
    const pcm = Buffer.alloc(8)
    pcm.writeInt16LE(100, 0)
    pcm.writeInt16LE(-200, 2)
    pcm.writeInt16LE(0, 4)
    pcm.writeInt16LE(50, 6)
    const normalized = normalizePcmPeak(pcm, 0.5)
    expect(normalized.readInt16LE(0)).toBe(8192)
    expect(normalized.readInt16LE(2)).toBe(-16384)
    expect(normalized.readInt16LE(4)).toBe(0)
    expect(normalized.readInt16LE(6)).toBe(4096)
  })

  it('leaves all-silent PCM silent when normalizing', () => {
    expect(normalizePcmPeak(Buffer.alloc(6))).toEqual(Buffer.alloc(6))
  })

  it('writes the WAV into the profile and reports its sha256 and duration', () => {
    const profile = tempDir()
    const { run } = fakeTools()
    const out = writeCaptureWav(profile, { sentences: ['one'], run })
    expect(out.path).toBe(join(profile, CAPTURE_WAV_NAME))
    expect(out.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(readFileSync(out.path).length).toBeGreaterThan(44)
    expect(out.durationSeconds).toBeGreaterThanOrEqual(MIN_SECONDS)
  })

  it('leaves the WAV readable by Chromium helper processes while still inside the profile', () => {
    const profile = tempDir()
    const { run } = fakeTools()
    const out = writeCaptureWav(profile, { sentences: ['one'], run })
    expect(out.path.startsWith(profile)).toBe(true)
    const mode = statSync(out.path).mode & 0o777
    if (process.platform === 'win32') {
      expect(mode & 0o444).toBe(0o444)
      expect(mode & 0o111).toBe(0)
    } else {
      expect(mode).toBe(0o644)
    }
  })

  it('formats the CLI summary as only the WAV sha256 and duration', () => {
    const sha256 = 'a'.repeat(64)
    expect(captureWavSummary({ sha256, durationSeconds: 72.25 })).toBe(`sha256=${sha256} duration=72.3s`)
  })
})

describe('profile seeding and launch', () => {
  it('seeds onboarding done, fast local English Whisper ASR and the local LLM off', () => {
    const profile = tempDir()
    const { settings } = seedProfile(profile)
    const saved = JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8'))
    expect(saved).toEqual(settings)
    expect(saved.onboardingDone).toBe(true)
    expect(saved.asrEngine).toBe('whisper')
    expect(saved.asrQuality).toBe('fast')
    expect(saved.asrLanguage).toBe('English')
    expect(saved.overlayPlacement).toBe('top-center')
    expect(saved.overlayLayout).toBe('bar')
    expect(saved.localLlm.enabled).toBe(false)
    expect(saved.audioSource).toBe('mic')
    expect(saved.encryptTranscripts).toBe(false)
    expect(saved.meetingsFolder.startsWith(profile)).toBe(true)
  })

  it('launches with the isolated profile, the WAV inside it and a debugging port', () => {
    const spec = launchSpec({ executable: '/x/Metis QA', profileDir: '/p', wavPath: '/p/qa-capture.wav', port: 9555, baseEnv: { PATH: '/bin' } })
    expect(spec.command).toBe('/x/Metis QA')
    expect(spec.args).toEqual(['--remote-debugging-port=9555'])
    expect(spec.env).toEqual({ PATH: '/bin', ASKTOTO_USERDATA: '/p', METIS_QA_CAPTURE_FILE: '/p/qa-capture.wav' })
  })

  it('passes a synchronously opened stderr fd to the packaged app spawn options', () => {
    const spec = launchSpec({ executable: '/x/Metis QA', profileDir: '/p', wavPath: '/p/qa-capture.wav', port: 9555, baseEnv: { PATH: '/bin' } })
    expect(appSpawnOptions(spec, 19)).toEqual({
      env: {
        PATH: '/bin',
        ASKTOTO_USERDATA: '/p',
        METIS_QA_CAPTURE_FILE: '/p/qa-capture.wav',
        ELECTRON_ENABLE_LOGGING: '1',
        ASKTOTO_DEBUG_RENDERER: '1'
      },
      stdio: ['ignore', 'ignore', 19]
    })
    expect(appSpawnOptions(spec).stdio).toEqual(['ignore', 'ignore', 'ignore'])
  })

  it('counts saved meetings without the index or the hidden brain', () => {
    const profile = tempDir()
    const { meetingsFolder } = seedProfile(profile)
    expect(meetingFiles(meetingsFolder)).toHaveLength(2)
    writeFileSync(join(meetingsFolder, 'README.md'), 'bookkeeping')
    writeFileSync(join(meetingsFolder, '2026-09-30_100000-new.md'), 'x')
    mkdirSync(join(meetingsFolder, 'sub'))
    writeFileSync(join(meetingsFolder, 'sub', 'more.md'), 'x')
    expect(meetingFiles(meetingsFolder)).toHaveLength(4)
  })

  it('finds the audit event in the live or a rotated log, and only that event', () => {
    const profile = tempDir()
    mkdirSync(join(profile, 'logs'))
    writeFileSync(join(profile, 'logs', 'audit.log'), `${JSON.stringify({ event: 'app.start' })}\nnot json\n`)
    expect(auditHasEvent(profile)).toBe(false)
    writeFileSync(join(profile, 'logs', 'audit-170.log'), `${JSON.stringify({ event: 'qa.capture.file_source', active: true })}\n`)
    expect(auditHasEvent(profile)).toBe(true)
  })

  it('harvests audit, saved-meeting and token counts after a post-ready driver failure', () => {
    const profile = tempDir()
    const { meetingsFolder } = seedProfile(profile)
    const before = meetingFiles(meetingsFolder)
    mkdirSync(join(profile, 'logs'))
    writeFileSync(join(profile, 'logs', 'audit.log'), `${JSON.stringify({ event: 'qa.capture.file_source', active: true })}\n`)
    const saved = join(meetingsFolder, '2026-09-30_100000-new.md')
    writeFileSync(saved, 'The alpha budget confirm words are final.')
    const observedState = observed({ auditEvent: false, meetingFilesAfter: before.length, savedBytes: 0, tokenMatches: 0, tokenTotal: 0 })

    harvestCaptureArtifacts(observedState, {
      profileDir: profile,
      meetingsFolder,
      before,
      sentences: ['Alpha budget confirm.', 'Final words.']
    })

    expect(observedState.auditEvent).toBe(true)
    expect(observedState.meetingFilesAfter).toBe(before.length + 1)
    expect(observedState.savedBytes).toBeGreaterThan(0)
    expect(observedState.tokenMatches).toBe(5)
    expect(observedState.tokenTotal).toBe(5)
  })
})

describe('capture profile ownership and sandbox readability', () => {
  const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }

  it('keeps a hosted Mac fixture in its fresh sandbox-readable profile and preserves the app and neighboring plugins', () => {
    const home = tempDir()
    const work = tempDir()
    const audio = join(realpathSync(home), 'Library', 'Audio', 'Plug-Ins')
    mkdirSync(audio, { recursive: true })
    const neighbor = join(audio, 'existing-plugin.component')
    writeFileSync(neighbor, 'existing plugin')
    const app = join(work, 'app')
    mkdirSync(app)
    const installed = join(app, 'verified-app-bytes')
    writeFileSync(installed, 'verified app')

    const owned = createCaptureProfile(work, { platform: 'darwin', userHome: home, env: hosted })
    const second = createCaptureProfile(work, { platform: 'darwin', userHome: home, env: hosted })
    expect(owned.profileDir.startsWith(join(audio, 'metis-qa-capture-'))).toBe(true)
    expect(owned.profileDir).not.toBe(second.profileDir)
    expect(owned.profileDir.startsWith(work)).toBe(false)
    const { run } = fakeTools()
    const wav = writeCaptureWav(owned.profileDir, { sentences: ['one'], run })
    expect(wav.path).toBe(join(owned.profileDir, CAPTURE_WAV_NAME))

    owned.cleanup()
    owned.cleanup()
    expect(existsSync(owned.profileDir)).toBe(false)
    expect(existsSync(second.profileDir)).toBe(true)
    expect(readFileSync(neighbor, 'utf8')).toBe('existing plugin')
    expect(readFileSync(installed, 'utf8')).toBe('verified app')
    second.cleanup()
  })

  it.each([
    ['local execution', {}],
    ['a self-hosted runner', { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' }],
    ['an unverified runner', { RUNNER_ENVIRONMENT: 'github-hosted' }]
  ])('refuses %s before touching the injected Mac home', (_label, env) => {
    const home = tempDir()
    expect(() => createCaptureProfile(tempDir(), { platform: 'darwin', userHome: home, env }))
      .toThrow('capture-profile-hosted-ci-required')
    expect(existsSync(join(home, 'Library'))).toBe(false)
  })

  it('refuses an audio-directory symlink before creating files outside the allowed root', () => {
    const home = tempDir()
    const outside = tempDir()
    mkdirSync(join(home, 'Library'))
    symlinkSync(outside, join(home, 'Library', 'Audio'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(() => createCaptureProfile(tempDir(), { platform: 'darwin', userHome: home, env: hosted }))
      .toThrow('capture-profile-parent-untrusted')
    expect(existsSync(join(outside, 'Plug-Ins'))).toBe(false)
  })

  it('refuses to clean a replaced profile and leaves the replacement and original data intact', () => {
    const home = tempDir()
    const owned = createCaptureProfile(tempDir(), { platform: 'darwin', userHome: home, env: hosted })
    const original = `${owned.profileDir}-moved`
    writeFileSync(join(owned.profileDir, 'original'), 'owned synthetic data')
    renameSync(owned.profileDir, original)
    mkdirSync(owned.profileDir)
    const replacement = join(owned.profileDir, 'replacement')
    writeFileSync(replacement, 'unowned data')

    expect(() => owned.cleanup()).toThrow('capture-profile-cleanup-unowned')
    expect(readFileSync(replacement, 'utf8')).toBe('unowned data')
    expect(readFileSync(join(original, 'original'), 'utf8')).toBe('owned synthetic data')
  })

  it('preserves the work-directory profile location on nonmac platforms without touching the injected home', () => {
    const home = tempDir()
    const work = tempDir()
    const owned = createCaptureProfile(work, { platform: 'linux', userHome: home, env: {} })
    expect(owned.profileDir).toBe(join(work, 'profile'))
    expect(existsSync(owned.profileDir)).toBe(true)
    expect(existsSync(join(home, 'Library'))).toBe(false)
    owned.cleanup()
  })

  it('cleans the owned profile even when installer or WAV setup fails before readiness', async () => {
    const calls: string[] = []
    const setupError = new Error('synthetic setup failed')
    const profile = { profileDir: '/injected/profile', cleanup: () => { calls.push('cleanup') } }
    await expect(runWithCaptureProfile(profile, async () => { throw setupError })).rejects.toBe(setupError)
    expect(calls).toEqual(['cleanup'])
  })

  it('keeps an owned-profile cleanup failure after readiness as FAIL', async () => {
    const state = observed()
    const profile = { profileDir: '/injected/profile', cleanup: () => { throw new Error('capture-profile-cleanup-unowned') } }
    const returned = await runWithCaptureProfile(profile, async () => state)
    expect(returned).toBe(state)
    expect(returned.driverError).toBe(true)
    expect(judge(returned)).toMatchObject({ verdict: 'FAIL', exitCode: 1 })
  })

  it('surfaces an owned-profile cleanup failure before readiness as a precondition error', async () => {
    const cleanupError = new Error('capture-profile-cleanup-unowned')
    const profile = { profileDir: '/injected/profile', cleanup: () => { throw cleanupError } }
    await expect(runWithCaptureProfile(profile, async () => ({ ready: false }))).rejects.toBe(cleanupError)
  })
})

describe('Bar driver controls', () => {
  it.each([
    ['Listen', LISTEN_CLICK, { label: 'Start listening' }, 'Start listening'],
    ['collapsed Expand', EXPAND_CLICK, { label: 'Expand Métis' }, 'Expand Métis'],
    ['Transcript', TRANSCRIPT_CLICK, { text: 'View Transcript' }, 'View Transcript'],
    ['Right edge Stop', STOP_CLICK, { label: 'Stop meeting' }, 'Stop meeting'],
    ['Stop', STOP_CLICK, { label: 'End meeting' }, 'End meeting']
  ])('clicks the real %s control and reports success', (_name, expression, button, clicked) => {
    expect(evalClickExpression(expression, [button])).toMatchObject({
      clicked: [clicked],
      result: true,
      selector: 'button'
    })
  })

  it('clicks the legacy data-bar transcript control when present', () => {
    expect(evalClickExpression(TRANSCRIPT_CLICK, [{ text: 'legacy transcript', matches: ['[data-bar-transcript]'] }])).toMatchObject({
      clicked: ['legacy transcript'],
      result: true,
      selector: '[data-bar-transcript]'
    })
  })

  it('does not hide an already visible transcript panel', () => {
    expect(evalClickExpression(TRANSCRIPT_CLICK, [{ label: 'Hide transcript', text: 'Transcript' }], { transcriptVisible: true })).toMatchObject({
      clicked: [],
      result: true,
      selector: 'section'
    })
  })

  it('recognizes the active Stop controls before the smoke starts counting transcript lines', () => {
    expect(evalClickExpression(STOP_PRESENT, [{ label: 'Stop and end meeting' }]).result).toBe(true)
    expect(evalClickExpression(STOP_PRESENT, [{ label: 'Stop meeting' }]).result).toBe(true)
    expect(evalClickExpression(STOP_PRESENT, [{ label: 'End meeting' }]).result).toBe(true)
    expect(evalClickExpression(STOP_PRESENT, [{ label: 'Start listening' }]).result).toBe(false)
  })

  it('checks transcript visibility without toggling the Bar transcript control', () => {
    expect(evalClickExpression(TRANSCRIPT_PRESENT, [{ text: 'Transcript' }], { transcriptVisible: true })).toMatchObject({
      clicked: [],
      result: true
    })
    expect(evalClickExpression(TRANSCRIPT_PRESENT, [{ text: 'Transcript' }])).toMatchObject({
      clicked: [],
      result: false
    })
  })

  it.each([
    ['Listen', LISTEN_CLICK],
    ['Expand', EXPAND_CLICK],
    ['Transcript', TRANSCRIPT_CLICK],
    ['Stop', STOP_CLICK]
  ])('reports false when the %s control is absent', (_name, expression) => {
    expect(evalClickExpression(expression).result).toBe(false)
  })
})

describe('CDP overlay discovery diagnostics', () => {
  it("pins the isolated profile to Chromium's fake microphone before Listen starts", async () => {
    const settings = { micDeviceId: '' }
    const calls: Array<Record<string, unknown>> = []
    const navigator = {
      mediaDevices: {
        enumerateDevices: async () => [
          { kind: 'audioinput', label: 'MacBook Microphone', deviceId: 'real-input' },
          { kind: 'audioinput', label: 'Fake Audio Input', deviceId: 'fake-input' }
        ]
      }
    }
    const window = {
      toto: {
        setSettings: async (patch: Record<string, unknown>) => {
          calls.push(patch)
          Object.assign(settings, patch)
          return settings
        },
        getSettings: async () => settings
      }
    }

    await expect(Function('navigator', 'window', `return ${PIN_FAKE_MIC_DEVICE}`)(navigator, window)).resolves.toEqual({
      fakeDevice: true,
      pinned: true
    })
    expect(calls).toEqual([{ micDeviceId: 'fake-input' }])
  })

  it('expands a parked Bar shell before declaring the Listen control absent', async () => {
    let expanded = false
    const evaluations: string[] = []
    const page = {
      evaluate: async (expression: string) => {
        evaluations.push(expression)
        if (expression === EXPAND_CLICK) {
          expanded = true
          return true
        }
        if (expression.includes('button[aria-label="Start listening"]')) return expanded
        return false
      }
    }

    await expect(revealCollapsedOverlay(page)).resolves.toBe(true)
    expect(evaluations[0]).toBe(EXPAND_CLICK)
    expect(evaluations.some((expression) => expression.includes('button[aria-label="Start listening"]'))).toBe(true)
  })

  it('reduces target URLs to scheme, basename and hash only', () => {
    expect(reduceCdpTarget({ type: 'page', url: 'file:///private/tmp/App.app/Contents/Resources/index.html#/bar' })).toEqual({
      type: 'page',
      url: 'file:index.html#/bar'
    })
    expect(reduceCdpTarget({ type: 'background_page', url: 'devtools://devtools/bundled/inspector.html' })).toEqual({
      type: 'background_page',
      url: 'devtools:inspector.html'
    })
  })

  it('describes a no-overlay poll with counts, reduced targets, listen result and button labels only', () => {
    const reason = describeOverlayPoll(
      [
        { type: 'page', url: 'file:///private/tmp/App.app/Contents/Resources/index.html#/bar' },
        { type: 'background_page', url: 'devtools://devtools/bundled/inspector.html' },
        { type: 'page', url: 'about:blank' }
      ],
      [
        { status: 'absent', buttons: ['Settings', 'Stop meeting'] },
        { status: 'not-checked', buttons: [] },
        { status: 'timeout', buttons: [] }
      ]
    )
    expect(reason).toBe('no overlay page; targets=3; page file:index.html#/bar listen=false buttons=Settings|Stop meeting; background_page devtools:inspector.html listen=not-checked buttons=; page about:blank listen=timed-out buttons=')
    expect(reason).not.toContain('/private/')
  })

  it('bounds a CDP target that never answers', async () => {
    await expect(withTimeout(new Promise(() => {}), 1, 'CDP evaluate')).rejects.toMatchObject({
      name: 'TimeoutError',
      message: 'CDP evaluate timed out'
    })
  })
})

describe('Listen deadline through the actual driver controls', () => {
  function scenario(firstLineAtMs: number) {
    let clock = 0
    let listenAt = 0
    const evaluated: string[] = []
    const page = {
      evaluate: async (expression: string) => {
        evaluated.push(expression)
        if (expression === LISTEN_CLICK) { listenAt = clock; return true }
        if (expression === STOP_PRESENT) return clock - listenAt >= 9_000
        if (expression === TRANSCRIPT_PRESENT) return clock - listenAt >= 18_000
        if (expression === TRANSCRIPT_CLICK) return true
        if (expression === LINE_COUNT) return clock - listenAt >= firstLineAtMs ? 2 : 0
        throw new Error('unexpected synthetic control')
      }
    }
    const poll = async (probe: () => Promise<unknown>, timeoutMs: number, intervalMs = 1000) => {
      const deadline = clock + timeoutMs
      for (;;) {
        const value = await probe()
        if (value) return value
        if (clock >= deadline) return null
        clock = Math.min(deadline, clock + intervalMs)
      }
    }
    const state = observed({ linesReachedMs: null, maxLines: 0, diagnostics: { ...observed().diagnostics, firstLineMs: null } })
    return { page, poll, state, now: () => clock, evaluated }
  }

  it('rejects two lines first seen at 130 s even when Stop and transcript readiness consumed 18 s', async () => {
    const run = scenario(130_000)
    await driveLiveCapture(run.page, run.state, { now: run.now, poll: run.poll })
    expect(run.evaluated[0]).toBe(LISTEN_CLICK)
    expect(run.evaluated).toContain(STOP_PRESENT)
    expect(run.evaluated).toContain(TRANSCRIPT_CLICK)
    expect(run.state.linesReachedMs).toBeNull()
    expect(run.now()).toBe(120_000)
    expect(judge(run.state)).toMatchObject({ verdict: 'FAIL', checks: { liveLines: false } })
  })

  it.each([119_000, 120_000])('records lines at %s ms against the Listen action without resetting after delayed UI', async (firstLineAtMs) => {
    const run = scenario(firstLineAtMs)
    await driveLiveCapture(run.page, run.state, { now: run.now, poll: run.poll })
    expect(run.state.linesReachedMs).toBe(firstLineAtMs)
    expect(run.state.diagnostics.firstLineMs).toBe(firstLineAtMs)
    expect(judge(run.state)).toMatchObject({ verdict: 'PASS', checks: { liveLines: true } })
  })
})

describe('capture CDP evaluation under collected and late results', () => {
  type Request = { id: number; method: string; params: { expression?: string; awaitPromise?: boolean; returnByValue?: boolean } }
  class FakeSocket {
    requests: Request[] = []
    world: Record<string, unknown> = { window: { toto: { getSettings: async () => ({ asrEngine: 'whisper' }) } } }
    holdRelease = false
    private listeners: Array<(event: { data: string }) => void> = []

    addEventListener(_name: string, listener: (event: { data: string }) => void) { this.listeners.push(listener) }
    close() {}
    private reply(message: Record<string, unknown>) {
      for (const listener of this.listeners) listener({ data: JSON.stringify(message) })
    }
    send(raw: string) {
      const request = JSON.parse(raw) as Request
      this.requests.push(request)
      void Promise.resolve().then(() => {
        if (request.method !== 'Runtime.evaluate') { this.reply({ id: request.id, result: {} }); return }
        try {
          const expression = request.params.expression ?? ''
          const controls = new Map<string, unknown>([[LISTEN_PRESENT, true], [STOP_PRESENT, true], [LINE_COUNT, 2]])
          const value = controls.has(expression)
            ? controls.get(expression)
            : Function('globalThis', 'window', `return (${expression})`)(this.world, this.world.window)
          if (this.holdRelease && expression.startsWith('void (globalThis.')) return
          if (request.params.awaitPromise) {
            const pins = this.world.__st1pending as Record<string, unknown> | undefined
            if (!(value instanceof Promise) || !Object.values(pins ?? {}).includes(value)) {
              this.reply({ id: request.id, error: { code: -32000, message: 'Promise was collected' } })
              return
            }
            void value.then(
              (answer) => this.reply({ id: request.id, result: { result: { value: answer } } }),
              () => this.reply({ id: request.id, result: { exceptionDetails: { text: 'synthetic rejected result' } } })
            )
          } else {
            this.reply({ id: request.id, result: { result: value instanceof Promise ? { subtype: 'promise' } : { value } } })
          }
        } catch {
          this.reply({ id: request.id, result: { exceptionDetails: { text: 'synthetic evaluation failure' } } })
        }
      })
    }
  }

  it.each([[LISTEN_PRESENT, true], [STOP_PRESENT, true], [LINE_COUNT, 2]])('does not await a weak wrapper for synchronous control %s', async (expression, expected) => {
    const socket = new FakeSocket()
    const client = createCaptureCdpClient(socket)
    await expect(client.evaluate(expression)).resolves.toBe(expected)
    expect(socket.requests[0].params).not.toHaveProperty('awaitPromise')
  })

  it('keeps the async ASR evaluation pinned until its answer, unwraps it, then releases synchronously', async () => {
    const socket = new FakeSocket()
    const client = createCaptureCdpClient(socket)
    await expect(client.evaluate(ASR_ENGINE, { awaitPromise: true })).resolves.toBe('whisper')
    expect(socket.requests).toHaveLength(2)
    expect(socket.requests[0].params.awaitPromise).toBe(true)
    expect(socket.requests[1].params).not.toHaveProperty('awaitPromise')
    expect(socket.world.__st1pending).toEqual({})
  })

  it('holds concurrent async pins separately and releases each answer independently', async () => {
    const socket = new FakeSocket()
    let resolveFirst!: (value: number) => void
    let resolveSecond!: (value: number) => void
    socket.world.first = new Promise<number>((resolve) => { resolveFirst = resolve })
    socket.world.second = new Promise<number>((resolve) => { resolveSecond = resolve })
    const client = createCaptureCdpClient(socket)
    const first = client.evaluate('globalThis.first', { awaitPromise: true })
    const second = client.evaluate('globalThis.second', { awaitPromise: true })
    await Promise.resolve()
    expect(Object.keys(socket.world.__st1pending as object)).toHaveLength(2)
    resolveFirst(1)
    await expect(first).resolves.toBe(1)
    expect(Object.keys(socket.world.__st1pending as object)).toHaveLength(1)
    resolveSecond(2)
    await expect(second).resolves.toBe(2)
    expect(socket.world.__st1pending).toEqual({})
  })

  it('unwraps a rejected async result as an error and still releases its pin', async () => {
    const socket = new FakeSocket()
    const client = createCaptureCdpClient(socket)
    await expect(client.evaluate('Promise.reject(new Error("synthetic failure"))', { awaitPromise: true })).rejects.toThrow()
    expect(socket.requests).toHaveLength(2)
    expect(socket.world.__st1pending).toEqual({})
  })

  it('bounds an unanswered release instead of hanging after a valid async result', async () => {
    vi.useFakeTimers()
    try {
      const socket = new FakeSocket()
      socket.holdRelease = true
      const client = createCaptureCdpClient(socket)
      const rejected = expect(client.evaluate('Promise.resolve(42)', { awaitPromise: true, timeoutMs: 100, releaseTimeoutMs: 20 }))
        .rejects.toMatchObject({ name: 'TimeoutError' })
      await vi.advanceTimersByTimeAsync(200)
      await rejected
      expect(socket.world.__st1pending).toEqual({})
    } finally { vi.useRealTimers() }
  })

  it('bounds a never-settling evaluation, releases it and contains a later rejection before the next sync answer', async () => {
    vi.useFakeTimers()
    try {
      const socket = new FakeSocket()
      let rejectLate!: (error: Error) => void
      socket.world.late = new Promise((_resolve, reject) => { rejectLate = reject })
      const client = createCaptureCdpClient(socket)
      const rejected = expect(client.evaluate('globalThis.late', { awaitPromise: true, timeoutMs: 100, releaseTimeoutMs: 20 }))
        .rejects.toMatchObject({ name: 'TimeoutError' })
      await vi.advanceTimersByTimeAsync(200)
      await rejected
      expect(socket.world.__st1pending).toEqual({})
      rejectLate(new Error('late synthetic rejection'))
      await Promise.resolve()
      await expect(client.evaluate('42')).resolves.toBe(42)
    } finally { vi.useRealTimers() }
  })
})

describe('transcript tokens', () => {
  it('takes distinctive words of the sentences and counts whole-word matches only', () => {
    const tokens = distinctiveTokens(['Please confirm the budget by Friday.', 'The budget is final.'])
    expect(tokens).toEqual(['confirm', 'budget', 'friday', 'final'])
    expect(countTokenMatches('We CONFIRM the budgets and friday', tokens)).toBe(2)
  })
})

describe('verdicts', () => {
  it('PASS when every check holds', () => {
    expect(judge(observed())).toMatchObject({ verdict: 'PASS', exitCode: 0 })
  })

  it.each([
    ['no audit event', { auditEvent: false }],
    ['fewer than 2 live lines', { linesReachedMs: null, maxLines: 1 }],
    ['lines later than 120 s', { linesReachedMs: 121_000 }],
    ['no saved meeting', { meetingFilesAfter: 2, savedBytes: 0 }],
    ['an empty saved meeting', { savedBytes: 0 }],
    ['fewer than 3 tokens', { tokenMatches: 2 }],
    ['a driver error after the app was ready', { driverError: true }],
    ['over 180 s', { totalMs: 180_001 }]
  ])('FAIL on %s', (_name, over) => {
    expect(judge(observed(over))).toMatchObject({ verdict: 'FAIL', exitCode: 1 })
  })

  it('a post-ready driver error is FAIL, never PRECONDITION', () => {
    const outcome = judge(observed({ driverError: true, auditEvent: false, linesReachedMs: null }))
    expect(outcome).toMatchObject({ verdict: 'FAIL', exitCode: 1 })
    expect(outcome.checks?.driverCompleted).toBe(false)
  })

  it('returns FAIL observations when saved-file harvest throws after readiness', async () => {
    const observedState = observed()
    const completedCleanup: string[] = []

    const returned = await runPostReadySteps(observedState, {
      drive: async () => ['saved.md'],
      harvest: async () => { throw new Error('saved meeting became unreadable') },
      cleanup: [async () => { completedCleanup.push('removed work directory') }]
    })

    expect(returned).toBe(observedState)
    expect(returned).toMatchObject({ ready: true, driverError: true })
    expect(completedCleanup).toEqual(['removed work directory'])
    expect(judge(returned)).toMatchObject({ verdict: 'FAIL', exitCode: 1 })
  })

  it('contains one post-ready cleanup failure and still runs later cleanup steps', async () => {
    const observedState = observed()
    const completedCleanup: string[] = []

    const returned = await runPostReadySteps(observedState, {
      drive: async () => ['saved.md'],
      harvest: async () => {},
      cleanup: [
        async () => { throw new Error('diagnostic copy failed') },
        async () => { completedCleanup.push('removed work directory') }
      ]
    })

    expect(returned).toMatchObject({ ready: true, driverError: true })
    expect(completedCleanup).toEqual(['removed work directory'])
    expect(judge(returned)).toMatchObject({ verdict: 'FAIL', exitCode: 1 })
  })

  it('PRECONDITION (exit 2) when the app never became ready', () => {
    expect(judge({ ready: false })).toEqual({ verdict: 'PRECONDITION', exitCode: 2, checks: null, reason: null })
  })

  it('PRECONDITION records a short content-free reason', () => {
    const reason = preconditionReason(new Error('spawn failed before app readiness at /private/tmp/metis-profile: ' + 'x'.repeat(300)))
    expect(reason).toHaveLength(200)
    expect(reason).toContain('[path]')
    expect(reason).not.toContain('/private/')
    const outcome = judge({ ready: false, reason })
    expect(outcome).toMatchObject({ verdict: 'PRECONDITION', exitCode: 2, checks: null, reason })
    expect(buildReport({ ready: false, reason }, outcome)).toEqual({ verdict: 'PRECONDITION', reason })
  })
})

describe('the report', () => {
  it('records the ASR engine and only numbers and booleans otherwise', () => {
    const outcome = judge(observed())
    const report = buildReport(observed(), outcome)
    expect(report.asrEngine).toBe('whisper')
    expect(report.diagnostics).toMatchObject({
      engine: 'ready',
      source: 'fake-file',
      framesFed: 20,
      firstLineMs: 20_000
    })
    const leaves: unknown[] = []
    const walk = (value: unknown): void => {
      if (value && typeof value === 'object') Object.values(value).forEach(walk)
      else leaves.push(value)
    }
    walk({ ...report, asrEngine: undefined })
    for (const leaf of leaves) expect(['number', 'boolean', 'string', 'undefined'].includes(typeof leaf) || leaf === null).toBe(true)
    expect(leaves.filter((leaf) => typeof leaf === 'string')).toEqual(['PASS', 'ready', 'fake-file'])
  })

  it('prints one content-free diagnostic line for failed hosted smokes', () => {
    expect(diagnosticLine(buildReport(observed({ linesReachedMs: null, diagnostics: { ...observed().diagnostics, source: 'fake-unreadable', framesFed: 0, peakRms: 0, firstLineMs: null } }), judge(observed({ linesReachedMs: null }))))).toBe(
      'DIAG engine=ready source=fake-unreadable framesFed=0/peak=0.0000 firstLineMs=null'
    )
  })

  it('can report no engine signal without calling it loading', () => {
    const report = buildReport(observed({ diagnostics: { ...observed().diagnostics, engine: 'no-signal', loadingModel: false, whisperEngineMessages: 0 } }), judge(observed()))
    expect(report.diagnostics?.engine).toBe('no-signal')
  })

  it.each([
    ['PASS report', buildReport(observed(), judge(observed()))],
    ['PRECONDITION report', buildReport({ ready: false, reason: 'spawn failed before app readiness' }, judge({ ready: false, reason: 'spawn failed before app readiness' }))]
  ])('carries no fixture sentence, token or local path in the %s', (_name, report) => {
    const text = JSON.stringify(report).toLowerCase()
    for (const sentence of englishSentences()) expect(text).not.toContain(sentence.toLowerCase())
    for (const token of distinctiveTokens(englishSentences())) expect(text).not.toContain(token)
    for (const forbidden of ['/users/', '/private/', 'qa-capture.wav', 'capture-meetings']) expect(text).not.toContain(forbidden)
  })
})

describe('smoke runner workspace', () => {
  it('keeps the installed app work directory under the artifact workspace', () => {
    const workspace = process.platform === 'win32' ? 'D:\\workspace\\repo' : '/workspace/repo'
    expect(smokeWorkDir('capture-report', workspace)).toBe(resolve(workspace, 'capture-report', 'work'))
  })
})
