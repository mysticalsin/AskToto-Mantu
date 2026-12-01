import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ADAPTIVE_ACTIVE_MS,
  ADAPTIVE_IDLE_MS,
  ADAPTIVE_NORMAL_MS,
  LiveScreenIntelligence,
  decideAdaptiveCapture,
  isPasswordAccessibilityNode,
  isSensitiveScreenTarget,
  sanitizeAccessibilitySnapshot
} from './index'

describe('Live Screen Intelligence subsystem', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('enforces privacy-by-design exclusions for password managers, private windows, and password fields', () => {
    expect(isSensitiveScreenTarget({ appId: 'com.1password.1password' }).excluded).toBe(true)
    expect(isSensitiveScreenTarget({ appName: 'Bitwarden' }).excluded).toBe(true)
    expect(isSensitiveScreenTarget({ windowTitle: 'New Incognito Window - Chrome' }).excluded).toBe(true)
    expect(isSensitiveScreenTarget({ privateViewOn: true }).reason).toBe('private-view')
    // Clicking the Métis bar focuses Métis itself, while contentProtection hides Métis from OS capture
    // so the underlying user screen remains readable.
    expect(isSensitiveScreenTarget({ appId: 'com.mantu.asktoto' }).excluded).toBe(false)
    expect(isSensitiveScreenTarget({ appId: 'com.mantu.asktoto.qa', appName: 'Metis QA' }).excluded).toBe(false)
    expect(isSensitiveScreenTarget({ appName: 'Google Chrome', windowTitle: 'Acme Renewal CRM' }).excluded).toBe(false)

    expect(isPasswordAccessibilityNode('AXSecureTextField')).toBe(true)
    expect(isPasswordAccessibilityNode('AXTextField', 'Master Password')).toBe(true)
    expect(isPasswordAccessibilityNode('AXTextField', 'Account Name', false)).toBe(false)
  })

  it('schedules adaptively at 0.2 / 1 / 2 FPS and drops obsolete frames under backpressure or resource pressure', () => {
    const base = {
      enabled: true,
      pausedByUser: false,
      permissionGranted: true,
      locked: false,
      displayAsleep: false,
      excludedTarget: false,
      batterySaver: false,
      listenHeadroomLow: false,
      cpuPercent: 8,
      freeMemoryRatio: 0.45,
      activeChange: false,
      recentActivity: false
    }
    expect(decideAdaptiveCapture(base)).toMatchObject({ tier: 'idle', nextIntervalMs: ADAPTIVE_IDLE_MS, shouldCaptureNow: true })
    expect(decideAdaptiveCapture({ ...base, recentActivity: true })).toMatchObject({
      tier: 'normal',
      nextIntervalMs: ADAPTIVE_NORMAL_MS
    })
    expect(decideAdaptiveCapture({ ...base, activeChange: true })).toMatchObject({
      tier: 'active',
      nextIntervalMs: ADAPTIVE_ACTIVE_MS
    })
    expect(decideAdaptiveCapture({ ...base, inFlight: true })).toMatchObject({
      shouldCaptureNow: false,
      dropStaleFrame: true,
      pauseReason: 'in-flight-backpressure'
    })
    expect(decideAdaptiveCapture({ ...base, cpuPercent: 78 })).toMatchObject({
      tier: 'paused',
      shouldCaptureNow: false,
      pauseReason: 'cpu-pressure'
    })
    expect(decideAdaptiveCapture({ ...base, freeMemoryRatio: 0.08, activeChange: true })).toMatchObject({
      tier: 'idle',
      nextIntervalMs: ADAPTIVE_IDLE_MS,
      shouldCaptureNow: false
    })
  })

  it('prefers native accessibility text when coverage is sufficient and strips password controls', () => {
    const ax = sanitizeAccessibilitySnapshot({
      appId: 'com.google.Chrome',
      appName: 'Google Chrome',
      windowTitle: 'CRM - Acme Grid Renewal',
      capturedAt: 1000,
      elements: [
        { role: 'AXStaticText', value: 'Annual contract value: EUR 120,000 for Acme Grid AI Copilot expansion.' },
        { role: 'AXStaticText', value: 'Renewal date: 15 December 2026. Champion: Claire Moreau.' },
        { role: 'AXSecureTextField', label: 'Password', value: 'super-secret-value', isPassword: true },
        { role: 'AXButton', label: 'Approve Proposal' }
      ]
    })
    expect(ax.excluded).toBe(false)
    expect(ax.sufficientWithoutOcr).toBe(true)
    expect(ax.lines.join('\n')).toContain('Annual contract value: EUR 120,000')
    expect(ax.lines.join('\n')).not.toContain('super-secret-value')
    expect(ax.controlsSummary).toContain('[AXButton] Approve Proposal')

    // Visual-first apps (Keynote/Figma/Slides) still request OCR even when AX has titles
    const slideAx = sanitizeAccessibilitySnapshot({
      appId: 'com.apple.iWork.Keynote',
      appName: 'Keynote',
      windowTitle: 'Q4 Revenue Deck',
      capturedAt: 1000,
      elements: [
        { role: 'AXStaticText', value: 'Slide 4 of 12 — Quarterly Revenue Chart and Forecast Comparison for Executive Board' },
        { role: 'AXButton', label: 'Play Slideshow' }
      ]
    })
    expect(slideAx.sufficientWithoutOcr).toBe(false)
  })

  it('tracks incremental deltas, ignores clock noise, persists bounded SQLite history, and wipes on Private View', () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-lsi-'))
    dirs.push(dir)
    const dbPath = join(dir, 'screen-intelligence.sqlite')
    let clock = 10_000
    const engine = new LiveScreenIntelligence({
      store: { dbPath, maxEvents: 15 },
      now: () => clock
    })

    const d1 = engine.observe({
      appId: 'com.google.Chrome',
      appName: 'Chrome',
      windowTitle: 'CRM - Account',
      visualHash: 'h1',
      ocrLines: ['Annual contract value: EUR 120,000', '19:45', 'Renewal date: 15 December']
    })
    expect(d1?.eventType).toBe('initial')
    expect(d1?.addedLines).not.toContain('19:45')

    // Only clock ticked -> not meaningful, no extra stored event
    clock += 1_000
    const d2 = engine.observe({
      appId: 'com.google.Chrome',
      appName: 'Chrome',
      windowTitle: 'CRM - Account',
      visualHash: 'h2',
      ocrLines: ['Annual contract value: EUR 120,000', '19:46', 'Renewal date: 15 December']
    })
    expect(d2?.meaningful).toBe(false)
    expect(engine.store.count()).toBe(1)

    // Meaningful screen update -> stored & reflected in prompt context
    clock += 2_000
    const d3 = engine.observe({
      appId: 'com.google.Chrome',
      appName: 'Chrome',
      windowTitle: 'CRM - Account',
      visualHash: 'h3',
      ocrLines: ['Annual contract value: EUR 120,000', 'Renewal date: 15 December', 'Risk: Security audit due Dec 10']
    })
    expect(d3?.eventType).toBe('screen_change')
    expect(d3?.addedLines).toEqual(['Risk: Security audit due Dec 10'])
    expect(engine.store.count()).toBe(2)

    const hits = engine.searchHistory('Security audit')
    expect(hits.length).toBe(1)
    expect(hits[0].application).toBe('Chrome')

    const prompt = engine.buildPromptContext()
    expect(prompt).toContain('Annual contract value: EUR 120,000')
    expect(prompt).toContain('Recent screen changes:')
    expect(prompt).toContain('Risk: Security audit due Dec 10')

    // Private View immediately wipes in-memory deltas and SQLite rows
    expect(
      engine.observe({
        appId: 'com.google.Chrome',
        appName: 'Chrome',
        windowTitle: 'Private',
        visualHash: 'h4',
        ocrLines: ['Sensitive data'],
        privateViewOn: true
      })
    ).toBeNull()
    expect(engine.store.count()).toBe(0)
    expect(engine.buildPromptContext()).toBeNull()

    // Bounded retention cap (maxEvents = 15) never grows unbounded
    for (let i = 0; i < 25; i++) {
      clock += 1_000
      engine.observe({
        appId: 'com.google.Chrome',
        appName: 'Chrome',
        windowTitle: `Tab ${i}`,
        visualHash: `hash-${i}`,
        ocrLines: [`Metric row ${i}: EUR ${i * 1000}`]
      })
    }
    expect(engine.store.count()).toBeLessThanOrEqual(15)

    // macOS watch-frontmost only reports bundleId + localizedName ("Google Chrome") without per-window
    // AX title: OCR top-chrome detection must still block Incognito / InPrivate / Private Browsing!
    const beforeIncognito = engine.store.count()
    expect(
      engine.observe({
        appId: 'com.google.Chrome',
        appName: 'Google Chrome',
        windowTitle: 'Google Chrome',
        visualHash: 'hash-incognito',
        ocrLines: ['New Tab', 'Incognito', "You've gone incognito", 'Secret banking page']
      })
    ).toBeNull()
    expect(
      engine.observe({
        appId: 'com.apple.Safari',
        appName: 'Safari',
        windowTitle: 'Safari',
        visualHash: 'hash-safari-priv',
        ocrLines: ['Private Browsing', 'Confidential payroll portal']
      })
    ).toBeNull()
    expect(engine.store.count()).toBe(beforeIncognito)
    expect(engine.searchHistory('Secret banking')).toHaveLength(0)
    expect(engine.searchHistory('Confidential payroll')).toHaveLength(0)

    // Non-browser apps (IDE, Terminal, docs, or Metis bar focus) mentioning "Incognito" or "1Password" in prose
    // must NEVER be falsely blocked from screen OCR!
    const ideDelta = engine.observe({
      timestamp: clock + 5_000,
      appId: 'com.microsoft.VSCode',
      appName: 'Code',
      windowTitle: 'privacy.ts - Metis',
      visualHash: 'hash-ide-docs',
      ocrLines: [
        'privacy.ts - Metis',
        'Blocks Incognito windows and 1Password vaults cleanly',
        'export function isSensitiveScreenTarget(input)'
      ]
    })
    expect(ideDelta).not.toBeNull()
    expect(ideDelta?.meaningful).toBe(true)

    // Focusing Metis itself (clicking Capture screen / Summarize screen) must allow reading normal screens behind Metis,
    // while STILL blocking Incognito / Private Browsing or password-manager vaults sitting behind Metis!
    expect(
      engine.observe({
        timestamp: clock + 6_000,
        appId: 'com.mantu.asktoto.qa',
        appName: 'Metis QA',
        windowTitle: 'Metis QA',
        visualHash: 'hash-incognito-behind-metis',
        ocrLines: ['New Incognito Tab', "You've gone incognito", 'Private bank account balance']
      })
    ).toBeNull()
    expect(
      engine.observe({
        timestamp: clock + 6_500,
        appId: 'com.mantu.asktoto.qa',
        appName: 'Metis QA',
        windowTitle: 'Metis QA',
        visualHash: 'hash-vault-behind-metis',
        ocrLines: ['1Password - Personal', 'Master Vault', 'Corporate SSH Keys']
      })
    ).toBeNull()
    expect(
      engine.observe({
        timestamp: clock + 6_800,
        appId: 'com.mantu.asktoto.qa',
        appName: 'Metis QA',
        windowTitle: 'Metis QA',
        visualHash: 'hash-keepass-behind-metis',
        ocrLines: ['Passwords.kdbx - KeePassXC', 'Root Entry']
      })
    ).toBeNull()
    expect(
      engine.observe({
        timestamp: clock + 6_850,
        appId: 'com.mantu.asktoto.qa',
        appName: 'Metis QA',
        windowTitle: 'Metis QA',
        visualHash: 'hash-paren-incognito-behind-metis',
        ocrLines: ['Plan (Incognito)', 'Private roadmap draft']
      })
    ).toBeNull()
    expect(
      engine.observe({
        timestamp: clock + 6_900,
        appId: 'com.mantu.asktoto.qa',
        appName: 'Metis QA',
        windowTitle: 'Metis QA',
        visualHash: 'hash-unlock-1p-behind-metis',
        ocrLines: ['Unlock 1Password', 'Enter your account password']
      })
    ).toBeNull()
    expect(
      engine.observe({
        timestamp: clock + 6_920,
        appId: 'com.mantu.asktoto.qa',
        appName: 'Metis QA',
        windowTitle: 'Metis QA',
        visualHash: 'hash-long-chrome-incognito-banner',
        ocrLines: [
          'Pages you view in incognito tabs will not stick around in your browser history, cookie store, or search history after you close all of your open tabs.'
        ]
      })
    ).toBeNull()
    expect(
      engine.observe({
        timestamp: clock + 6_940,
        appId: 'com.mantu.asktoto.qa',
        appName: 'Metis QA',
        windowTitle: 'Metis QA',
        visualHash: 'hash-edge-inprivate-banner',
        ocrLines: ["You're browsing InPrivate", 'Microsoft Edge deletes your browsing info when you close all InPrivate windows.']
      })
    ).toBeNull()
    expect(engine.store.backend).toBe('memory')
    expect(existsSync(dbPath)).toBe(false)
    const metisClickDelta = engine.observe({
      timestamp: clock + 7_000,
      appId: 'com.mantu.asktoto.qa',
      appName: 'Metis QA',
      windowTitle: 'Metis QA',
      visualHash: 'hash-behind-metis',
      ocrLines: ['Q4 Board Presentation', 'Revenue target: EUR 42M']
    })
    expect(metisClickDelta).not.toBeNull()
    expect(metisClickDelta?.meaningful).toBe(true)
    engine.close()
  })
})
