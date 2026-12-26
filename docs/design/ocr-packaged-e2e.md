# Packaged Screen Capture OCR End-to-End Fix

Status: Implemented

## Summary

Packaged builds failed on-device OCR inside the `ocr-frame-host` utility process because `macHelperPath()` dereferenced `app.isPackaged` where Electron's `app` module is `undefined`. This change fixes packaged helper path resolution in utility processes, hardens transitive `app.` accesses, adds a lazy main-process OCR fallback in `screen-ocr/host.ts`, and restores the `useAskController.askScreen` capture gate per `docs/design/ocr-capture-routing.md`.

## Root Cause

1. `src/main/ocr-frame-host.ts` runs inside Electron `utilityProcess.fork()`, where `import { app } from 'electron'` evaluates `app` to `undefined`.
2. When Rust `ocr-core` fell back to the macOS helper (`extractScreenLines` in `src/main/mac-helper.ts`), `macHelperPath()` executed `if (app.isPackaged)`, throwing `TypeError: Cannot read properties of undefined (reading 'isPackaged')`.
3. `src/main/features/screen-ocr/ocr-read.ts` caught the exception and returned `null`, causing packaged screen capture to report that no text could be read on screen.

## Design

### 1. Utility-process-safe `macHelperPath()` (`src/main/mac-helper.ts`)

- `macHelperPath(options?: { isPackaged?: boolean; resourcesPath?: string }): string` resolves `resPath` from `options?.resourcesPath` or `process.resourcesPath`, and determines packaged mode via `options?.isPackaged ?? (Boolean(app?.isPackaged) || (resPath.length > 0 && existsSync(join(resPath, 'app.asar'))))`.
- When packaged with a non-empty `resourcesPath`, it returns `join(resPath, 'mac-helper', 'metis-mac-helper')`; otherwise it resolves inside the repo checkout.
- Transitive imports of `ocr-frame-host.ts` (`src/main/log-path.ts` and `src/main/logger.ts`) guard `app?.isPackaged`, `app?.setPath`, and `app?.getPath` so `app === undefined` never throws.

### 2. Dual-path main-process OCR fallback (`src/main/features/screen-ocr/host.ts`)

- `host.ts` builds a lazy main-process `OcrReader` (`createOcrRead`) wired with main-process `nativeImage`, `loadOcrNative`, `extractScreenLines` (macOS), and `createWinOcrReader` (Windows).
- `screenOcr` (`extract`, `extractLines`, `windowsRead`, `windowsReadLines`) and `readScreen(shot)` first call the frame utility process (`frames().readText` / `frames().readLines`).
- If the utility process returns `null`, empty/whitespace text, unreadable lines, or rejects, the host automatically falls back to the main-process OCR reader.

### 3. Capture gate restore and cloud-only test coverage

- `src/renderer/src/features/answer/useAskController.ts` restores `if (!screenAskRef.current && !requireProvider('vision')) return null` on the live `screenAskRef`, removes the Privacy navigation branch and unused `openSettingsRef`, and preserves the `[ask.run, requireProvider, settings?.backgroundScreenContext, listen]` dependency array.
- `src/renderer/src/features/answer/useAskController.test.ts` verifies that `{ screenAsk: false, providerReady: true }` invokes `window.toto.capture` once without opening Privacy settings.
- `src/main/speaker-model-ensure.test.ts` adds a test verifying `isCloudOnly: () => true` returns `{ ok: false, reason: 'cloud-only' }` without invoking `fetchImpl`.

## Invariants

- All OCR remains strictly on device; no image bytes leave the machine (`ocr-network.contract.test.ts` and `ocr-everywhere.contract.test.ts` hold).
- No dynamic `import()` is introduced in `src/main` (`check-no-dynamic-import.mjs`).
