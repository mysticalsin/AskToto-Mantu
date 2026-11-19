import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { connectDust, ssoSignInVerdict } from '../lib/onboarding-completion'
import {
  apiPickerFallbackProvider,
  providerReadyCopy,
  providerTileDisabledReason
} from '../lib/onboarding-readiness-copy'
import { Sparkles } from 'lucide-react'
import { asrStatusWhileStillDownloading } from '../lib/onboarding-setup-rows'
import {
  aiRowStatus,
  asrAssetsRowStatus,
  asrEnsureFailureStatus,
  asrRowNeedsRepair,
  asrRowNeedsRetry,
  localModelRowStatus,
  micRowStatus,
  ASR_SETUP_FAIL_OPEN_MS,
  setupContinueLabel,
  setupAsrBlocksContinue,
  setupRowLoadingPercent,
  firstRunCanFinish,
  asrStatusIsReady,
  summarizeSetupRows,
  setupRowsForSpeechPackPolicy,
  speechPackAllowsEnsure,
  speechPackSetupRowVisible,
  type SetupRow
} from './OnboardingExperience'
import { BUNDLE_GOT_LOGIN_HTML, BUNDLE_NOT_JS } from '@shared/bundle-response'

describe('providerTileDisabledReason — step-5 provider tiles must not misreport why they are disabled', () => {
  it('is null (tappable) when nothing blocks the tile', () => {
    expect(providerTileDisabledReason({ providerLocked: false, pathAllowed: true })).toBeNull()
    expect(providerTileDisabledReason({ providerLocked: false, pathAllowed: true, busy: false })).toBeNull()
  })

  it('is "org" when provider is locked by managed config, regardless of busy', () => {
    expect(providerTileDisabledReason({ providerLocked: true, pathAllowed: true })).toBe('org')
    expect(providerTileDisabledReason({ providerLocked: true, pathAllowed: true, busy: true })).toBe('org')
  })

  it('is "org" when the org data-residency allowlist excludes this path, regardless of busy', () => {
    expect(providerTileDisabledReason({ providerLocked: false, pathAllowed: false })).toBe('org')
    expect(providerTileDisabledReason({ providerLocked: false, pathAllowed: false, busy: true })).toBe('org')
  })

  it('is "busy" only when nothing org-related blocks it AND busy is explicitly passed true', () => {
    expect(providerTileDisabledReason({ providerLocked: false, pathAllowed: true, busy: true })).toBe('busy')
  })

  it(
    'never returns "busy" for a tile that does not pass busy at all — the CLI probe must not leak ' +
      'into the API-key or Mantu Dust tiles',
    () => {
      // The bug: cliBusy used to disable all three ProviderOption tiles, and the disabled badge always
      // said "Restricted by your organization" — so for ~45s the API-key and Dust tiles looked
      // org-restricted too. Callers for those tiles never pass `busy`, so this must stay null here.
      expect(providerTileDisabledReason({ providerLocked: false, pathAllowed: true })).toBeNull()
    }
  )
})

describe('MQA-096 — step-5 "Something else … Pick it in Settings" must obey the org allowlist', () => {
  it('lands on the first APPROVED API-key provider, never the hard-coded anthropic', () => {
    // The bug: the link was onClick={() => choose('anthropic')}, so an org that approves only OpenAI
    // (+ Dust) finished onboarding on Anthropic — the one provider every ask then rejects.
    expect(apiPickerFallbackProvider(['openai', 'dust'])).toBe('openai')
    expect(apiPickerFallbackProvider(['openai', 'dust'])).not.toBe('anthropic')
    expect(apiPickerFallbackProvider(['nvidia'])).toBe('nvidia')
  })

  it('keeps anthropic when the org sets no allowlist at all (null = unrestricted)', () => {
    expect(apiPickerFallbackProvider(null)).toBe('anthropic')
    expect(apiPickerFallbackProvider(undefined)).toBe('anthropic')
  })

  it('is null when the allowlist approves no API-key provider, so the link can be hidden', () => {
    expect(apiPickerFallbackProvider(['dust'])).toBeNull()
    expect(apiPickerFallbackProvider([])).toBeNull()
  })
})

describe("MQA-094 — slide 1 must not read signIn()'s unconfigured short-circuit as a sign-in", () => {
  it('classifies ok:true + configured:false as "not-configured", not success', () => {
    // main/auth.ts returns { ok: true, configured: false } when no Azure config resolves — no browser
    // opened, no session created. Advancing on it presented that no-op as a work-account sign-in.
    expect(ssoSignInVerdict({ ok: true, configured: false })).toBe('not-configured')
  })

  it('still treats a real sign-in as success (configured true or absent)', () => {
    expect(ssoSignInVerdict({ ok: true, configured: true, email: 'a@mantu.com' })).toBe('signed-in')
    expect(ssoSignInVerdict({ ok: true })).toBe('signed-in')
  })

  it('still reports a genuine failure as failed', () => {
    expect(ssoSignInVerdict({ ok: false, error: 'timed out' })).toBe('failed')
    expect(ssoSignInVerdict({ ok: false, configured: true })).toBe('failed')
  })
})

describe('MQA-067 — the Mantu Dust one-click path must leave step 6 reading a POST-import snapshot', () => {
  it('re-reads settings only after dustImportCli has resolved', async () => {
    const calls: string[] = []
    let resolveImport: (v: { ok: boolean }) => void = () => {}
    const pending = new Promise<{ ok: boolean }>((r) => {
      resolveImport = r
    })
    const run = connectDust({
      select: () => calls.push('select'),
      importCli: () => {
        calls.push('import')
        return pending
      },
      setupCli: () => calls.push('setup'),
      refreshSettings: async () => {
        calls.push('refresh')
      },
      stillLive: () => true
    })
    // The key writes land in MAIN during the import, so a refresh taken before it resolves is exactly
    // the stale snapshot the amber "add your key" row was built from.
    expect(calls).toEqual(['select', 'import'])
    resolveImport({ ok: true })
    await run
    expect(calls).toEqual(['select', 'import', 'refresh'])
  })

  it('falls back to the installer flow when the import finds no session, and still refreshes', async () => {
    const calls: string[] = []
    await connectDust({
      select: () => calls.push('select'),
      importCli: async () => {
        calls.push('import')
        return { ok: false, error: 'no session' }
      },
      setupCli: () => calls.push('setup'),
      refreshSettings: async () => {
        calls.push('refresh')
      },
      stillLive: () => true
    })
    expect(calls).toEqual(['select', 'import', 'setup', 'refresh'])
  })

  it('drops the refresh once onboarding moved on, so a late import cannot clobber a newer provider', async () => {
    const refreshSettings = vi.fn(async () => {})
    await connectDust({
      select: () => {},
      importCli: async () => ({ ok: true, workspaceId: 'w1' }),
      setupCli: () => {},
      refreshSettings,
      stillLive: () => false
    })
    expect(refreshSettings).not.toHaveBeenCalled()
  })

  it('tells a Dust user to finish the one-click sign-in instead of pasting a key', () => {
    // PROVIDERS.dust.kind is 'dust', which used to fall through to the generic API-key branch — the
    // readiness row then asked for a key this OAuth/CLI flow never has.
    expect(providerReadyCopy('dust')).toEqual({
      label: 'Dust · your agents connected',
      hint: 'finish the one-click sign-in to get live answers'
    })
  })

  it('leaves the CLI and API-key rows exactly as they read before', () => {
    expect(providerReadyCopy('claude-cli').hint).toBe('connect it to get live answers')
    expect(providerReadyCopy('claude-cli').label).toMatch(/ connected$/)
    expect(providerReadyCopy('anthropic')).toEqual({
      label: 'Claude · Anthropic API key',
      hint: 'add your key to get live answers'
    })
  })
})

describe('MQA-093 — a DENIED microphone is not the same row state as one that was never asked', () => {
  it(
    'gives a denied mic its own "blocked" state so the dead "Allow Microphone" button gives way to ' +
      'the OS privacy pane',
    () => {
      // The bug: denied collapsed into 'action', whose only control calls requestPermissionsUpfront —
      // which main gates on 'not-determined', so every click was a no-op with no prompt and no link.
      expect(micRowStatus('denied')).toEqual({ state: 'blocked', detail: 'permission denied' })
      expect(micRowStatus('denied').state).not.toBe('action')
    }
  )

  it('keeps every other status behaving as it did', () => {
    expect(micRowStatus('granted')).toEqual({ state: 'ready', detail: 'granted' })
    expect(micRowStatus('unknown')).toEqual({ state: 'action', detail: 'needs permission' })
    expect(micRowStatus(undefined)).toEqual({ state: 'action', detail: 'needs permission' })
  })
})

describe('MQA-279 — Act 3 (Config) AI-readiness row must never claim ready before providerReady says so', () => {
  it('is "checking" — never a guess — before settings have loaded', () => {
    expect(aiRowStatus(undefined)).toEqual({ state: 'checking', detail: '' })
    expect(aiRowStatus(null)).toEqual({ state: 'checking', detail: '' })
  })

  it('MQA-304 — names a verified Cloudflare connection without claiming a shared key is embedded', () => {
    expect(aiRowStatus({ providerReady: true, provider: 'cloudflare' })).toEqual({
      state: 'ready',
      detail: 'Ready: Cloudflare AI connected'
    })
  })

  it('names whatever OTHER provider is actually ready, for a returning/reset profile', () => {
    expect(aiRowStatus({ providerReady: true, provider: 'anthropic' })).toEqual({
      state: 'ready',
      detail: 'Ready: Claude · Anthropic configured'
    })
  })

  it('is an honest, actionable "action" — not a fabricated ready — when nothing answers yet', () => {
    expect(aiRowStatus({ providerReady: false, provider: 'cloudflare' })).toEqual({
      state: 'action',
      detail: 'not configured yet'
    })
  })

  it('never reports ready purely because the provider id is cloudflare — providerReady must be true too', () => {
    // The bug this pins: a naive `provider === 'cloudflare' ? ready : ...` would show competence for a
    // keyless dev build that shipped no embedded credential (providerReady false, https URL unset).
    expect(aiRowStatus({ providerReady: false, provider: 'cloudflare' }).state).not.toBe('ready')
  })
})

describe('Act 3 on-device model row', () => {
  it('does not show loading or block setup when optional local AI is off', () => {
    const row = localModelRowStatus(
      { ready: false, unavailableReason: 'not-downloaded', minTotalRamGB: 8, downloadProgress: 0 },
      false
    )
    expect(row.state).toBe('skipped')
    expect(row.detail).toMatch(/optional.*off/i)
    expect(row.progress).toBeUndefined()
  })

  it('does not claim an organization-restricted model is downloading', () => {
    const row = localModelRowStatus(
      { ready: false, unavailableReason: 'not-downloaded', minTotalRamGB: 8, downloadProgress: 0 },
      true,
      false
    )
    expect(row.state).toBe('skipped')
    expect(row.detail).toMatch(/organization/i)
  })

  it('uses device-neutral low-memory wording', () => {
    const row = localModelRowStatus({
      ready: false,
      unavailableReason: 'insufficient-ram',
      minTotalRamGB: 16,
      downloadProgress: 0
    })
    expect(row.detail).not.toMatch(/Mac/)
  })

  it('shows downloading progress, never "not installed"', () => {
    const row = localModelRowStatus({
      ready: false,
      unavailableReason: 'downloading',
      downloadProgress: 0.42,
      minTotalRamGB: 16
    })
    expect(row.state).toBe('loading')
    expect(row.state).not.toBe('action')
    expect(row.detail).toMatch(/Downloading 42%/)
    expect(row.detail.toLowerCase()).not.toMatch(/not installed/)
    expect(row.progress).toBe(0.42)
  })

  it('says so honestly when RAM-gated', () => {
    const row = localModelRowStatus({
      ready: false,
      unavailableReason: 'insufficient-ram',
      downloadProgress: 0,
      minTotalRamGB: 16
    })
    expect(row.state).toBe('blocked')
    expect(row.detail).toMatch(/16 GB/)
    expect(row.detail.toLowerCase()).not.toMatch(/not installed/)
  })

  it('says so honestly when disk-gated, not "starting"', () => {
    const row = localModelRowStatus({
      ready: false,
      unavailableReason: 'insufficient-disk',
      downloadProgress: 0,
      minTotalRamGB: 8
    })
    expect(row.state).toBe('action')
    expect(row.detail).toMatch(/disk/i)
    expect(row.detail.toLowerCase()).not.toMatch(/starting/)
  })

  it('offers Retry for an enabled model that is not downloaded instead of claiming work has started', () => {
    const row = localModelRowStatus({
      ready: false,
      unavailableReason: 'not-downloaded',
      downloadProgress: 0,
      minTotalRamGB: 8
    })
    expect(row.state).toBe('action')
    expect(row.progress).toBeUndefined()
    expect(row.detail).toMatch(/Retry/)
    expect(row.detail).not.toMatch(/starting|downloading/i)
    const src = readFileSync(join(__dirname, 'OnboardingExperience.tsx'), 'utf8')
    expect(src).toMatch(/r\.key === 'local' && r\.state === 'action' && r\.progress == null/)
  })

  it('never starts an optional download from setup mount or polling; only the explicit retry does', () => {
    const src = readFileSync(join(__dirname, 'OnboardingExperience.tsx'), 'utf8')
    expect(src.match(/window\.toto\.localModelsEnsure\(\)/g)).toHaveLength(1)
    expect(src).toMatch(/onClick=\{\(\) => void window\.toto\.localModelsEnsure\(\)/)
    expect(src).toMatch(/unavailableReason === 'not-downloaded'/)
    // Progress bar is visible at 0% (waiting on the first chunk), not only after bytes land.
    expect(src).toMatch(/\(r\.key === 'local' \|\| r\.key === 'asr'\) && r\.progress != null/)
    expect(src).not.toMatch(/r\.progress > 0 && r\.progress < 1/)
    expect(src).toMatch(/state === 'checking' \|\| r\.state === 'loading'/)
    expect(src).toMatch(/InlineOrb kind="loading"/)
  })
})

describe('Act 3 managed local speech pack policy', () => {
  it('keeps the automatic onboarding download path for offered and required', () => {
    expect(speechPackAllowsEnsure('offered')).toBe(true)
    expect(speechPackAllowsEnsure('required')).toBe(true)
    expect(speechPackSetupRowVisible('offered')).toBe(true)
    expect(speechPackSetupRowVisible('required')).toBe(true)
    expect(setupRowsForSpeechPackPolicy('offered').some((row) => row.key === 'asr')).toBe(true)
    expect(setupRowsForSpeechPackPolicy('required').some((row) => row.key === 'asr')).toBe(true)
  })

  it('blocks both the setup card and automatic download path for blocked', () => {
    expect(speechPackAllowsEnsure('blocked')).toBe(false)
    expect(speechPackSetupRowVisible('blocked')).toBe(false)
    expect(setupRowsForSpeechPackPolicy('blocked').some((row) => row.key === 'asr')).toBe(false)
  })
})

describe('MQA-279 — Act 3 config-complete state: "scan first, then present" must stay two honest claims', () => {
  const row = (state: SetupRow['state']): SetupRow => ({ key: 'k', label: 'l', icon: Sparkles, state })

  it('reports neither scanDone nor allReady before any row exists', () => {
    expect(summarizeSetupRows([])).toEqual({ scanDone: false, allReady: false })
  })

  it('is not scanDone while even one row is still "checking"', () => {
    expect(summarizeSetupRows([row('ready'), row('checking')])).toEqual({ scanDone: false, allReady: false })
  })

  it('is scanDone but NOT allReady once every row has resolved but one still needs action', () => {
    // The headline this gates ("Everything's ready. Nothing to configure.") must not fire here — MQA-201's
    // rule extended to the derivation the whole scene reads.
    expect(summarizeSetupRows([row('ready'), row('action')])).toEqual({ scanDone: true, allReady: false })
  })

  it('is scanDone but NOT allReady for blocked/restart, same as action', () => {
    expect(summarizeSetupRows([row('ready'), row('blocked')]).allReady).toBe(false)
    expect(summarizeSetupRows([row('ready'), row('restart')]).allReady).toBe(false)
  })

  it('is both scanDone and allReady once every row landed on ready or skipped', () => {
    expect(summarizeSetupRows([row('ready'), row('skipped'), row('ready')])).toEqual({ scanDone: true, allReady: true })
  })

  it('treats loading as scanned but not allReady', () => {
    expect(summarizeSetupRows([row('ready'), row('loading')])).toEqual({ scanDone: true, allReady: false })
  })
})

describe('Act 3 — transcription files never skip', () => {
  const asrRow = (state: SetupRow['state']): SetupRow => ({
    key: 'asr',
    label: 'On-device transcription',
    icon: Sparkles,
    state
  })

  it('marks Parakeet + Whisper base files ready when assets are present', () => {
    expect(
      asrAssetsRowStatus({ ready: true, status: 'ready', progress: 1, label: 'Transcription files ready' })
    ).toEqual({
      state: 'ready',
      detail: 'Parakeet + Whisper base files ready.'
    })
  })

  it('shows download progress instead of skipping a missing bundle', () => {
    const row = asrAssetsRowStatus({
      ready: false,
      status: 'downloading',
      progress: 0.42,
      label: 'Getting transcription files…'
    })
    expect(row.state).toBe('loading')
    expect(row.state).not.toBe('action')
    expect(row.detail).toMatch(/Getting transcription files/)
    expect(row.progress).toBe(0.42)
    expect(row.detail).not.toMatch(/missing in this build/i)
    expect(row.detail).not.toMatch(/reinstall/i)
  })

  it('keeps the row on action with a retryable error, never reinstall copy', () => {
    const row = asrAssetsRowStatus({
      ready: false,
      status: 'error',
      progress: 0.1,
      label: 'Could not get the transcription files. Check your connection and try again.',
      error: 'Could not get the transcription files. Check your connection and try again.'
    })
    expect(row.state).toBe('action')
    expect(row.detail).not.toMatch(/reinstall/i)
    expect(asrRowNeedsRetry(row)).toBe(true)
  })

  it('Access login HTML and HTTP-not-JS fail loud with Retry, never a dead idle', () => {
    const html = asrAssetsRowStatus(asrEnsureFailureStatus(new Error(BUNDLE_GOT_LOGIN_HTML)))
    expect(html.state).toBe('action')
    expect(html.detail).toMatch(/login page/)
    expect(asrRowNeedsRetry(html)).toBe(true)
    const notJs = asrAssetsRowStatus(asrEnsureFailureStatus(new Error(BUNDLE_NOT_JS)))
    expect(notJs.detail).toMatch(/not JavaScript/)
    expect(asrRowNeedsRetry(notJs)).toBe(true)
    expect(asrEnsureFailureStatus(new Error('fetch failed')).status).toBe('error')
    expect(asrEnsureFailureStatus(new Error('fetch failed')).ready).toBe(false)
  })

  it('makes a damaged packaged transcription payload actionable without pretending it can download in place', () => {
    const row = asrAssetsRowStatus({
      ready: false,
      status: 'error',
      progress: 0,
      label:
        'This Métis installation is missing its built-in transcription files. Repair or reinstall the official Métis package.',
      error:
        'This Métis installation is missing its built-in transcription files. Repair or reinstall the official Métis package.'
    })

    expect(row.state).toBe('action')
    expect(asrRowNeedsRepair(row)).toBe(true)
    expect(asrRowNeedsRetry(row)).toBe(false)

    const src = readFileSync(join(__dirname, 'OnboardingExperience.tsx'), 'utf8')
    expect(src).toMatch(/Reinstall Métis with the official installer, then reopen it\./)
    expect(src).toMatch(/window\.toto\.quit\(\)/)
    expect(src).not.toMatch(/Repair Métis with the official installer, then check again\./)
  })

  it('onboarding never swallows an ensure failure into a silent idle', () => {
    const src = readFileSync(join(__dirname, 'OnboardingExperience.tsx'), 'utf8')
    expect(src).toMatch(/asrEnsureFailureStatus/)
    expect(src).not.toMatch(/asrAssetsEnsure\(\)[\s\S]{0,80}IDLE_ASR_STATUS/)
    expect(src).not.toMatch(/catch\(\(\) => apply\(IDLE_ASR_STATUS\)\)/)
  })

  it('idle-and-missing still means getting files, never skipped or needed', () => {
    expect(asrAssetsRowStatus({ ready: false, status: 'idle', progress: 0, label: '' }).state).toBe('loading')
    expect(asrAssetsRowStatus({ ready: false, status: 'idle', progress: 0, label: '' }).state).not.toBe('action')
    expect(asrAssetsRowStatus(null).detail).toMatch(/Getting transcription files/)
  })

  it('blocks Continue until the asr row is ready, including while loading', () => {
    expect(setupAsrBlocksContinue([asrRow('action')])).toBe(true)
    expect(setupAsrBlocksContinue([asrRow('checking')])).toBe(true)
    expect(setupAsrBlocksContinue([asrRow('loading')])).toBe(true)

    expect(setupAsrBlocksContinue([asrRow('ready')])).toBe(false)
    expect(setupAsrBlocksContinue([])).toBe(true)
  })
  it('failOpen latches Continue unlocked even while ASR still loading', () => {
    expect(setupAsrBlocksContinue([asrRow('loading')], undefined, true)).toBe(false)
    expect(
      setupAsrBlocksContinue(
        [asrRow('checking')],
        { ready: false, status: 'downloading', progress: 0.1, label: 'x' },
        true
      )
    ).toBe(false)
  })

  it('fail-opens Continue when ASR ensure errors (Retry stays on the row)', () => {
    expect(
      setupAsrBlocksContinue([asrRow('action')], {
        ready: false,
        status: 'error',
        progress: 0,
        label: 'Could not get the transcription files.',
        error: 'Could not get the transcription files.'
      })
    ).toBe(false)
    expect(ASR_SETUP_FAIL_OPEN_MS).toBeLessThanOrEqual(2_000)
  })

  it('labels an enabled setup CTA honestly when permissions still need attention', () => {
    expect(setupContinueLabel(false)).toBe('Continue')
    expect(setupContinueLabel(true)).toBe('Continue anyway')

    const src = readFileSync(join(__dirname, 'OnboardingExperience.tsx'), 'utf8')
    const setupScene = src.slice(src.indexOf("{scene === 'setup'"), src.indexOf("{scene === 'personalize'"))
    expect(setupScene).toMatch(/setupContinueLabel\(needsPerms\)/)
    expect(setupScene).not.toMatch(/needsPerms\s*\?\s*'onboard-cta--muted'/)
  })

  it('never leaves Continue stuck when the setup list already looks complete', () => {
    const complete = [
      asrRow('skipped'),
      { key: 'brain', label: 'Private meeting brain', icon: Sparkles, state: 'ready' as const },
      { key: 'mic', label: 'Microphone', icon: Sparkles, state: 'ready' as const }
    ]
    expect(summarizeSetupRows(complete).allReady).toBe(true)
    expect(setupAsrBlocksContinue(complete)).toBe(false)

    const staleRowReadyEngine = [asrRow('loading')]
    expect(
      setupAsrBlocksContinue(staleRowReadyEngine, {
        ready: true,
        status: 'ready',
        progress: 1,
        label: 'Transcription files ready'
      })
    ).toBe(false)

    const skippedAsr = [asrRow('skipped')]
    expect(setupAsrBlocksContinue(skippedAsr)).toBe(false)

    const stillGettingFiles = [
      asrRow('loading'),
      { key: 'brain', label: 'Private meeting brain', icon: Sparkles, state: 'ready' as const }
    ]
    expect(summarizeSetupRows(stillGettingFiles).allReady).toBe(false)
    expect(setupAsrBlocksContinue(stillGettingFiles)).toBe(true)
  })

  it('renders the loading orb for in-progress rows, never the needed span', () => {
    const src = readFileSync(join(__dirname, 'OnboardingExperience.tsx'), 'utf8')
    expect(src).toMatch(/state === 'checking' \|\| r\.state === 'loading'/)
    expect(src).toMatch(/InlineOrb kind="loading"/)
    expect(src).toMatch(/setupRowLoadingPercent\(r\.progress\)/)
    const actionRow = src.slice(src.indexOf("{r.state === 'action' && ("))
    expect(actionRow).toMatch(/>\s*needed\s*</)
    expect(actionRow).toMatch(/r\.state === 'action'/)
    expect(src).not.toMatch(/r\.state === 'loading'[\s\S]{0,80}needed/)
    expect(setupRowLoadingPercent(0.42)).toBe(42)
    expect(setupRowLoadingPercent(0)).toBeUndefined()
    expect(setupRowLoadingPercent(1)).toBeUndefined()
    expect(setupRowLoadingPercent(undefined)).toBeUndefined()
  })

  it('will not finish first-run (Ready or Skip) until files are ready and consent is given', () => {
    expect(firstRunCanFinish({ asrReady: false, consent: true })).toBe(true)
    expect(firstRunCanFinish({ asrReady: true, consent: false })).toBe(false)
    expect(firstRunCanFinish({ asrReady: true, consent: true })).toBe(true)
    expect(
      asrStatusIsReady({ ready: false, status: 'downloading', progress: 0.2, label: 'Getting transcription files…' })
    ).toBe(false)
    expect(asrStatusIsReady({ ready: true, status: 'ready', progress: 1, label: 'Transcription files ready' })).toBe(
      true
    )
  })
})

describe('MQA-201 — scene 4 never fakes a check', () => {
  // docs/ONBOARDING-EXPERIENCE.md: "Rows animate from spinner -> state, using REAL signals ... (only show
  // rows that are actually true - never fake a check.)" The acceleration row was an unconditional
  // set('silicon', 'ready', 'detected') justified by "this build only ships arm64" - false on both
  // shipped platforms: the mac target is universal (electron-builder.yml, built with --universal and
  // gate-verified for x64 Mach-O slices) and Windows ships x64 only. It also fed allReady, so a
  // fabricated row is what let the "Everything's ready" headline render.
  const src = readFileSync(join(__dirname, 'OnboardingExperience.tsx'), 'utf8')

  it('does not assert hardware acceleration it never checked', () => {
    expect(src).not.toMatch(/set\('silicon'/)
    expect(src).not.toMatch(/Apple Silicon acceleration|Hardware acceleration/)
    expect(src).not.toMatch(/this build only ships arm64/)
  })

  it('every remaining setup row is derived from a real signal', () => {
    // asrAssetsStatus / getPermissions, plus the two rows whose verdict is a platform fact the renderer
    // genuinely knows (the brain path, and Windows having no per-app screen-recording permission).
    expect(src).toMatch(/window\.toto\.asrAssetsStatus\(\)/)
    expect(src).toMatch(/window\.toto\.asrAssetsEnsure\(\)/)
    expect(src).toMatch(/window\.toto\.getPermissions\(\)/)
    expect(src).toMatch(/micRowStatus\(perms\?\.microphone\)/)
    expect(src).toMatch(/window\.toto\.localModelsList\(\)/)
    expect(src).toMatch(/localModelRowStatus/)
    expect(src).toMatch(/asrAssetsRowStatus/)
    expect(src).not.toMatch(/not installed/)
    expect(src).not.toMatch(/models missing in this build/)
    expect(src).not.toMatch(/asrBundled\(\)/)
  })

  it('Wave 5 — keeps the staged problem story before the reveal, now behind "Show me what Métis does" (feature 003)', () => {
    expect(src).toMatch(/scene === 'problem'/)
    expect(src).toMatch(/You're in the meeting\./)
    expect(src).toMatch(/onShowMe=\{\(\) => \{\s*setScene\('problem'\)/)
    expect(src).toMatch(/GUIDED_SCENES: Scene\[\] = \['signin', 'setup', 'appearance'\]/)
  })

  it('MQA-279 — the new AI row is derived from providerReady, never asserted for being cloudflare alone', () => {
    expect(src).toMatch(/aiRowStatus\(settings\)/)
    expect(src).toMatch(/settings\.providerReady/)
    // Guards against a future edit collapsing the two-part check back into "provider === 'cloudflare'".
    expect(src).not.toMatch(/state: 'ready'.*provider === 'cloudflare'/)
  })

  it('MQA-279 — the opt-out toggle maps to the real screenAsk setting, never an invented one', () => {
    expect(src).toMatch(/settings\.screenAsk/)
    expect(src).toMatch(/patch\(\{ screenAsk: v \}\)/)
  })

  it('MQA-279 — the Listen-only caveat is placed in Act 3 (setup), ahead of the Act 6 Ready reinforcement', () => {
    expect(src).toMatch(/Métis only starts listening when you press Listen and tell the room/)
  })
})

/**
 * MQA-263 — onboarding asked the user to solve a problem they did not have.
 *
 * The installer can ship a Cloudflare key that main seeds into the keystore on first launch, so
 * `providerReady` is already true when step 5 renders. Step 5 nevertheless opened with "To get live
 * answers, pick one way to connect the AI", offered Claude Code / an API key / Mantu Dust, and its
 * escape hatch read "Something else (DeepSeek, Qwen, Mistral, and more)".
 *
 * Cloudflare — the provider actually configured and answering — was not among the options. So a user
 * whose install was already working was told to go and sign up for DeepSeek. Step 6 compounded it: the
 * generic branch of providerReadyCopy rendered "Cloudflare · AI Gateway API key — add your key to get
 * live answers" for a key they were never given a copy of.
 */
describe('MQA-263 — a build that ships connected must say so', () => {
  it('reports an already-connected provider as connected, not as needing a key', () => {
    const copy = providerReadyCopy('cloudflare', { alreadyConnected: true })
    expect(copy.hint).not.toMatch(/add your key/i)
    expect(copy.label).toMatch(/connected$/)
    expect(copy.hint).toMatch(/nothing to paste/i)
  })

  it('still tells an UNCONFIGURED key provider to add its key', () => {
    // The fix must not silence the case where the instruction is correct.
    const copy = providerReadyCopy('anthropic', { alreadyConnected: false })
    expect(copy.hint).toBe('add your key to get live answers')
  })

  it('leaves the CLI and Dust branches alone when not already connected', () => {
    expect(providerReadyCopy('claude-cli').hint).toBe('connect it to get live answers')
    expect(providerReadyCopy('dust').hint).toMatch(/one-click sign-in/)
  })

  it('treats the second argument as optional, so existing call sites keep working', () => {
    expect(providerReadyCopy('anthropic')).toEqual(providerReadyCopy('anthropic', {}))
  })
})

describe('Q09 D1-11: a slow download is not an error', () => {
  it('reports a still-downloading status that the poll can keep updating', () => {
    const status = asrStatusWhileStillDownloading({ ready: false, status: 'downloading', progress: 0.4, label: 'x' })
    expect(status.status).toBe('downloading')
    expect(status.ready).toBe(false)
    expect(status.error).toBeUndefined()
    expect(status.progress).toBe(0.4)
    expect(asrAssetsRowStatus(status)).toMatchObject({ state: 'loading', progress: 0.4 })
  })

  it('never hides the live percentage behind a latched error', () => {
    const slow = asrStatusWhileStillDownloading(undefined)
    expect(slow.status).not.toBe('error')
    expect(slow.progress).toBe(0)
    expect(slow.label).toMatch(/still downloading/i)
    expect(asrAssetsRowStatus(slow).state).toBe('loading')
  })
})
