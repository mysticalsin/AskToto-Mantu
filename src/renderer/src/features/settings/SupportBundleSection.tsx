import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { DiagnosticsPreviewResult } from '@shared/export-types'
import type { DiagnosticsExportResult, UpdateCheckResult } from '@shared/ipc'
import {
  UPDATE_ASK_IT_COPY,
  UPDATE_DEFERRED_COPY,
  UPDATE_QUARANTINE_COPY,
  UPDATE_STORE_COPY,
  type UpdateLifecycleState
} from '@shared/update-lifecycle'
import { ExportReceiptNotice } from '../export/ExportReceiptNotice'
import { EXPORT_FAILED, PREVIEW_FAILED, diagnosticsFailure, exportResult, previewResult } from './diagnostics-result'
import { followLifecycle, rollbackAdvice, updateRowView } from './update-row-view'
import { TextButton } from '../../components/ui'
import { Section } from '../../ui/Section'
import { AgentStatus } from '../../components/AgentStatus'

function DiagnosticsError({ children }: { children: string }): JSX.Element {
  return (
    <span role="alert" className="text-[12px] text-[var(--color-danger)]">
      {children}
    </span>
  )
}

/** Settings → About → Diagnostics. Nothing in this app uploads anywhere (zero telemetry, crash upload
 *  off), so when support needs the log trail the user exports it themselves: main + audit logs, crash
 *  dumps and the boot sentinel into a folder they choose — never meetings, the brain, or settings. */
export function SupportBundleSection(): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<DiagnosticsExportResult | null>(null)
  const [preview, setPreview] = useState<DiagnosticsPreviewResult | null>(null)
  const [previewing, setPreviewing] = useState(false)
  // A throw (bridge down, handler missing) is not `{ ok: false }`. Catch it or the button goes idle with no error.
  const previewBundle = async (): Promise<void> => {
    setPreviewing(true)
    try {
      setPreview(previewResult(await window.toto.diagnosticsPreview()))
    } catch (error) {
      setPreview({ ok: false, error: diagnosticsFailure(error, PREVIEW_FAILED) })
    } finally {
      setPreviewing(false)
    }
  }
  const exportBundle = async (): Promise<void> => {
    setBusy(true)
    try {
      setResult(exportResult(await window.toto.diagnosticsExport()))
    } catch (error) {
      setResult({ ok: false, error: diagnosticsFailure(error, EXPORT_FAILED) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Section
      title="Diagnostics"
      desc="Export the app's logs for support. Never includes meetings, notes, or the knowledge graph."
      notice="privacy"
    >
      <div className="flex flex-col items-center gap-2">
        <TextButton onClick={() => void previewBundle()} disabled={previewing}>
          {previewing ? 'Preparing preview…' : 'Preview what would be exported'}
        </TextButton>
        {preview?.ok && (
          <div className="flex w-full flex-col gap-1.5 text-[12px] text-[color:var(--cl-muted-foreground)]">
            <span>
              {preview.files.length} files, {preview.totalBytes.toLocaleString()} bytes, {preview.totalRedactions}{' '}
              values redacted. Nothing is uploaded; you choose where the folder is saved.
            </span>
            {preview.files.map((file) => (
              <details key={file.name}>
                <summary>
                  {file.name} · {file.bytes.toLocaleString()} bytes · {file.redactions.total} redacted
                </summary>
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-[11px]">
                  {file.text}
                  {file.textTruncated ? '\n… (preview shortened; the export contains the full file)' : ''}
                </pre>
              </details>
            ))}
          </div>
        )}
        {preview && !preview.ok && preview.error && <DiagnosticsError>{preview.error}</DiagnosticsError>}
        <TextButton onClick={() => void exportBundle()} disabled={busy}>
          {busy ? 'Exporting…' : 'Export diagnostics bundle'}
        </TextButton>
        {result?.ok && result.receipt && <ExportReceiptNotice receipt={result.receipt} />}
        {result && !result.ok && !result.cancelled && result.error && (
          <DiagnosticsError>{result.error}</DiagnosticsError>
        )}
      </div>
    </Section>
  )
}

/** Settings → About → Updates. electron-updater's silent flow still auto-installs where the platform
 *  supports it (it then shows the UpdateReadyToast); this row exists so EVERY build — including
 *  unsigned macOS ones that cannot auto-install — can still DISCOVER that a newer version was
 *  published and reach the download page. Auto-checks once when the section mounts (i.e. when the
 *  user opens About), manual re-check any time. */
export function UpdatesSection(): JSX.Element {
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<UpdateCheckResult | null>(null)
  // Main owns the update lifecycle (idle → downloading → verifying → ready, deferrals, failures); the row below
  // is a pure view of it (updateRowView), so a remount or a download that finished while Settings was closed
  // shows the same thing. What stays local is only what main does not carry: the progress percentage, the
  // message of the last failure, and whether main said this build cannot self-install (portable / Store /
  // policy / dev), which offers the download-page link instead.
  const [percent, setPercent] = useState(0)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [refused, setRefused] = useState(false)
  const [starting, setStarting] = useState(false)
  const [lifecycle, setLifecycle] = useState<UpdateLifecycleState>({ phase: 'idle' })
  useEffect(() => followLifecycle(window.toto, setLifecycle), [])

  const check = useCallback((): void => {
    setChecking(true)
    void window.toto
      .checkForUpdate()
      .then(setResult)
      .catch((e) => setResult({ ok: false, current: '', error: e instanceof Error ? e.message : String(e) }))
      .finally(() => setChecking(false))
  }, [])
  useEffect(() => {
    check()
  }, [check])

  // Stream update availability, download progress, and failure messages the whole time this section is open,
  // so a background check or download already running shows its Install update button and bar here immediately.
  useEffect(() => {
    const offAvailable = window.toto.onUpdateAvailable?.((d) => {
      if (!d?.version) return
      setResult((prev) => ({
        ok: true,
        current: prev?.current || '',
        latest: d.version,
        available: true,
        url: prev && 'url' in prev ? prev.url : undefined
      }))
    })
    const offProgress = window.toto.onUpdateProgress((d) => {
      setPercent(Math.max(0, Math.min(100, Math.round(d?.percent ?? 0))))
    })
    const offError = window.toto.onUpdateError((d) => {
      setDownloadError(d?.message ?? 'The update download failed. Open the download page to install manually.')
    })
    return () => {
      offAvailable?.()
      offProgress()
      offError()
    }
  }, [])

  const startDownload = useCallback((): void => {
    setDownloadError(null)
    setRefused(false)
    setPercent(0)
    setStarting(true)
    void window.toto
      .downloadUpdate()
      .then((r) => {
        if (!r.started) {
          setRefused(true)
          if (r.reason) setDownloadError(r.reason)
        }
      })
      .catch((e) => {
        setRefused(true)
        setDownloadError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => setStarting(false))
  }, [])

  const view = updateRowView(lifecycle, result, refused)
  const showError = view.primary === 'download' || view.primary === 'none'

  return (
    <Section title="Updates" desc="Métis only offers tested releases." notice="safety" icon={RefreshCw}>
      <div className="flex flex-col items-center gap-2">
        {result?.current ? (
          <span className="text-[12px] text-[color:var(--cl-muted-foreground)]">
            Installed version: {result.current}
          </span>
        ) : null}

        {view.primary === 'download' && (
          <div className="flex flex-col items-center gap-1.5">
            {view.version ? (
              <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">
                Métis has a new update (v{view.version})
              </span>
            ) : null}
            <button
              type="button"
              onClick={startDownload}
              disabled={starting}
              className="no-drag focus-ring rounded-full bg-[color:var(--cl-primary)] px-4 py-1.5 text-[12px] font-medium text-[color:var(--cl-primary-foreground)] transition-colors hover:opacity-90 disabled:opacity-60"
            >
              {starting ? 'Starting update…' : 'Install update'}
            </button>
          </div>
        )}

        {view.primary === 'progress' && (
          <div className="flex w-full max-w-[220px] flex-col items-center gap-1.5">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[color:var(--cl-border)]">
              <div
                className="h-full rounded-full bg-[color:var(--cl-primary)] transition-[width] duration-300 ease-out"
                style={{ width: `${percent}%` }}
              />
            </div>
            <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">Downloading update… {percent}%</span>
          </div>
        )}

        {view.primary === 'verifying' && (
          <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">Verifying update…</span>
        )}

        {view.primary === 'install' && (
          <div className="flex flex-col items-center gap-1.5">
            {view.version ? (
              <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">
                Métis v{view.version} is ready
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void window.toto.installUpdate()}
              className="no-drag focus-ring rounded-full bg-[color:var(--cl-primary)] px-4 py-1.5 text-[12px] font-medium text-[color:var(--cl-primary-foreground)] transition-colors hover:opacity-90"
            >
              Install update
            </button>
          </div>
        )}

        {lifecycle.phase === 'install-deferred' && (
          <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">{UPDATE_DEFERRED_COPY}</span>
        )}

        {rollbackAdvice(lifecycle) !== 'none' && (
          <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
            {UPDATE_QUARANTINE_COPY}.{' '}
            {rollbackAdvice(lifecycle) === 'link' ? (
              <a href={lifecycle.rollbackUrl} target="_blank" rel="noopener noreferrer" className="underline">
                Reinstall {lifecycle.fromVersion}
              </a>
            ) : rollbackAdvice(lifecycle) === 'store' ? (
              UPDATE_STORE_COPY
            ) : (
              UPDATE_ASK_IT_COPY
            )}
          </span>
        )}

        {/* Download-page fallback: a build that cannot self-install (portable / Store / managed / unsigned mac),
            or any download-start failure. Always reachable so the user is never stranded. */}
        {result?.ok && view.link !== 'none' && (
          <a
            href={result.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] text-[color:var(--cl-muted-foreground)] underline transition-colors hover:text-[color:var(--cl-foreground)]"
          >
            {view.link === 'fallback' ? 'Open the download page instead' : 'Or open the download page'}
          </a>
        )}
        {showError && downloadError && (
          <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">{downloadError}</span>
        )}

        {view.upToDate && (
          <span className="text-[12px] text-[color:var(--cl-muted-foreground)]">
            You&apos;re on the latest version.
          </span>
        )}
        {result && !result.ok && result.error && (
          <span className="rounded-lg border border-[var(--cl-border)] bg-white/[0.03] px-3 py-1.5 text-[12px] text-[color:var(--cl-muted-foreground)]">
            {result.error}
          </span>
        )}
        <TextButton onClick={check} disabled={checking}>
          {checking ? <AgentStatus kind="searching" size="inline" caption /> : 'Check for updates'}
        </TextButton>
      </div>
    </Section>
  )
}
