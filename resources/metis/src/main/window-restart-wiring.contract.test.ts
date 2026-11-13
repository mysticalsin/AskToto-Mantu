import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { SpeechCaptureGrantRegistry } from './capture-permissions/speech-capture-grant'
import { shouldClearCloudSttIpcOwner, shouldInvalidateCloudSttOwner } from './lifecycle/cloud-stt-window-owner'
import { captureActiveForWindowRestart as captureActiveForWindowRestartState } from './lifecycle/window-restart'

const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')

function functionBody(name: string): string {
  const marker = `function ${name}(`
  const start = indexSrc.indexOf(marker)
  expect(start, `${name} not found in index.ts`).toBeGreaterThan(-1)
  const braceOpen = indexSrc.indexOf('{', start)
  expect(braceOpen, `${name}: opening brace not found`).toBeGreaterThan(-1)
  let depth = 0
  let i = braceOpen
  for (; i < indexSrc.length; i++) {
    if (indexSrc[i] === '{') depth++
    else if (indexSrc[i] === '}') {
      depth--
      if (depth === 0) break
    }
  }
  expect(i, `${name}: matching closing brace not found`).toBeLessThan(indexSrc.length)
  return indexSrc.slice(start, i + 1)
}

/** Run the real invalidateCloudSttOwner, setAudioArmed and captureActiveForWindowRestart over module-scope state,
 *  with the real owner predicates and the real grant registry: main's own construction statement builds it, with
 *  the change listener that statement names. `audioArmed` covers a flag main may keep beside the registry. */
function captureGate(win: object | null = null) {
  const marker = 'const speechCaptureGrants = new SpeechCaptureGrantRegistry('
  const start = indexSrc.indexOf(marker)
  expect(start, 'the speechCaptureGrants construction was not found in main').toBeGreaterThan(-1)
  const construction = indexSrc.slice(start, indexSrc.indexOf('\n', start))
  const listener = construction.slice(marker.length, construction.lastIndexOf(')'))
  const names = ['invalidateCloudSttOwner', 'setAudioArmed', 'captureActiveForWindowRestart']
  if (listener) names.push(listener)
  const lifted = [construction, ...names.map(functionBody)].join('\n')
  const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
  const js = ts.transpileModule(lifted, { compilerOptions }).outputText
  const preamble = [
    'const { SpeechCaptureGrantRegistry, shouldInvalidateCloudSttOwner, shouldClearCloudSttIpcOwner, captureActiveForWindowRestartState, rebuildTrayMenu, cloudSttIpc, speechPackDesktop, win } = stubs',
    'let cloudSttIpcOwner = null',
    'let speechNavigationEpoch = 1',
    'let speechPackCaptureRevision = 0',
    'let speechDesktop = null',
    'let listeningActive = false',
    'let legacyListeningActive = false',
    'let audioArmed = false',
    ''
  ].join('\n')
  const stubs = {
    SpeechCaptureGrantRegistry,
    shouldInvalidateCloudSttOwner,
    shouldClearCloudSttIpcOwner,
    captureActiveForWindowRestartState,
    rebuildTrayMenu: vi.fn(),
    cloudSttIpc: { invalidate: vi.fn() },
    speechPackDesktop: { refresh: vi.fn() },
    win
  }
  const exported =
    'setAudioArmed, invalidateCloudSttOwner, captureActiveForWindowRestart, speechCaptureGrants, captureRevision: () => speechPackCaptureRevision'
  const api = new Function('stubs', `${preamble}${js}\nreturn { ${exported} }`)(stubs)
  return { ...api, stubs: { ...stubs, speechCaptureGrants: api.speechCaptureGrants as SpeechCaptureGrantRegistry } }
}

/** Main applies the tray rebuild and the speech-pack refresh after the current call stack: let them run. */
const settled = (): Promise<void> => Promise.resolve()

describe('M2-0036 Restart Métis window tray state wiring', () => {
  it.each([
    'setListeningActive',
    'setLegacyListeningActive',
    'setCloudSttIpcOwner'
  ])('%s refreshes the tray menu when the capture state changes', (name) => {
    const body = functionBody(name)
    expect(body).toContain('rebuildTrayMenu()')
  })

  it('the audio arming IPC updates the tray restart state through the setter', () => {
    const start = indexSrc.indexOf('ipcMain.handle(IPC.armAudio')
    expect(start).toBeGreaterThan(-1)
    const body = indexSrc.slice(start, start + 400)
    expect(body).toContain('setAudioArmed(!!on)')
  })

  it('cloud STT start, failed start, and stop update the tray restart state through the setter', () => {
    // The owner transitions moved to cloud-stt/ipc-lifecycle.ts; index.ts hands it the tray-refreshing setter.
    expect(indexSrc).toMatch(/createCloudSttIpcLifecycle<CloudSttIpcOwner>\(\{[^}]*setOwner:\s*setCloudSttIpcOwner/)
    // The start and stop handlers must delegate to it; the transitions themselves (owner set on start,
    // cleared on failed start and on stop) are proven by behavior in cloud-stt/ipc-lifecycle.test.ts.
    const start = indexSrc.indexOf('ipcMain.handle(IPC.cloudSttStart')
    const stop = indexSrc.indexOf('ipcMain.handle(IPC.cloudSttStop')
    const push = indexSrc.indexOf('ipcMain.handle(IPC.cloudSttPush')
    expect(start).toBeGreaterThan(-1)
    expect(stop).toBeGreaterThan(start)
    expect(push).toBeGreaterThan(stop)
    expect(indexSrc.slice(start, stop)).toContain('cloudSttIpc.start(')
    expect(indexSrc.slice(stop, push)).toContain('cloudSttIpc.stop(')
    expect(indexSrc.slice(start, stop)).not.toMatch(/cloudSttIpcOwner\s*=[^=]/)
  })

  it('sign-out leaves no armed capture state behind (T11-e)', async () => {
    const gate = captureGate()
    gate.setAudioArmed(true)
    expect(gate.captureActiveForWindowRestart()).toBe(true)
    gate.invalidateCloudSttOwner() // revokePrivilegedSurface's call: no owner
    expect(gate.stubs.speechCaptureGrants.isArmed()).toBe(false)
    expect(gate.captureActiveForWindowRestart()).toBe(false)
    await settled()
    expect(gate.stubs.rebuildTrayMenu).toHaveBeenCalledTimes(2)
    gate.setAudioArmed(false) // a late renderer disarm is idle
    await settled()
    expect(gate.stubs.rebuildTrayMenu).toHaveBeenCalledTimes(2)
  })

  it('a stale owner does not disarm the live renderer', async () => {
    const gate = captureGate({})
    gate.setAudioArmed(true)
    gate.invalidateCloudSttOwner({ window: {}, webContents: {}, webContentsId: 7 })
    expect(gate.stubs.speechCaptureGrants.isArmed()).toBe(true)
    expect(gate.captureActiveForWindowRestart()).toBe(true)
    await settled()
    expect(gate.stubs.rebuildTrayMenu).toHaveBeenCalledTimes(1)
  })

  it.each([
    { path: 'expiry or seat revocation', retirements: 1 },
    { path: 'the sign-out handler', retirements: 3 }
  ])('$path: a retirement that clears the registry first still refreshes the tray once (T11-e)', async ({
    retirements
  }) => {
    const gate = captureGate()
    gate.setAudioArmed(true) // the onboarding loopback check: armed, not listening, no meeting
    await settled()
    expect(gate.stubs.rebuildTrayMenu).toHaveBeenCalledTimes(1)
    const armedRevision = gate.captureRevision()
    // The speech bootstrap retires capture before the session teardown reaches main, straight on the registry.
    for (let retired = 0; retired < retirements; retired += 1) gate.stubs.speechCaptureGrants.invalidateAll()
    expect(gate.captureActiveForWindowRestart()).toBe(false)
    gate.invalidateCloudSttOwner() // then revokePrivilegedSurface's call: no owner
    await settled()
    expect(gate.stubs.rebuildTrayMenu).toHaveBeenCalledTimes(2)
    expect(gate.stubs.speechPackDesktop.refresh).toHaveBeenCalledTimes(2)
    expect(gate.captureRevision()).toBe(armedRevision + 2) // the disarm, then the owner invalidation's own bump
    gate.setAudioArmed(false) // the renderer's late disarm changes nothing
    await settled()
    expect(gate.stubs.rebuildTrayMenu).toHaveBeenCalledTimes(2)
    expect(gate.captureActiveForWindowRestart()).toBe(false)
  })

  it('a retirement with no session teardown refreshes the tray after the stack, never inside the writer (T11-e)', async () => {
    const gate = captureGate()
    gate.setAudioArmed(true)
    await settled()
    const armedRevision = gate.captureRevision()
    gate.stubs.speechCaptureGrants.invalidateAll() // a settings, policy or lease retirement
    expect(gate.stubs.rebuildTrayMenu).toHaveBeenCalledTimes(1) // both consumers read settings: not in this stack
    expect(gate.stubs.speechPackDesktop.refresh).toHaveBeenCalledTimes(1)
    expect(gate.captureRevision()).toBe(armedRevision + 1) // the capture identity moves with the flip
    await settled()
    expect(gate.stubs.rebuildTrayMenu).toHaveBeenCalledTimes(2)
    expect(gate.stubs.speechPackDesktop.refresh).toHaveBeenCalledTimes(2)
    gate.setAudioArmed(false) // the renderer's own disarm, still admitted, changes nothing
    await settled()
    expect(gate.stubs.rebuildTrayMenu).toHaveBeenCalledTimes(2)
  })

  it('main keeps no armed flag beside the grant registry', () => {
    expect(indexSrc).not.toMatch(/^let audioArmed\b/m)
    expect(indexSrc).toContain('isAudioArmed: () => speechCaptureGrants.isArmed()')
  })
})
