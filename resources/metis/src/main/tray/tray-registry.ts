/**
 * Process-wide registry for the single Electron Tray created in `src/main/index.ts`.
 *
 * Allows standalone dictation and menu bar activity controllers to update the macOS status item
 * glyph and tooltip without coupling `index.ts` to dictation internals.
 */
import { nativeImage, type NativeImage, type Tray } from 'electron'
import {
  menuBarTemplateSvg,
  type MenuBarActivityTarget,
  type MenuBarGlyphFrameKey,
  type MenuBarGlyphRenderUpdate
} from './menu-bar-activity'

let installedTray: Tray | null = null
let defaultTrayImage: NativeImage | null = null

export function registerAppTray(tray: Tray | null, defaultImage?: NativeImage | null): void {
  installedTray = tray
  if (defaultImage !== undefined) defaultTrayImage = defaultImage
}

export function currentAppTray(): Tray | null {
  if (!installedTray || installedTray.isDestroyed()) return null
  return installedTray
}

export function currentAppTrayDefaultImage(): NativeImage | null {
  return defaultTrayImage
}

/**
 * Builds a `MenuBarActivityTarget` backed by the live Electron `Tray`.
 * Caches template `NativeImage` frames per `MenuBarGlyphFrameKey` to guarantee zero image churn.
 */
export function createElectronTrayActivityTarget(
  resolveTray: () => Tray | null = currentAppTray,
  resolveDefaultImage: () => NativeImage | null = currentAppTrayDefaultImage
): MenuBarActivityTarget {
  const frameCache = new Map<MenuBarGlyphFrameKey, NativeImage>()

  const imageForFrame = (frameKey: MenuBarGlyphFrameKey): NativeImage | null => {
    const cached = frameCache.get(frameKey)
    if (cached) return cached
    try {
      const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(menuBarTemplateSvg(frameKey))}`
      const img = nativeImage.createFromDataURL(dataUrl)
      if (img.isEmpty()) return null
      img.setTemplateImage(true)
      frameCache.set(frameKey, img)
      return img
    } catch {
      return null
    }
  }

  return {
    apply(update: MenuBarGlyphRenderUpdate): void {
      const tray = resolveTray()
      if (!tray) return
      try {
        if (update.state === 'idle' || !update.useTemplateGlyph) {
          const fallback = resolveDefaultImage()
          if (fallback && !fallback.isEmpty()) tray.setImage(fallback)
        } else {
          const glyph = imageForFrame(update.frameKey)
          if (glyph) tray.setImage(glyph)
        }
        tray.setToolTip(update.tooltip)
      } catch {
        /* tray may be destroyed during quit */
      }
    }
  }
}
