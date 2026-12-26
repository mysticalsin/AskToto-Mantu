/** Test-only: a fake Electron `screen` with the owner's three-monitor layout (negative origin above, a display to the right). */
import { EventEmitter } from 'node:events'
import type { DisplayLike, DisplayPoint, DisplayRect } from '@shared/display-target'
import type { ScreenPort } from './display-target'

export interface FakeDisplay extends DisplayLike {
  readonly label: string
  readonly scaleFactor: number
}

const display = (id: number, label: string, b: DisplayRect, scaleFactor: number, bar: number): FakeDisplay => ({
  id,
  label,
  scaleFactor,
  bounds: b,
  // The menu bar (macOS) or taskbar (Windows) is carved out of the work area.
  workArea: { x: b.x, y: b.y + bar, width: b.width, height: b.height - bar }
})

/** Built-in Retina at the origin, a 1080p monitor above it at x=-70, and "Fold" 1080p to the right. */
export const BUILT_IN = display(1, 'Built-in Retina Display', { x: 0, y: 0, width: 1800, height: 1169 }, 2, 38)
export const TOP = display(2, 'LEN S24e-03', { x: -70, y: -1080, width: 1920, height: 1080 }, 1, 25)
export const FOLD = display(3, 'Fold', { x: 1850, y: 0, width: 1920, height: 1080 }, 1, 25)

const inside = (r: DisplayRect, p: DisplayPoint): boolean =>
  p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height
const overlap = (a: DisplayRect, b: DisplayRect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

export class FakeScreen extends EventEmitter implements ScreenPort<FakeDisplay> {
  pointer: DisplayPoint = { x: 10, y: 10 }
  constructor(public displays: FakeDisplay[] = [BUILT_IN, TOP, FOLD]) {
    super()
  }
  getAllDisplays = (): FakeDisplay[] => [...this.displays]
  getPrimaryDisplay = (): FakeDisplay => this.displays.find((d) => d.bounds.x === 0 && d.bounds.y === 0) ?? this.displays[0]
  getCursorScreenPoint = (): DisplayPoint => this.pointer
  /** Like Electron: tests the display BOUNDS, then the nearest by distance. */
  getDisplayNearestPoint = (p: DisplayPoint): FakeDisplay => {
    const hit = this.displays.find((d) => inside(d.bounds, p))
    if (hit) return hit
    const dist = (d: FakeDisplay): number =>
      (d.bounds.x + d.bounds.width / 2 - p.x) ** 2 + (d.bounds.y + d.bounds.height / 2 - p.y) ** 2
    return [...this.displays].sort((a, b) => dist(a) - dist(b))[0]
  }
  getDisplayMatching = (r: DisplayRect): FakeDisplay =>
    [...this.displays].sort((a, b) => overlap(r, b.bounds) - overlap(r, a.bounds))[0]
  remove(d: FakeDisplay): void {
    this.displays = this.displays.filter((x) => x.id !== d.id)
    this.emit('display-removed')
  }
  add(d: FakeDisplay): void {
    this.displays = [...this.displays, d]
    this.emit('display-added')
  }
}

/** A window that records its bounds the way the OS applies them. */
export function fakeWindow(initial: DisplayRect) {
  let bounds = { ...initial }
  const calls: DisplayRect[] = []
  return {
    calls,
    getBounds: () => bounds,
    setBounds(next: DisplayRect) {
      calls.push({ ...next })
      bounds = { ...next }
    }
  }
}

// Shared by the display-target, coach edge and dictation HUD tests; this file is named as a test so it is a test-only module.
import { describe, expect, it } from 'vitest'
describe('fake three-display screen', () => {
  it('finds the display by bounds (negative origin) and by overlap', () => {
    const screen = new FakeScreen()
    expect(screen.getDisplayNearestPoint({ x: 0, y: -5 })).toBe(TOP)
    expect(screen.getDisplayNearestPoint({ x: 1850, y: 5 })).toBe(FOLD)
    expect(screen.getDisplayMatching({ x: 1900, y: 10, width: 100, height: 100 })).toBe(FOLD)
    expect(screen.getPrimaryDisplay()).toBe(BUILT_IN)
  })
})
