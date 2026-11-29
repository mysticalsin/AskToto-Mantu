import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createAsrModelProtocolHandler } from './asr-model-protocol'
import { sourceIndexOf } from '../../scripts/lib/source-layout'
import { ipcModuleSource } from '../../scripts/lib/ipc-module-source'
import { readModuleSource } from '../test-helpers/module-source'

/**
 * Source-contract tests for the C_Main fix batch (main/index.ts + main/store.ts wiring gaps). Same
 * structural-proof pattern as will-quit-guard.test.ts / crash-capture.test.ts: index.ts has no direct
 * handler-test harness (globalShortcut, BrowserWindow, and the ffmpeg child process all require a real
 * Electron runtime), so these pin the wiring via the raw source text instead of executing it. Each test
 * traces to exactly one fix-spec finding (metis-qa/fixspecs/C_Main.md).
 */

const source = readFileSync(join(__dirname, 'index.ts'), 'utf8').replace(/\r\n/g, '\n')
const brainIpcSource = ipcModuleSource('brain-ipc')

describe('finding 1: "settings" hotkey is registered, not just bindable', () => {
  it('shortcutActions includes a settings entry wired to sendHotkey', () => {
    const start = sourceIndexOf(source, 'const shortcutActions: Record<string, () => void> = {')
    const end = source.indexOf('\n}', start)
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, end)
    expect(body).toMatch(/settings:\s*\(\)\s*=>\s*sendHotkey\('settings'\)/)
  })
})

describe('findings 2 & 4: no provider is vision-capable; a screen ask needs a reachable text provider', () => {
  it('keeps the allowlist and key gate and never consults a vision model', () => {
    const helperStart = sourceIndexOf(source, 'const screenAnswerReady =')
    const helperEnd = sourceIndexOf(source, 'const providerReady =', helperStart)
    expect(helperStart).toBeGreaterThan(-1)
    expect(helperEnd).toBeGreaterThan(helperStart)
    const helper = source.slice(helperStart, helperEnd)
    expect(helper).toMatch(/hasApiKey\(p\)/)
    expect(helper).toMatch(/!requiresUserBaseUrl\(p\) \|\| !!providerBaseUrl\(p, s\)/)
    expect(helper).not.toMatch(/operatorVisionModel|dustSelectedAgentVision|PROVIDERS\[p\]\.vision/)

    const start = sourceIndexOf(source, 'visionAvailable:')
    const end = sourceIndexOf(source, '|| localVisionReady', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const body = source.slice(start, end)
    expect(body).toMatch(/screenAnswerReady\(p\)/)
    expect(body).toMatch(/!allowed \|\| allowed\.includes\(p\)/)
    expect(source).not.toMatch(/providerVisionOk/)
    expect(source).toMatch(/settleScreenAsk\(req\)/)
  })
})

describe('finding 5: cliPrimary is filtered by the org allowlist', () => {
  it('pickWorkingCliPrimary receives the org allowlist so a blocked CLI cannot win', () => {
    const start = sourceIndexOf(source, 'const cliPrimary =')
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, start + 300)
    expect(body).toMatch(/pickWorkingCliPrimary\(\{/)
    expect(body).toMatch(/cliConnected: s\.cliConnected/)
    expect(body).toMatch(/allowed/)
    const routing = readFileSync(join(__dirname, '../shared/ask-routing.ts'), 'utf8')
    expect(routing).toMatch(/if \(input\.allowed && !input\.allowed\.includes\(id\)\) return false/)
  })
})

describe('finding 6: ffmpeg import decoder is killed on ASR/transcription failure', () => {
  it('onError cancels the decoder (from the ffmpegDecoders map) before deleting the map entry', () => {
    const start = sourceIndexOf(source, 'onError: async (error) => {')
    expect(start).toBeGreaterThan(-1)
    const end = source.indexOf('}', sourceIndexOf(source, 'failDecoder', start))
    const body = source.slice(start, end)
    const cancelIdx = body.indexOf('ffmpegDecoders.get(job.jobId)?.cancel()')
    const deleteIdx = body.indexOf('ffmpegDecoders.delete(job.jobId)')
    expect(cancelIdx).toBeGreaterThan(-1)
    expect(deleteIdx).toBeGreaterThan(-1)
    // Cancel (kill the still-alive ffmpeg child) must happen before the bookkeeping delete.
    expect(cancelIdx).toBeLessThan(deleteIdx)
  })
})

describe('finding 8: duplicate global-hotkey accelerators are surfaced, not silently dropped', () => {
  it('registerShortcuts tracks claimed accelerators and pushes a duplicate into shortcutFailures', () => {
    const start = sourceIndexOf(source, 'function registerShortcuts(): void {')
    const end = source.indexOf('\n}', start)
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, end)
    expect(body).toMatch(/const claimedBy = new Map/)
    expect(body).toMatch(/const claimKey = shortcutClaimKey\(accel\)/)
    expect(body).toMatch(/const dupeOf = claimedBy\.get\(claimKey\)/)
    // A duplicate must be pushed to shortcutFailures and must NOT reach globalShortcut.register (the
    // `continue` keeps the dupe branch from falling through into the register() call below it).
    const dupeStart = body.indexOf('if (dupeOf) {')
    const dupeEnd = body.indexOf('continue', dupeStart)
    expect(dupeStart).toBeGreaterThan(-1)
    expect(dupeEnd).toBeGreaterThan(-1)
    const dupeBlock = body.slice(dupeStart, dupeEnd)
    expect(dupeBlock).toMatch(/shortcutFailures\.push\(\{ action, accel \}\)/)
  })
})

describe('emergency force quit remains available when the renderer is wedged', () => {
  it('registers Ctrl+Cmd+Esc on macOS outside user-configurable shortcuts', () => {
    expect(source).toMatch(/const EMERGENCY_FORCE_QUIT_ACCELERATOR = 'Command\+Control\+Escape'/)
    const start = sourceIndexOf(source, 'function registerEmergencyForceQuitShortcut(): boolean {')
    const end = source.indexOf('\n}', start)
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, end)
    expect(body).toMatch(/process\.platform !== 'darwin'/)
    expect(body).toMatch(/globalShortcut\.register\(EMERGENCY_FORCE_QUIT_ACCELERATOR, forceQuitMétis\)/)
    expect(readModuleSource(__dirname, './shortcut-claim-key').text).toMatch(
      /export function shortcutClaimKey\(accel: string\): string/
    )
    expect(source).toMatch(/const claimKey = shortcutClaimKey\(accel\)/)
    expect(source).toMatch(
      /claimedBy\.set\(shortcutClaimKey\(EMERGENCY_FORCE_QUIT_ACCELERATOR\), 'emergency-force-quit'\)/
    )
    expect(source).toMatch(/label: 'Force Quit Métis'/)
  })
})

describe('finding 9: renderer crash recovery on the main overlay window', () => {
  it('render-process-gone is registered unconditionally (not gated behind ASKTOTO_DEBUG_RENDERER)', () => {
    // The overlay's own render-process-gone listener (not the hidden decoder window's, which is a
    // separate, pre-existing listener earlier in the file) must sit OUTSIDE the ASKTOTO_DEBUG_RENDERER
    // block so it's active in a packaged/production build, not just a debug one.
    const debugBlockStart = sourceIndexOf(source, 'if (process.env.ASKTOTO_DEBUG_RENDERER) {')
    const debugBlockEnd = source.indexOf('\n  }', debugBlockStart)
    const listenerIdx = sourceIndexOf(source, "win.webContents.on('render-process-gone'", debugBlockEnd)
    expect(debugBlockStart).toBeGreaterThan(-1)
    expect(listenerIdx).toBeGreaterThan(-1)
    expect(listenerIdx).toBeGreaterThan(debugBlockEnd) // registered after (outside) the debug-only block
  })

  it('logs to mainLog + auditLog and reloads the window content instead of leaving it blank', () => {
    const listenerStart = sourceIndexOf(source, "win.webContents.on('render-process-gone', (_e, details) => {")
    expect(listenerStart).toBeGreaterThan(-1)
    const listenerEnd = source.indexOf('\n  })', listenerStart)
    const body = source.slice(listenerStart, listenerEnd)
    expect(body).toMatch(/mainLog\.error\(/)
    expect(body).toMatch(/auditLog\('app\.crash', crashDetail\('render-process-gone'/)
    expect(body).toMatch(/if \(win !== self\) return/)
    expect(body).toMatch(/if \(win !== self \|\| self\.isDestroyed\(\)\) return/)
    expect(body).toMatch(/reloadOverlay\(self\)/)
  })
})

describe('finding 7: brain:rebuildAll stays guarded (assessed, not modified)', () => {
  it('the handler requires both assertMainWindow and requireAuth before purging', () => {
    const start = sourceIndexOf(brainIpcSource, 'ipcMain.handle(IPC.brainRebuildAll,')
    expect(start).toBeGreaterThan(-1)
    const end = brainIpcSource.indexOf('\n  })', start)
    const body = brainIpcSource.slice(start, end)
    expect(body).toMatch(/assertMainWindow\(e\)/)
    expect(body).toMatch(/requireAuth\(\)/)
    // MI-2.5 superseded the direct purgeBrain(getSettings()) call with ingest.ts's startRebuild, which
    // still purges (preserveCorrections: true) but adds a corrupt-journal guard and a checked/resumable
    // corrections replay — same guarantee (guarded, not silently modified), stronger implementation.
    expect(body).toMatch(/startRebuild\(getSettings\(\), \{ trigger: 'user' \}\)/)
  })
})

describe('packaged offline ASR protocol', () => {
  it('allows renderer and worker fetches through Chromium CORS', () => {
    const start = source.indexOf("scheme: 'asr-model'")
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, start + 220)
    expect(body).toMatch(/corsEnabled:\s*true/)
  })

  // Regression coverage: registerSchemesAsPrivileged's corsEnabled admits the scheme to Chromium's CORS
  // protocol but does not exempt its responses from the CORS response check — the file://-loaded
  // renderer/worker fetching a different (asr-model://) scheme is a cross-origin request, so every
  // response (success AND error) needs an explicit Access-Control-Allow-Origin or fetch() rejects with a
  // generic "TypeError: Failed to fetch" before the caller ever sees the real status — reproduced even on
  // the trivial "unknown host" 403 branch, not just a real file read.
  it('the registered ASR handler returns CORS headers on invalid-origin failures too', async () => {
    expect(source).toMatch(/protocol\.handle\(\s*'asr-model',\s*createAsrModelProtocolHandler\(/)
    const handle = createAsrModelProtocolHandler({
      resourcesRoot: __dirname,
      userModelsRoot: __dirname,
      readLocal: async () => {
        throw new Error('Invalid hosts must not read any file')
      }
    })
    const response = await handle({ url: 'asr-model://forbidden/private.json' })
    expect(response.status).toBe(403)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })
})

// The 2026-07-16 "zero taskbar presence" policy was replaced by the owner on 2026-11-18: on Windows the overlay is an
// ordinary app window with a taskbar button (see windows/overlay-app-window.ts). The policy still comes from one place
// and is still re-asserted on every transition, because Windows does not keep the constructor flag.
describe('Windows taskbar policy: one source, re-asserted on every transition (owner, 2026-11-18)', () => {
  it('the overlay constructs from the app-window policy and re-asserts it on win32 show/restore/focus', () => {
    // Constructor flag alone is not durable on Windows (Electron re-evaluates the taskbar button after
    // certain show/focus transitions) — both layers must stay.
    expect(source).toMatch(/skipTaskbar: tourChrome\.skipTaskbar/)
    const reassertIdx = source.indexOf('const reassertSkipTaskbar')
    expect(reassertIdx).toBeGreaterThan(-1)
    const block = source.slice(reassertIdx - 200, reassertIdx + 400)
    expect(block).toMatch(/process\.platform === 'win32'/)
    expect(block).toMatch(/setSkipTaskbar\(currentOverlayAppWindow\(\)\.skipTaskbar\)/)
    for (const event of ['show', 'restore', 'focus']) {
      expect(block).toContain(`'${event}', reassertSkipTaskbar`)
    }
  })

  it('the Intelligence dashboard window constructs with skipTaskbar (the one former taskbar culprit)', () => {
    const intel = readFileSync(join(__dirname, 'intelligence.ts'), 'utf8')
    const winIdx = intel.indexOf('new BrowserWindow(')
    expect(winIdx).toBeGreaterThan(-1)
    const options = intel.slice(winIdx, intel.indexOf('})', winIdx))
    expect(options).toMatch(/skipTaskbar: true/)
  })
})
