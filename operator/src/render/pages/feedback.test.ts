import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../src/test-helpers/module-source'
import { FEEDBACK_CSS } from '../../spa/css-feedback'
import { shell } from '../shell'
import { renderFeedbackDetail, renderFeedbackPage, type FeedbackDetail, type FeedbackListItem } from './feedback'

const NOW = 1_800_000_000_000
const ID = '11111111-1111-4111-8111-000000000031'
const ctx = { now: NOW, theme: 'light' as const }

const item: FeedbackListItem = {
  id: ID,
  kind: 'bug',
  appVersion: '2.20.0',
  platform: 'darwin',
  arch: 'arm64',
  osVersion: '15.0',
  receivedAt: NOW - 7_200_000,
  status: 'new',
  severity: null,
  title: null
}

const detail: FeedbackDetail = {
  ...item,
  text: 'The overlay froze after a click.',
  crash: { prevShutdown: 'unclean', earlyDeath: false, consecutive: 0, crashLogs: 1, dumps: [] },
  diagnostics: {
    files: [
      { name: 'app.log', sha256: 'ab'.repeat(32), redactions: 0, text: 'boot-sequence-line' },
      { name: 'crash.log', sha256: 'cd'.repeat(32), redactions: 0, text: 'crash-sequence-line' }
    ]
  },
  hasScreenshot: true,
  ownerNote: null,
  decidedAt: null,
  ticketId: null,
  ticketUrl: null
}

describe('feedback console', () => {
  it('lists the report and renders validate and reject, with no ticket control', () => {
    const html = renderFeedbackPage({ now: NOW, status: 'new', newCount: 2, reports: [item] })
    expect(html).toContain('data-page-feedback')
    expect(html).toContain('bug')
    expect(html).toContain('2.20.0')
    expect(html).toContain('darwin')
    expect(html).toContain('2h')
    expect(html).toContain('>new<')
    expect(html).toContain('data-feedback-filter')
    expect(html).toContain('value="new" selected')
    expect(html).not.toContain('data-feedback-validate')
    expect(html.toLowerCase()).not.toContain('create ticket')
    const drawer = renderFeedbackDetail(detail)
    expect(drawer).toContain('data-feedback-title')
    expect(drawer).toContain('data-feedback-note')
    expect(drawer).toContain('data-feedback-severity')
    expect(drawer).toContain('Validate')
    expect(drawer).toContain('Reject')
    expect(drawer.match(/<details/g)).toHaveLength(2)
    expect(drawer).toContain('<summary>app.log</summary>')
    expect(drawer).toContain('<summary>crash.log</summary>')
    expect(drawer).toContain('boot-sequence-line')
    expect(drawer).toContain('crash-sequence-line')
    expect(drawer).not.toContain('ab'.repeat(32))
    expect(drawer).toContain('unclean')
    expect(drawer).toContain('data-feedback-shot')
    expect(drawer).not.toMatch(/\ssrc=/)
    expect(drawer).toContain('data-feedback-validate')
    expect(drawer).toContain('data-feedback-reject')
    expect(drawer.toLowerCase()).not.toContain('create ticket')
    expect(html).toContain('data-feedback-error')
    expect(html).toContain('role="alert"')
    expect(FEEDBACK_CSS).toContain('[data-feedback-error]:empty')
  })

  it('shows the feedback nav only to the owner, with a badge of new reports', () => {
    const owner = shell(ctx, {
      page: 'feedback',
      title: 'Feedback',
      live: 0,
      email: 'owner@example.test',
      bodyHtml: '',
      owner: true,
      feedbackNew: 2
    })
    expect(owner).toContain('data-nav="feedback" href="#feedback" aria-current="page"')
    expect(owner).toContain('data-badge="feedback"')
    expect(owner).toContain('>2<')
    expect(owner.toLowerCase()).not.toContain('create ticket')
    const quiet = shell(ctx, {
      page: 'overview',
      title: 'Overview',
      live: 0,
      email: 'owner@example.test',
      bodyHtml: '',
      owner: true,
      feedbackNew: 0
    })
    expect(quiet).toContain('data-nav="feedback"')
    expect(quiet).not.toContain('data-badge="feedback"')
    const admin = shell(ctx, {
      page: 'overview',
      title: 'Overview',
      live: 0,
      email: 'admin@example.test',
      bodyHtml: '',
      owner: false,
      feedbackNew: 4
    })
    expect(admin).not.toContain('data-nav="feedback"')
  })

  it('shows the work-item draft and withholds send until tokens are configured', () => {
    const validated: FeedbackDetail = {
      ...detail,
      status: 'validated',
      title: 'Overlay freeze',
      severity: 2,
      ticketingConfigured: false
    }
    const withheld = renderFeedbackDetail(validated)
    expect(withheld).toContain('app.log')
    expect(withheld).toContain('boot-sequence-line')
    expect(withheld.toLowerCase()).toContain('not configured')
    expect(withheld.toLowerCase()).not.toContain('create ticket')
    expect(withheld).not.toContain('device-')
    const ready = renderFeedbackDetail({ ...validated, ticketingConfigured: true })
    expect(ready).toContain('data-feedback-ticket-create')
    expect(ready).toContain('Create ticket')
    expect(ready).toContain('<summary>app.log</summary>')
    expect(ready).toContain('boot-sequence-line')
    expect(ready.toLowerCase()).not.toContain('not configured')
  })

  it('links only an https dev.azure.com work item, with no userinfo', () => {
    const safe = 'https://dev.azure.com/FictitiousOrg/FictitiousProject/_workitems/edit/42'
    const linked = renderFeedbackDetail({ ...detail, status: 'ticketed', ticketId: 42, ticketUrl: safe })
    expect(linked).toContain(`href="${safe}"`)
    expect(linked.toLowerCase()).not.toContain('create ticket')
    const hostile = renderFeedbackDetail({
      ...detail,
      status: 'ticketed',
      ticketId: 42,
      ticketUrl: 'https://user:secret@dev.azure.com/FictitiousOrg/proj/_workitems/edit/42'
    })
    expect(hostile).not.toContain('user:secret')
    expect(hostile).not.toContain('dev.azure.com')
  })

  it('registers the page title, the client boot hook, and the feedback stylesheet', () => {
    const router = readModuleSource(__dirname, '../../../client/router')
    const main = readModuleSource(__dirname, '../../../client/main')
    const css = readModuleSource(__dirname, '../../spa/css')
    expect(router.text).toContain("feedback: 'Feedback'")
    expect(main.text).toContain('initFeedback')
    expect(css.text).toContain('FEEDBACK_CSS')
  })
})
