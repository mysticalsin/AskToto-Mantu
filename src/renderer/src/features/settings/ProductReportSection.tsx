import { useState } from 'react'
import { Bug } from 'lucide-react'
import appPackage from '../../../../../package.json'
import {
  canSendReport,
  operatorReportIntakeUrl,
  sendProductReport,
  type ProductReportKind
} from '@shared/product-report'
import { Section } from '../../ui/Section'
import { ctl } from '../../ui/ctl'
import { primaryBtnStyle } from './ProductConnections'

function intakeUrl(operatorUrl: string | undefined): string {
  return operatorReportIntakeUrl(operatorUrl)
}

function diagnostic() {
  return {
    version: appPackage.version,
    os: typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent,
    lines: [] as string[]
  }
}

/** Settings → About. One compact report form. Success is shown only after intake accepts it. */
export function ProductReportSection({ operatorUrl }: { operatorUrl?: string }): JSX.Element {
  const [kind, setKind] = useState<ProductReportKind>('bug')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [note, setNote] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const ready = canSendReport({ title, body })

  const send = async (): Promise<void> => {
    if (!ready || sending) return
    setSending(true)
    setStatus(null)
    try {
      const result = await sendProductReport(
        {
          kind,
          title,
          body,
          note,
          diagnostic: kind === 'bug' ? diagnostic() : undefined
        },
        { intakeUrl: intakeUrl(operatorUrl) }
      )
      setStatus(result.ok && result.sent ? 'Sent.' : 'Not sent.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="text-left">
      <Section
        title="Report a problem or idea"
        desc="A bug includes a short diagnostic. A feature request does not."
        icon={Bug}
      >
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">
            <label className="flex items-center gap-1.5 text-[12px] text-[color:var(--cl-foreground)]">
              <input type="radio" name="product-report-kind" checked={kind === 'bug'} onChange={() => setKind('bug')} />
              Bug
            </label>
            <label className="flex items-center gap-1.5 text-[12px] text-[color:var(--cl-foreground)]">
              <input
                type="radio"
                name="product-report-kind"
                checked={kind === 'feature'}
                onChange={() => setKind('feature')}
              />
              Feature request
            </label>
          </div>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Short title"
            className={'w-full ' + ctl}
            aria-label="Title"
          />
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={kind === 'bug' ? 'What happened' : 'What you want'}
            rows={3}
            className={'w-full ' + ctl}
            aria-label={kind === 'bug' ? 'What happened' : 'What you want'}
          />
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Optional note"
            className={'w-full ' + ctl}
            aria-label="Optional note"
          />
          <button
            type="button"
            onClick={() => void send()}
            disabled={!ready || sending}
            className={primaryBtnStyle + ' w-fit'}
          >
            {sending ? 'Sending…' : 'Send'}
          </button>
          {status ? (
            <p role="status" className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">
              {status}
            </p>
          ) : null}
        </div>
      </Section>
    </div>
  )
}
