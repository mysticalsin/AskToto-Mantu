import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const index = readFileSync(join(__dirname, 'index.ts'), 'utf8')
const slice = (from: string, to: string): string => {
  const a = index.indexOf(from)
  expect(a, from).toBeGreaterThan(-1)
  const b = index.indexOf(to, a + 1)
  expect(b, to).toBeGreaterThan(a)
  return index.slice(a, b)
}

describe('resizeTo and moveBy keep a dragged orb where the user put it', () => {
  const resize = slice('function resizeTo(height: number): void {', 'function setMinimizedWidth(')
  const move = slice('function moveBy(dx: number, dy: number): void {', 'function registerScreenListeners')

  it('resizeTo derives y from the user anchor, not a bare topClamp', () => {
    expect(resize).toMatch(/resizeTopY\(/)
    expect(resize).toMatch(/userAnchorDisplayId === display\.id \? userAnchorY : null/)
    expect(resize).not.toMatch(/: topClamp\(layout, metrics, ISLAND_TOP_MARGIN\)/)
  })

  it('the circle rest ignores the renderer height report', () => {
    expect(resize).toMatch(/overlayRestReportedHeight\(/)
  })

  it('the circle keeps the whole orb on a display while dragged', () => {
    expect(move).toMatch(/isOrbFullyVisible\(/)
    expect(move).toMatch(/d\.bounds/) // the drag crosses on the union of bounds; settle uses work areas
  })

  it('Hide/Island parking never overwrites the Bar anchor, and setWindowMode/restoreBarWidth use resizeTopY', () => {
    expect(index).not.toMatch(/userAnchorY = park\.y/)
    expect(slice('function setWindowMode(): void {', 'const reveals = createRevealTrace')).toMatch(/resizeTopY\(/)
    expect(slice('function restoreBarWidth(): void {', 'function repairOverlayBoundsForReveal')).toMatch(/resizeTopY\(/)
  })

  it('the drag end rides the move channel (same pipe, same sender gate) and settles only then', () => {
    const handler = slice('ipcMain.handle(IPC.windowMoveBy,', 'ipcMain.handle(IPC.windowHide')
    expect(handler).toMatch(/assertMainWindow\(e\)/)
    expect(handler).toMatch(/end === true\) orbDrag\.end\(\)/)
    expect(index).not.toMatch(/scheduleOrbSettle|ORB_SETTLE_MS/)
    const hook = readFileSync(join(__dirname, '../renderer/src/lib/window-drag.ts'), 'utf8')
    expect(hook).toMatch(/onEnd: \(\) => void window\.toto\.windowMoveBy\(0, 0, true\)/)
  })

  it('a renderer that dies or wedges mid-drag ends the drag; no timer runs during a live drag', () => {
    expect(index).toMatch(/orbDrag\.end\(\) \/\/ a wedged renderer/)
    expect(index).toMatch(/app\.on\('render-process-gone'[\s\S]*?orbDrag\.end\(\)/)
    expect(slice('function setMinimizedWidth(', 'const leavingPill')).toMatch(/orbDrag\.end\(\)/)
    expect(index).toMatch(/enabled: \(\) =>[\s\S]*?overlayOrbRestIsCircle/)
  })
})
