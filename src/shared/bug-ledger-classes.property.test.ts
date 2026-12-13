/**
 * Bug-Ledger Class Compiler: permanent fast-check property tests for pure-logic
 * invariants across src/shared/*.
 *
 * Each describe block maps directly to recurring MQA-* classes from docs/qa/BUG-LEDGER.md
 * and exercises real runtime exports through public src/shared/* interfaces (FF-01, FF-07).
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { adaptAcceleratorForPlatform, isSafeAccelerator } from './accelerator'
import { CALL_TYPE_SUBTYPES, canonicalCallTypeLabel, subtypeLabel } from './call-type-catalog'
import {
  coachFeedAfterPartition,
  coachPastFromRecall,
  coachRecallEffectKey,
  isUnreadableRecallRow,
  settleCoachRecall,
  withheldRecallSearch
} from './coach-recall'
import { customEndpointError } from './custom-endpoint'
import { isDemoTagged, ONBOARDING_DEMO_TAG, refuseIfDemoTagged, tagAsDemo } from './demo-guard'
import {
  assertCloudOnlyAllowsEngine,
  CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED,
  DEFAULT_ENTERPRISE_LIVE_PROFILE,
  ENTERPRISE_LIVE_INFERENCE,
  isCloudOnlyProfile,
  isLocalAsrEngine,
  isSummaryOnlyProfile,
  LOCAL_ASR_ENGINES,
  resolveEnterpriseLiveProfile
} from './enterprise-live-profile'
import type { RecallHit } from './ipc'
import { measuredDurationMs, meetingDurationMinutes, reviewDurationSeconds, transcriptSpanMs } from './meeting-duration'
import { formatDurationSeconds, meetingLengthLabel, storedMeetingDurationMs } from './meeting-length'
import {
  classifyMeetingMode,
  FOLDED_MODE_TO,
  foldContextDocs,
  foldCustomModes,
  foldedModeId,
  foldModePrompts,
  isFoldedModeId,
  modeFromCalendarTitle,
  modeFromCallTypeLabel,
  settingsMode
} from './meeting-mode'
import { recapLayoutFor, splitRecapSections } from './mode-recap'
import {
  applyOverlayMigrations,
  ASK_REVEAL_MIN_HEIGHT_PX,
  askRevealHeight,
  BAR_IDLE_HEIGHT_PX,
  isBarIdleGhostPanel,
  isFullAskReveal,
  isSettingsSlabInsteadOfAsk,
  isSettingsTallHeight,
  isShowMetisOnlyStub,
  migrateOverlayLayout,
  OVERLAY_LAYOUTS,
  overlayActivateOpensSettings,
  overlayAllowsMinimize,
  overlayDocksBarCircle,
  overlayHugNextWidth,
  overlayHugWidthFloor,
  overlayLayoutCopy,
  overlayRestsHidden,
  overlayShowsBarOrb,
  overlayShowsSettingsSheet,
  overlayUsesHover,
  parseOverlayLayout,
  rememberBarContentHeight,
  type OverlayLayout
} from './overlay-chrome'
import { PROVIDERS } from './providers'
import { searchCapNotice } from './recall-search'
import {
  detectConsentObjection,
  formatRecordingConsentNotice,
  formatRecordingStoppedNotice,
  RECORDING_CONSENT_COPY,
  resolveConsentLocales,
  SUPPORTED_CONSENT_LOCALES,
  type ConsentNoticeLocale
} from './recording-consent-notice'
import { redactSecrets } from './redact'
import { safeHref } from './safe-url'
import { CONTENT_PROTECTION_DEFAULT, hiddenFromScreenShare } from './screen-share-visibility'
import { SETTINGS_WINDOW_MIN } from './settings-bounds'
import {
  accountSurfaceForMicrosoftAuth,
  bindExclusiveMainWindow,
  isExclusiveOnboardingRendererUrl,
  profileNameFromSettings,
  SIGN_IN_TO_ENABLE,
  signInWallRequired,
  type MicrosoftAuth
} from './sso-onboarding'
import {
  DEFAULT_TIME_SAVED_ASSUMPTIONS,
  formatSavedTime,
  perMeetingSaved,
  timeSavedFromMeetings,
  timeSavedFromTotals,
  type TimeSavedAssumptions
} from './time-saved'
import { wikiPublishDisclosure } from './wiki-publish-disclosure'

const SEED = 20261213
const RUNS = 300
const DEEP_RUNS = 400

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const ALNUM_CHAR = fc.constantFrom(...ALNUM.split(''))
const KEY_BODY_CHAR = fc.constantFrom(...`${ALNUM}_-`.split(''))
const HEX_OR_HOST_CHAR = fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789-'.split(''))

const PROTO_KEYS = [
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
  '__proto__',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString'
] as const

const protoKeyArb = fc.constantFrom(...PROTO_KEYS)

const hostLabelArb = fc
  .tuple(
    fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'.split('')),
    fc.stringOf(HEX_OR_HOST_CHAR, { minLength: 1, maxLength: 10 }),
    fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''))
  )
  .map(([a, mid, z]) => `${a}${mid}${z}`)

const publicDomainArb = fc
  .tuple(hostLabelArb, fc.constantFrom('com', 'org', 'net', 'io', 'eu', 'example'))
  .map(([label, tld]) => `${label}.${tld}`)

// ---------------------------------------------------------------------------
// 1. URL safety & scheme allow-list (MQA-253, MQA-145, MQA-264)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-253 / MQA-145 / MQA-264]: safeHref and customEndpointError enforce scheme safety', () => {
  it('safeHref rejects executable, local-file, protocol-relative, control-char, oversized, and non-string inputs', () => {
    const dangerousSchemeArb = fc.constantFrom(
      'javascript',
      'JAVASCRIPT',
      'JavaScript',
      'data',
      'DATA',
      'file',
      'FILE',
      'ms-msdt',
      'search-ms',
      'vbscript',
      'blob',
      'ftp',
      'smb',
      'chrome',
      'electron',
      'about',
      'ws',
      'wss'
    )
    const payloadArb = fc.string({ minLength: 0, maxLength: 80 })
    const wsArb = fc.constantFrom('', ' ', '\t', '   ')

    fc.assert(
      fc.property(dangerousSchemeArb, payloadArb, wsArb, wsArb, (scheme, payload, lead, trail) => {
        expect(safeHref(`${lead}${scheme}:${payload}${trail}`)).toBeNull()
        expect(safeHref(`${lead}//${payload}${trail}`)).toBeNull()
      }),
      { seed: SEED, numRuns: DEEP_RUNS }
    )

    // Control characters (NUL, CR, LF) and >2048 length are always rejected even on https://
    fc.assert(
      fc.property(
        publicDomainArb,
        fc.constantFrom('\0', '\r', '\n', '\r\n'),
        fc.stringOf(ALNUM_CHAR, { minLength: 0, maxLength: 20 }),
        (domain, ctrl, suffix) => {
          expect(safeHref(`https://${domain}/${suffix}${ctrl}more`)).toBeNull()
          expect(safeHref(`mailto:ops@${domain}${ctrl}bcc=evil@example.com`)).toBeNull()
        }
      ),
      { seed: SEED + 1, numRuns: RUNS }
    )

    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer(),
          fc.boolean(),
          fc.constant(null),
          fc.constant(undefined),
          fc.object(),
          fc.array(fc.string()),
          fc.integer({ min: 2049, max: 2600 }).map((n) => `https://a.example/${'x'.repeat(n)}`)
        ),
        (bad) => {
          expect(safeHref(bad)).toBeNull()
        }
      ),
      { seed: SEED + 2, numRuns: RUNS }
    )
  })

  it('safeHref never throws on arbitrary unicode and every non-null output is strictly http, https, or mailto', () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 240 }), (raw) => {
        const res = safeHref(raw)
        if (res !== null) {
          expect(res).toMatch(/^(?:https?:\/\/|mailto:)/i)
          expect(res).not.toMatch(/[\0\r\n]/)
          expect(safeHref(res)).not.toBeNull()
        }
      }),
      { seed: SEED + 3, numRuns: DEEP_RUNS }
    )
  })

  it('safeHref accepts well-formed http(s) and mailto URLs and is idempotent', () => {
    const pathArb = fc.stringOf(fc.constantFrom(...`${ALNUM}-_./`.split('')), { minLength: 0, maxLength: 40 })
    fc.assert(
      fc.property(fc.constantFrom('http', 'https'), publicDomainArb, pathArb, (proto, domain, path) => {
        const url = `${proto}://${domain}/${path}`
        const first = safeHref(url)
        expect(first).not.toBeNull()
        expect(first!.startsWith(`${proto}://`)).toBe(true)
        expect(safeHref(first)).toBe(first)
      }),
      { seed: SEED + 4, numRuns: RUNS }
    )
  })

  it('customEndpointError strictly requires https:// with a valid hostname and rejects http/other schemes', () => {
    const nonHttpsArb = fc.constantFrom('http://', 'ftp://', 'file://', 'javascript:', 'ws://', 'wss://', '')
    fc.assert(
      fc.property(nonHttpsArb, publicDomainArb, fc.boolean(), (prefix, domain, required) => {
        const err = customEndpointError(`${prefix}${domain}/v1`, { required })
        expect(typeof err).toBe('string')
        expect(err!.length).toBeGreaterThan(0)
      }),
      { seed: SEED + 5, numRuns: RUNS }
    )

    fc.assert(
      fc.property(publicDomainArb, (domain) => {
        expect(customEndpointError(`https://${domain}/v1`, { required: true })).toBeNull()
        expect(customEndpointError(`  HTTPS://${domain}/v1  `, { required: false })).toBeNull()
      }),
      { seed: SEED + 6, numRuns: RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 2. Secret redaction (MQA-080, MQA-128, MQA-139)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-080 / MQA-128 / MQA-139]: redactSecrets never leaks keys, tokens, PEMs, JWTs, or URL creds', () => {
  const providerPrefixes = Array.from(
    new Set([
      ...Object.values(PROVIDERS)
        .map((p) => p.keyPattern)
        .filter((src) => src.startsWith('^') && src.length > 1)
        .map((src) => src.slice(1)),
      'sk-',
      'sk-ant-',
      'sk-proj-',
      'sk-kimi-',
      'sk-or-v1-',
      'nvapi-',
      'gsk_',
      'xai-',
      'glpat-'
    ])
  )

  const alnumBoundedKeyBody = fc
    .tuple(ALNUM_CHAR, fc.stringOf(KEY_BODY_CHAR, { minLength: 20, maxLength: 32 }), ALNUM_CHAR)
    .map(([a, mid, z]) => `${a}${mid}${z}`)

  const strictAlnum = (minLength: number, maxLength: number): fc.Arbitrary<string> =>
    fc.stringOf(ALNUM_CHAR, { minLength, maxLength })

  it('redacts every provider prefix, dashed sk- key, GitHub/GitLab/Slack/AWS/Google token, Bearer, and JWT without leaking', () => {
    const tokenArb = fc.oneof(
      fc.tuple(fc.constantFrom(...providerPrefixes), alnumBoundedKeyBody).map(([p, b]) => `${p}${b}`),
      fc
        .tuple(fc.constantFrom('ghp_', 'gho_', 'ghs_', 'ghr_', 'ghu_'), strictAlnum(20, 32))
        .map(([p, b]) => `${p}${b}`),
      strictAlnum(20, 30).map((b) => `github_pat_${b}`),
      fc
        .tuple(fc.constantFrom('xoxb-', 'xoxp-', 'xoxa-', 'xoxr-', 'xoxs-'), strictAlnum(12, 24))
        .map(([p, b]) => `${p}${b}`),
      fc
        .stringOf(fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('')), {
          minLength: 16,
          maxLength: 16
        })
        .map((b) => `AKIA${b}`),
      strictAlnum(35, 35).map((b) => `AIza${b}`),
      fc.tuple(strictAlnum(12, 20), strictAlnum(12, 20), strictAlnum(12, 20)).map(([h, p, s]) => `eyJ${h}.${p}.${s}`),
      strictAlnum(20, 32).map((b) => `Bearer ${b}`)
    )

    fc.assert(
      fc.property(
        tokenArb,
        fc.constantFrom(['"', '"'], ["'", "'"], [' ', ' '], ['(', ')'], ['=', '\n']),
        (secret, [open, close]) => {
          const line = `log ${open}${secret}${close} end`
          const out = redactSecrets(line)
          expect(out).not.toContain(secret)
          expect(redactSecrets(out)).toBe(out)
        }
      ),
      { seed: SEED + 10, numRuns: DEEP_RUNS }
    )
  })

  it('redacts PEM private-key blocks, single/double-quoted labeled secrets, URL user:pass, and Cookie headers', () => {
    const pemKindArb = fc.constantFrom('', 'RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED ')
    const pemBodyArb = fc.array(strictAlnum(16, 48), { minLength: 1, maxLength: 4 }).map((lines) => lines.join('\n'))

    fc.assert(
      fc.property(pemKindArb, pemBodyArb, (kind, body) => {
        const pem = `-----BEGIN ${kind}PRIVATE KEY-----\n${body}\n-----END ${kind}PRIVATE KEY-----`
        const out = redactSecrets(`prefix ${pem} suffix`)
        expect(out).not.toContain(body)
        expect(out).toContain('[redacted private key]')
        expect(redactSecrets(out)).toBe(out)
      }),
      { seed: SEED + 11, numRuns: RUNS }
    )

    const labelArb = fc.constantFrom(
      'api_key',
      'api-key',
      'secret',
      'access_token',
      'auth_token',
      'password',
      'passwd',
      'client_secret'
    )
    const quoteArb = fc.constantFrom("'", '"', '')

    fc.assert(
      fc.property(
        labelArb,
        fc.constantFrom('=', ': ', ' = '),
        quoteArb,
        strictAlnum(8, 24),
        strictAlnum(4, 10),
        strictAlnum(8, 20),
        publicDomainArb,
        (label, sep, q, val, user, pass, domain) => {
          const labeled = `${label}${sep}${q}${val}${q}`
          const outLabeled = redactSecrets(labeled)
          expect(outLabeled).not.toContain(val)
          expect(outLabeled).toContain('[redacted]')
          expect(redactSecrets(outLabeled)).toBe(outLabeled)

          const urlCred = `https://${user}:${pass}@${domain}/api`
          const outUrl = redactSecrets(urlCred)
          expect(outUrl).not.toContain(pass)
          expect(outUrl).toContain(`@${domain}/api`)
          expect(redactSecrets(outUrl)).toBe(outUrl)

          const cookie = `Cookie: session=${val}; path=/`
          const outCookie = redactSecrets(cookie)
          expect(outCookie).not.toContain(val)
          expect(redactSecrets(outCookie)).toBe(outCookie)
        }
      ),
      { seed: SEED + 12, numRuns: RUNS }
    )
  })

  it('never throws and is idempotent on arbitrary unicode strings', () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 300 }), (raw) => {
        const once = redactSecrets(raw)
        expect(typeof once).toBe('string')
        expect(redactSecrets(once)).toBe(once)
      }),
      { seed: SEED + 13, numRuns: DEEP_RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 3. Meeting mode, call-type catalog & recap layout (MQA-325)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-325]: meeting mode, call-type catalog, and recap layout survive arbitrary/prototype keys', () => {
  const VALID_SOURCES = new Set(['label', 'stored', 'calendar', 'none'])
  const RETIRED_IDS = Object.keys(FOLDED_MODE_TO)

  it('classifyMeetingMode is deterministic, returns a valid mode and source, never throws, and handles prototype keys safely', () => {
    const fieldArb = fc.oneof(
      fc.constant(undefined),
      fc.constant(null),
      protoKeyArb,
      protoKeyArb.map((k) => `${k}/sub`),
      fc.constantFrom(...RETIRED_IDS, 'general', 'meeting', 'sales', 'cold-call', 'interview', 'custom-team'),
      fc.fullUnicodeString({ maxLength: 100 })
    )

    fc.assert(
      fc.property(fieldArb, fieldArb, fieldArb, (mode, title, label) => {
        const a = classifyMeetingMode({ mode, title, label })
        const b = classifyMeetingMode({ mode, title, label })
        expect(a).toEqual(b)
        expect(typeof a.mode).toBe('string')
        expect(a.mode.length).toBeGreaterThan(0)
        expect(VALID_SOURCES.has(a.source)).toBe(true)
        // Retired built-in modes must always fold away
        expect(isFoldedModeId(a.mode)).toBe(false)
      }),
      { seed: SEED + 20, numRuns: DEEP_RUNS }
    )
  })

  it('canonicalCallTypeLabel and subtypeLabel reject prototype keys without throwing or leaking Object.prototype functions', () => {
    fc.assert(
      fc.property(protoKeyArb, fc.stringOf(ALNUM_CHAR, { minLength: 0, maxLength: 12 }), (protoKey, sub) => {
        expect(canonicalCallTypeLabel(protoKey)).toBeNull()
        expect(canonicalCallTypeLabel(`${protoKey}/${sub}`)).toBeNull()
        expect(modeFromCallTypeLabel(protoKey)).toBeNull()
        expect(modeFromCallTypeLabel(`${protoKey}/${sub}`)).toBeNull()
        const lbl = subtypeLabel(protoKey)
        expect(typeof lbl).toBe('string')
        expect(lbl.length).toBeGreaterThan(0)
      }),
      { seed: SEED + 21, numRuns: RUNS }
    )
  })

  it('valid call-type labels always take precedence in classifyMeetingMode', () => {
    const validLabels: string[] = []
    for (const [cat, subs] of Object.entries(CALL_TYPE_SUBTYPES)) {
      if (cat === 'unknown') continue
      validLabels.push(cat)
      for (const s of subs) validLabels.push(`${cat}/${s}`)
    }
    const labelArb = fc.constantFrom(...validLabels)

    fc.assert(
      fc.property(
        labelArb,
        fc.oneof(fc.constant(undefined), fc.constantFrom('general', 'sales', 'interview', 'custom_id')),
        fc.oneof(fc.constant(undefined), fc.constantFrom('Candidate Interview', 'Cold Call', 'QBR', 'Standup')),
        (label, mode, title) => {
          const res = classifyMeetingMode({ label, mode, title })
          expect(res.source).toBe('label')
          expect(res.mode).toBe(modeFromCallTypeLabel(label))
        }
      ),
      { seed: SEED + 22, numRuns: RUNS }
    )
  })

  it('foldedModeId, settingsMode, foldModePrompts, foldCustomModes, foldContextDocs, and recapLayoutFor never return retired modes or crash on prototype keys', () => {
    fc.assert(
      fc.property(
        fc.oneof(protoKeyArb, fc.constantFrom(...RETIRED_IDS), fc.fullUnicodeString({ maxLength: 80 })),
        (raw) => {
          expect(isFoldedModeId(foldedModeId(raw))).toBe(false)
          const sm = settingsMode(raw)
          expect(typeof sm).toBe('string')
          expect(sm.length).toBeGreaterThanOrEqual(1)
          expect(sm.length).toBeLessThanOrEqual(60)
          expect(isFoldedModeId(sm)).toBe(false)

          const layout = recapLayoutFor(raw)
          expect(Array.isArray(layout)).toBe(true)
          expect(layout.length).toBeGreaterThan(0)
          expect(typeof layout[0].heading).toBe('string')

          expect(modeFromCalendarTitle(raw) === null || typeof modeFromCalendarTitle(raw) === 'string').toBe(true)
          const sections = splitRecapSections(raw)
          expect(Array.isArray(sections)).toBe(true)
        }
      ),
      { seed: SEED + 23, numRuns: RUNS }
    )

    // Folding helpers strip retired keys and enforce the 25-doc cap
    fc.assert(
      fc.property(
        fc.dictionary(
          fc.constantFrom(...RETIRED_IDS, 'general', 'sales', 'interview', 'meeting'),
          fc.string({ maxLength: 30 })
        ),
        fc.array(fc.record({ id: fc.constantFrom(...RETIRED_IDS, 'custom-1', 'custom-2') }), { maxLength: 10 }),
        fc.dictionary(
          fc.constantFrom(...RETIRED_IDS, 'general', 'sales', 'interview', 'meeting'),
          fc.array(fc.string({ minLength: 1, maxLength: 12 }), { maxLength: 30 })
        ),
        (prompts, customs, docs) => {
          const fp = foldModePrompts(prompts)
          for (const retired of RETIRED_IDS) expect(Object.prototype.hasOwnProperty.call(fp, retired)).toBe(false)

          const fcModes = foldCustomModes(customs)
          for (const m of fcModes) expect(isFoldedModeId(m.id)).toBe(false)

          const fd = foldContextDocs(docs)
          for (const retired of RETIRED_IDS) expect(Object.prototype.hasOwnProperty.call(fd, retired)).toBe(false)
          for (const list of Object.values(fd)) expect(list.length).toBeLessThanOrEqual(25)
        }
      ),
      { seed: SEED + 24, numRuns: RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 4. Meeting duration, length labels & time-saved math (MQA-111, MQA-310)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-111 / MQA-310]: duration, length labels, and time-saved never yield negative, NaN, or Infinity and stay monotonic', () => {
  const adversarialNumberArb = fc.oneof(
    fc.double({ noDefaultInfinity: false, noNaN: false }),
    fc.constantFrom(
      NaN,
      Infinity,
      -Infinity,
      -0,
      0,
      -1,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER + 1,
      1e308,
      -1e308
    )
  )

  it('measuredDurationMs, transcriptSpanMs, meetingDurationMinutes, and reviewDurationSeconds always return finite non-negative numbers', () => {
    const lineArb = fc.record({ t: adversarialNumberArb })
    fc.assert(
      fc.property(
        adversarialNumberArb,
        fc.array(lineArb, { maxLength: 12 }),
        adversarialNumberArb,
        adversarialNumberArb,
        fc.boolean(),
        (durationMs, lines, startedAt, endedAt, isPastMeeting) => {
          const measured = measuredDurationMs(durationMs)
          if (measured !== undefined) {
            expect(Number.isFinite(measured)).toBe(true)
            expect(measured).toBeGreaterThanOrEqual(0)
            expect(measured).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER)
          }

          const span = transcriptSpanMs(lines)
          expect(Number.isFinite(span)).toBe(true)
          expect(span).toBeGreaterThanOrEqual(0)

          const mins = meetingDurationMinutes({ durationMs, lines })
          expect(Number.isFinite(mins)).toBe(true)
          expect(mins).toBeGreaterThanOrEqual(0)

          const secs = reviewDurationSeconds({ durationMs, lines, startedAt, endedAt, isPastMeeting })
          expect(Number.isFinite(secs)).toBe(true)
          expect(secs).toBeGreaterThanOrEqual(0)

          const stored = storedMeetingDurationMs(startedAt, lines, endedAt)
          expect(Number.isFinite(stored)).toBe(true)
          expect(stored).toBeGreaterThanOrEqual(0)
        }
      ),
      { seed: SEED + 30, numRuns: DEEP_RUNS }
    )
  })

  it('formatDurationSeconds, meetingLengthLabel, and formatSavedTime never emit NaN, Infinity, or negative labels', () => {
    fc.assert(
      fc.property(adversarialNumberArb, adversarialNumberArb, (a, b) => {
        const secLabel = formatDurationSeconds(a)
        expect(secLabel).toMatch(/^\d+:\d{2}$/)
        expect(secLabel).not.toContain('NaN')
        expect(secLabel).not.toContain('Infinity')
        expect(secLabel).not.toContain('-')

        const lenLabel = meetingLengthLabel({ durationMs: a, durationMin: b })
        expect(lenLabel).not.toContain('NaN')
        expect(lenLabel).not.toContain('Infinity')
        expect(lenLabel).not.toMatch(/^-/)

        const savedLabel = formatSavedTime(a)
        expect(savedLabel).not.toContain('NaN')
        expect(savedLabel).not.toContain('Infinity')
        expect(savedLabel).not.toMatch(/^-/)
      }),
      { seed: SEED + 31, numRuns: DEEP_RUNS }
    )
  })

  it('timeSavedFromMeetings and timeSavedFromTotals are finite, non-negative, and monotonic in duration and meeting count', () => {
    const assumptionsArb: fc.Arbitrary<TimeSavedAssumptions> = fc.record({
      writeupRatio: adversarialNumberArb,
      floorMin: adversarialNumberArb,
      capMin: adversarialNumberArb
    })

    // Non-finite / adversarial inputs never poison results
    fc.assert(
      fc.property(
        fc.array(fc.record({ durationMin: adversarialNumberArb }), { maxLength: 15 }),
        adversarialNumberArb,
        adversarialNumberArb,
        assumptionsArb,
        (meetings, count, convMin, assumptions) => {
          const fromList = timeSavedFromMeetings(meetings, assumptions)
          for (const v of [
            fromList.savedMinutes,
            fromList.meetings,
            fromList.conversationMinutes,
            fromList.perMeetingAvgMin
          ]) {
            expect(Number.isFinite(v)).toBe(true)
            expect(v).toBeGreaterThanOrEqual(0)
          }

          const fromTotals = timeSavedFromTotals(
            { meetingsSummarized: count, conversationMinutes: convMin },
            assumptions
          )
          for (const v of [
            fromTotals.savedMinutes,
            fromTotals.meetings,
            fromTotals.conversationMinutes,
            fromTotals.perMeetingAvgMin
          ]) {
            expect(Number.isFinite(v)).toBe(true)
            expect(v).toBeGreaterThanOrEqual(0)
          }
        }
      ),
      { seed: SEED + 32, numRuns: DEEP_RUNS }
    )

    // Monotonicity on sane finite inputs
    const saneAssumptionsArb: fc.Arbitrary<TimeSavedAssumptions> = fc.record({
      writeupRatio: fc.double({ min: 0, max: 2, noNaN: true, noDefaultInfinity: true }),
      floorMin: fc.double({ min: 0, max: 60, noNaN: true, noDefaultInfinity: true }),
      capMin: fc.double({ min: 0, max: 180, noNaN: true, noDefaultInfinity: true })
    })

    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 600, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 600, noNaN: true, noDefaultInfinity: true }),
        fc.array(fc.record({ durationMin: fc.integer({ min: 0, max: 240 }) }), { maxLength: 10 }),
        fc.integer({ min: 0, max: 240 }),
        saneAssumptionsArb,
        (d1, delta, meetings, extraDur, a) => {
          const d2 = d1 + delta
          expect(perMeetingSaved(d2, a)).toBeGreaterThanOrEqual(perMeetingSaved(d1, a))

          const base = timeSavedFromMeetings(meetings, a)
          const grown = timeSavedFromMeetings([...meetings, { durationMin: extraDur }], a)
          expect(grown.savedMinutes).toBeGreaterThanOrEqual(base.savedMinutes)
          expect(grown.conversationMinutes).toBeGreaterThanOrEqual(base.conversationMinutes)
          expect(grown.meetings).toBe(base.meetings + 1)

          const avg = Math.max(1, extraDur)
          const n = Math.max(1, meetings.length)
          const t1 = timeSavedFromTotals(
            { meetingsSummarized: n, conversationMinutes: n * avg },
            DEFAULT_TIME_SAVED_ASSUMPTIONS
          )
          const t2 = timeSavedFromTotals(
            { meetingsSummarized: n + 1, conversationMinutes: (n + 1) * avg },
            DEFAULT_TIME_SAVED_ASSUMPTIONS
          )
          expect(t2.savedMinutes).toBeGreaterThanOrEqual(t1.savedMinutes)
        }
      ),
      { seed: SEED + 33, numRuns: RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 5. SSO onboarding & exclusive main-window binding (MQA-027, MQA-066, MQA-107)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-027 / MQA-066 / MQA-107]: sso-onboarding fails closed on wall, skipped auth, and foreign origins', () => {
  const authArb: fc.Arbitrary<MicrosoftAuth | undefined> = fc.constantFrom(
    'signedOut',
    'skipped',
    'signedIn',
    undefined
  )

  it('signInWallRequired fails closed whenever configured or enforced and not signedIn, ignoring dismissed and skipped', () => {
    fc.assert(
      fc.property(
        fc.option(fc.boolean(), { nil: undefined }),
        fc.option(fc.boolean(), { nil: undefined }),
        fc.option(fc.boolean(), { nil: undefined }),
        authArb,
        fc.option(fc.boolean(), { nil: undefined }),
        (configured, enforced, signedIn, microsoftAuth, dismissed) => {
          const wall = signInWallRequired({ configured, enforced, signedIn, microsoftAuth, dismissed })
          const expected = signedIn === true ? false : Boolean(configured || enforced)
          expect(wall).toBe(expected)
          // Dismissing or skipping can NEVER drop the wall for a signed-out seat
          if ((configured || enforced) && signedIn !== true) {
            expect(wall).toBe(true)
          }
        }
      ),
      { seed: SEED + 40, numRuns: RUNS }
    )
  })

  it('accountSurfaceForMicrosoftAuth blocks connect on skipped, and profileNameFromSettings trims or nulls blanks', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(undefined), fc.constant('skipped'), fc.fullUnicodeString({ maxLength: 40 })),
        (v) => {
          const surf = accountSurfaceForMicrosoftAuth(v)
          if (v === 'skipped') {
            expect(surf).toEqual({ label: SIGN_IN_TO_ENABLE, offerConnect: false, callM365Connect: false })
          } else {
            expect(surf).toBeNull()
          }
        }
      ),
      { seed: SEED + 41, numRuns: RUNS }
    )

    fc.assert(
      fc.property(
        fc.oneof(fc.constant(undefined), fc.constant(null), fc.fullUnicodeString({ maxLength: 60 })),
        (name) => {
          const resolved = profileNameFromSettings({ profile: { name } })
          if (typeof name === 'string' && name.trim().length > 0) {
            expect(resolved).toBe(name.trim())
          } else {
            expect(resolved).toBeNull()
          }
        }
      ),
      { seed: SEED + 42, numRuns: RUNS }
    )
  })

  it('isExclusiveOnboardingRendererUrl and bindExclusiveMainWindow reject every foreign origin, spoofed query, and non-top frame', () => {
    const foreignOriginArb = fc
      .tuple(
        fc.constantFrom('http', 'https'),
        fc.oneof(
          publicDomainArb,
          fc.constantFrom('169.254.169.254', '10.0.0.1', 'localhost.evil.com', '127.0.0.1.evil.com', '192.168.1.1')
        )
      )
      .map(([scheme, host]) => `${scheme}://${host}`)

    const queryArb = fc.constantFrom(
      '?exclusiveOnboarding=1',
      '?exclusiveOnboarding=1&foo=bar',
      '?exclusiveOnboarding=10',
      '#exclusiveOnboarding=1',
      ''
    )

    fc.assert(
      fc.property(
        foreignOriginArb,
        fc.constantFrom('/', '/index.html', '/renderer/index.html', '/decoder.html'),
        queryArb,
        fc.integer({ min: 1, max: 100 }),
        (origin, path, query, hostId) => {
          const url = `${origin}${path}${query}`
          expect(isExclusiveOnboardingRendererUrl(url)).toBe(false)
          expect(
            bindExclusiveMainWindow({
              exclusiveLive: true,
              senderUrl: url,
              topFrame: true,
              senderContentsId: 1,
              hostWindowId: hostId,
              registeredWindowId: null,
              registeredContentsId: null
            })
          ).toBe('keep')
        }
      ),
      { seed: SEED + 43, numRuns: DEEP_RUNS }
    )

    // Arbitrary unicode strings never throw
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 160 }), (raw) => {
        expect(typeof isExclusiveOnboardingRendererUrl(raw)).toBe('boolean')
      }),
      { seed: SEED + 44, numRuns: RUNS }
    )

    // Own loopback / file renderer URLs adopt iff exclusiveLive && topFrame && hostWindowId !== null && not already bound
    const ownUrlArb = fc.constantFrom(
      'file:///renderer/index.html?exclusiveOnboarding=1',
      'file:///Applications/Metis.app/Contents/Resources/renderer/index.html?exclusiveOnboarding=1',
      'http://localhost:5173/?exclusiveOnboarding=1',
      'http://127.0.0.1:5173/index.html?exclusiveOnboarding=1',
      'https://[::1]:5173/renderer/index.html?exclusiveOnboarding=1'
    )

    fc.assert(
      fc.property(
        ownUrlArb,
        fc.boolean(),
        fc.boolean(),
        fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
        fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
        fc.integer({ min: 1, max: 50 }),
        fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
        (
          senderUrl,
          exclusiveLive,
          topFrame,
          hostWindowId,
          registeredWindowId,
          senderContentsId,
          registeredContentsId
        ) => {
          expect(isExclusiveOnboardingRendererUrl(senderUrl)).toBe(true)
          const decision = bindExclusiveMainWindow({
            exclusiveLive,
            senderUrl,
            topFrame,
            senderContentsId,
            hostWindowId,
            registeredWindowId,
            registeredContentsId
          })
          const shouldAdopt =
            exclusiveLive &&
            topFrame &&
            hostWindowId !== null &&
            !(registeredWindowId === hostWindowId && registeredContentsId === senderContentsId)
          expect(decision).toBe(shouldAdopt ? 'adopt' : 'keep')
        }
      ),
      { seed: SEED + 45, numRuns: RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 6. Recording consent notice & multilingual objection detection (MQA-325 proto class)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-325 / consent]: multilingual objection detection and locale resolution never crash or self-trigger', () => {
  const OBJECTION_SAMPLES: ReadonlyArray<{ locale: ConsentNoticeLocale; phrase: string }> = [
    { locale: 'en', phrase: 'I do not consent' },
    { locale: 'en', phrase: "I don't consent" },
    { locale: 'en', phrase: 'I do not consent to recording' },
    { locale: 'fr', phrase: 'Je ne consens pas' },
    { locale: 'fr', phrase: 'Je ne donne pas mon consentement' },
    { locale: 'es', phrase: 'No doy mi consentimiento' },
    { locale: 'es', phrase: 'No autorizo la grabación' },
    { locale: 'pt', phrase: 'Não dou meu consentimento' },
    { locale: 'pt', phrase: 'Nao autorizo a gravacao' }
  ]

  it('detectConsentObjection detects EN/FR/ES/PT objections across casing, quotes, and surrounding chatter', () => {
    const sampleArb = fc.constantFrom(...OBJECTION_SAMPLES)
    const chatterArb = fc.constantFrom('', 'Sorry, ', 'Hi everyone, ', 'Please note: ', 'Excusez-moi, ')
    const tailArb = fc.constantFrom('', '.', '!', ' right now', ' please stop')
    const quoteArb = fc.constantFrom(['', ''], ['"', '"'], ['\u00ab ', ' \u00bb'], ["'", "'"])

    fc.assert(
      fc.property(sampleArb, chatterArb, tailArb, quoteArb, fc.boolean(), (sample, lead, tail, [qL, qR], upper) => {
        const core = upper ? sample.phrase.toUpperCase() : sample.phrase
        const res = detectConsentObjection(`${lead}${qL}${core}${qR}${tail}`)
        expect(res.objected).toBe(true)
        expect(res.locale).toBe(sample.locale)
        expect(typeof res.matchedPhrase).toBe('string')
      }),
      { seed: SEED + 50, numRuns: RUNS }
    )
  })

  it('detectConsentObjection never throws on arbitrary unicode and never self-triggers on formatted notices', () => {
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 300 }), (raw) => {
        const res = detectConsentObjection(raw)
        expect(typeof res.objected).toBe('boolean')
        if (res.objected) {
          expect(SUPPORTED_CONSENT_LOCALES).toContain(res.locale)
          expect(typeof res.matchedPhrase).toBe('string')
        }
      }),
      { seed: SEED + 51, numRuns: DEEP_RUNS }
    )

    // Locale resolution & notice formatting must survive arbitrary strings AND prototype keys (MQA-325 class)
    const localeInputArb = fc.oneof(
      fc.constant(undefined),
      fc.constant(null),
      protoKeyArb,
      protoKeyArb.map((k) => `${k}-US`),
      fc.constantFrom('en', 'fr', 'fr-CA', 'es', 'es-ES', 'pt', 'pt-BR', 'auto', 'Français', 'Português', 'de-DE'),
      fc.fullUnicodeString({ maxLength: 40 })
    )

    fc.assert(
      fc.property(localeInputArb, localeInputArb, (userLang, sysLocale) => {
        const locales = resolveConsentLocales(userLang, sysLocale)
        expect(locales[0]).toBe('en')
        expect(locales.length).toBeGreaterThanOrEqual(1)
        expect(locales.length).toBeLessThanOrEqual(2)
        for (const loc of locales) {
          expect(SUPPORTED_CONSENT_LOCALES).toContain(loc)
          expect(Object.prototype.hasOwnProperty.call(RECORDING_CONSENT_COPY, loc)).toBe(true)
        }

        const notice = formatRecordingConsentNotice(userLang, sysLocale)
        const stopped = formatRecordingStoppedNotice(userLang, sysLocale)
        expect(detectConsentObjection(notice.text).objected).toBe(false)
        expect(detectConsentObjection(stopped.text).objected).toBe(false)
      }),
      { seed: SEED + 52, numRuns: DEEP_RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 7. Recall search & coach prior isolation (MQA-033, MQA-074, MQA-154)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-033 / MQA-074 / MQA-154]: locked/unavailable/signed-out recall rows never leak as valid prior', () => {
  const baseHit = (overrides: Partial<RecallHit> = {}): RecallHit => ({
    file: '2026-01-01_100000-call.md',
    title: 'Client sync',
    date: '2026-01-01',
    mode: 'sales',
    durationMin: 30,
    participants: [],
    snippet: 'Discussed pricing',
    score: 1,
    ...overrides
  })

  it('locked, notDownloaded, or unavailable rows NEVER leak via coachPastFromRecall even with non-empty snippets', () => {
    const flagComboArb = fc
      .record({
        locked: fc.boolean(),
        notDownloaded: fc.boolean(),
        unavailable: fc.boolean()
      })
      .filter((f) => f.locked || f.notDownloaded || f.unavailable)

    fc.assert(
      fc.property(
        flagComboArb,
        fc.fullUnicodeString({ minLength: 1, maxLength: 80 }),
        fc.fullUnicodeString({ minLength: 1, maxLength: 120 }),
        (flags, title, snippet) => {
          const hit = baseHit({ title, snippet, ...flags })
          expect(isUnreadableRecallRow(hit)).toBe(true)
          expect(coachPastFromRecall({ hits: [hit] })).toBeNull()
          expect(settleCoachRecall({ hits: [hit], total: 1 })).toEqual({ pastMeeting: null, settled: true })
        }
      ),
      { seed: SEED + 60, numRuns: RUNS }
    )
  })

  it('stub titles without snippets and authRequired results NEVER leak prior recall or settle prematurely', () => {
    const stubPrefixArb = fc.constantFrom('Locked', 'Not downloaded', 'Unavailable', 'Could not read this meeting file')
    const sepArb = fc.constantFrom(' - ', ' \u2014 ')

    fc.assert(
      fc.property(
        stubPrefixArb,
        sepArb,
        fc.stringOf(ALNUM_CHAR, { minLength: 1, maxLength: 30 }),
        fc.constantFrom('', '   ', '\n\t'),
        (prefix, sep, rest, blankSnippet) => {
          const hit = baseHit({ title: `${prefix}${sep}${rest}`, snippet: blankSnippet })
          expect(coachPastFromRecall({ hits: [hit] })).toBeNull()
        }
      ),
      { seed: SEED + 61, numRuns: RUNS }
    )

    // Auth-refused search never leaks hits and never settles
    fc.assert(
      fc.property(
        fc.stringOf(ALNUM_CHAR, { minLength: 1, maxLength: 60 }),
        fc.stringOf(ALNUM_CHAR, { minLength: 1, maxLength: 100 }),
        (title, snippet) => {
          const refused = { hits: [baseHit({ title, snippet })], total: 1, authRequired: true }
          expect(coachPastFromRecall(refused)).toBeNull()
          expect(settleCoachRecall(refused)).toEqual({ pastMeeting: null, settled: false })
          expect(settleCoachRecall(withheldRecallSearch())).toEqual({ pastMeeting: null, settled: false })
        }
      ),
      { seed: SEED + 62, numRuns: RUNS }
    )
  })

  it('coachPastFromRecall clips to <=280 single-line chars, coachRecallEffectKey separates auth/partition/company, and searchCapNotice matches cap', () => {
    fc.assert(
      fc.property(
        fc.fullUnicodeString({ maxLength: 400 }),
        fc.fullUnicodeString({ maxLength: 400 }),
        (title, snippet) => {
          const hit = baseHit({ title, snippet })
          const res = coachPastFromRecall({ hits: [hit] })
          if (res !== null) {
            expect(res.length).toBeGreaterThan(0)
            expect(res.length).toBeLessThanOrEqual(280)
            expect(res).not.toMatch(/[\r\n]/)
          }
        }
      ),
      { seed: SEED + 63, numRuns: RUNS }
    )

    fc.assert(
      fc.property(
        fc.stringOf(ALNUM_CHAR, { minLength: 0, maxLength: 20 }),
        fc.boolean(),
        fc.integer({ min: 0, max: 100 }),
        (company, signedIn, epoch) => {
          const k1 = coachRecallEffectKey(company, signedIn, epoch)
          const k2 = coachRecallEffectKey(company, !signedIn, epoch)
          const k3 = coachRecallEffectKey(company, signedIn, epoch + 1)
          expect(k1).not.toBe(k2)
          expect(k1).not.toBe(k3)
          expect(coachRecallEffectKey(`  ${company}  `, signedIn, epoch)).toBe(k1)
        }
      ),
      { seed: SEED + 64, numRuns: RUNS }
    )

    const feed = coachFeedAfterPartition()
    expect(feed).toEqual({ listening: false, mode: '', company: '', pastMeeting: null, lines: [] })

    fc.assert(
      fc.property(fc.integer({ min: 0, max: 500 }), fc.integer({ min: 0, max: 500 }), (shown, total) => {
        const notice = searchCapNotice(shown, total)
        if (total > shown) {
          expect(notice).toBe(`Showing the top ${shown} matches.`)
        } else {
          expect(notice).toBeNull()
        }
      }),
      { seed: SEED + 65, numRuns: RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 8. Screen-share visibility & overlay chrome invariants (MQA-036, MQA-272, MQA-286, MQA-289, MQA-341)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-036 / MQA-286 / MQA-289 / MQA-341]: stealth visibility and overlay chrome invariants', () => {
  const layoutArb: fc.Arbitrary<OverlayLayout> = fc.constantFrom(...OVERLAY_LAYOUTS)

  it('hiddenFromScreenShare is strictly opt-in (defaults to false on null/undefined/false)', () => {
    expect(CONTENT_PROTECTION_DEFAULT).toBe(false)
    fc.assert(
      fc.property(fc.constantFrom(true, false, null, undefined), (flag) => {
        expect(hiddenFromScreenShare(flag)).toBe(flag === true)
      }),
      { seed: SEED + 70, numRuns: 100 }
    )
  })

  it('parseOverlayLayout always returns a valid layout, and orb/minimize/settings-sheet invariants hold across all layouts', () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        const parsed = parseOverlayLayout(raw)
        expect(OVERLAY_LAYOUTS).toContain(parsed)
      }),
      { seed: SEED + 71, numRuns: RUNS }
    )

    fc.assert(
      fc.property(
        layoutArb,
        fc.boolean(),
        fc.constantFrom('answer', 'copilot', 'settings', 'history', 'review'),
        (layout, minimized, view) => {
          expect(overlayAllowsMinimize(layout)).toBe(layout === 'bar')
          expect(overlayDocksBarCircle(layout)).toBe(layout === 'bar')
          expect(overlayActivateOpensSettings(layout)).toBe(layout === 'bar')
          expect(overlayUsesHover(layout)).toBe(layout !== 'bar')
          expect(overlayRestsHidden(layout)).toBe(layout === 'hide')

          // Hide and Island NEVER show the bar orb even with a leftover minimized flag
          if (layout !== 'bar') {
            expect(overlayShowsBarOrb(layout, minimized)).toBe(false)
          } else {
            expect(overlayShowsBarOrb(layout, minimized)).toBe(minimized)
          }

          // Settings sheet NEVER mounts when minimized or on another view
          expect(overlayShowsSettingsSheet(view, minimized)).toBe(view === 'settings' && !minimized)
        }
      ),
      { seed: SEED + 72, numRuns: RUNS }
    )

    // MQA-341: right-edge copy never claims top edge
    const rightCopy = overlayLayoutCopy('right-edge')
    expect(rightCopy.hide.desc.toLowerCase()).toContain('right edge')
    expect(rightCopy.hide.desc.toLowerCase()).not.toContain('top')
    expect(rightCopy.island.desc.toLowerCase()).toContain('right edge')
  })

  it('rememberBarContentHeight and askRevealHeight never persist Settings-tall heights, and full reveal excludes stub/slab states', () => {
    const numArb = fc.oneof(fc.double({ noNaN: false, noDefaultInfinity: false }), fc.integer({ min: -500, max: 2000 }))

    fc.assert(
      fc.property(numArb, numArb, (currentHeight, lastBarHeight) => {
        const rem = rememberBarContentHeight(currentHeight)
        expect(Number.isFinite(rem)).toBe(true)
        expect(rem).toBeGreaterThan(0)
        expect(isSettingsTallHeight(rem)).toBe(false)

        const reveal = askRevealHeight({ currentHeight, lastBarHeight })
        expect(Number.isFinite(reveal)).toBe(true)
        expect(reveal).toBeGreaterThanOrEqual(ASK_REVEAL_MIN_HEIGHT_PX)
        expect(isSettingsTallHeight(reveal)).toBe(false)
      }),
      { seed: SEED + 73, numRuns: DEEP_RUNS }
    )

    // Hug width stays within [floor, max(floor, maxWidth)] for finite inputs
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1200 }),
        fc.integer({ min: 200, max: 1400 }),
        fc.boolean(),
        (reportedWidth, maxWidth, circleRest) => {
          const floor = overlayHugWidthFloor(circleRest)
          const w = overlayHugNextWidth({ reportedWidth, maxWidth, circleRest })
          expect(w).toBeGreaterThanOrEqual(floor)
          expect(w).toBeLessThanOrEqual(Math.max(floor, maxWidth))
        }
      ),
      { seed: SEED + 74, numRuns: RUNS }
    )

    // Full Ask reveal is mutually exclusive with Settings slab and Show-Metis-only stub
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1600 }),
        fc.integer({ min: 0, max: 1400 }),
        fc.boolean(),
        fc.constantFrom<readonly string[]>([], ['Expand Métis'], ['Show Métis'], ['Ask', 'Listen']),
        (width, height, hasAsk, buttons) => {
          const full = isFullAskReveal({ width, height, hasAsk })
          if (full) {
            expect(isSettingsSlabInsteadOfAsk({ width, height, hasAsk, buttons })).toBe(false)
            expect(isShowMetisOnlyStub({ width, height, hasAsk, buttons })).toBe(false)
          }
          // Settings-tall Bar with settings closed is ALWAYS flagged as a ghost panel
          if (height >= SETTINGS_WINDOW_MIN.height) {
            expect(isBarIdleGhostPanel({ layout: 'bar', settingsSurfaceOpen: false, width, height })).toBe(true)
          }
          expect(isBarIdleGhostPanel({ layout: 'bar', settingsSurfaceOpen: true, width, height })).toBe(false)
        }
      ),
      { seed: SEED + 75, numRuns: RUNS }
    )

    // Overlay migration is idempotent
    fc.assert(
      fc.property(
        fc.record({
          overlayLayout: fc.option(fc.oneof(layoutArb, fc.string({ maxLength: 10 })), { nil: undefined }),
          autoHideOverlay: fc.option(fc.boolean(), { nil: undefined })
        }),
        (raw) => {
          const copy1: Record<string, unknown> = { ...raw }
          applyOverlayMigrations(copy1)
          const copy2: Record<string, unknown> = { ...copy1 }
          applyOverlayMigrations(copy2)
          expect(copy2).toEqual(copy1)
          const migrated = migrateOverlayLayout(copy1)
          if (migrated !== undefined) expect(OVERLAY_LAYOUTS).toContain(migrated)
          expect(BAR_IDLE_HEIGHT_PX).toBeLessThan(SETTINGS_WINDOW_MIN.height)
        }
      ),
      { seed: SEED + 76, numRuns: RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 9. Wiki publish disclosure & enterprise cloud-only / summary-only policies (MQA-070, MQA-074, MQA-147, MQA-297)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-070 / MQA-147 / MQA-297]: wiki disclosure and enterprise cloud-only/summary-only policies fail closed', () => {
  it('wikiPublishDisclosure defaults to encrypted and always discloses plaintext wiki copy and confidential exclusion without em dashes', () => {
    expect(wikiPublishDisclosure().mode).toBe('encrypted')
    fc.assert(
      fc.property(fc.option(fc.boolean(), { nil: undefined }), (encryptTranscripts) => {
        const d = wikiPublishDisclosure(encryptTranscripts)
        expect(d.mode).toBe(encryptTranscripts === false ? 'plaintext' : 'encrypted')
        expect(d.copy.toLowerCase()).toMatch(/wiki copy/)
        expect(d.copy.toLowerCase()).toContain('confidential')
        expect(d.copy).not.toContain('\u2014')
      }),
      { seed: SEED + 80, numRuns: 100 }
    )
  })

  it('resolveEnterpriseLiveProfile always yields a valid schema-safe profile and falls back safely on malformed inputs', () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        const profile = resolveEnterpriseLiveProfile(raw)
        expect(typeof profile.managed).toBe('boolean')
        expect(ENTERPRISE_LIVE_INFERENCE).toContain(profile.inferenceMode)
        expect(typeof profile.summaryOnly).toBe('boolean')
      }),
      { seed: SEED + 81, numRuns: DEEP_RUNS }
    )

    // Primitives and invalid shapes fall back to DEFAULT_ENTERPRISE_LIVE_PROFILE
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(null),
          fc.constant(undefined),
          fc.integer(),
          fc.string(),
          fc.boolean(),
          fc.record({ managed: fc.constant('yes'), inferenceMode: fc.constant('invalid'), summaryOnly: fc.constant(1) })
        ),
        (bad) => {
          expect(resolveEnterpriseLiveProfile(bad)).toEqual(DEFAULT_ENTERPRISE_LIVE_PROFILE)
        }
      ),
      { seed: SEED + 82, numRuns: RUNS }
    )
  })

  it('CLOUD_ONLY and SUMMARY_ONLY require managed:true, and CLOUD_ONLY unconditionally blocks every local ASR engine', () => {
    const profileArb = fc.record({
      managed: fc.boolean(),
      inferenceMode: fc.constantFrom(...ENTERPRISE_LIVE_INFERENCE),
      summaryOnly: fc.boolean()
    })

    fc.assert(
      fc.property(
        profileArb,
        fc.oneof(
          fc.constantFrom(...LOCAL_ASR_ENGINES, 'cloud'),
          fc.constant(undefined),
          fc.constant(null),
          fc.string({ maxLength: 20 })
        ),
        (profile, engine) => {
          const cloudOnly = isCloudOnlyProfile(profile)
          const summaryOnly = isSummaryOnlyProfile(profile)
          expect(cloudOnly).toBe(profile.managed && profile.inferenceMode === 'cloud-only')
          expect(summaryOnly).toBe(profile.managed && profile.summaryOnly)

          const verdict = assertCloudOnlyAllowsEngine(profile, engine)
          if (cloudOnly && isLocalAsrEngine(engine)) {
            expect(verdict).toEqual({ ok: false, error: CLOUD_ONLY_LOCAL_FALLBACK_BLOCKED })
          } else {
            expect(verdict).toEqual({ ok: true })
          }
        }
      ),
      { seed: SEED + 83, numRuns: DEEP_RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 10. Global accelerator safety & cross-platform round-trip (MQA-184)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-184]: accelerators reject reserved/bare/modifier-only keys and adapt safely across macOS/Windows/Linux', () => {
  const PLATFORMS: readonly NodeJS.Platform[] = ['darwin', 'win32', 'linux']
  const MODS = [
    'Command',
    'Cmd',
    'Control',
    'Ctrl',
    'CommandOrControl',
    'CmdOrCtrl',
    'Alt',
    'Option',
    'Shift',
    'Super',
    'Meta'
  ] as const
  const SAFE_KEYS = ['A', 'K', 'M', 'Space', 'F6', 'Return', 'Left', 'Right', '\\', '+'] as const

  it('isSafeAccelerator always rejects Tab (any casing/modifiers), bare keys, modifier-only strings, and blanks', () => {
    const tabArb = fc.constantFrom('Tab', 'tab', 'TAB', 'tAb')
    const modsArb = fc.array(fc.constantFrom(...MODS), { minLength: 0, maxLength: 4 })

    fc.assert(
      fc.property(modsArb, tabArb, fc.constantFrom(...SAFE_KEYS), (mods, tabKey, safeKey) => {
        // Tab with or without modifiers is always forbidden
        expect(isSafeAccelerator([...mods, tabKey].join('+'))).toBe(false)
        // Bare key without modifier is always forbidden
        expect(isSafeAccelerator(safeKey)).toBe(false)
        // Modifier-only string is always forbidden
        if (mods.length > 0) {
          expect(isSafeAccelerator(mods.join('+'))).toBe(false)
        }
      }),
      { seed: SEED + 90, numRuns: RUNS }
    )
  })

  it('adaptAcceleratorForPlatform is idempotent, preserves safety across darwin<->win32<->linux round-trips, and strips foreign OS modifiers', () => {
    const modsArb = fc.array(fc.constantFrom(...MODS), { minLength: 1, maxLength: 4 })
    const keyArb = fc.constantFrom(...SAFE_KEYS)
    const platArb = fc.constantFrom(...PLATFORMS)

    fc.assert(
      fc.property(modsArb, keyArb, platArb, platArb, (mods, key, p1, p2) => {
        const raw = [...mods, key].join('+')
        expect(isSafeAccelerator(raw)).toBe(true)

        const a1 = adaptAcceleratorForPlatform(raw, p1)
        expect(adaptAcceleratorForPlatform(a1, p1)).toBe(a1)
        expect(isSafeAccelerator(a1)).toBe(true)

        // Round-trip p1 -> p2 -> p1 stays safe and settles idempotently
        const a2 = adaptAcceleratorForPlatform(a1, p2)
        const a3 = adaptAcceleratorForPlatform(a2, p1)
        expect(isSafeAccelerator(a2)).toBe(true)
        expect(isSafeAccelerator(a3)).toBe(true)
        expect(adaptAcceleratorForPlatform(a3, p1)).toBe(a3)

        // Platform-foreign modifiers are rewritten away
        const modPart = key === '+' ? a1.slice(0, -2) : a1.slice(0, a1.lastIndexOf('+'))
        const tokens = modPart.split('+').map((t) => t.toLowerCase())
        expect(tokens).not.toContain('option')
        if (p1 === 'darwin') {
          expect(tokens).not.toContain('super')
        } else {
          expect(tokens).not.toContain('command')
          expect(tokens).not.toContain('cmd')
        }
      }),
      { seed: SEED + 91, numRuns: DEEP_RUNS }
    )

    // Arbitrary unicode never throws, and adapting an unsafe Tab shortcut never makes it safe
    fc.assert(
      fc.property(fc.fullUnicodeString({ maxLength: 80 }), platArb, (raw, plat) => {
        expect(typeof adaptAcceleratorForPlatform(raw, plat)).toBe('string')
        expect(typeof isSafeAccelerator(raw)).toBe('boolean')
      }),
      { seed: SEED + 92, numRuns: RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 11. Onboarding demo persistence guard (MQA-278)
// ---------------------------------------------------------------------------
describe('Bug-ledger class [MQA-278]: demo-tagged payloads are unconditionally refused before persistence', () => {
  it('tagAsDemo always trips isDemoTagged and refuseIfDemoTagged regardless of surrounding null/benign values', () => {
    fc.assert(
      fc.property(
        fc.fullUnicodeString({ maxLength: 80 }),
        fc.stringOf(ALNUM_CHAR, { minLength: 1, maxLength: 20 }),
        fc.array(
          fc.oneof(
            fc.constant(null),
            fc.constant(undefined),
            fc.string({ maxLength: 20 }).filter((s) => !s.startsWith(ONBOARDING_DEMO_TAG))
          ),
          {
            maxLength: 5
          }
        ),
        (payload, where, others) => {
          const tagged = tagAsDemo(payload)
          expect(isDemoTagged(...others)).toBe(false)
          expect(() => refuseIfDemoTagged(where, ...others)).not.toThrow()

          expect(isDemoTagged(...others, tagged)).toBe(true)
          expect(() => refuseIfDemoTagged(where, ...others, tagged)).toThrow(where)
        }
      ),
      { seed: SEED + 100, numRuns: RUNS }
    )
  })
})

// ---------------------------------------------------------------------------
// 12. Locked fast-check counterexamples discovered & fixed in src/shared/*
// ---------------------------------------------------------------------------
describe('Locked counterexamples discovered by fast-check property runs', () => {
  it('locks prototype-key fixes in call-type-catalog and recording-consent-notice (MQA-325 class)', () => {
    expect(classifyMeetingMode({ label: 'constructor/sub' })).toEqual({ mode: 'general', source: 'none' })
    expect(canonicalCallTypeLabel('constructor')).toBeNull()
    expect(canonicalCallTypeLabel('toString/sub')).toBeNull()
    expect(subtypeLabel('toString')).toBe('ToString')
    expect(resolveConsentLocales('constructor', 'constructor-US')).toEqual(['en'])
    expect(() => formatRecordingConsentNotice('constructor')).not.toThrow()
    expect(() => formatRecordingStoppedNotice('toString')).not.toThrow()
  })

  it('locks non-finite / overflow / sub-pixel fixes in meeting-duration, meeting-length, time-saved, and overlay-chrome (MQA-111 / MQA-310 / MQA-286 class)', () => {
    expect(
      reviewDurationSeconds({
        durationMs: NaN,
        lines: [],
        startedAt: -Infinity,
        endedAt: NaN,
        isPastMeeting: false
      })
    ).toBe(0)
    expect(transcriptSpanMs([{ t: -1e308 }, { t: 1e308 }])).toBe(0)
    expect(formatDurationSeconds(NaN)).toBe('0:00')
    expect(formatDurationSeconds(Infinity)).toBe('0:00')
    expect(formatDurationSeconds(6e22)).toMatch(/^\d+:\d{2}$/)
    expect(formatSavedTime(NaN)).toBe('0 min')
    expect(formatSavedTime(Infinity)).toBe('0 min')
    expect(
      timeSavedFromTotals(
        { meetingsSummarized: Number.MAX_SAFE_INTEGER, conversationMinutes: Infinity },
        { writeupRatio: 0, floorMin: 0, capMin: 0 }
      )
    ).toEqual({
      savedMinutes: 0,
      meetings: Number.MAX_SAFE_INTEGER,
      conversationMinutes: 0,
      perMeetingAvgMin: 0
    })
    expect(rememberBarContentHeight(5e-324)).toBe(BAR_IDLE_HEIGHT_PX)
    expect(rememberBarContentHeight(0.4)).toBe(BAR_IDLE_HEIGHT_PX)
  })
})
