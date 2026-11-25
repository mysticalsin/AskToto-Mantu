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
  it.each(['setListeningActive', 'setAudioArmed', 'setLegacyListeningActive', 'setCloudSttIpcOwner'])(
    '%s refreshes the tray menu when the capture state changes',
    (name) => {
      const body = functionBody(name)
      expect(body).toContain('rebuildTrayMenu()')
    }
  )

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

    expect(indexSrc.slice(start, stop)).toContain('setCloudSttIpcOwner(owner)')
    expect(indexSrc.slice(start, stop)).toContain('setCloudSttIpcOwner(null)')
    expect(indexSrc.slice(stop, push)).toContain('setCloudSttIpcOwner(null)')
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
    expect(functionBody('setAudioArmed')).toMatch(/if \(!audioSelfTest\) \{\s*speechPackCaptureRevision \+= 1/)
  })

  it('the onboarding self-tests arm with the self-test purpose', () => {
    const lib = join(__dirname, '../renderer/src/lib')
    expect(readFileSync(join(lib, 'loopback-self-test.ts'), 'utf8')).toContain("armAudio(true, 'self-test')")
    expect(readFileSync(join(lib, 'meeting-audio-test.ts'), 'utf8')).toContain("armAudio(armed, 'self-test')")
  })
})
