import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, ASK_MEMORY_IDLE_MS } from '@shared/ipc'
import { isTransient } from './llm/retry'
import { createListeningStateHandler } from './listening-state-ipc'
import { sourceIndexOf } from '../../scripts/lib/source-layout'
import { readModuleSource } from '../test-helpers/module-source'

// Source-contract lock for Tony's 2026-08-04 requirement: a plain typed/screen question asked OUTSIDE a
// live meeting must not inherit the previous question's Q&A ("it uses the old conversation info in the
// next question"). Cross-question state rides in TWO independent carriers — the renderer's history array
// and the server-side Dust conversation — so the boundary is enforced at main's single ask choke point
// (IPC.askStart), where both are cleared in the same breath. attempt()/the gate are nested closures over
// the per-request IPC handler and are never unit-tested directly (no index.test.ts exists — same rationale
// as pinned-agent-boundary.contract.test.ts), so the invariant is pinned here against the actual source.
const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')
const rendererDir = join(__dirname, '..', 'renderer', 'src')
const appSrc = readModuleSource(rendererDir, './App').text
const askSrc = readModuleSource(rendererDir, './features/answer/useAskController').text
// The follow-up-memory effects moved out of App.tsx into lib/conversation-memory.ts (c07eb166); App still
// owns the refs and passes them in.
const conversationMemorySrc = readModuleSource(
  join(__dirname, '..', 'renderer', 'src'),
  './lib/conversation-memory'
).text
const onboardingSrc = readFileSync(
  join(__dirname, '..', 'renderer', 'src', 'components', 'OnboardingExperience.tsx'),
  'utf8'
)

describe('fresh-question boundary at the askStart choke point', () => {
  it('askFollowUpMemory defaults to ON — a follow-up ("make it shorter") carries the turn it refers to', () => {
    expect(BaseSettingsSchema.shape.askFollowUpMemory.parse(undefined)).toBe(true)
    expect(DEFAULT_SETTINGS.askFollowUpMemory).toBe(true)
  })

  it('the gate targets exactly the plain interactive surface: answer/vision, no overrides, not listening', () => {
    const start = sourceIndexOf(indexSrc, '// Fresh-question boundary (see the state block above)')
    expect(start).toBeGreaterThan(-1)
    const body = indexSrc.slice(start, start + 1200)
    expect(body).toMatch(/req\.mode === 'answer' \|\| req\.mode === 'vision'/)
    expect(body).toMatch(/!req\.agentOverride/)
    expect(body).toMatch(/!req\.providerOverride/)
    expect(body).toMatch(/!listeningActive/)
  })

  it('the gate clears BOTH carriers together — renderer history and the server-side Dust conversation', () => {
    const start = sourceIndexOf(
      indexSrc,
      'if (!followUpMemoryContinues() || !s.askFollowUpMemory || Date.now() - lastPlainAskAt > ASK_MEMORY_IDLE_MS) {'
    )
    expect(start).toBeGreaterThan(-1)
    const body = indexSrc.slice(start, start + 200)
    expect(body).toMatch(/req\.history = \[\]/)
    expect(body).toMatch(/resetDustConversation\(\)/)
  })

  it('opted-in follow-up memory still expires after idle (no unbounded carry-forward)', () => {
    expect(ASK_MEMORY_IDLE_MS).toBe(10 * 60 * 1000)
    expect(indexSrc).toMatch(/Date\.now\(\) - lastPlainAskAt > ASK_MEMORY_IDLE_MS/)
    expect(indexSrc).toMatch(/lastPlainAskAt = Date\.now\(\)/)
  })

  it('listeningState keeps the boundary suspended during a live meeting', async () => {
    const meetingPhaseIpc = readModuleSource(join(__dirname, 'ipc'), './meeting-phase-ipc').text
    const start = sourceIndexOf(meetingPhaseIpc, 'IPC.listeningState')
    expect(start).toBeGreaterThan(-1)
    expect(meetingPhaseIpc.slice(start, start + 500)).toMatch(/setListeningActive,/)

    let listeningActive = false
    const handler = createListeningStateHandler({
      assertMainWindow: () => {},
      requireAuth: () => true,
      acceptTransition: () => true,
      consumeMeetingStartActivation: () => true,
      setListeningActive: (on) => {
        listeningActive = on
      },
      setTrayRecording: () => {},
      setRecordingPowerSaveBlock: () => {},
      onMeetingStart: () => {},
      releaseParakeet: async () => {},
      releaseSpeakerEmbedding: async () => {}
    })
    const freshQuestionBoundaryOpen = (): boolean => !listeningActive

    await handler({}, true)
    expect(freshQuestionBoundaryOpen()).toBe(false)
    await handler({}, false)
    expect(freshQuestionBoundaryOpen()).toBe(true)
  })

  it('IPC.askResetContext resets the Dust conversation — "New chat" is no longer a no-op for Dust users', () => {
    const start = sourceIndexOf(indexSrc, 'ipcMain.handle(IPC.askResetContext')
    expect(start).toBeGreaterThan(-1)
    const body = indexSrc.slice(start, start + 300)
    expect(body).toMatch(/resetDustConversation\(\)/)
    expect(body).toMatch(/lastPlainAskAt = 0/)
  })
})

describe('review fixes (2026-08-04) stay wired', () => {
  it('flipping askFollowUpMemory is a conversation boundary in MAIN (Dust conversation + idle clock)', () => {
    const start = sourceIndexOf(
      indexSrc,
      "if ('askFollowUpMemory' in p && next.askFollowUpMemory !== cur.askFollowUpMemory) {"
    )
    expect(start).toBeGreaterThan(-1)
    const body = indexSrc.slice(start, start + 200)
    expect(body).toMatch(/resetDustConversation\(\)/)
    expect(body).toMatch(/lastPlainAskAt = 0/)
  })

  it('flipping askFollowUpMemory clears the RENDERER history refs (pre-opt-in Q&A never surfaces)', () => {
    const start = sourceIndexOf(conversationMemorySrc, '// Flipping follow-up memory is itself a conversation boundary')
    expect(start).toBeGreaterThan(-1)
    const body = conversationMemorySrc.slice(start, start + 700)
    expect(body).toMatch(/history\.current = \[\]/)
    expect(body).toMatch(/copilotHistory\.current = \[\]/)
    expect(body).toMatch(/\}, \[askFollowUpMemory, assistantId\]\)/)
    // ...and App feeds it the renderer's own refs and the live setting.
    const wiring = askSrc.slice(askSrc.indexOf('useConversationMemory(ask.answer'))
    expect(wiring.slice(0, 400)).toMatch(/settings\?\.askFollowUpMemory/)
    expect(wiring.slice(0, 400)).toMatch(/history: historyRef/)
    expect(wiring.slice(0, 400)).toMatch(/copilotHistory: copilotHistoryRef/)
  })

  it("screen-ask's stay-fast branch re-captures when history would be wiped (memory off or idle-expired)", () => {
    const start = sourceIndexOf(askSrc, 'const memoryLive =')
    expect(start).toBeGreaterThan(-1)
    const body = askSrc.slice(start, start + 400)
    expect(body).toMatch(/settings\?\.askFollowUpMemory \?\? false/)
    expect(body).toMatch(/ASK_MEMORY_IDLE_MS/)
    expect(askSrc).toMatch(/priorAnswerOk = !!ask\.answer\?\.text && !ask\.answer\.error && memoryLive/)
  })

  it('renderer and main share ONE idle-window constant', () => {
    expect(askSrc).toMatch(/ASK_MEMORY_IDLE_MS[\s\S]*?from '@shared\/ipc'/)
    expect(indexSrc).toMatch(/ASK_MEMORY_IDLE_MS,/)
  })
})

describe('renderer clears its own carriers at every conversation boundary', () => {
  it('reset() (New chat / Cmd+Shift+R) also resets the main-owned Dust conversation', () => {
    const start = sourceIndexOf(appSrc, 'const reset = useCallback(() => {')
    expect(start).toBeGreaterThan(-1)
    const body = appSrc.slice(start, sourceIndexOf(appSrc, '}, [', start))
    // G49: memory.newThread() clears historyRef itself and starts a fresh persisted thread.
    expect(body).toMatch(/historyRef\.current = \[\]|memory\.newThread\(\)/)
    expect(body).toMatch(/copilotHistoryRef\.current = \[\]/)
    expect(body).toMatch(/window\.toto\.resetAskContext\(\)/)
  })

  it('startListen() clears ad-hoc history so pre-meeting Q&A never rides into mid-meeting asks', () => {
    const start = sourceIndexOf(appSrc, 'const startListen = useCallback(')
    expect(start).toBeGreaterThan(-1)
    const body = appSrc.slice(start, sourceIndexOf(appSrc, '}, [', start))
    expect(body).toMatch(/historyRef\.current = \[\]|memory\.newThread\(\)/)
    expect(body).toMatch(/copilotHistoryRef\.current = \[\]/)
  })
})

describe('key-exhaustion failover classification (the "Kimi maxed out → next key" path)', () => {
  // Pre-token, index.ts's onError fails over on ANY error once same-provider retries are exhausted
  // (transient → 1 bounded retry first; non-transient → immediate failover). These cases document the
  // classification for the quota shapes Tony's providers actually emit, so the waterfall reaches the
  // next configured key (Claude CLI, NIM, …) either way.
  it('a 429 rate-limit (OpenAI-SDK message shape, as Kimi emits) is transient → one retry, then failover', () => {
    expect(isTransient('429 Too Many Requests')).toBe(true)
    expect(isTransient('Rate limit reached for requests')).toBe(true)
  })

  it('a hard quota/plan-exhaustion message is NOT transient → immediate failover, no wasted retry', () => {
    expect(isTransient('403 insufficient_quota: You exceeded your current quota')).toBe(false)
    expect(isTransient('Your credit balance is too low to access the API')).toBe(false)
  })

  it('the pre-token failover seam hands ANY exhausted-retry error to the next provider', () => {
    // F3 hedge: this call now also forwards the optional race context (undefined outside a hedged ask).
    expect(indexSrc).toMatch(
      /if \(!gotToken && provider !== 'local' && failover\(attempted\.concat\(provider\), undefined, race\)\) return/
    )
  })

  it('the reasoning-only-no-answer case (Kimi burning its budget on thinking) stays pre-token → fails over', () => {
    // openai.ts routes it through onError; gotToken is only ever set by a CONTENT delta, so the failover
    // seam above still fires. Pin both halves.
    const openaiSrc = readFileSync(join(__dirname, 'llm', 'openai.ts'), 'utf8')
    expect(openaiSrc).toMatch(/sawReasoning && !usageResult\.sawContent/)
    // The load-bearing half is that `gotToken` is set ONLY by text that actually reaches the user, so a
    // reasoning-only response still hits the pre-token failover seam. That bookkeeping now lives in the
    // single `paint()` helper (onDelta and the onDone flush both go through it) rather than inline in
    // onDelta — a STRONGER version of the same rule, since paint() early-returns on empty text and the
    // think-stripper (llm/think-strip.ts) yields empty while a model is mid-<think>. Matched structurally
    // so the first-token block can keep carrying its other bookkeeping (the provider-health clear for
    // MQA-003/MQA-004, the hedge's declareWinner + winner streamMeta re-assert for MQA-143) without this
    // contract going stale. What must not change — and what the length assertion below locks — is that
    // nothing ELSE anywhere in index.ts assigns gotToken = true.
    expect(indexSrc).toMatch(
      /const paint = \(text: string\): void => \{\s*if \(!text\) return[\s\S]{0,1400}?gotToken = true/
    )
    // …and that every delta actually routes through it, rather than some provider painting directly.
    expect(indexSrc).toMatch(/onDelta: \(text\) => \{[\s\S]{0,400}?paint\(think\.push\(text\)\)/)
    const gotTokenAssignments = indexSrc.match(/gotToken = true/g) ?? []
    expect(gotTokenAssignments).toHaveLength(1)
  })
})

describe("C26 (HIG P1/P3) — onboarding asks for a permission only from that row's Continue", () => {
  // Reverses the earlier "fire the OS flow proactively on setup mount" contract (owner direction 2026-10-21,
  // Apple HIG): the system alert must follow the row's why-copy and the person's Continue, never the scene
  // appearing. Behaviour is covered by OnboardingPermissionRows.browser.test.ts; this pins the wiring.
  const src = onboardingSrc.replace(/\r\n/g, '\n')
  const mountScan = src.slice(
    src.indexOf('// --- Setup scene: run the REAL checks the moment the scene mounts.'),
    src.indexOf('// --- Live-poll while the scene stays mounted')
  )

  it('the setup-scene mount only reads status: no prompt, no microphone probe (macOS or Windows)', () => {
    expect(mountScan).toContain('window.toto.getPermissions()')
    expect(mountScan).not.toContain('requestPermissionsUpfront')
    expect(mountScan).not.toContain('acquireInteractiveMic')
  })

  it("the microphone row's Continue asks for the microphone only", () => {
    expect(src).toMatch(/<MicSetupActions[\s\S]{0,200}?onContinue=\{\(\) => void requestMic\(\)\}/)
    expect(src).toMatch(/const requestMic = async[\s\S]{0,200}?requestSetupMic\(manualMicRequestRef\)/)
  })

  it('the live poll re-checks the moment Métis becomes active again', () => {
    const poll = src.slice(src.indexOf('// --- Live-poll while the scene stays mounted'), src.indexOf('const retryAsr'))
    expect(poll).toMatch(/onAppActive\(\(\) => void poll\(\)\)/)
  })

  it('main raises only the prompts the call names', () => {
    const handler = indexSrc.slice(
      indexSrc.indexOf('ipcMain.handle(IPC.permissionsRequestUpfront'),
      indexSrc.indexOf('ipcMain.handle(IPC.screenCaptureCheck')
    )
    expect(handler).toContain('permissionAskTargets(kind)')
    expect(handler).toMatch(
      /ask\.microphone && systemPreferences\.getMediaAccessStatus\('microphone'\) === 'not-determined'/
    )
    expect(handler).toMatch(/ask\.screenRecording && systemPreferences\.getMediaAccessStatus\('screen'\) !== 'granted'/)
  })
})
