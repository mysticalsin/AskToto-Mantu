/**
 * Owner feedback inbox. The page lists metadata. The drawer is filled when a row is opened.
 * There is no ticket control here; that arrives with the ticket brief.
 */
import { esc } from '../index'
import { relativeTime } from '../primitives'

export interface FeedbackListItem {
  id: string
  kind: string
  appVersion: string
  platform: string
  arch: string
  osVersion: string
  receivedAt: number
  status: string
  severity: number | null
  title: string | null
}

export interface FeedbackDetail extends FeedbackListItem {
  text: string
  crash: {
    prevShutdown: string
    earlyDeath: boolean
    consecutive: number
    crashLogs: number
    dumps: unknown[]
  } | null
  diagnostics: { files: Array<{ name: string; sha256: string; redactions: number; text: string }> } | string | null
  hasScreenshot: boolean
  ownerNote: string | null
  decidedAt: number | null
  ticketId: number | null
  ticketUrl: string | null
}

const FILTERS = ['new', 'validated', 'rejected', 'ticketed', 'all'] as const

export function renderFeedbackRows(reports: FeedbackListItem[], now: number): string {
  return reports
    .map((item) => {
      const title = item.title ? `<span>${esc(item.title)}</span>` : ''
      return `<li><button type="button" class="fb-row" data-feedback-open="${esc(item.id)}">
        <span>${esc(item.kind)}</span>
        <span>${esc(item.appVersion)}</span>
        <span>${esc(item.platform)}</span>
        <span>${esc(relativeTime(item.receivedAt, now))}</span>
        <span>${esc(item.status)}</span>
        ${title}
      </button></li>`
    })
    .join('')
}

function statusFilter(status: string): string {
  const current = (FILTERS as readonly string[]).includes(status) ? status : 'new'
  const options = FILTERS.map((name) => {
    const selected = name === current ? ' selected' : ''
    return `<option value="${name}"${selected}>${name}</option>`
  }).join('')
  return `<label>Status <select data-feedback-filter>${options}</select></label>`
}

export function renderFeedbackPage(input: {
  now: number
  status: string
  newCount: number
  reports: FeedbackListItem[]
}): string {
  const rows = renderFeedbackRows(input.reports, input.now)
  return `<section data-page-feedback>
    <header>
      <h2>Feedback</h2>
      <span data-feedback-new>${input.newCount}</span>
      ${statusFilter(input.status)}
    </header>
    <ul class="fb-list" data-feedback-status="${esc(input.status)}">${rows}</ul>
    <p data-feedback-error role="alert"></p>
    <div class="fb-drawer" data-feedback-drawer></div>
  </section>`
}

export function renderFeedbackDetail(detail: FeedbackDetail): string {
  const crash = detail.crash ? `<p>Previous shutdown: ${esc(detail.crash.prevShutdown)}</p>` : ''
  const diagnostics = diagnosticFiles(detail.diagnostics)
  const shot = detail.hasScreenshot
    ? `<img alt="" data-feedback-shot data-src="/v1/admin/feedback/${esc(detail.id)}/screenshot">`
    : ''
  const note = detail.ownerNote ? `<p>${esc(detail.ownerNote)}</p>` : ''
  return `<article data-feedback-detail="${esc(detail.id)}">
    <h3>${esc(detail.kind)}</h3>
    <p>${esc(detail.text)}</p>
    ${crash}
    ${diagnostics}
    ${shot}
    ${note}
    <div class="fb-actions">
      <label>Title <input data-feedback-title type="text" maxlength="200"></label>
      <label>Note <input data-feedback-note type="text" maxlength="500"></label>
      <label>Severity
        <select data-feedback-severity>
          <option value="1">1</option>
          <option value="2" selected>2</option>
          <option value="3">3</option>
          <option value="4">4</option>
        </select>
      </label>
      <button type="button" data-feedback-validate>Validate</button>
      <button type="button" data-feedback-reject>Reject</button>
    </div>
  </article>`
}

function diagnosticFiles(diagnostics: FeedbackDetail['diagnostics']): string {
  if (!diagnostics) return ''
  if (typeof diagnostics === 'string') {
    return `<details><summary>Diagnostics</summary><pre>${esc(diagnostics)}</pre></details>`
  }
  return diagnostics.files
    .map((file) => `<details><summary>${esc(file.name)}</summary><pre>${esc(file.text)}</pre></details>`)
    .join('')
}
