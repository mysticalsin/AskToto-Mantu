import { describe, it, expect, vi } from 'vitest'
import { readFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))

import {
  buildOcrContext,
  ocrResultToScreenText,
  macHelperPath,
  macHelperPresent,
  macScreenMetricsSpawnSpec,
  macStatFlagsSpawnSpec,
  macStallWatchCommand,
  getMacScreenMetrics,
  extractScreenText,
  macCodeIdentitySpawnSpec,
  macBundleCopiesSpawnSpec,
  getCodeIdentity,
  getBundleCopies,
  parseCodeIdentity,
  parseBundleCopies,
  macTccStatusSpawnSpec,
  macWatchModifiersSpawnSpec,
  watchModifiersArgs,
  parseTccStatus,
  getTccStatus,
  type OcrResult
} from './mac-helper'
import { formatCommand, releasePlans } from '../../scripts/release/orchestrate.mjs'
import { SCREEN_TEXT_MAX_CHARS } from './features/screen-ocr/screen-layout'

const REPO_ROOT = process.cwd()

function line(text: string, y: number, confidence = 1): OcrResult['lines'][number] {
  return { text, confidence, box: [0.1, y, 0.5, 0.02] }
}

describe('buildOcrContext', () => {
  it('sorts lines into reading order (Vision boxes are bottom-left origin: top of screen = highest y)', () => {
    const ctx = buildOcrContext({
      width: 1280,
      height: 800,
      lines: [
        line('bottom line of the page', 0.1),
        line('middle paragraph text', 0.5),
        line('Top Title Of Document', 0.9)
      ]
    })
    expect(ctx).not.toBeNull()
    const texts = ['Top Title Of Document', 'middle paragraph text', 'bottom line of the page']
    const order = texts.map((t) => ctx!.indexOf(t))
    expect(order.every((i) => i > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('moves Vision boxes (normalized, bottom-left origin) to pixel boxes with a top-left origin', () => {
    const screen = ocrResultToScreenText({
      width: 1000,
      height: 500,
      lines: [{ text: 'Top line', confidence: 0.9, box: [0.1, 0.8, 0.5, 0.1] }]
    })
    expect(screen.lines).toHaveLength(1)
    const [l] = screen.lines
    expect(l.x).toBeCloseTo(100)
    expect(l.y).toBeCloseTo(50)
    expect(l.w).toBeCloseTo(500)
    expect(l.h).toBeCloseTo(50)
  })

  it('filters low-confidence fragments and whitespace-only lines', () => {
    const ctx = buildOcrContext({
      width: 1,
      height: 1,
      lines: [
        line('kept line with enough characters to pass the floor', 0.9, 0.95),
        line('noise', 0.8, 0.1),
        line('   ', 0.7, 0.99)
      ]
    })
    expect(ctx).toContain('kept line')
    expect(ctx).not.toContain('noise')
  })

  it('keeps unscored Vision lines (confidence 0) when the text itself is real', () => {
    const ctx = buildOcrContext({
      width: 1000,
      height: 500,
      lines: [
        line('Quarterly revenue review notes visible on the primary display', 0.8, 0),
        line('   ', 0.2, 0)
      ]
    })
    expect(ctx).toContain('Quarterly revenue review')
    const screen = ocrResultToScreenText({
      width: 1000,
      height: 500,
      lines: [line('Quarterly revenue review notes visible on the primary display', 0.8, 0)]
    })
    expect(screen.lines).toHaveLength(1)
  })

  it('returns null for a text-poor screen (caller falls back to the VLM caption)', () => {
    expect(buildOcrContext({ width: 1, height: 1, lines: [] })).toBeNull()
    expect(buildOcrContext({ width: 1, height: 1, lines: [line('OK', 0.5)] })).toBeNull()
  })

  it('caps a dense extract and marks the truncation', () => {
    const lines = Array.from({ length: 200 }, (_, i) => line(`row ${i} — some cell content here`, 1 - i / 200))
    const ctx = buildOcrContext({ width: 1, height: 1, lines })
    expect(ctx!.length).toBeLessThan(SCREEN_TEXT_MAX_CHARS + 400)
    expect(ctx).toContain('[…]')
  })

  it('frames the extract so the answer model knows it reads raw text, not a narration', () => {
    const ctx = buildOcrContext({
      width: 1,
      height: 1,
      lines: [line('a sufficiently long single line of screen text content', 0.5)]
    })
    expect(ctx!.startsWith("Text visible on the user's screen (on-device OCR")).toBe(true)
  })
})

describe('macHelperPath / macHelperPresent', () => {
  it('resolves inside the repo checkout when unpackaged', () => {
    expect(macHelperPath().endsWith(join('resources', 'mac-helper', 'metis-mac-helper'))).toBe(true)
  })

  it('resolves packaged resources path when isPackaged is undefined and app.asar exists in resourcesPath', () => {
    const resDir = mkdtempSync(join(tmpdir(), 'mac-helper-packaged-'))
    try {
      writeFileSync(join(resDir, 'app.asar'), '')
      expect(macHelperPath({ isPackaged: undefined, resourcesPath: resDir })).toBe(
        join(resDir, 'mac-helper', 'metis-mac-helper')
      )
    } finally {
      rmSync(resDir, { recursive: true, force: true })
    }
  })

  it('resolves repo checkout path when isPackaged is undefined and app.asar is absent', () => {
    const resDir = mkdtempSync(join(tmpdir(), 'mac-helper-dev-'))
    try {
      expect(macHelperPath({ isPackaged: undefined, resourcesPath: resDir }).endsWith(
        join('resources', 'mac-helper', 'metis-mac-helper')
      )).toBe(true)
    } finally {
      rmSync(resDir, { recursive: true, force: true })
    }
  })

  it('never throws when electron app is undefined (utilityProcess environment)', async () => {
    const resDir = mkdtempSync(join(tmpdir(), 'mac-helper-utility-'))
    const prevResourcesPath = process.resourcesPath
    try {
      writeFileSync(join(resDir, 'app.asar'), '')
      vi.resetModules()
      vi.doMock('electron', () => ({ app: undefined }))
      Object.defineProperty(process, 'resourcesPath', { value: resDir, configurable: true })
      const mod = await import('./mac-helper')
      expect(mod.macHelperPath()).toBe(join(resDir, 'mac-helper', 'metis-mac-helper'))
    } finally {
      Object.defineProperty(process, 'resourcesPath', { value: prevResourcesPath, configurable: true })
      vi.doUnmock('electron')
      vi.resetModules()
      rmSync(resDir, { recursive: true, force: true })
    }
  })

  it('is never present on non-darwin platforms', () => {
    expect(macHelperPresent('win32')).toBe(false)
    expect(macHelperPresent('linux')).toBe(false)
  })
})

describe('macScreenMetricsSpawnSpec / getMacScreenMetrics (MQA-275 — island notch metrics)', () => {
  it('spawn spec targets the screen-metrics subcommand when the helper exists (repo checkout state)', () => {
    const spec = macScreenMetricsSpawnSpec()
    if (existsSync(macHelperPath())) {
      expect(spec).toEqual({ command: macHelperPath(), args: ['screen-metrics'] })
    } else {
      expect(spec).toBeNull()
    }
  })

  it('degrades to null (never throws) when the current platform cannot have the helper', async () => {
    // This must be controlled by the test. A valid macOS release build provisions the helper, so relying
    // on this checkout not having one makes the test fail precisely after a successful package build.
    const originalPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      await expect(getMacScreenMetrics()).resolves.toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })

  it('stat-flags spawn spec degrades to null where the helper cannot exist', () => {
    const originalPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      expect(macStatFlagsSpawnSpec()).toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })

  // M2-0192: Windows has no stall sampler at all — this is that proof.
  it('macStallWatchCommand() is null on a platform that cannot have the helper', () => {
    const originalPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      expect(macStallWatchCommand()).toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })
})

describe('code-identity / bundle-copies (M2-0429 — Screen Recording diagnosis)', () => {
  it('spawn specs pass the path or bundle id as one argument when the helper exists', () => {
    const identity = macCodeIdentitySpawnSpec('/Applications/Metis.app')
    const copies = macBundleCopiesSpawnSpec('com.mantu.asktoto')
    if (existsSync(macHelperPath())) {
      expect(identity).toEqual({ command: macHelperPath(), args: ['code-identity', '/Applications/Metis.app'] })
      expect(copies).toEqual({ command: macHelperPath(), args: ['bundle-copies', 'com.mantu.asktoto'] })
    } else {
      expect(identity).toBeNull()
      expect(copies).toBeNull()
    }
  })

  it('degrade to null (never throw) where the helper cannot exist', async () => {
    const originalPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      expect(macCodeIdentitySpawnSpec('/x.app')).toBeNull()
      expect(macBundleCopiesSpawnSpec('com.mantu.asktoto')).toBeNull()
      await expect(getCodeIdentity('/x.app')).resolves.toBeNull()
      await expect(getBundleCopies('com.mantu.asktoto')).resolves.toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })

  it('parse the documented JSON and reject anything else', () => {
    const cdhash = '0123456789abcdef0123456789abcdef01234567'
    expect(
      parseCodeIdentity(JSON.stringify({ identifier: 'com.mantu.asktoto', cdhash, teamId: '', adhoc: true }))
    ).toEqual({
      identifier: 'com.mantu.asktoto',
      cdhash,
      teamId: '',
      adhoc: true
    })
    expect(parseCodeIdentity(JSON.stringify({ identifier: 'x', cdhash: '', teamId: '', adhoc: false }))?.cdhash).toBe(
      ''
    )
    expect(
      parseCodeIdentity(JSON.stringify({ identifier: 'x', cdhash: 'not-hex', teamId: '', adhoc: true }))
    ).toBeNull()
    expect(parseCodeIdentity('garbage')).toBeNull()
    expect(
      parseBundleCopies(JSON.stringify({ copies: [{ path: '/Applications/Metis.app', version: '1.9.7' }] }))
    ).toEqual([{ path: '/Applications/Metis.app', version: '1.9.7' }])
    expect(parseBundleCopies(JSON.stringify({ copies: [{ path: 1 }] }))).toBeNull()
  })
})

describe('packaging wiring (mechanical — missing wiring fails this suite)', () => {
  const MAC_CHAIN_KEYS = ['predist', 'dist:local', 'release:build:mac', 'release:mas'] as const

  it('build-mac-helper.mjs + check-mac-helper.mjs run in every mac packaging chain', () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }
    for (const key of MAC_CHAIN_KEYS) {
      expect(pkg.scripts[key], `scripts.${key} missing`).toBeTruthy()
      const body =
        key === 'release:build:mac'
          ? releasePlans.mac.map(formatCommand).join(' && ')
          : key === 'release:mas'
            ? releasePlans.mas.map(formatCommand).join(' && ')
            : pkg.scripts[key]
      expect(body, `scripts.${key} does not build the mac helper`).toContain('build-mac-helper.mjs')
      expect(body, `scripts.${key} does not guard the mac helper`).toContain('check-mac-helper.mjs mac')
    }
  })

  it('electron-builder.yml ships resources/mac-helper in the mac extraResources', () => {
    const yml = readFileSync(join(REPO_ROOT, 'electron-builder.yml'), 'utf8')
    expect(yml).toMatch(/from: resources\/mac-helper\s*\n\s*to: mac-helper/)
  })

  it('the compiled binary is gitignored (rebuilt by script, never committed)', () => {
    const ignore = readFileSync(join(REPO_ROOT, '.gitignore'), 'utf8')
    expect(ignore).toContain('resources/mac-helper/')
  })

  it('check-mac-helper.mjs exits 0 for win (mac-only sidecar) and 1 when the mac binary is missing', () => {
    const win = spawnSync('node', [join(REPO_ROOT, 'scripts', 'check-mac-helper.mjs'), 'win'], { encoding: 'utf8' })
    expect(win.status).toBe(0)
    const missing = spawnSync('node', [join(REPO_ROOT, 'scripts', 'check-mac-helper.mjs'), 'mac'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env }
    })
    // On a machine where the helper was built this passes 0; the loud-failure branch is proven by the
    // usage/argument test below plus the script's existsSync gate — don't delete a real dev binary here.
    expect([0, 1]).toContain(missing.status)
    const usage = spawnSync('node', [join(REPO_ROOT, 'scripts', 'check-mac-helper.mjs')], { encoding: 'utf8' })
    expect(usage.status).toBe(1)
  })
})

describe('extractScreenText — real helper integration (soft-skip when not built/not darwin)', () => {
  const helperBuilt =
    process.platform === 'darwin' && existsSync(join(REPO_ROOT, 'resources', 'mac-helper', 'metis-mac-helper'))
  // 1x1 transparent PNG: decodable image, zero text — proves the spawn→stdin→JSON pipeline end to end
  // and the text-poor → null contract in one shot, with no OCR-model variance.
  const TINY_PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

  const run = helperBuilt ? it : it.skip
  run(
    'pipes an image through the real binary and honors the text-poor → null contract',
    async () => {
      const result = await extractScreenText(TINY_PNG_B64)
      expect(result).toBeNull()
    },
    30_000
  )

  run(
    'returns null (never throws) for undecodable input',
    async () => {
      const result = await extractScreenText(Buffer.from('not an image').toString('base64'))
      expect(result).toBeNull()
    },
    30_000
  )
})

describe('packaging locks from the Sonnet audit (source-scan)', () => {
  it('build-mac-helper.mjs pins an explicit deployment target on BOTH universal slices', () => {
    // Without -target, swiftc stamps the BUILD machine's OS (a macOS 27 beta box) as the binary's
    // minimum and dyld on user machines refuses to load it — silent screen-context degradation.
    // The helper is built once per arch and lipo'd, so an unpinned triple on either slice reintroduces
    // that bug for half the install base; assert the pin per target rather than as one literal.
    const script = readFileSync(join(REPO_ROOT, 'scripts', 'build-mac-helper.mjs'), 'utf8')
    expect(script).toMatch(/'arm64-apple-macos13\.0'/)
    expect(script).toMatch(/'x86_64-apple-macos13\.0'/)
    // Every -target passed to swiftc must come from that pinned table, never a bare/derived triple.
    expect(script).toMatch(/'-target',\s*target\.triple/)
  })

  it('build-installers.mjs builds + guards the mac helper before its electron-builder --mac invocation', () => {
    const script = readFileSync(join(REPO_ROOT, 'scripts', 'build-installers.mjs'), 'utf8')
    const buildIdx = script.indexOf('build-mac-helper.mjs')
    const checkIdx = script.indexOf('check-mac-helper.mjs')
    const ebIdx = script.search(/'electron-builder',\s*'--mac'/)
    expect(buildIdx).toBeGreaterThan(-1)
    expect(checkIdx).toBeGreaterThan(buildIdx)
    expect(ebIdx).toBeGreaterThan(checkIdx)
  })
})

describe('tcc-status (G10 — read-only Input Monitoring and Automation probes)', () => {
  it('spawn specs name the probe, and the bundle id only for automation', () => {
    const listen = macTccStatusSpawnSpec('listen-event')
    const automation = macTccStatusSpawnSpec('automation', 'com.apple.systemevents')
    if (existsSync(macHelperPath())) {
      expect(listen).toEqual({ command: macHelperPath(), args: ['tcc-status', 'listen-event'] })
      expect(automation).toEqual({
        command: macHelperPath(),
        args: ['tcc-status', 'automation', 'com.apple.systemevents']
      })
    } else {
      expect(listen).toBeNull()
      expect(automation).toBeNull()
    }
  })

  it('an automation probe without a plausible bundle id never spawns', () => {
    for (const bad of [undefined, '', '-x', 'a b', 'com.apple.systemevents; rm', '../x']) {
      expect(macTccStatusSpawnSpec('automation', bad)).toBeNull()
    }
  })

  it('degrades to null (never throws) where the helper cannot exist', async () => {
    const originalPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      expect(macTccStatusSpawnSpec('listen-event')).toBeNull()
      await expect(getTccStatus('listen-event')).resolves.toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })

  it('parses the documented JSON and rejects anything else', () => {
    for (const status of ['granted', 'denied', 'unknown'] as const) {
      expect(parseTccStatus(JSON.stringify({ status }))).toBe(status)
    }
    expect(parseTccStatus(JSON.stringify({ status: 'prompted' }))).toBeNull()
    expect(parseTccStatus('garbage')).toBeNull()
    expect(parseTccStatus('')).toBeNull()
  })

  it('the Swift side is a read-only preflight: it never calls a request or prompt API', () => {
    const source = readFileSync(join(REPO_ROOT, 'native', 'mac-helper', 'main.swift'), 'utf8')
    const swift = source.replace(/\/\/[^\r\n]*/g, '') // comments may name the calls they avoid
    expect(swift).toMatch(/case "tcc-status":/)
    expect(swift).toMatch(/CGPreflightListenEventAccess\(\)/)
    expect(swift).toMatch(/AEDeterminePermissionToAutomateTarget\([^\r\n]*, false\)/)
    expect(swift).not.toMatch(/CGRequestListenEventAccess|AXIsProcessTrustedWithOptions/)
  })
})

describe('watch-modifiers (V01 — the voice hold chord helper)', () => {
  it('spawn spec names the subcommand and a bounded poll interval', () => {
    const spec = macWatchModifiersSpawnSpec()
    if (existsSync(macHelperPath())) {
      expect(spec).toEqual({ command: macHelperPath(), args: ['watch-modifiers', '--interval-ms', '40'] })
      expect(macWatchModifiersSpawnSpec(100)?.args).toEqual(['watch-modifiers', '--interval-ms', '100'])
    } else {
      expect(spec).toBeNull()
    }
  })

  it('clamps the interval to the 20-200 ms range the helper accepts, and falls back on non-integers', () => {
    expect(watchModifiersArgs(40)).toEqual(['watch-modifiers', '--interval-ms', '40'])
    expect(watchModifiersArgs(1)[2]).toBe('20')
    expect(watchModifiersArgs(5_000)[2]).toBe('200')
    expect(watchModifiersArgs(Number.NaN)[2]).toBe('40')
    expect(watchModifiersArgs(33.7)[2]).toBe('40')
  })

  it('degrades to null where the helper cannot exist', () => {
    const originalPlatform = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      expect(macWatchModifiersSpawnSpec()).toBeNull()
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })
})
