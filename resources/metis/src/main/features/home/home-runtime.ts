/**
 * The Home window's lifecycle (G51, CAP-27), free of Electron so every rule is testable: one window at most, opened or
 * focused from every entry point, placed per display and kept reachable when displays change, following the screen
 * capture setting, and the only judge of whether an IPC sender is Home's own top frame. When the owner's memory
 * partition ends (G19), the open window reloads its page, so nothing it showed for that owner survives.
 */
import { HOME_IPC, type HomeOpenReason } from '@shared/home'
import {
  homeDisplayFor,
  rehomeBounds,
  rememberHomeBounds,
  resolveHomeBounds,
  type HomeBoundsByDisplay,
  type HomeDisplay,
  type HomeRect
} from '@shared/home-geometry'
import type { MemoryPartitionChange } from '../../memory-partition/memory-partitions'
import type { HomeWindowHandle } from '../../windows/home-window'

export type HomeOpenOutcome = 'opened' | 'focused' | 'refused'

export interface HomeRuntimeDeps {
  createWindow(bounds: HomeRect, contentProtection: boolean): HomeWindowHandle
  /** Every display with its work area. */
  displays(): HomeDisplay[]
  /** The display under the pointer: Home opens where the person is looking. */
  cursorDisplay(): HomeDisplay | null
  /** The remembered places (the `homeBoundsByDisplay` setting), possibly malformed. */
  readSaved(): Readonly<Record<string, unknown>> | null
  writeSaved(next: HomeBoundsByDisplay): void
  /** The Hide from screen capture setting. */
  contentProtection(): boolean
  /** False until onboarding is done: the onboarding stage owns the screen until then. */
  canOpen(): boolean
  now(): number
  /** G19: the owner's memory partition. Called with each change of the partition in force. */
  onPartitionChange(listener: (change: MemoryPartitionChange) => void): () => void
  /** Content-free: an outcome and the entry point, never anything Home shows. */
  audit?(event: 'opened' | 'focused' | 'refused' | 'rehomed', detail: { reason?: string }): void
  warn?(message: string): void
}

export interface HomeSenderLike {
  readonly sender: unknown
  readonly senderFrame?: { readonly parent: unknown; readonly url: string } | null
}

export interface HomeRuntime {
  open(reason: HomeOpenReason): HomeOpenOutcome
  /** The Dock / app activation: focuses Home when it is open and reports whether it did. */
  activate(): boolean
  isOpen(): boolean
  /** True only for the open Home window's own top frame on its own page. */
  isHomeSender(event: HomeSenderLike): boolean
  /** Tells Home something it shows changed. Carries no payload. */
  notifyChanged(): void
  /** Re-applies the screen capture setting to the open window. */
  applyContentProtection(): void
  /** A display was added or removed or its work area changed. */
  displaysChanged(): void
}

export function createHomeRuntime(deps: HomeRuntimeDeps): HomeRuntime {
  let handle: HomeWindowHandle | null = null
  const audit = (event: Parameters<NonNullable<HomeRuntimeDeps['audit']>>[0], reason?: string): void => {
    try {
      deps.audit?.(event, reason ? { reason } : {})
    } catch {
      // an audit failure never changes the outcome
    }
  }
  const live = (): HomeWindowHandle | null => (handle && !handle.isDestroyed() ? handle : null)
  // G19: the partition in force ended (sign-out, expiry, another account, another profile). Home's page goes with it,
  // so nothing shown for that owner survives, the way the Intelligence window closes. A partition starting from none
  // needs nothing: the page reads a fresh snapshot on its tick, focus or push. The disposer is discarded on purpose:
  // like the workspace subscription in features/home/index.ts, this lives for the app lifetime.
  deps.onPartitionChange(({ from }) => {
    if (from !== null) live()?.reload()
  })

  const remember = (): void => {
    const w = live()
    if (!w) return
    try {
      const rect = w.getBounds()
      const display = homeDisplayFor(rect, deps.displays())
      if (display) deps.writeSaved(rememberHomeBounds(deps.readSaved(), display, rect, deps.now()))
    } catch {
      deps.warn?.('[home] could not remember the window place')
    }
  }

  const placeFor = (): HomeRect | null => {
    const display = deps.cursorDisplay() ?? deps.displays()[0] ?? null
    return display ? resolveHomeBounds(display, deps.readSaved()) : null
  }

  return {
    open(reason) {
      const existing = live()
      if (existing) {
        existing.showAndFocus()
        audit('focused', reason)
        return 'focused'
      }
      if (!deps.canOpen()) {
        audit('refused', reason)
        return 'refused'
      }
      const bounds = placeFor()
      if (!bounds) {
        audit('refused', reason)
        return 'refused'
      }
      const created = deps.createWindow(bounds, deps.contentProtection())
      handle = created
      created.onBoundsChanged(remember)
      created.onClosed(() => {
        if (handle === created) handle = null
      })
      audit('opened', reason)
      return 'opened'
    },
    activate() {
      const w = live()
      if (!w) return false
      w.showAndFocus()
      audit('focused', 'dock')
      return true
    },
    isOpen: () => live() !== null,
    isHomeSender(event) {
      const w = live()
      return !!w && w.isOwnTopFrame(event.sender, event.senderFrame)
    },
    notifyChanged() {
      live()?.send(HOME_IPC.changed)
    },
    applyContentProtection() {
      live()?.setContentProtection(deps.contentProtection())
    },
    displaysChanged() {
      const w = live()
      if (!w) return
      const next = rehomeBounds(w.getBounds(), deps.displays(), deps.readSaved())
      if (!next) return
      w.setBounds(next)
      audit('rehomed')
    }
  }
}
