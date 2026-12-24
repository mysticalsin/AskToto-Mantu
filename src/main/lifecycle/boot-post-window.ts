import type { Settings } from '@shared/ipc'
import { sweepAppleSpeechTemp } from '../apple-speech'
import { bindDeadWindowRecovery } from '../features/meetings/dead-window-drafts'
import { recoverDeadWindowDrafts, recoverOrphanDrafts } from '../features/meetings/draft-recovery'
import { registerDisplayMetricsInvalidation } from '../island/metrics'
import { logInBackground } from '../logger'
import { startOperatorEnrollment } from '../operator-enrollment-runtime'
import { startOperatorRuntime, type OperatorRuntimeHooks } from '../operator-ingest'
import { startOperatorOverlayPoll } from '../operator-overlay'
import { probeScreenCapture } from '../platform-perms'
import type { RecoveredDraftCount } from '../recovered-draft-count'
import { sweepStaleTempFiles } from '../transcripts'
import type { BootWork } from './boot-work'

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
  bootWork.run('recoverOrphanDrafts', () => recoverAndTell(() => recoverOrphanDrafts(getSettings())))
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
}
