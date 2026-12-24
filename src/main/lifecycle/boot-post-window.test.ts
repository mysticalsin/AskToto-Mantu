import { describe, expect, it, vi } from 'vitest'
import { logInBackground } from '../logger'
import { startPostWindowBootServices } from './boot-post-window'

// Every job here is only queued, never run: the stand-ins keep the modules behind them out.
vi.mock('../apple-speech', () => ({ sweepAppleSpeechTemp: vi.fn() }))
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
vi.mock('../transcripts', () => ({ sweepStaleTempFiles: vi.fn() }))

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
})
