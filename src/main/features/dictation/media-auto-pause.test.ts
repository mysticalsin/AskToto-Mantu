import { describe, expect, it, vi } from 'vitest'
import { WINDOWS_POWERSHELL } from '../../win-security'
import { MediaAutoPauseController, type MediaCommandRunner } from './media-auto-pause'

describe('MediaAutoPauseController (R8)', () => {
  it('macOS: pauses only currently playing apps, never opens closed apps, and resumes idempotently', async () => {
    const calls: Array<{ file: string; script: string }> = []
    const runner: MediaCommandRunner = vi.fn(async (file, args) => {
      const script = args[1] ?? ''
      calls.push({ file, script })
      // Music is closed/idle, Spotify is playing
      if (script.includes('application "Music"')) return { ok: true, stdout: 'idle' }
      if (script.includes('application "Spotify"') && script.includes('return "playing"')) {
        return { ok: true, stdout: 'playing' }
      }
      if (script.includes('application "Spotify"') && script.includes('return "paused"')) {
        return { ok: true, stdout: 'paused' }
      }
      if (script.includes('application "Spotify"') && script.includes('return "resumed"')) {
        return { ok: true, stdout: 'resumed' }
      }
      return { ok: true, stdout: 'idle' }
    })

    const controller = new MediaAutoPauseController({ platform: 'darwin', runner })
    const pauseRes = await controller.pauseIfPlaying()
    expect(pauseRes).toEqual({ paused: true, targets: ['Spotify'] })
    expect(controller.isPaused()).toBe(true)

    // Every macOS script guards with `is running` so closed apps are never launched.
    for (const c of calls) {
      expect(c.file).toBe('osascript')
      expect(c.script).toContain('is running')
    }

    // Second pause while already paused is a strict no-op.
    const secondPause = await controller.pauseIfPlaying()
    expect(secondPause).toEqual({ paused: false, targets: [] })

    // Resume brings Spotify back and clears state; second resume is a strict no-op.
    const resume1 = await controller.resumeIfPaused()
    expect(resume1).toEqual({ resumed: true, targets: ['Spotify'] })
    expect(controller.isPaused()).toBe(false)

    const resume2 = await controller.resumeIfPaused()
    expect(resume2).toEqual({ resumed: false, targets: [] })
  })

  it('win32: uses pinned WINDOWS_POWERSHELL with PS 5.1 AsTask WinRT helper and resumes cleanly', async () => {
    const files: string[] = []
    const cmds: string[] = []
    const runner: MediaCommandRunner = vi.fn(async (file, args) => {
      files.push(file)
      const cmd = args[args.length - 1] ?? ''
      cmds.push(cmd)
      if (cmd.includes('TryPauseAsync')) return { ok: true, stdout: 'PAUSED' }
      if (cmd.includes('TryPlayAsync')) return { ok: true, stdout: 'RESUMED' }
      return { ok: true, stdout: 'IDLE' }
    })

    const controller = new MediaAutoPauseController({ platform: 'win32', runner })
    expect(await controller.pauseIfPlaying()).toEqual({ paused: true, targets: ['win-media'] })
    expect(await controller.resumeIfPaused()).toEqual({ resumed: true, targets: ['win-media'] })
    expect(files).toEqual([WINDOWS_POWERSHELL, WINDOWS_POWERSHELL])
    for (const cmd of cmds) {
      expect(cmd).toContain('System.WindowsRuntimeSystemExtensions')
      expect(cmd).toContain('AsTask')
      expect(cmd).not.toContain('GetAwaiter')
    }
  })

  it('short-dictation race: resumeIfPaused during in-flight pauseIfPlaying resumes immediately once pause completes', async () => {
    let releasePause!: () => void
    const pauseGate = new Promise<void>((resolve) => {
      releasePause = resolve
    })
    let resumeCalls = 0
    const runner: MediaCommandRunner = vi.fn(async (_file, args) => {
      const script = args[1] ?? ''
      if (script.includes('application "Music"')) return { ok: true, stdout: 'idle' }
      if (script.includes('application "Spotify"') && script.includes('return "playing"')) {
        return { ok: true, stdout: 'playing' }
      }
      if (script.includes('application "Spotify"') && script.includes('return "paused"')) {
        await pauseGate
        return { ok: true, stdout: 'paused' }
      }
      if (script.includes('application "Spotify"') && script.includes('return "resumed"')) {
        resumeCalls += 1
        return { ok: true, stdout: 'resumed' }
      }
      return { ok: true, stdout: 'idle' }
    })

    const controller = new MediaAutoPauseController({ platform: 'darwin', runner })
    const pausePromise = controller.pauseIfPlaying()
    // Dictation ends while pauseIfPlaying() is still awaiting osascript
    await Promise.resolve()
    const resumePromise = controller.resumeIfPaused()
    releasePause()

    const [pauseOutcome, resumeOutcome] = await Promise.all([pausePromise, resumePromise])
    expect(pauseOutcome).toEqual({ paused: false, targets: [] })
    expect(resumeOutcome).toEqual({ resumed: true, targets: ['Spotify'] })
    expect(resumeCalls).toBe(1)
    expect(controller.isPaused()).toBe(false)
    expect(controller.pausedTargets()).toEqual([])
  })

  it('win32: does not mark paused or resume when no media session is playing', async () => {
    const runner: MediaCommandRunner = vi.fn(async () => ({ ok: true, stdout: 'IDLE' }))
    const controller = new MediaAutoPauseController({ platform: 'win32', runner })
    expect(await controller.pauseIfPlaying()).toEqual({ paused: false, targets: [] })
    expect(await controller.resumeIfPaused()).toEqual({ resumed: false, targets: [] })
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('respects opt-in enabled flag (mediaAutoPause = false does nothing)', async () => {
    const runner: MediaCommandRunner = vi.fn(async () => ({ ok: true, stdout: 'playing' }))
    const controller = new MediaAutoPauseController({
      platform: 'darwin',
      runner,
      enabled: () => false
    })
    expect(await controller.pauseIfPlaying()).toEqual({ paused: false, targets: [] })
    expect(runner).not.toHaveBeenCalled()
  })

  it('guards against timeouts and runner errors without throwing', async () => {
    const hangingRunner: MediaCommandRunner = () => new Promise(() => undefined)
    const controller = new MediaAutoPauseController({
      platform: 'darwin',
      runner: hangingRunner,
      timeoutMs: 100
    })
    const outcome = await controller.pauseIfPlaying()
    expect(outcome).toEqual({ paused: false, targets: [] })

    const throwingRunner: MediaCommandRunner = async () => {
      throw new Error('boom')
    }
    const failing = new MediaAutoPauseController({ platform: 'win32', runner: throwingRunner })
    expect(await failing.pauseIfPlaying()).toEqual({ paused: false, targets: [] })
  })
})
