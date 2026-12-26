/**
 * Property-based regression tests (`fast-check`) locking every bug fixed across
 * Wave 5 + Milestones 1-4 so none of them can ever regress on any input shape.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { BrainRead } from '@shared/brain'
import { selectHardwareSpeechProfile } from '@shared/speech-hardware-tier'
import { buildOkfPayloadFromBrain, localCalendarDay, shouldRunDailyOkf } from './brain/okf-daily-organizer'
import { LiveScreenIntelligence, isSensitiveScreenTarget } from './features/screen-intelligence'
import { gateStartEngine } from '../renderer/src/lib/listen-engine-fallback'

const SEED = 20261130
const GIB = 1024 ** 3

describe('Wave 5 + Milestones 1-4 bug-to-property regression suite', () => {
  it('BUG-M1: Whisper lean sherpa boot always stays on whisper and never hijacks to parakeet', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), async (parakeetReady) => {
        const res = await gateStartEngine('whisper', undefined, undefined, {
          whisperRuntimeAvailable: () => true,
          parakeetReady: async () => parakeetReady
        })
        expect(res.ok).toBe(true)
        expect(res.engine).toBe('whisper')
      }),
      { seed: SEED, numRuns: 50 }
    )
  })

  it('BUG-M2: macOS Incognito / Private Browsing OCR chrome is ALWAYS excluded even when windowTitle is only localizedName', () => {
    const privateMarkers = [
      'Incognito',
      "You've gone incognito",
      'Private Browsing',
      'InPrivate',
      'Private Window',
      'Navigation privée',
      'Tor Browser'
    ]
    const browsers = [
      { appId: 'com.google.Chrome', appName: 'Google Chrome' },
      { appId: 'com.apple.Safari', appName: 'Safari' },
      { appId: 'com.microsoft.edgemac', appName: 'Microsoft Edge' },
      { appId: 'org.mozilla.firefox', appName: 'Firefox' }
    ]
    fc.assert(
      fc.property(
        fc.constantFrom(...browsers),
        fc.constantFrom(...privateMarkers),
        fc.array(fc.string({ minLength: 1, maxLength: 40 }), { minLength: 0, maxLength: 6 }),
        fc.array(fc.string({ minLength: 1, maxLength: 40 }), { minLength: 1, maxLength: 6 }),
        (browser, marker, prefix, secretBody) => {
          const ocrLines = [...prefix, marker, ...secretBody]
          const verdict = isSensitiveScreenTarget({
            appId: browser.appId,
            appName: browser.appName,
            windowTitle: browser.appName,
            ocrLines
          })
          expect(verdict.excluded).toBe(true)
          expect(verdict.reason).toBe('private-window')

          const engine = new LiveScreenIntelligence({ store: { dbPath: ':memory:', maxEvents: 10 } })
          const delta = engine.observe({
            appId: browser.appId,
            appName: browser.appName,
            windowTitle: browser.appName,
            visualHash: 'priv-hash',
            ocrLines
          })
          expect(delta).toBeNull()
          expect(engine.store.count()).toBe(0)
          engine.close()
        }
      ),
      { seed: SEED, numRuns: 120 }
    )
  })

  it('BUG-M2: Private View immediately wipes any accumulated SQLite events and delta context', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 5, maxLength: 40 }), { minLength: 1, maxLength: 15 }),
        (lines) => {
          const engine = new LiveScreenIntelligence({ store: { dbPath: ':memory:', maxEvents: 20 } })
          for (let i = 0; i < lines.length; i++) {
            engine.observe({
              timestamp: 1_700_000_000_000 + i * 2_000,
              appId: 'com.microsoft.VSCode',
              appName: 'VS Code',
              windowTitle: `Editor ${i}`,
              visualHash: `h-${i}`,
              ocrLines: [`Code line ${i}: ${lines[i]}`]
            })
          }
          expect(
            engine.observe({
              timestamp: 1_700_000_100_000,
              appId: 'com.microsoft.VSCode',
              appName: 'VS Code',
              windowTitle: 'Editor',
              visualHash: 'h-priv',
              ocrLines: ['Should wipe'],
              privateViewOn: true
            })
          ).toBeNull()
          expect(engine.store.count()).toBe(0)
          expect(engine.buildPromptContext()).toBeNull()
          engine.close()
        }
      ),
      { seed: SEED, numRuns: 60 }
    )
  })

  it('BUG-M3: OKF daily scheduler runs at most once per local calendar day and never leaks unverified deal amounts or rejected commitments', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 1_000, max: 9_999_999 }),
        fc.string({ minLength: 4, maxLength: 30 }),
        (hour1, hour2, guessedAmount, rejectedPromise) => {
          const d1 = new Date(2026, 10, 30, hour1, 10, 0).getTime()
          const d2SameDay = new Date(2026, 10, 30, hour2, 45, 0).getTime()
          const d3NextDay = new Date(2026, 11, 1, 0, 1, 0).getTime()
          const stateAfterRun = { lastRunDate: localCalendarDay(d1), lastRunAt: d1, lastSummary: null }
          expect(shouldRunDailyOkf(stateAfterRun, d2SameDay)).toBe(false)
          expect(shouldRunDailyOkf(stateAfterRun, d3NextDay)).toBe(true)

          const brain: BrainRead = {
            index: {
              schema_version: 2,
              ingested: {},
              warnings: [],
              backfillRequested: false,
              replayPending: false,
              revision: 1,
              sourceRefreshRequested: false,
              dailyRunDate: '',
              dailyRunCount: 0
            },
            graph: { nodes: [], edges: [] },
            people: [],
            accounts: [],
            deals: [
              {
                schema_version: 2,
                id: 'deal-1',
                aliases: [],
                name: 'Deal One',
                account: '',
                stage: 'Discovery',
                outcome: 'open',
                win_likelihood_band: null,
                band_evidence: '',
                velocity: { signal: 'no-hard-date-found', evidence: '' },
                amount: {
                  value: { value: guessedAmount, currency: 'EUR' },
                  source_file: 'm.md',
                  date: '2026-11-30',
                  confidence: 'EXTRACTED',
                  state: 'extracted',
                  superseded: []
                },
                meetings: [],
                signals: [],
                missed_signals: [],
                commitments: [
                  {
                    text: rejectedPromise,
                    by: 'Rep',
                    due_hint: '',
                    quote: '',
                    confidence: 'EXTRACTED',
                    meeting: 'm.md',
                    date: '2026-11-30',
                    status: 'rejected'
                  }
                ],
                feedback: []
              }
            ],
            meetings: [
              {
                schema_version: 2,
                source_file: 'm.md',
                source_team: '',
                source_mode: 'sales',
                source_use: 'eligible',
                title24: 'Sample Call',
                date: '2026-11-30',
                sentiment: 'mixed',
                account: null,
                deal: null,
                people: [],
                topics: [],
                signals: [],
                missed_signals: [],
                // Same rejected promise still present on the raw meeting extraction MUST also be filtered!
                commitments: [{ text: rejectedPromise, by: 'Rep', due_hint: '', quote: '', confidence: 'EXTRACTED' }],
                numeric_facts: [],
                feedback: []
              }
            ]
          }
          const payload = buildOkfPayloadFromBrain(brain)
          // Unverified ('extracted') amount MUST NOT render
          expect(payload.projects[0].value).toBe('')
          // Rejected commitment MUST NOT appear in decisions even when still present on meeting.commitments
          expect(payload.decisions).toHaveLength(0)
        }
      ),
      { seed: SEED, numRuns: 100 }
    )
  })

  it('BUG-M4: Hardware speech tiering is strictly monotonic and defaults very-low-end machines to superwhisper/s1-mini', () => {
    const arbSpec = fc.record({
      ramGB: fc.integer({ min: 4, max: 64 }),
      availRatio: fc.double({ min: 0.1, max: 0.9, noNaN: true }),
      cpuCores: fc.integer({ min: 1, max: 24 }),
      diskGB: fc.double({ min: 0.2, max: 200, noNaN: true }),
      platform: fc.constantFrom('darwin', 'win32')
    })

    fc.assert(
      fc.property(
        arbSpec,
        fc.integer({ min: 0, max: 32 }),
        fc.integer({ min: 0, max: 12 }),
        fc.double({ min: 0, max: 50, noNaN: true }),
        (base, addRam, addCores, addDisk) => {
          const a = {
            totalMemoryBytes: base.ramGB * GIB,
            availableMemoryBytes: base.ramGB * base.availRatio * GIB,
            cpuCores: base.cpuCores,
            arch: base.platform === 'darwin' ? 'arm64' : 'x64',
            platform: base.platform,
            freeDiskBytes: base.diskGB * GIB
          }
          const b = {
            ...a,
            totalMemoryBytes: (base.ramGB + addRam) * GIB,
            availableMemoryBytes: a.availableMemoryBytes + addRam * 0.5 * GIB,
            cpuCores: base.cpuCores + addCores,
            freeDiskBytes: (base.diskGB + addDisk) * GIB
          }
          const pA = selectHardwareSpeechProfile(a)
          const pB = selectHardwareSpeechProfile(b)
          expect(pB.qualityRank).toBeGreaterThanOrEqual(pA.qualityRank)
          expect(pB.asrThreads).toBeGreaterThanOrEqual(pA.asrThreads)
          if (base.ramGB <= 8 || base.cpuCores <= 4) {
            expect(pA.s1MiniDefaultActive).toBe(true)
            expect(pA.speechCleanupModel).toBe('superwhisper/s1-mini')
            expect(pA.asrThreads).toBeLessThanOrEqual(2)
          }
        }
      ),
      { seed: SEED, numRuns: 250 }
    )
  })
})
