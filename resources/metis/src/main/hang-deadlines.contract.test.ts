import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8').replace(/\r\n/g, '\n')

function sliceBetween(from: string, to: string): string {
  const start = indexSrc.indexOf(from)
  expect(start, from).toBeGreaterThan(-1)
  const end = indexSrc.indexOf(to, start + from.length)
  expect(end, to).toBeGreaterThan(start)
  return indexSrc.slice(start, end)
}

describe('hang deadlines still open on main', () => {
  it('races the import decoder load against the ready deadline', () => {
    const body = sliceBetween('const ready = waitForDecoderReady()', 'active.webContents.send(')
    const race = body.indexOf('await Promise.race([load, ready])')
    expect(race).toBeGreaterThan(-1)
    expect(body.indexOf('const load =')).toBeLessThan(race)
    expect(body.indexOf('void load.catch(() => {})')).toBeLessThan(race)
  })

  it('bounds recap PDF load and print, then destroys the hidden window', () => {
    const body = sliceBetween('ipcMain.handle(IPC.recapPdf', 'registerHistoryIpc(')
    expect(body).toContain('settleWithin(')
    expect(body).toContain('pdfWin.loadURL(')
    expect(body).toContain('printToPDF(')
    expect(body).toContain('if (!pdfWin.isDestroyed()) pdfWin.destroy()')
  })

  it('rebuilds the overlay when destroy never emits closed', () => {
    const body = sliceBetween('function recreateOverlayWindow(): void {', '/** Cover a transparent overlay')
    const once = body.indexOf("dying.once('closed', finishRecreate)")
    const destroy = body.indexOf('dying.destroy()')
    expect(once).toBeGreaterThan(-1)
    expect(destroy).toBeGreaterThan(once)
    expect(body).toContain('if (dying.isDestroyed()) finishRecreate()')
    expect(body.indexOf('if (dying.isDestroyed()) finishRecreate()')).toBeLessThan(destroy)
  })
})
