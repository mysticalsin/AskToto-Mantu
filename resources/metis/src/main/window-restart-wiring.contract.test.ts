import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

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

describe('M2-0036 Restart Métis window tray state wiring', () => {
  it.each(['setListeningActive', 'onAudioArmedChanged', 'setCloudSttIpcOwner'])(
    '%s refreshes the tray menu when the capture state changes',
    (name) => {
      const body = functionBody(name)
      expect(body).toContain('rebuildTrayMenu()')
    }
  )

  it('an armed-audio change keeps the setup self-test from changing the capture identity', () => {
    expect(indexSrc).toContain('new SpeechCaptureGrantRegistry(onAudioArmedChanged)')
    const body = functionBody('onAudioArmedChanged')
    expect(body).toContain('if (!audioSelfTest)')
    expect(body.indexOf('if (!audioSelfTest)')).toBeLessThan(body.indexOf('speechPackCaptureRevision += 1'))
    expect(body).toContain('queueMicrotask(() => speechPackDesktop?.refresh())')
    expect(body).toContain('queueMicrotask(() => rebuildTrayMenu())')
  })

  it('the audio arming IPC updates the tray restart state through the setter', () => {
    const start = indexSrc.indexOf('ipcMain.handle(IPC.armAudio')
    expect(start).toBeGreaterThan(-1)
    const body = indexSrc.slice(start, start + 400)
    expect(body).toContain('setAudioArmed(!!on)')
  })

  it('cloud STT start, failed start, and stop update the tray restart state through the setter', () => {
    const start = indexSrc.indexOf('ipcMain.handle(IPC.cloudSttStart')
    const stop = indexSrc.indexOf('ipcMain.handle(IPC.cloudSttStop')
    const push = indexSrc.indexOf('ipcMain.handle(IPC.cloudSttPush')
    expect(start).toBeGreaterThan(-1)
    expect(stop).toBeGreaterThan(start)
    expect(push).toBeGreaterThan(stop)

    expect(indexSrc).toMatch(/createCloudSttIpcLifecycle<CloudSttIpcOwner>\(\{[^}]*setOwner:\s*setCloudSttIpcOwner/)
    expect(indexSrc.slice(start, stop)).toContain('cloudSttIpc.start(')
    expect(indexSrc.slice(stop, push)).toContain('cloudSttIpc.stop(')
    expect(indexSrc.slice(start, push)).not.toMatch(/cloudSttIpcOwner\s*=[^=]/)
  })
})

describe('R6: setup self-tests do not pause the speech download', () => {
  it('the speech pack and model provisioning use the download capture check, not the restart one', () => {
    expect(indexSrc).toMatch(/captureActive: captureActiveForDownloads,/)
    expect(indexSrc.match(/captureActive: captureActiveForDownloads,/g)).toHaveLength(2)
  })

  it('the arm IPC records the self-test purpose and a self-test arm leaves the capture identity alone', () => {
    const start = indexSrc.indexOf('ipcMain.handle(IPC.armAudio')
    expect(indexSrc.slice(start, start + 600)).toContain("purpose === 'self-test'")
    expect(functionBody('onAudioArmedChanged')).toMatch(/if \(!audioSelfTest\) \{\s*speechPackCaptureRevision \+= 1/)
  })

  it('the onboarding self-tests arm with the self-test purpose', () => {
    const lib = join(__dirname, '../renderer/src/lib')
    expect(readFileSync(join(lib, 'loopback-self-test.ts'), 'utf8')).toContain("armAudio(true, 'self-test')")
    expect(readFileSync(join(lib, 'meeting-audio-test.ts'), 'utf8')).toContain("armAudio(armed, 'self-test')")
  })
})
