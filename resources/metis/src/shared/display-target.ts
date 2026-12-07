/**
 * Which display every Métis surface (onboarding, overlay, Settings and History, the coach edge, the dictation HUD)
 * appears on. Pure: no Electron here, so the choice, the fallback and the picker labels are unit-tested with plain
 * display records, negative coordinates included.
 *
 * The saved choice is `null` ("where my pointer is", the default) or the display the person picked. It is stored by
 * display id and, because ids can change when a monitor is re-plugged (Windows especially), also by label and size
 * so the same monitor is found again. It holds no serial number or model beyond the label Electron reports.
 */

export interface DisplayRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface DisplayPoint {
  readonly x: number
  readonly y: number
}

/** The slice of an Electron `Display` the choice reads. */
export interface DisplayLike {
  readonly id: number
  readonly label?: string
  readonly bounds: DisplayRect
  readonly workArea: DisplayRect
  readonly scaleFactor?: number
}

/** The saved choice: where the person asked Métis to appear. Its zod schema is in ./display-target-schema. */
export interface DisplayPref {
  id: number
  label: string
  x: number
  y: number
  width: number
  height: number
}

export function prefFromDisplay(d: DisplayLike): DisplayPref {
  const { x, y, width, height } = d.bounds
  return { id: d.id, label: d.label ?? '', x, y, width, height }
}

/** An empty label on either side is unknown, not different. */
const sameLabel = (a: string, b: string | undefined): boolean => a === '' || !b || a === b

/**
 * The connected display the saved choice means: the same id (when its label agrees), else the one display with the
 * same label and size (the one at the same place when several match). Null when it is not connected.
 */
export function findPreferred<D extends DisplayLike>(displays: readonly D[], pref: DisplayPref | null): D | null {
  if (!pref) return null
  const byId = displays.find((d) => d.id === pref.id && sameLabel(pref.label, d.label))
  if (byId) return byId
  const alike = displays.filter(
    (d) => sameLabel(pref.label, d.label) && d.bounds.width === pref.width && d.bounds.height === pref.height
  )
  if (alike.length === 1) return alike[0]
  return alike.find((d) => d.bounds.x === pref.x && d.bounds.y === pref.y) ?? null
}

export type DisplaySource = 'pointer' | 'chosen' | 'fallback'

/** The display Métis belongs on now, and why. `pointer` is the display under the pointer. */
export function resolveDisplay<D extends DisplayLike>(
  displays: readonly D[],
  pref: DisplayPref | null,
  pointer: D
): { display: D; source: DisplaySource } {
  if (!pref) return { display: pointer, source: 'pointer' }
  const chosen = findPreferred(displays, pref)
  return chosen ? { display: chosen, source: 'chosen' } : { display: pointer, source: 'fallback' }
}

export interface DisplayOption {
  id: number
  /** The monitor's name; a repeated name gets a number so two identical monitors stay tellable apart. */
  name: string
  /** Size, e.g. `1920 x 1080`. */
  detail: string
  pref: DisplayPref
}

/** The picker's displays, left to right then top to bottom, named from the labels Electron reports. */
export function displayOptions(displays: readonly DisplayLike[]): DisplayOption[] {
  const ordered = [...displays].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y || a.id - b.id)
  const base = ordered.map((d, i) => (d.label?.trim() ? d.label.trim() : `Display ${i + 1}`))
  const seen = new Map<string, number>()
  return ordered.map((d, i) => {
    const total = base.filter((n) => n === base[i]).length
    const nth = (seen.get(base[i]) ?? 0) + 1
    seen.set(base[i], nth)
    return {
      id: d.id,
      name: total > 1 ? `${base[i]} (${nth})` : base[i],
      detail: `${Math.round(d.bounds.width)} x ${Math.round(d.bounds.height)}`,
      pref: prefFromDisplay(d)
    }
  })
}

/** What the Settings picker shows. `activeId` is the display Métis is on right now. */
export interface DisplayChoices {
  options: DisplayOption[]
  activeId: number | null
  /** True when the saved choice is not connected and the pointer's display stands in. */
  fallback: boolean
}

export const DISPLAY_TARGET_IPC = { list: 'display-target:list' } as const

/** A pure top-center rect of `size` in `area`, never above or left of it (works for negative origins). */
export function centeredTopRect(area: DisplayRect, size: { width: number; height: number }, margin = 0): DisplayRect {
  const width = Math.min(size.width, area.width)
  const height = Math.min(size.height, area.height)
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y + margin,
    width,
    height
  }
}

/**
 * Keeps `bounds` wholly inside one display: the rect moved the least that fits, and shrunk only when it is larger
 * than the display. `area` is the work area by default; the bar that lives in the menu-bar band passes `'bounds'`.
 * Pure, works for negative origins. A window held to this never shows as cut in two across displays.
 */
export function clampToDisplay(
  bounds: DisplayRect,
  display: DisplayLike,
  area: 'workArea' | 'bounds' = 'workArea'
): DisplayRect {
  const box = display[area]
  const width = Math.min(bounds.width, box.width)
  const height = Math.min(bounds.height, box.height)
  return {
    x: Math.min(Math.max(bounds.x, box.x), box.x + box.width - width),
    y: Math.min(Math.max(bounds.y, box.y), box.y + box.height - height),
    width,
    height
  }
}

/**
 * The display `bounds` belongs on (the one holding its centre, else `fallback`, the display the window is meant for)
 * and `bounds` clamped to it. A window computed for one display's work area and scale, then applied on another,
 * straddles two; this puts it back on one.
 */
export function clampToDisplays<D extends DisplayLike>(
  bounds: DisplayRect,
  displays: readonly D[],
  fallback: D,
  area: 'workArea' | 'bounds' = 'workArea'
): DisplayRect {
  const cx = bounds.x + bounds.width / 2
  const cy = bounds.y + bounds.height / 2
  const home =
    displays.find(
      (d) =>
        cx >= d.bounds.x && cx < d.bounds.x + d.bounds.width && cy >= d.bounds.y && cy < d.bounds.y + d.bounds.height
    ) ?? fallback
  return clampToDisplay(bounds, home, area)
}
