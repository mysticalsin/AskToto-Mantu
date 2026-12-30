import type { Settings } from '@shared/ipc'
import { PROVIDERS } from '@shared/providers'
import { sweepAppleSpeechTemp } from '../apple-speech'
import { checkPackageFiles } from '../features/components/speech-pack/package-runtime-state'
import { sweepDictationDatabaseCopies } from '../features/import/read-dictation-database'
import { bindDeadWindowRecovery } from '../features/meetings/dead-window-drafts'
import { recoverDeadWindowDrafts, recoverOrphanDrafts } from '../features/meetings/draft-recovery'
import { whenMeetingOver } from '../infra/scheduler/meeting-quiet'
import { registerDisplayMetricsInvalidation } from '../island/metrics'
import { loadProviderLibrary } from '../llm'
import { logInBackground } from '../logger'
import { readSkillsAhead } from '../mode-skills'
import { startOperatorEnrollment } from '../operator-enrollment-runtime'
import { startOperatorRuntime, type OperatorRuntimeHooks } from '../operator-ingest'
import { startOperatorOverlayPoll } from '../operator-overlay'
import { probeScreenCapture } from '../platform-perms'
import type { RecoveredDraftCount } from '../recovered-draft-count'
import { sweepStaleTempFiles } from '../decrypted-temp-files'
import type { BootWork } from './boot-work'
import { askForEarlierOwnerKey } from './earlier-owner-key'

export function scheduleBootTempSweepsAndDraftRecovery(deps: {
  bootWork: BootWork
  getSettings: () => Settings
  recoveredDraftCount: RecoveredDraftCount
  auditLog: (event: string, data: Record<string, unknown>) => void
  publishRecoveredDraftCount: () => void
}): void {
  const { bootWork, getSettings, recoveredDraftCount, auditLog, publishRecoveredDraftCount } = deps
  bootWork.run('sweepStaleTempFiles', sweepStaleTempFiles)
  bootWork.run('sweepAppleSpeechTemp', sweepAppleSpeechTemp)
  bootWork.run('sweepDictationDatabaseCopies', sweepDictationDatabaseCopies)
  // The person is told the same way whether the meeting was found at launch or after a window died.
  const recoverAndTell = (recover: () => Promise<{ recovered: number }>): Promise<void> => {
    const recoveryRevision = recoveredDraftCount.revisionToken()
    return recover()
      .then((r) => {
        if (recoveredDraftCount.recordRecovered(recoveryRevision, r.recovered)) {
          auditLog('transcript.recovered', { recovered: r.recovered })
          publishRecoveredDraftCount()
        }
      })
      .catch(() => {
        /* best-effort: never block startup */
      })
  }
  // The last lines of a meeting that was cut off are found with the owner's key, which an update may still have to open.
  bootWork.run('recoverOrphanDrafts', async () => {
    await askForEarlierOwnerKey().catch(() => undefined)
    await recoverAndTell(() => recoverOrphanDrafts(getSettings()))
  })
  // Not awaited by anything: the window's reload goes on while the dead window's meetings are saved.
  bindDeadWindowRecovery((startedAts) => {
    void recoverAndTell(() => recoverDeadWindowDrafts(getSettings(), startedAts))
  })
}

export function startPostWindowBootServices(deps: {
  bootWork: BootWork
  runStep: (name: string, fn: () => void) => void
  getSettings: () => Settings
  operatorRuntimeHooks: () => OperatorRuntimeHooks
  notifySettingsChanged: () => void
  registerScreenListeners: () => void
  resumeScreenRepairOnBoot: () => void
  startMeetingNotifier: () => void
  reconcileAfterUpdate: () => void
  initAutoUpdate: () => void
}): void {
  const {
    bootWork,
    runStep,
    getSettings,
    operatorRuntimeHooks,
    notifySettingsChanged,
    registerScreenListeners,
    resumeScreenRepairOnBoot,
    startMeetingNotifier,
    reconcileAfterUpdate,
    initAutoUpdate
  } = deps

  bootWork.run('logInBackground', logInBackground)
  // MF-100: nothing here is needed before the first paint, so it waits for the boot window to show.
  bootWork.run('startOperator', () => {
    startOperatorEnrollment({
      restartRuntime: () => {
        startOperatorRuntime(() => getSettings(), operatorRuntimeHooks())
        startOperatorOverlayPoll(() => getSettings())
      },
      notifyChanged: notifySettingsChanged
    })
    startOperatorRuntime(() => getSettings(), operatorRuntimeHooks())
    startOperatorOverlayPoll(() => getSettings())
  })

  runStep('registerScreenListeners', registerScreenListeners)
  runStep('registerDisplayMetricsInvalidation', registerDisplayMetricsInvalidation)
  if (process.platform === 'win32') {
    bootWork.run('probeScreenCapture', () =>
      runStep('probeScreenCapture', () => {
        void probeScreenCapture().catch(() => false)
      })
    )
  }
  runStep('resumeScreenRepair', resumeScreenRepairOnBoot)
  bootWork.run('startMeetingNotifier', () => runStep('startMeetingNotifier', startMeetingNotifier))
  runStep('reconcileAfterUpdate', reconcileAfterUpdate)
  bootWork.run('initAutoUpdate', () => runStep('initAutoUpdate', initAutoUpdate))
  // What the first question would otherwise read from the disk while the person waits, and the app with them.
  bootWork.run('readSkillsAhead', readSkillsAhead)
  bootWork.run('checkPackageFiles', () => checkPackageFiles(whenMeetingOver))
  bootWork.run('askForEarlierOwnerKey', async () => {
    if ((await askForEarlierOwnerKey()) === 'opened') notifySettingsChanged() // the personal ones can be read now
  })
  bootWork.run('loadProviderLibrary', () => loadProviderLibrary(PROVIDERS[getSettings().provider].kind))
}
