/**
 * Loads the prebuilt OCR addon. This module is imported only by the OCR utility process.
 * A missing or unloadable file is a failed load, and the caller uses the system engine.
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ocrAddonFileName, ocrRustTargetSupported } from '../../../shared/ocr-engine'
import type { OcrNativeModule } from './ocr-read'

export type { OcrNativeModule }

const requireNative = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))

export function ocrNativeRoots(): string[] {
  return [
    join(process.resourcesPath || '', 'ocr-core'),
    join(here, '..', '..', '..', '..', 'native', 'ocr-core', 'prebuilt'),
    join(here, '..', '..', '..', '..', 'resources', 'ocr-core')
  ]
}

export function loadOcrNative(
  roots: readonly string[] = ocrNativeRoots(),
  platform: string = process.platform,
  arch: string = process.arch
): OcrNativeModule | null {
  if (!ocrRustTargetSupported(platform, arch)) return null
  const name = ocrAddonFileName(platform, arch)
  for (const root of roots) {
    if (!root) continue
    try {
      const loaded = requireNative(join(root, name)) as OcrNativeModule
      if (loaded && typeof loaded.ocrRead === 'function' && typeof loaded.tileHashes === 'function') return loaded
    } catch {
      // Try the packaged resources path, then the dev tree. Neither failure is logged: the path is not content.
    }
  }
  return null
}
