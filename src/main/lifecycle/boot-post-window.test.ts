import type { Settings } from '@shared/ipc'
import { describe, expect, it, vi } from 'vitest'
import { checkPackageFiles } from '../features/components/speech-pack/package-runtime-state'
import { whenMeetingOver } from '../infra/scheduler/meeting-quiet'
import { loadProviderLibrary } from '../llm'
import { logInBackground } from '../logger'
import { readSkillsAhead } from '../mode-skills'
import { sweepDictationDatabaseCopies } from '../features/import/read-dictation-database'
import { recoverOrphanDrafts } from '../features/meetings/draft-recovery'
import { scheduleBootTempSweepsAndDraftRecovery, startPostWindowBootServices } from './boot-post-window'
import { askForEarlierOwnerKey } from './earlier-owner-key'

// Every job here is only queued, never run: the stand-ins keep the modules behind them out.
vi.mock('../apple-speech', () => ({ sweepAppleSpeechTemp: vi.fn() }))
vi.mock('../features/import/read-dictation-database', () => ({ sweepDictationDatabaseCopies: vi.fn() }))
vi.mock('../features/components/speech-pack/package-runtime-state', () => ({ checkPackageFiles: vi.fn() }))
vi.mock('../features/meetings/dead-window-drafts', () => ({ bindDeadWindowRecovery: vi.fn() }))
vi.mock('../features/meetings/draft-recovery', () => ({
  recoverDeadWindowDrafts: vi.fn(),
  recoverOrphanDrafts: vi.fn()
}))
vi.mock('../island/metrics', () => ({ registerDisplayMetricsInvalidation: vi.fn() }))
vi.mock('../llm', () => ({ loadProviderLibrary: vi.fn() }))
vi.mock('../logger', () => ({ logInBackground: vi.fn() }))
vi.mock('../mode-skills', () => ({ readSkillsAhead: vi.fn() }))
vi.mock('../operator-enrollment-runtime', () => ({ startOperatorEnrollment: vi.fn() }))
vi.mock('../operator-ingest', () => ({ startOperatorRuntime: vi.fn() }))
vi.mock('../operator-overlay', () => ({ startOperatorOverlayPoll: vi.fn() }))
vi.mock('../platform-perms', () => ({ probeScreenCapture: vi.fn() }))
vi.mock('../decrypted-temp-files', () => ({ sweepStaleTempFiles: vi.fn() }))
vi.mock('./earlier-owner-key', () => ({ askForEarlierOwnerKey: vi.fn() }))

describe('startPostWindowBootServices', () => {
  it('queues logInBackground first, so the lines of the jobs after it never hold the main process', () => {
    const queued: [string, () => unknown][] = []
    startPostWindowBootServices({
      bootWork: { run: (name, job) => void queued.push([name, job]), releaseAfterFirstShow: vi.fn() },
      runStep: vi.fn(),
      getSettings: vi.fn(),
      operatorRuntimeHooks: vi.fn(),
      notifySettingsChanged: vi.fn(),
      registerScreenListeners: vi.fn(),
      resumeScreenRepairOnBoot: vi.fn(),
      startMeetingNotifier: vi.fn(),
      reconcileAfterUpdate: vi.fn(),
      initAutoUpdate: vi.fn()
    })
    expect(queued[0]).toEqual(['logInBackground', logInBackground])
  })

  it.each([
    ['anthropic', 'anthropic'],
    ['dust', 'dust'],
    ['claude-cli', 'cli']
  ] as const)('after the window, reads the skills, the library of %s and the package files', async (provider, kind) => {
    vi.mocked(loadProviderLibrary).mockClear()
    vi.mocked(readSkillsAhead).mockClear()
    vi.mocked(checkPackageFiles).mockClear()
    const queued = new Map<string, () => unknown>()
    startPostWindowBootServices({
      bootWork: { run: (name, job) => void queued.set(name, job), releaseAfterFirstShow: vi.fn() },
      runStep: vi.fn(),
      getSettings: () => ({ provider }) as Settings,
      operatorRuntimeHooks: vi.fn(),
      notifySettingsChanged: vi.fn(),
      registerScreenListeners: vi.fn(),
      resumeScreenRepairOnBoot: vi.fn(),
      startMeetingNotifier: vi.fn(),
      reconcileAfterUpdate: vi.fn(),
      initAutoUpdate: vi.fn()
    })
    // Only queued so far: none of it may hold the first window back.
    expect(readSkillsAhead).not.toHaveBeenCalled()
    expect(loadProviderLibrary).not.toHaveBeenCalled()
    expect(checkPackageFiles).not.toHaveBeenCalled()
    await queued.get('readSkillsAhead')?.()
    await queued.get('loadProviderLibrary')?.()
    expect(readSkillsAhead).toHaveBeenCalledTimes(1)
    expect(loadProviderLibrary).toHaveBeenCalledWith(kind)
    await queued.get('checkPackageFiles')?.()
    expect(checkPackageFiles).toHaveBeenCalledWith(whenMeetingOver)
  })

  it.each([
    ['opened', 1],
    ['later', 0],
    ['none', 0]
  ] as const)('lets the pages read the settings again when the key of an earlier version is %s', async (answer, times) => {
    vi.mocked(askForEarlierOwnerKey).mockReset().mockResolvedValue(answer)
    const notifySettingsChanged = vi.fn()
    const queued = new Map<string, () => unknown>()
    startPostWindowBootServices({
      bootWork: { run: (name, job) => void queued.set(name, job), releaseAfterFirstShow: vi.fn() },
      runStep: vi.fn(),
      getSettings: vi.fn(),
      operatorRuntimeHooks: vi.fn(),
      notifySettingsChanged,
      registerScreenListeners: vi.fn(),
      resumeScreenRepairOnBoot: vi.fn(),
      startMeetingNotifier: vi.fn(),
      reconcileAfterUpdate: vi.fn(),
      initAutoUpdate: vi.fn()
    })
    expect(askForEarlierOwnerKey).not.toHaveBeenCalled()
    await queued.get('askForEarlierOwnerKey')?.()
    expect(notifySettingsChanged).toHaveBeenCalledTimes(times)
  })
})

describe('scheduleBootTempSweepsAndDraftRecovery', () => {
  it('saves a meeting that was cut off once the question about the locked key is answered', async () => {
    let answer = (_given: 'opened' | 'later'): void => undefined
    vi.mocked(askForEarlierOwnerKey)
      .mockReset()
      .mockReturnValue(new Promise((resolve) => (answer = resolve)))
    vi.mocked(recoverOrphanDrafts).mockReset().mockResolvedValue({ recovered: 1 })
    const recoveredDraftCount = { revisionToken: vi.fn(() => 4), recordRecovered: vi.fn(() => true) }
    const publishRecoveredDraftCount = vi.fn()
    const queued = new Map<string, () => unknown>()
    scheduleBootTempSweepsAndDraftRecovery({
      bootWork: { run: (name, job) => void queued.set(name, job), releaseAfterFirstShow: vi.fn() },
      getSettings: () => ({}) as Settings,
      recoveredDraftCount: recoveredDraftCount as never,
      auditLog: vi.fn(),
      publishRecoveredDraftCount
    })
    const recovery = queued.get('recoverOrphanDrafts')?.()
    await new Promise((resolve) => setImmediate(resolve))
    // The key finds the last lines: without it the meeting would be saved for good without them.
    expect(recoverOrphanDrafts).not.toHaveBeenCalled()
    answer('opened')
    await recovery
    expect(recoverOrphanDrafts).toHaveBeenCalledOnce()
    expect(recoveredDraftCount.recordRecovered).toHaveBeenCalledWith(4, 1)
    expect(publishRecoveredDraftCount).toHaveBeenCalledOnce()
  })

  it('queues the sweep of database copies a quit left behind', () => {
    const queued = new Map<string, () => unknown>()
    scheduleBootTempSweepsAndDraftRecovery({
      bootWork: { run: (name, job) => void queued.set(name, job), releaseAfterFirstShow: vi.fn() },
      getSettings: vi.fn(),
      recoveredDraftCount: { revisionToken: vi.fn(), recordRecovered: vi.fn() } as never,
      auditLog: vi.fn(),
      publishRecoveredDraftCount: vi.fn()
    })
    expect(queued.get('sweepDictationDatabaseCopies')).toBe(sweepDictationDatabaseCopies)
  })
})
