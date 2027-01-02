// Stop ends the start path's model load (its capture is closing). Speech already captured still needs that model,
// so Stop asks for the load again and lets it run for as long as this Stop is current. Installs are single-flight
// in main, so this joins a download that is already running.
import { loadParakeet } from './listen-engine-fallback'
import { bootCohereSherpaSession, hasCohereSherpaBoot } from './listen-cohere-sherpa'
import { bootTinyAsrSession, hasTinyAsrBoot } from './listen-tinyasr'
import { bootWhisperSherpaSession, hasWhisperSherpaBoot } from './listen-whisper-sherpa'

interface StopModelLoad {
  language: string
  isOpen: () => boolean
  setReadyNow: (ready: boolean) => void
  pump: () => void
}

/** Resolves true once the model is ready, false when it cannot load. Null when this engine has no load to run. */
export function loadModelForStop(engine: string, opts: StopModelLoad): Promise<boolean> | null {
  if (engine === 'parakeet') {
    return loadParakeet(window.toto, opts.isOpen, () => {}).then((loaded) => {
      if (loaded !== 'ready') return false
      opts.setReadyNow(true)
      opts.pump()
      return true
    })
  }
  const boot =
    engine === 'whisper' && hasWhisperSherpaBoot()
      ? bootWhisperSherpaSession
      : engine === 'cohere' && hasCohereSherpaBoot()
        ? bootCohereSherpaSession
        : engine === 'tinyasr' && hasTinyAsrBoot()
          ? bootTinyAsrSession
          : null
  if (!boot) return null
  return new Promise<boolean>((resolve) => {
    void boot({
      ...opts,
      onLoading: () => {},
      onReady: () => resolve(true),
      onFail: () => resolve(false)
    }).then(
      () => resolve(false),
      () => resolve(false)
    )
  })
}
