import type { FeedbackPreview } from '@shared/feedback-ipc'

/** The scrubbed report. The renderer never sends a path, a URL, or file bytes back. */
export function ReporterPreview({ preview }: { preview: FeedbackPreview }): JSX.Element {
  const shot = preview.screenshot
  return (
    <div data-preview="feedback" data-total={preview.totalBytes} className="flex flex-col gap-2 text-left text-[12px]">
      <p className="whitespace-pre-wrap break-words text-[13px] text-[color:var(--cl-foreground)]">{preview.text}</p>
      {preview.files.map((file) => (
        <div key={`${file.name}:${file.sha256}`} className="rounded-[10px] bg-[var(--cl-card)] px-2 py-1.5">
          <div className="flex flex-wrap items-baseline gap-x-2 text-[color:var(--cl-muted-foreground)]">
            <span className="break-all text-[color:var(--cl-foreground)]">{file.name}</span>
            <span data-bytes={file.bytes}>{file.bytes} bytes</span>
            <span data-redactions={file.redactions}>{file.redactions} redacted</span>
          </div>
          {file.text ? (
            <details>
              <summary>File text</summary>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-[11px]">{file.text}</pre>
            </details>
          ) : null}
        </div>
      ))}
      {preview.zip ? (
        <div data-preview="zip" className="rounded-[10px] bg-[var(--cl-card)] px-2 py-1.5">
          <p className="m-0 text-[color:var(--cl-foreground)]">
            A diagnostics zip will be attached: <span className="break-all">{preview.zip.name}</span>{' '}
            <span data-bytes={preview.zip.bytes}>{preview.zip.bytes} bytes</span>. It holds more log history than the
            text above, redacted the same way.
          </p>
          {preview.zip.entries.map((entry) => (
            <div
              key={entry.name}
              className="flex flex-wrap items-baseline gap-x-2 text-[color:var(--cl-muted-foreground)]"
            >
              <span className="break-all text-[color:var(--cl-foreground)]">{entry.name}</span>
              <span data-bytes={entry.bytes}>{entry.bytes} bytes</span>
              <span data-redactions={entry.redactions}>{entry.redactions} redacted</span>
              {entry.truncated ? <span>newest part only</span> : null}
            </div>
          ))}
          {preview.zip.note ? <p className="m-0">{preview.zip.note}</p> : null}
        </div>
      ) : null}
      {shot ? (
        <img src={`data:image/jpeg;base64,${shot.base64}`} alt="Métis window" width={shot.width} height={shot.height} />
      ) : null}
      <p>{preview.totalBytes} bytes</p>
    </div>
  )
}
