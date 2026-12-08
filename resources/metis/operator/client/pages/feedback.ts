/**
 * Owner inbox mount. A 200 from the owner list adds the nav entry and a hidden page.
 * A refusal adds nothing. Validate and reject post the decision, then refresh the list.
 * Create ticket posts only from that button, and a second click waits for the first.
 */
import { api } from '../api'
import {
  renderFeedbackDetail,
  renderFeedbackPage,
  renderFeedbackRows,
  type FeedbackDetail,
  type FeedbackListItem
} from '../../src/render/pages/feedback'

export interface FeedbackEl {
  className: string
  hidden: boolean
  innerHTML: string
  attrs: Record<string, string>
  children: FeedbackEl[]
  setAttribute(name: string, value: string): void
  getAttribute(name: string): string | null
  removeAttribute(name: string): void
  insertAdjacentHTML(position: string, html: string): void
  appendChild(child: FeedbackEl): void
  querySelector(sel: string): FeedbackEl | null
  querySelectorAll(sel?: string): FeedbackEl[]
  matches(sel: string): boolean
  addEventListener(type?: string, fn?: (event: unknown) => void): void
}

export interface FeedbackHost {
  querySelector(sel: string): FeedbackEl | null
  createElement(tag: string): FeedbackEl
}

interface Clickable {
  getAttribute(name: string): string | null
}

type FeedbackResponse = { ok: boolean; status: number; json(): Promise<unknown> }
type FeedbackFetch = (input: string, init?: RequestInit) => Promise<FeedbackResponse>

interface ListBody {
  ok?: boolean
  status?: string
  newCount?: number
  reports?: FeedbackListItem[]
  error?: unknown
}

export interface FeedbackDecisionBody {
  action: 'validate' | 'reject'
  severity?: number
  title?: string | null
  note: string | null
}

export function feedbackDecisionBody(
  validate: boolean,
  severity: number,
  title: string,
  note: string
): FeedbackDecisionBody {
  const cleanNote = note.trim() ? note.trim() : null
  if (!validate) return { action: 'reject', note: cleanNote }
  const rank = Number.isInteger(severity) && severity >= 1 && severity <= 4 ? severity : 2
  const cleanTitle = title.trim() ? title.trim() : null
  return { action: 'validate', severity: rank, title: cleanTitle, note: cleanNote }
}

export async function mountFeedbackInbox(doc: FeedbackHost, fetchImpl: FeedbackFetch): Promise<boolean> {
  if (typeof doc.querySelector !== 'function') return false
  const nav = doc.querySelector('#rail-nav')
  const main = doc.querySelector('.main')
  if (!nav || !main) return false
  const res = await fetchImpl('/v1/admin/feedback.json', {
    credentials: 'include',
    headers: { accept: 'application/json' }
  })
  if (!res || res.ok !== true) return false
  const body = (await res.json()) as ListBody
  if (body.ok !== true || !Array.isArray(body.reports)) return false
  const count = typeof body.newCount === 'number' ? body.newCount : 0
  if (!doc.querySelector('[data-nav="feedback"]')) nav.insertAdjacentHTML('beforeend', feedbackNav(count))
  if (doc.querySelector('[data-page="feedback"]')) {
    revealInbox()
    return true
  }
  const section = doc.createElement('section')
  section.className = 'page'
  section.hidden = true
  section.setAttribute('data-page', 'feedback')
  section.innerHTML = renderFeedbackPage({
    now: Date.now(),
    status: typeof body.status === 'string' ? body.status : 'new',
    newCount: count,
    reports: body.reports
  })
  section.addEventListener('click', (event) => onInboxClick(section, nav, event))
  section.addEventListener('change', (event) => onInboxFilter(section, nav, event))
  main.appendChild(section)
  revealInbox()
  return true
}

export function initFeedback(): void {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return
  if (document.body?.dataset?.role === 'viewer') return
  const load = (input: string, init?: RequestInit) => fetch(input, init)
  void mountFeedbackInbox(document as unknown as FeedbackHost, load).catch(() => undefined)
}

function feedbackNav(count: number): string {
  const badge = count > 0 ? `<span class="nav-count" data-badge="feedback">${count}</span>` : ''
  return (
    '<a class="nav-item" data-nav="feedback" href="#feedback" aria-current="false">' +
    `<span class="nav-label">Feedback</span>${badge}</a>`
  )
}

async function onInboxClick(section: FeedbackEl, nav: FeedbackEl, event: unknown): Promise<void> {
  const raw = event as { target?: { closest?: (sel: string) => Clickable | null } }
  const target = raw.target
  const open = target?.closest?.('[data-feedback-open]')?.getAttribute('data-feedback-open')
  if (open) {
    section.setAttribute('data-open-id', open)
    const detail = (await api(`/v1/admin/feedback/${encodeURIComponent(open)}.json`)) as { report?: FeedbackDetail }
    const drawer = findDrawer(section)
    if (drawer && detail?.report) {
      drawer.innerHTML = renderFeedbackDetail(detail.report)
      armShot(drawer)
    }
    return
  }
  const ticket = target?.closest?.('[data-feedback-ticket-create]')
  if (ticket) {
    await submitTicket(section)
    return
  }
  const decision = target?.closest?.('[data-feedback-validate], [data-feedback-reject]')
  if (!decision) return
  const id = section.getAttribute('data-open-id')
  if (!id) return
  const validate = decision.getAttribute('data-feedback-validate') !== null
  const payload = feedbackDecisionBody(
    validate,
    severityOf(section),
    fieldText(section, '[data-feedback-title]'),
    fieldText(section, '[data-feedback-note]')
  )
  const decided = (await api(`/v1/admin/feedback/${encodeURIComponent(id)}/decision`, payload)) as {
    ok?: boolean
    error?: unknown
  }
  if (decided?.ok !== true) {
    showDecisionError(section, decided?.error)
    return
  }
  clearDecisionError(section)
  const status = filterValue(section)
  const body = await readList(status)
  if (!paintInbox(section, nav, status, body)) {
    showDecisionError(section, body.error)
    return
  }
  if (!body.reports?.some((item) => item.id === id)) closeDrawer(section)
}

async function onInboxFilter(section: FeedbackEl, nav: FeedbackEl, event: unknown): Promise<void> {
  const raw = event as { target?: { getAttribute?: (name: string) => string | null; value?: string } }
  const target = raw.target
  if (!target?.getAttribute || target.getAttribute('data-feedback-filter') === null) return
  const status = target.value || 'new'
  paintInbox(section, nav, status, await readList(status))
}

async function readList(status: string): Promise<ListBody> {
  return (await api(`/v1/admin/feedback.json?status=${encodeURIComponent(status)}`)) as ListBody
}

function paintInbox(section: FeedbackEl, nav: FeedbackEl, status: string, body: ListBody): boolean {
  if (body.ok !== true || !Array.isArray(body.reports)) return false
  const list = section.querySelector('.fb-list')
  if (list) {
    list.setAttribute('data-feedback-status', status)
    list.innerHTML = renderFeedbackRows(body.reports, Date.now())
  }
  if (typeof body.newCount === 'number') paintNewCount(section, nav, body.newCount)
  return true
}

function paintNewCount(section: FeedbackEl, nav: FeedbackEl, count: number): void {
  const shown = section.querySelector('[data-feedback-new]')
  if (shown) shown.innerHTML = String(count)
  const badge = nav.querySelector('[data-badge="feedback"]')
  if (!badge) return
  badge.innerHTML = count > 0 ? String(count) : ''
  badge.hidden = count <= 0
}

function closeDrawer(section: FeedbackEl): void {
  const drawer = findDrawer(section)
  if (drawer) drawer.innerHTML = ''
  section.removeAttribute('data-open-id')
}

function filterValue(section: FeedbackEl): string {
  const node = section.querySelector('[data-feedback-filter]') as { value?: string } | null
  return node?.value || 'new'
}

function showDecisionError(section: FeedbackEl, error: unknown): void {
  const node = section.querySelector('[data-feedback-error]')
  if (!node) return
  const text = typeof error === 'string' && error.trim() ? error.trim() : 'Decision failed'
  node.innerHTML = escapeHtml(text)
}

function clearDecisionError(section: FeedbackEl): void {
  const node = section.querySelector('[data-feedback-error]')
  if (node) node.innerHTML = ''
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => {
    if (ch === '&') return '&amp;'
    if (ch === '<') return '&lt;'
    if (ch === '>') return '&gt;'
    return '&quot;'
  })
}

function fieldText(section: FeedbackEl, sel: string): string {
  const node = section.querySelector(sel) as { value?: string } | null
  return node?.value ?? ''
}

function revealInbox(): void {
  const route = (globalThis as { route?: (to?: string) => void }).route
  if (typeof route === 'function') route()
}

let ticketBusy = false

async function submitTicket(section: FeedbackEl): Promise<void> {
  if (ticketBusy || section.getAttribute('data-ticket-busy') === '1') return
  const id = section.getAttribute('data-open-id')
  if (!id || !drawerOffersCreate(section)) return
  ticketBusy = true
  section.setAttribute('data-ticket-busy', '1')
  try {
    await Promise.resolve()
    const created = (await api(
      `/v1/admin/feedback/${encodeURIComponent(id)}/ticket`,
      feedbackTicketBody(section)
    )) as { ok?: boolean; error?: unknown }
    if (created?.ok !== true) {
      showDecisionError(section, created?.error)
      return
    }
    clearDecisionError(section)
    const detail = (await api(`/v1/admin/feedback/${encodeURIComponent(id)}.json`)) as {
      report?: FeedbackDetail
    }
    const drawer = findDrawer(section)
    if (drawer && detail?.report) {
      drawer.innerHTML = renderFeedbackDetail(detail.report)
      armShot(drawer)
      return
    }
    showDecisionError(section, 'The work item was created, but the report could not be shown.')
  } finally {
    ticketBusy = false
    section.removeAttribute('data-ticket-busy')
  }
}

function drawerOffersCreate(section: FeedbackEl): boolean {
  const drawer = findDrawer(section)
  return Boolean(drawer?.innerHTML.includes('data-feedback-ticket-create'))
}

function flagOf(section: FeedbackEl, sel: string, fallback: boolean): boolean {
  const node = section.querySelector(sel) as { checked?: boolean } | null
  return typeof node?.checked === 'boolean' ? node.checked : fallback
}

function feedbackTicketBody(section: FeedbackEl): {
  type: 'bug' | 'feature'
  title: string
  description: string
  severity: number
  includeLogs: boolean
  includeScreenshot: boolean
  factory: boolean
} {
  const typeNode = section.querySelector('[data-feedback-ticket-type]') as { value?: string } | null
  const type = typeNode?.value === 'feature' ? 'feature' : 'bug'
  const title = fieldText(section, '[data-feedback-ticket-title]').trim().slice(0, 200) || 'Feedback'
  const written = fieldText(section, '[data-feedback-ticket-description]').trim().slice(0, 4000)
  const rank = Number((section.querySelector('[data-feedback-ticket-severity]') as { value?: string } | null)?.value)
  const severity = Number.isInteger(rank) && rank >= 1 && rank <= 4 ? rank : severityOf(section)
  return {
    type,
    title,
    description: written || title,
    severity,
    includeLogs: flagOf(section, '[data-feedback-ticket-logs]', true),
    includeScreenshot: flagOf(section, '[data-feedback-ticket-shot]', false),
    factory: flagOf(section, '[data-feedback-ticket-factory]', true)
  }
}

function severityOf(section: FeedbackEl): number {
  const node = section.querySelector('[data-feedback-severity]') as { value?: string } | null
  const n = Number(node?.value)
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : 2
}

function findDrawer(section: FeedbackEl): FeedbackEl | null {
  return section.querySelector('[data-feedback-drawer]')
}

function armShot(drawer: FeedbackEl): void {
  const shot = drawer.querySelector('[data-feedback-shot]')
  const from = shot?.getAttribute('data-src')
  if (shot && from) shot.setAttribute('src', from)
}
