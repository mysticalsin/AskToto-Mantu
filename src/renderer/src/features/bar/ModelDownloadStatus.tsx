import { AgentStatus } from '../../components/AgentStatus'
import { modelDownloadStatus } from '../../lib/model-download-status'
import { useOnDeviceSpeech } from '../../lib/use-on-device-speech'

/**
 * LISTEN-FR-27: the bar asks the lean on-device speech download to start at launch (instead of at its first scheduled
 * attempt) and says "Downloading AI models…" with the real percent until the model is ready.
 */
export function ModelDownloadStatus(): JSX.Element | null {
  // Server-rendered bar tests have no window and so no preload bridge to read.
  return typeof window === 'undefined' ? null : <DownloadLine />
}

function DownloadLine(): JSX.Element | null {
  const status = modelDownloadStatus(useOnDeviceSpeech(true, 'downloading'))
  if (!status) return null
  return (
    <div className="fade-up flex items-center rounded-xl px-3 py-1.5 text-[11px] text-[color:var(--color-ink-3)]">
      <AgentStatus kind="loading" size="inline" caption={status.caption} percent={status.percent} />
    </div>
  )
}
