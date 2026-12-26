/**
 * Accessibility-first extraction layer (macOS AX / Windows UI Automation).
 * Prioritizes native structured UI text and element hierarchy over pixel OCR when
 * coverage is sufficient, while strictly filtering password/secret controls and
 * sensitive apps before any text enters the screen context engine.
 */
import { isPasswordAccessibilityNode, isSensitiveScreenTarget } from './privacy'

export interface AccessibilityElement {
  role: string
  label?: string
  value?: string
  isPassword?: boolean
}

export interface AccessibilitySnapshot {
  appId: string
  appName: string
  windowTitle: string
  elements: AccessibilityElement[]
  capturedAt: number
}

export interface SanitizedAccessibilityResult {
  excluded: boolean
  exclusionReason: string | null
  appName: string
  windowTitle: string
  lines: string[]
  controlsSummary: string[]
  charCount: number
  /** True when native AX/UIA already provides enough readable text to skip full-frame OCR. */
  sufficientWithoutOcr: boolean
}

const MAX_ELEMENTS = 120
const MAX_LINE_CHARS = 320
const MIN_AX_CHARS_WITHOUT_OCR = 80

/** Visual/canvas/deck/media apps where AX trees miss slide content, charts, or embedded diagrams. */
const VISUAL_FIRST_APPS = /\b(keynote|powerpoint|figma|sketch|preview|acrobat|photos|vlc|quicktime|zoom|teams|meet|miro|lucid|canva)\b/i

export function sanitizeAccessibilitySnapshot(
  snapshot: AccessibilitySnapshot,
  extraExcludedApps: readonly string[] = [],
  privateViewOn = false
): SanitizedAccessibilityResult {
  const verdict = isSensitiveScreenTarget({
    appId: snapshot.appId,
    appName: snapshot.appName,
    windowTitle: snapshot.windowTitle,
    privateViewOn,
    extraExcludedApps
  })
  if (verdict.excluded) {
    return {
      excluded: true,
      exclusionReason: verdict.reason,
      appName: '',
      windowTitle: '',
      lines: [],
      controlsSummary: [],
      charCount: 0,
      sufficientWithoutOcr: false
    }
  }

  const seen = new Set<string>()
  const lines: string[] = []
  const controlsSummary: string[] = []
  let charCount = 0

  for (const el of snapshot.elements.slice(0, MAX_ELEMENTS)) {
    if (isPasswordAccessibilityNode(el.role, el.label, el.isPassword)) continue
    const label = (el.label ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_CHARS)
    const value = (el.value ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_LINE_CHARS)
    const text = value && label && value !== label ? `${label}: ${value}` : value || label
    if (!text || text.length < 2) continue
    if (seen.has(text)) continue
    seen.add(text)
    lines.push(text)
    charCount += text.length
    if (/button|tab|menu|link|checkbox|radio|textfield|combobox/i.test(el.role) && controlsSummary.length < 20) {
      controlsSummary.push(`[${el.role}] ${label || value}`)
    }
  }

  const visualHeavy = VISUAL_FIRST_APPS.test(`${snapshot.appId} ${snapshot.appName} ${snapshot.windowTitle}`)
  const sufficientWithoutOcr = !visualHeavy && charCount >= MIN_AX_CHARS_WITHOUT_OCR && lines.length >= 2

  return {
    excluded: false,
    exclusionReason: null,
    appName: snapshot.appName.trim(),
    windowTitle: snapshot.windowTitle.trim(),
    lines,
    controlsSummary,
    charCount,
    sufficientWithoutOcr
  }
}
