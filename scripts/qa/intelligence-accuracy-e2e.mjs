#!/usr/bin/env node
/**
 * Multi-Meeting Mantu Intelligence Accuracy, Privacy & Impact E2E Benchmark.
 * Saves 4 realistic multi-speaker enterprise meetings (including a 13-digit Luhn-valid epoch timestamp in a
 * meeting title to verify zero [redacted card] false positives, plus an "x " title like "Phoenix Renewal")
 * plus 1 confidential HR meeting into an isolated Electron Metis instance, opens the real Mantu Intelligence
 * BrowserWindow, waits for deterministic/background indexing to settle, verifies confidential exclusion,
 * prefixed graph node IDs (person:/account:/deal:), populated vis-network graph canvas, and all 10 routes.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = process.env.METIS_REPO_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const require = createRequire(join(REPO_ROOT, 'package.json'))
const { chromium } = require('playwright')

const OUT_DIR = process.env.INTEL_E2E_OUT || join(tmpdir(), `metis-intel-accuracy-${Date.now()}`)
const CDP_PORT = Number(process.env.INTEL_E2E_CDP_PORT || 9348)
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`
const CONFIDENTIAL_CANARY = 'CONFIDENTIAL_SALARY_CANARY_XYZ'

function electronBin() {
  if (process.platform === 'darwin') {
    return join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
  }
  if (process.platform === 'win32') {
    return join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  }
  return join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron')
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForCdp(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${CDP_URL}/json/version`)
      if (res.ok) return await res.json()
    } catch (e) {
      lastErr = e
    }
    await sleep(300)
  }
  throw new Error(`CDP not ready: ${lastErr}`)
}

async function findPage(browser, pred, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const ctx of browser.contexts()) {
      for (const p of ctx.pages()) {
        try {
          if (await p.evaluate(pred)) return p
        } catch {
          /* retry */
        }
      }
    }
    await sleep(350)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const now = Date.now()
const DAY = 86_400_000

const FULL_MEETINGS = [
  {
    title: 'Acme Corp - AI Platform Discovery 1797126078765',
    mode: 'sales',
    startedAt: now - 14 * DAY,
    recap: [
      '## Summary',
      'Discovery call with Claire Dupont (VP Engineering, Acme Corp) on a $480,000 enterprise AI platform renewal.',
      '## Decisions',
      '- Agreed to run a 2-week security and SOC2 architecture review before final commercial pricing.',
      '## Action items',
      '- [ ] Send SOC2 Type II report and GDPR DPA to Claire Dupont by Friday.',
      '- [ ] Claire Dupont to introduce CFO Marc Leroy for procurement sign-off.'
    ].join('\n'),
    lines: [
      {
        speaker: 'them',
        text: 'We are evaluating the AI platform renewal across 600 engineers at Acme Corp.',
        t: 10000
      },
      { speaker: 'you', text: 'What is blocking final sign-off for Q4? Is security review the main gate?', t: 32000 },
      {
        speaker: 'them',
        text: 'Yes, SOC2 Type II and EU data residency are hard requirements from our CISO.',
        t: 55000
      },
      { speaker: 'you', text: 'I will send the complete SOC2 pack and GDPR DPA by Friday.', t: 85000 }
    ]
  },
  {
    title: 'Acme Corp - Procurement and Pricing Redlines',
    mode: 'sales',
    startedAt: now - 4 * DAY,
    recap: [
      '## Summary',
      'Negotiation session with Marc Leroy (CFO, Acme Corp) and Claire Dupont on multi-year licensing.',
      '## Decisions',
      '- Locked 24-month enterprise agreement target at $450,000 ARR pending legal redline sign-off.',
      '## Action items',
      '- [ ] Share revised MSA redlines with Marc Leroy by Wednesday.'
    ].join('\n'),
    lines: [
      { speaker: 'them', text: 'Budget is approved up to $450,000 if we lock a two-year rate cap.', t: 12000 },
      { speaker: 'you', text: 'We can hold pricing for 24 months if procurement signs before December 20.', t: 38000 },
      {
        speaker: 'them',
        text: 'Deal risk: legal review takes 5 business days so send the redlines by Wednesday.',
        t: 68000
      },
      { speaker: 'you', text: 'I will send the clean MSA redlines tomorrow morning.', t: 92000 }
    ]
  },
  {
    title: 'Phoenix Energy - Steering Committee Delivery Review',
    mode: 'meeting',
    startedAt: now - 9 * DAY,
    recap: [
      '## Summary',
      'Monthly delivery steering committee with David Chen (CTO, Phoenix Energy) covering Phase 2 cloud migration.',
      '## Decisions',
      '- Approved cutover window for January 15 with rollback rehearsal on January 8.',
      '## Action items',
      '- [ ] Deliver zero-downtime migration runbook to David Chen by Monday.'
    ].join('\n'),
    lines: [
      { speaker: 'them', text: 'Phase 1 telemetry looks solid, zero production incidents over 30 days.', t: 15000 },
      { speaker: 'you', text: 'How confident is your SRE team on the January 15 cutover window?', t: 40000 },
      {
        speaker: 'them',
        text: 'Concern: legacy billing latency spikes at month-end; we need a rollback rehearsal first.',
        t: 70000
      },
      {
        speaker: 'you',
        text: 'I will deliver the migration runbook by Monday and run the rehearsal on January 8.',
        t: 98000
      }
    ]
  },
  {
    title: 'Phoenix Energy - Phase 3 Expansion Scoping',
    mode: 'sales',
    startedAt: now - 2 * DAY,
    recap: [
      '## Summary',
      'Expansion workshop with David Chen and Sofia Alvarez (Head of Data, Phoenix Energy) for a $320,000 analytics add-on.',
      '## Decisions',
      '- Scoped 6-week paid pilot starting February 1.',
      '## Action items',
      '- [ ] Draft Phase 3 pilot SOW and pricing tiers by Thursday.'
    ].join('\n'),
    lines: [
      {
        speaker: 'them',
        text: 'Sofia leads our analytics team and wants real-time grid forecasting in Phase 3.',
        t: 14000
      },
      { speaker: 'you', text: 'What KPIs define a successful 6-week pilot for your operations leads?', t: 42000 },
      { speaker: 'them', text: 'Sub-2-second dashboard queries and 15 percent faster anomaly triage.', t: 74000 },
      { speaker: 'you', text: 'I will draft the pilot SOW and commercial options by Thursday.', t: 102000 }
    ]
  },
  {
    title: 'Confidential HR Comp Calibration',
    mode: 'general',
    startedAt: now - 1 * DAY,
    confidential: true,
    recap: `## Summary\nInternal confidential review containing ${CONFIDENTIAL_CANARY} salary band adjustments.`,
    lines: [
      {
        speaker: 'you',
        text: `Confidential note: ${CONFIDENTIAL_CANARY} must never appear in Mantu Intelligence.`,
        t: 10000
      }
    ]
  }
]

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const userData = await mkdtemp(join(tmpdir(), 'metis-intel-acc-'))

  const child = spawn(electronBin(), [REPO_ROOT, `--remote-debugging-port=${CDP_PORT}`], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ASKTOTO_USERDATA: userData,
      ASKTOTO_LOCAL_KEYSTORE: '1',
      NO_PROXY: '127.0.0.1,localhost'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })

  let browser = null
  const findings = []
  const metrics = {}
  const pageErrors = []

  try {
    const ver = await waitForCdp(45000)
    browser = await chromium.connectOverCDP(ver.webSocketDebuggerUrl || CDP_URL)
    let page = await findPage(browser, () => Boolean(window.toto?.getSettings), 'main page')
    page.on('pageerror', (e) => pageErrors.push(`main:${e.message}`))

    // Complete onboarding cleanly and force deterministic no-provider mode so CI and Mac behave identically
    await page.evaluate(async () => {
      await window.toto.setSettings({
        onboardingDone: true,
        onboardingDoneAt: Date.now(),
        overlayLayout: 'bar',
        microsoftAuth: 'skipped',
        provider: 'openai'
      })
      window.toto.onboardingExit?.('answer')
    })
    await sleep(1600)
    page = await findPage(browser, () => Boolean(window.toto?.getSettings), 'post-onboarding main')
    page.on('pageerror', (e) => pageErrors.push(`main:${e.message}`))
    await page.waitForSelector('button[aria-label="Settings"]', { state: 'visible', timeout: 20000 })

    // Save all 5 full meetings
    for (const m of FULL_MEETINGS) {
      const res = await page.evaluate((payload) => window.toto.saveTranscript(payload), {
        title: m.title,
        mode: m.mode,
        startedAt: m.startedAt,
        recap: m.recap,
        lines: m.lines
      })
      assert(res?.path, `Failed to save ${m.title}`)
      const list = await page.evaluate(() => window.toto.recallList())
      const hit = list.find((x) => x.title === m.title)
      assert(hit?.file, `Missing in recallList: ${m.title}`)
      if (m.confidential) {
        await page.evaluate((f) => window.toto.recallSetConfidential(f, true), hit.file)
      }
    }
    console.log('Saved 5 meetings (4 external + 1 confidential)')

    // Open Mantu Intelligence window (automatically triggers backfill / deterministic sync)
    const opened = await page.evaluate(() => window.toto.brainOpenDashboard())
    assert(opened?.ok, `brainOpenDashboard failed: ${JSON.stringify(opened)}`)
    const intel = await findPage(browser, () => typeof window.intelligence !== 'undefined', 'Mantu Intelligence')
    intel.on('pageerror', (e) => pageErrors.push(`intel:${e.message}`))

    // Poll until all 4 non-confidential meetings and both accounts are indexed (up to 150s for live LLM CLI runs)
    let intelPayload = null
    const pollDeadline = Date.now() + 150000
    while (Date.now() < pollDeadline) {
      intelPayload = await intel.evaluate(async () => {
        const status = await window.intelligence.getStatus()
        const data = await window.intelligence.getData()
        return { status, data }
      })
      const mCount = intelPayload.data?.meetings?.length ?? 0
      const aCount = intelPayload.data?.accounts?.length ?? 0
      if (mCount >= 4 && aCount >= 2) break
      await sleep(1000)
    }

    // Also run OKF organizer
    await intel.evaluate(async () => {
      if (typeof window.intelligence.forceOrganize === 'function') {
        await window.intelligence.forceOrganize().catch(() => undefined)
      }
    })
    await sleep(1000)

    intelPayload = await intel.evaluate(async () => {
      const status = await window.intelligence.getStatus()
      const data = await window.intelligence.getData()
      return { status, data }
    })

    const rawJson = JSON.stringify(intelPayload)
    const confidentialLeaked =
      rawJson.includes(CONFIDENTIAL_CANARY) || rawJson.includes('Confidential HR Comp Calibration')
    if (confidentialLeaked) {
      findings.push({
        severity: 'P0',
        area: 'Privacy',
        issue: 'Confidential meeting leaked into window.intelligence.getData()!'
      })
    }

    const meetings = intelPayload.data?.meetings ?? []
    const deals = intelPayload.data?.deals ?? []
    const accounts = intelPayload.data?.accounts ?? []
    const people = intelPayload.data?.people ?? []
    const graphNodes = intelPayload.data?.graph?.nodes ?? []
    const graphEdges = intelPayload.data?.graph?.edges ?? []

    metrics.meetingsCount = meetings.length
    metrics.dealsCount = deals.length
    metrics.accountsCount = accounts.length
    metrics.peopleCount = people.length
    metrics.graphNodesCount = graphNodes.length
    metrics.graphEdgesCount = graphEdges.length
    metrics.confidentialExcluded = !confidentialLeaked
    metrics.meetingTitles = meetings.map((m) => m.title24 || m.source_file)
    metrics.dealNames = deals.map((d) => d.name)
    metrics.accountNames = accounts.map((a) => a.name)
    metrics.allGraphNodeIdsPrefixed = graphNodes.every((n) => /^(person|account|deal|sector):/.test(n.id))

    console.log('INTELLIGENCE DATA METRICS:', JSON.stringify(metrics, null, 2))

    if (meetings.length < 4) {
      findings.push({
        severity: 'P0',
        area: 'Recall',
        issue: `Expected 4 non-confidential meetings in Mantu Intelligence, got ${meetings.length}`
      })
    }
    if (rawJson.includes('[redacted card]')) {
      findings.push({
        severity: 'P0',
        area: 'Redaction',
        issue: 'False-positive [redacted card] appeared on 13-digit timestamp in Mantu Intelligence!'
      })
    }
    if (accounts.some((a) => /^Phoeni$/i.test(a.name))) {
      findings.push({
        severity: 'P0',
        area: 'AccountExtraction',
        issue: 'Phoenix account name was truncated at "x " into "Phoeni"!'
      })
    }
    if (graphNodes.length > 0 && !metrics.allGraphNodeIdsPrefixed) {
      findings.push({
        severity: 'P0',
        area: 'GraphContract',
        issue: `Unprefixed graph node IDs found: ${JSON.stringify(graphNodes.map((n) => n.id))}`
      })
    }

    const routes = [
      ['/', 'today'],
      ['/coaching', 'coaching'],
      ['/deals', 'deals'],
      ['/accounts', 'accounts'],
      ['/people', 'people'],
      ['/stats', 'stats'],
      ['/graph', 'graph'],
      ['/connections', 'connections'],
      ['/meetings', 'meetings'],
      ['/embed', 'embed']
    ]
    metrics.routes = {}
    for (const [route, slug] of routes) {
      await intel.evaluate((r) => {
        window.location.hash = `#${r}`
      }, route)
      await sleep(route === '/graph' ? 1600 : 750)
      const view = await intel.evaluate(() => ({
        text: document.body.innerText,
        canvases: document.querySelectorAll('canvas').length,
        hasNaN: /\bNaN\b|undefined\b/.test(document.body.innerText)
      }))
      await intel.screenshot({ path: join(OUT_DIR, `intel-${slug}.png`) })
      metrics.routes[slug] = { chars: view.text.trim().length, canvases: view.canvases, hasNaN: view.hasNaN }
      if (/hit an error and could/i.test(view.text)) {
        findings.push({ severity: 'P0', area: `Route ${route}`, issue: 'Hit React ErrorBoundary!' })
      }
      if (view.text.includes(CONFIDENTIAL_CANARY) || view.text.includes('Confidential HR Comp Calibration')) {
        findings.push({
          severity: 'P0',
          area: `Route ${route}`,
          issue: 'Confidential meeting rendered in Mantu Intelligence DOM!'
        })
      }
      if (view.text.includes('[redacted card]')) {
        findings.push({
          severity: 'P0',
          area: `Route ${route}`,
          issue: 'False-positive [redacted card] rendered in DOM!'
        })
      }
      if (view.hasNaN) {
        findings.push({ severity: 'P1', area: `Route ${route}`, issue: 'Rendered literal NaN or undefined in UI!' })
      }
      if (route === '/graph' && view.canvases === 0) {
        findings.push({
          severity: 'P0',
          area: 'GraphView',
          issue: 'No vis-network canvas rendered on /graph with 4 populated meetings!'
        })
      }
    }

    const usage = (await page.evaluate(() => window.toto.getSettings())).usageStats
    metrics.usageStats = usage
    if (usage.meetingsSummarized < 5) {
      findings.push({
        severity: 'P1',
        area: 'TimeSaved',
        issue: `Expected meetingsSummarized >= 5, got ${usage.meetingsSummarized}`
      })
    }
    if (pageErrors.length > 0) {
      findings.push({ severity: 'P0', area: 'Runtime', issue: `Uncaught pageErrors: ${JSON.stringify(pageErrors)}` })
    }

    await writeFile(join(OUT_DIR, 'accuracy-report.json'), JSON.stringify({ metrics, findings }, null, 2), 'utf8')
    console.log('\nFINDINGS:', JSON.stringify(findings, null, 2))
    if (findings.length > 0) {
      process.exitCode = 1
    } else {
      console.log('5-MEETING MANTU INTELLIGENCE ACCURACY & PRIVACY E2E: 100% PASS')
    }
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    child.kill('SIGTERM')
    await sleep(1000)
    if (child.exitCode === null) child.kill('SIGKILL')
    await rm(userData, { recursive: true, force: true }).catch(() => undefined)
  }
}

main().catch((err) => {
  console.error('INTEL_ACCURACY_CRASHED:', err)
  process.exit(1)
})
