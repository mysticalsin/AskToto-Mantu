/**
 * qa-hooks.ts — QA-identity boot hooks. index.ts imports this module for its side effects.
 *
 * The body runs only when the compiled QA literal is true. A release build defines that literal
 * false, so the arming, the HK-M listener, and the modules they pull are absent from the shipping
 * bundle. A QA-identity build keeps them and arms the packaged HK-M proof once per boot.
 */
import { join } from 'node:path'
import { app } from 'electron'
import { auditLog, mainLog } from './logger'
import { bundledFfmpegPath, startFfmpegDecode } from './ffmpeg-decoder'
import { ensureLocalRuntimeStarted } from './llm/local'
import * as localRuntime from './llm/local-runtime'
import { recordSidecarIntent } from './infra/process/registry'
import {
  armQaHostFloorOverride,
  hkMScenarioFromEnv,
  hkMSetupFailedDetail,
  productionHkMDeps,
  runHkMScenario
} from './qa-hk-m'
import { QA_IDENTITY_BUILD } from './qa-identity'

declare const __METIS_QA_IDENTITY__: boolean

if (QA_IDENTITY_BUILD) {
  // The direct literal is what the bundler deletes. The named constant stays for readers and tests.
  if (__METIS_QA_IDENTITY__) {
    // The RAM-floor override is decided once, at import, before index.ts consults any floor. It reads the
    // launch env, not app.getPath('userData'), so it does not depend on index.ts's later setPath.
    const defaultUserDataPath = app.isPackaged ? join(app.getPath('appData'), app.getName()) : ''
    armQaHostFloorOverride(process.env, app.isPackaged, defaultUserDataPath)

    const hkMScenario = hkMScenarioFromEnv(process.env, app.isPackaged)
    if (hkMScenario) {
      let started = false
      app.on('web-contents-created', (_event, contents) => {
        contents.once('did-finish-load', () => {
          if (started) return
          started = true
          void runHkMScenario(
            hkMScenario,
            productionHkMDeps(
              { ensureLocalRuntimeStarted, localRuntime, bundledFfmpegPath, startFfmpegDecode, recordSidecarIntent },
              (event) => auditLog(event),
              (row, error) => {
                // The harness deletes the throwaway profile, so the audit marker is what carries the cause out.
                auditLog('hk-m.setup-failed', hkMSetupFailedDetail(row, error))
                mainLog.warn(`[hk-m] ${row} setup failed`, error instanceof Error ? error.message : String(error))
              },
              app.getPath('userData'),
              process.resourcesPath
            )
          )
        })
      })
    }
  }
}
