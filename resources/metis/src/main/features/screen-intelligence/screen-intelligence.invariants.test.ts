/**
 * Formal invariant verification (`fast-check`) for Métis Live Screen Intelligence.
 * Proves resource bounds, backpressure drop-oldest, noise immunity, and AX password redaction
 * across randomized event streams.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  LiveScreenIntelligence,
  decideAdaptiveCapture,
  sanitizeAccessibilitySnapshot,
  ScreenContextDeltaEngine
} from './index'

const SEED = 20261130

describe('Live Screen Intelligence formal invariants', () => {
  it('INV-LSI-1: SQLite event count and rolling delta history never exceed configured caps', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10, max: 25 }),
        fc.integer({ min: 2, max: 8 }),
        fc.array(fc.string({ minLength: 4, maxLength: 30 }), { minLength: 1, maxLength: 45 }),
        (maxEvents, maxDeltas, payloads) => {
          const engine = new LiveScreenIntelligence({
            maxDeltas,
            store: { dbPath: ':memory:', maxEvents }
          })
          for (let i = 0; i < payloads.length; i++) {
            engine.observe({
              timestamp: 1_700_000_000_000 + i * 1_500,
              appId: 'com.apple.Notes',
              appName: 'Notes',
              windowTitle: `Note ${i}`,
              visualHash: `vh-${i}`,
              ocrLines: [`Unique line ${i}: ${payloads[i]}`]
            })
            expect(engine.store.count()).toBeLessThanOrEqual(maxEvents)
            expect(engine.deltas.recentDeltas(100).length).toBeLessThanOrEqual(maxDeltas)
          }
          engine.close()
        }
      ),
      { seed: SEED, numRuns: 60 }
    )
  })

  it('INV-LSI-2: Clock ticks and battery percentage blips never trigger meaningful screen deltas', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: 1, max: 100 }),
        (hh, mm, ss, battery) => {
          const deltas = new ScreenContextDeltaEngine(10)
          const baseLines = ['Project Architecture Spec', 'Section 2: Reliability']
          deltas.observe({
            timestamp: 1000,
            application: 'Docs',
            windowTitle: 'Spec',
            visualHash: 'v1',
            lines: [...baseLines, '10:00:00', '99%'],
            source: 'ocr',
            confidence: 0.95
          })
          const clock = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
          const next = deltas.observe({
            timestamp: 3000,
            application: 'Docs',
            windowTitle: 'Spec',
            visualHash: 'v2',
            lines: [...baseLines, clock, `${battery}%`],
            source: 'ocr',
            confidence: 0.95
          })
          expect(next.meaningful).toBe(false)
          expect(next.addedLines).toHaveLength(0)
        }
      ),
      { seed: SEED, numRuns: 150 }
    )
  })

  it('INV-LSI-3: Single-flight backpressure never queues overlapping capture or OCR jobs', () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.double({ min: 0, max: 65, noNaN: true }),
        fc.double({ min: 0.15, max: 1, noNaN: true }),
        (inFlight, activeChange, recentActivity, cpuPercent, freeMem) => {
          const decision = decideAdaptiveCapture({
            enabled: true,
            pausedByUser: false,
            permissionGranted: true,
            locked: false,
            displayAsleep: false,
            excludedTarget: false,
            batterySaver: false,
            listenHeadroomLow: false,
            cpuPercent,
            freeMemoryRatio: freeMem,
            activeChange,
            recentActivity,
            eventTriggered: true,
            inFlight
          })
          if (inFlight) {
            expect(decision.shouldCaptureNow).toBe(false)
            expect(decision.dropStaleFrame).toBe(true)
          }
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('INV-LSI-4: Accessibility sanitization never leaks AXSecureTextField or password node values', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 6, maxLength: 32 }).filter((s) => s.trim().length >= 6),
        fc.string({ minLength: 4, maxLength: 24 }).filter((s) => s.trim().length >= 4),
        (secretValue, safeText) => {
          // Ensure secret doesn't trivially appear inside safeText
          fc.pre(!safeText.includes(secretValue.trim()))
          const sanitized = sanitizeAccessibilitySnapshot({
            appId: 'com.google.Chrome',
            appName: 'Google Chrome',
            windowTitle: 'Login Portal',
            elements: [
              { role: 'AXStaticText', value: safeText },
              { role: 'AXSecureTextField', label: 'Password', value: secretValue, isPassword: true },
              { role: 'AXTextField', label: 'API Key', value: secretValue }
            ],
            capturedAt: Date.now()
          })
          expect(sanitized.excluded).toBe(false)
          const joined = [...sanitized.lines, ...sanitized.controlsSummary].join('\n')
          expect(joined).not.toContain(secretValue.trim())
        }
      ),
      { seed: SEED, numRuns: 150 }
    )
  })
})
