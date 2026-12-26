/**
 * Bar rest look. Overlay chrome (hide / island / bar) stays a separate enum.
 * This key only changes the Bar circle. Hide and Island ignore it.
 */

export const OVERLAY_ORB_STYLES = ['bar', 'jakub', 'obsidian', 'glass'] as const
export type OverlayOrbStyle = (typeof OVERLAY_ORB_STYLES)[number]

export const DEFAULT_OVERLAY_ORB_STYLE: OverlayOrbStyle = 'jakub'

export const OVERLAY_ORB_COPY: Record<OverlayOrbStyle, { title: string; desc: string }> = {
  bar: {
    title: 'Full bar',
    desc: 'The Ask bar stays on screen.'
  },
  jakub: {
    title: 'Circle',
    desc: 'A small glowing circle. The default.'
  },
  obsidian: {
    title: 'Sparkle',
    desc: 'A small cloud of moving dots.'
  },
  glass: {
    title: 'Glass',
    desc: 'A liquid glass sphere.'
  }
}

/** Settings cards. Circle is default (thinking-orbs). Sparkle is the particle sphere. Glass is liquid glass. No Full bar. */
export const OVERLAY_ORB_PICKER_CARDS = ['jakub', 'obsidian', 'glass'] as const
export type OverlayOrbPickerCard = (typeof OVERLAY_ORB_PICKER_CARDS)[number]

export function overlayOrbPickerSelected(style: OverlayOrbStyle): OverlayOrbPickerCard {
  if (style === 'obsidian') return 'obsidian'
  if (style === 'glass') return 'glass'
  return 'jakub'
}

export function isOverlayOrbStyle(v: unknown): v is OverlayOrbStyle {
  return v === 'bar' || v === 'jakub' || v === 'obsidian' || v === 'glass'
}

export function parseOverlayOrbStyle(v: unknown): OverlayOrbStyle {
  return isOverlayOrbStyle(v) ? v : DEFAULT_OVERLAY_ORB_STYLE
}

/** Visible Circle / Sparkle / Glass host. Same as renderer BAR_PILL_VISIBLE_PX. */
export const CIRCLE_REST_HOST_PX = 41
/** Shadow / glow pad on the 41 host. Same as IPC.windowResize +10. */
export const CIRCLE_REST_SHADOW_PAD_PX = 10
/** Mac CDP: after Bar + Circle/Sparkle/Glass minimize, viewport must land in this square band. */
export const CIRCLE_REST_VIEWPORT_MAX_PX = 60

/** Circle idle rest is Bar only. Hide/Island never collapse to an orb. */
export function overlayOrbRestIsCircle(layout: string, style: OverlayOrbStyle): boolean {
  return layout === 'bar' && (style === 'jakub' || style === 'obsidian' || style === 'glass')
}

/** Circle / Jarvis picker cards exist only when Overlay chrome is Bar. */
export function overlayShowsBarRestPicker(layout: unknown): boolean {
  return layout === 'bar'
}

/** 41 host + shadow pad. Never 220 × lastBarHeight. */
export function circleRestWindowPx(): number {
  return CIRCLE_REST_HOST_PX + CIRCLE_REST_SHADOW_PAD_PX
}

/**
 * Collapse bounds for Circle (jakub) and Jarvis (obsidian) on Bar.
 * Hide/Island and Full bar return null so park / PILL_WIDTH stay untouched.
 */
export function minimizedCircleRestBounds(input: {
  layout: string
  style: OverlayOrbStyle
}): { width: number; height: number } | null {
  if (!overlayOrbRestIsCircle(input.layout, input.style)) return null
  const px = circleRestWindowPx()
  return { width: px, height: px }
}

/**
 * Height `resizeTo` uses. The Circle rest is a fixed square: the minimized renderer reports 41 + 12 padding
 * + 2, which resized the 51 window to ~55 right after collapse (a second setBounds and an orb off-center).
 */
export function overlayRestReportedHeight(reported: number, circleRest: { height: number } | null): number {
  return circleRest ? circleRest.height : reported
}

/** Totos-Mac live fail: 220×192 with jarvis-particles. Pass only a 41–60 square. */
export function isCircleRestWrongSlab(win: { width: number; height: number }): boolean {
  const inBand = (n: number): boolean => n >= CIRCLE_REST_HOST_PX && n <= CIRCLE_REST_VIEWPORT_MAX_PX
  return !(inBand(win.width) && inBand(win.height))
}

/** Jarvis particle sphere. Bar + persist `obsidian` only. Hide/Island never show it. */
export function overlayUsesJarvisOrb(layout: string, style?: OverlayOrbStyle): boolean {
  return layout === 'bar' && style === 'obsidian'
}

/** Refractive liquid-glass sphere. Bar + `glass` only. Hide/Island never show it. */
export function overlayUsesGlassOrb(layout: string, style?: OverlayOrbStyle): boolean {
  return layout === 'bar' && style === 'glass'
}

/** Jakub thinking-orb. Default Circle rest and the Full-bar minimize control. */
export function overlayUsesThinkingOrb(layout: string, style?: OverlayOrbStyle): boolean {
  return layout === 'bar' && style !== 'obsidian' && style !== 'glass'
}

/** Persist key may still say obsidian. Same wire as overlayUsesJarvisOrb. */
export function overlayUsesObsidianOrb(layout: string, style: OverlayOrbStyle): boolean {
  return overlayUsesJarvisOrb(layout, style)
}

/**
 * Auto-collapse only when the user just picked Circle/Jarvis (`styleChanged`).
 * Settings defers this until Done (view leaves settings). Every expanded
 * frame used to hit `!minimized` and snap Expand Métis back.
 */
export function decideCircleRestMinimize(input: {
  layout: string
  style: OverlayOrbStyle
  minimized: boolean
  styleChanged: boolean
}): 'minimize' | 'expand' | 'stay' {
  if (input.layout === 'bar' && input.style === 'bar' && input.minimized && input.styleChanged) return 'expand'
  if (!overlayOrbRestIsCircle(input.layout, input.style)) return 'stay'
  if (input.styleChanged && !input.minimized) return 'minimize'
  return 'stay'
}
