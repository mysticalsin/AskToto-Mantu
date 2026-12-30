import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FEEDBACK_TEXT_MAX_CHARS } from '@shared/feedback-contract'
import type { FeedbackPreview } from '@shared/feedback-ipc'
import { mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { NavigationGuardService } from '../../lib/navigation-guard'
import { provisionalOnboardingSettings } from '../../lib/onboarding-boot'
import { AboutTab } from '../settings/AboutTab'
import {
  SettingsReportHeaderButton,
  SettingsReportModal,
  SettingsReportSidebarFooter
} from '../settings/SettingsReportModal'
import { Settings } from '../settings/SettingsRoot'
import { SettingsSidebar } from '../settings/SettingsSidebar'
import {
  FeedbackOpenBridge,
  ReporterForm,
  clearReporterRequest,
  requestReporter,
  subscribeReporterRequest
} from './ReporterForm'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

vi.mock('../settings/DiagnosticsSection', () => ({ DiagnosticsSection: () => null }))
vi.mock('../settings/SupportBundleSection', () => ({
  UpdatesSection: () => null,
  SupportBundleSection: () => null
}))

const DRAFT = '11111111-1111-4111-8111-111111111111'
const TOKEN = 'sk-abcdefghijklmnopqrstuvwxyz1234'
const KEYS: Array<(event: KeyboardEvent) => void> = []

function press(view: ReturnType<typeof mountComponent>, label: string): void {
  const button = view.one((el) => el.type === 'button' && textOf(el) === label, label)
  button.props.onClick?.({ preventDefault() {}, stopPropagation() {} })
}

/** The settings switch row with this name: it draws on and off, and its label is the switch's spoken name. */
function switched(view: ReturnType<typeof mountComponent>, label: string): El {
  return view.one((el) => el.type === ToggleRow && el.props.label === label, label)
}

function previewOf(): FeedbackPreview {
  return {
    sha256: 'ab',
    bytes: 4,
    kind: 'bug',
    text: 'line [redacted key]',
    files: [{ name: 'app.log', bytes: 18, sha256: 'cd', redactions: 1, text: 'boot [redacted key]' }],
    screenshot: null,
    totalBytes: 22,
    limitNote: null
  }
}

describe('ReporterForm', () => {
  const begin = vi.fn()
  const preview = vi.fn()
  const send = vi.fn()
  const save = vi.fn()
  const cancel = vi.fn()

  beforeEach(() => {
    begin.mockReset()
    preview.mockReset()
    send.mockReset()
    save.mockReset()
    cancel.mockReset()
    KEYS.length = 0
    clearReporterRequest()
    begin.mockResolvedValue({ ok: true, draftId: DRAFT, availability: { transport: 'operator' } })
    preview.mockResolvedValue({ ok: true, ...previewOf() })
    send.mockResolvedValue({ ok: true, status: 'sent' })
    save.mockResolvedValue({ ok: true, status: 'saved' })
    cancel.mockResolvedValue({ ok: true, status: 'cancelled' })
    vi.stubGlobal('window', {
      toto: {
        feedbackBegin: begin,
        feedbackPreview: preview,
        feedbackSend: send,
        feedbackSave: save,
        feedbackCancel: cancel
      },
      addEventListener(type: string, fn: (event: KeyboardEvent) => void) {
        if (type === 'keydown') KEYS.push(fn)
      },
      removeEventListener(type: string, fn: (event: KeyboardEvent) => void) {
        if (type !== 'keydown') return
        const at = KEYS.indexOf(fn)
        if (at >= 0) KEYS.splice(at, 1)
      }
    })
  })

  afterEach(() => {
    clearReporterRequest()
    vi.unstubAllGlobals()
  })

  async function form(kind: 'bug' | 'feature' | 'feedback' | 'crash' = 'bug') {
    const onCancel = vi.fn()
    const view = mountComponent(ReporterForm, { initialKind: kind, onCancel })
    expect(view.text()).toBe('')
    await view.settle()
    return { view, onCancel }
  }

  async function type(view: ReturnType<typeof mountComponent>, value: string): Promise<void> {
    const box = view.one((el) => el.type === 'textarea', 'text')
    box.props.onChange?.({ target: { value } })
    await view.settle()
  }

  it('stays blank until begin settles, then Problem includes logs and not a screenshot', async () => {
    const { view } = await form('bug')
    expect(view.text()).toContain('Problem')
    expect(switched(view, 'Include logs').props.on).toBe(true)
    expect(switched(view, 'Include a screenshot of the Métis window').props.on).toBe(false)
    expect(view.one((el) => textOf(el) === 'Send', 'send').props.disabled).toBe(true)
    view.unmount()
  })

  it('keeps logs on by default across Problem, Idea, Feedback, and crash segments', async () => {
    const idea = await form('feature')
    expect(switched(idea.view, 'Include logs').props.on).toBe(true)
    expect(idea.view.text()).toContain('twalteur@amaris.com')
    expect(idea.view.text()).toContain('tberbessou@mantu.com')
    press(idea.view, 'Feedback')
    await idea.view.settle()
    expect(switched(idea.view, 'Include logs').props.on).toBe(true)
    switched(idea.view, 'Include logs').props.onChange(false)
    await idea.view.settle()
    expect(switched(idea.view, 'Include logs').props.on).toBe(false)
    idea.view.unmount()
    const crash = await form('crash')
    expect(switched(crash.view, 'Include logs').props.on).toBe(true)
    expect(switched(crash.view, 'Include a screenshot of the Métis window').props.on).toBe(false)
    crash.view.unmount()
  })

  it('refuses empty, whitespace, and over-long text, and sends only the draft fields on click', async () => {
    const { view } = await form('bug')
    await type(view, '   ')
    expect(view.one((el) => textOf(el) === 'Send', 'send').props.disabled).toBe(true)
    press(view, 'Send')
    await view.settle()
    expect(send).not.toHaveBeenCalled()
    await type(view, 'x'.repeat(FEEDBACK_TEXT_MAX_CHARS + 1))
    expect(view.one((el) => textOf(el) === 'Send', 'send').props.disabled).toBe(true)
    await type(view, `failed ${TOKEN}`)
    press(view, 'Preview')
    await view.settle()
    expect(send).not.toHaveBeenCalled()
    const shown = view.one((el) => el.props['data-preview'] === 'feedback', 'preview')
    expect(textOf(shown)).toContain('app.log')
    expect(textOf(shown)).toContain('boot [redacted key]')
    expect(textOf(shown)).toContain('1 redacted')
    expect(textOf(shown)).not.toContain(TOKEN)
    press(view, 'Send')
    await view.settle()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[0]).toEqual({
      draftId: DRAFT,
      kind: 'bug',
      text: `failed ${TOKEN}`,
      includeLogs: true,
      includeScreenshot: false
    })
    expect(JSON.stringify(send.mock.calls[0]?.[0])).not.toContain('app.log')
    view.unmount()
    expect(cancel).not.toHaveBeenCalled()
  })

  it('does not send when the preview fails, times out, or returns no files', async () => {
    const { view } = await form('bug')
    await type(view, 'hello')
    preview.mockResolvedValueOnce({ ok: false, error: 'malformed' })
    press(view, 'Preview')
    await view.settle()
    expect(view.text()).toContain('The report could not be sent.')
    expect(send).not.toHaveBeenCalled()
    preview.mockRejectedValueOnce(new Error('timeout'))
    press(view, 'Preview')
    await view.settle()
    expect(send).not.toHaveBeenCalled()
    preview.mockResolvedValueOnce({ ok: true, ...previewOf(), files: [], text: 'hello' })
    press(view, 'Preview')
    await view.settle()
    expect(view.text()).toContain('hello')
    expect(view.text()).not.toContain('app.log')
    view.unmount()
  })

  it('says what the button does on each kind of computer and names nobody', async () => {
    for (const [transport, line] of [
      ['operator', 'Send passes the report to the Operator service of your organisation.'],
      ['email', 'Send opens a mail draft. It goes only when you press Send there.'],
      ['none', 'Save report writes it to a folder you choose. Nothing is sent.']
    ] as const) {
      begin.mockResolvedValue({ ok: true, draftId: DRAFT, availability: { transport } })
      const { view } = await form('bug')
      expect(view.text()).toContain(line)
      expect(view.text()).not.toContain('@')
      view.unmount()
    }
  })

  it('saves instead of sending when transport is not configured', async () => {
    begin.mockResolvedValue({ ok: true, draftId: DRAFT, availability: { transport: 'none' } })
    const { view } = await form('bug')
    expect(view.text()).toContain('Save report…')
    expect(view.text()).not.toContain('Send')
    await type(view, 'keep this')
    press(view, 'Save report…')
    await view.settle()
    expect(save).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
    expect(view.text()).toContain('Saved')
    view.unmount()
  })

  it('cancels the draft on unmount and on Escape, and ignores a second click while sending', async () => {
    const { view, onCancel } = await form('bug')
    await type(view, 'once')
    let release: (value: { ok: true; status: 'sent' }) => void = () => undefined
    send.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve
      })
    )
    press(view, 'Send')
    press(view, 'Send')
    await view.settle()
    expect(send).toHaveBeenCalledTimes(1)
    release({ ok: true, status: 'sent' })
    await view.settle()
    expect(view.text()).toContain('Sent')
    KEYS[0]?.({ key: 'Escape', preventDefault() {}, stopPropagation() {} } as KeyboardEvent)
    expect(onCancel).toHaveBeenCalledTimes(1)
    view.unmount()
    expect(cancel).not.toHaveBeenCalled()
  })

  it('cancels once when the form closes before a send', async () => {
    const { view } = await form('bug')
    view.unmount()
    await view.settle()
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalledWith({ draftId: DRAFT })
    expect(send).not.toHaveBeenCalled()
  })

  it('uses the same labels on darwin and win32 and does not animate when motion is reduced', async () => {
    const previous = Object.getOwnPropertyDescriptor(process, 'platform')
    try {
      for (const platform of ['darwin', 'win32'] as const) {
        Object.defineProperty(process, 'platform', { value: platform, configurable: true })
        const { view } = await form('bug')
        const root = view.one((el) => el.props['data-reporter'] === 'form', 'form')
        expect(String(root.props.className)).toContain('motion-reduce:animate-none')
        expect(view.one((el) => el.type === 'textarea', 'text').props.placeholder).toBe('What happened?')
        view.unmount()
      }
    } finally {
      if (previous) Object.defineProperty(process, 'platform', previous)
    }
  })

  it('opens the report row without a feedback mailto, including a request made on another tab', async () => {
    requestReporter('crash')
    const about = mountComponent(AboutTab, {})
    await about.settle()
    expect(about.text()).toContain('Report a problem or suggest a feature')
    expect(about.text()).not.toContain('Send feedback')
    const forms = about.all().filter((el) => el.type === ReporterForm)
    expect(forms).toHaveLength(1)
    expect(forms[0]?.props.initialKind).toBe('crash')
    about.unmount()
    await about.settle()

    const closed = mountComponent(AboutTab, {})
    await closed.settle()
    expect(closed.all().filter((el) => el.type === ReporterForm)).toHaveLength(0)
    requestReporter('bug')
    await closed.settle()
    expect(closed.all().filter((el) => el.type === ReporterForm)).toHaveLength(1)
    closed.unmount()
  })

  it('opens Settings on About from the tray and does not send', async () => {
    const openSettings = vi.fn()
    let opened: ((hint: { kind?: string }) => void) | null = null
    vi.stubGlobal('window', {
      toto: {
        onFeedbackOpen(cb: (hint: { kind?: string }) => void) {
          opened = cb
          return () => {
            opened = null
          }
        },
        feedbackSend: send
      },
      addEventListener() {},
      removeEventListener() {}
    })
    const view = mountComponent(FeedbackOpenBridge, { openSettings })
    await view.settle()
    opened?.({ kind: 'crash' })
    expect(openSettings).toHaveBeenCalledWith('about')
    expect(send).not.toHaveBeenCalled()
    const about = mountComponent(AboutTab, {})
    await about.settle()
    const forms = about.all().filter((el) => el.type === ReporterForm)
    expect(forms[0]?.props.initialKind).toBe('crash')
    about.unmount()
    view.unmount()
  })

  it('opens the report modal over the current tab when a crash report is requested again', async () => {
    const settings = provisionalOnboardingSettings()
    const view = mountComponent(Settings, {
      settings,
      refreshSettings: async () => undefined,
      patch: async () => settings,
      saveKey: async () => undefined,
      recoverEncryptedProfile: async () => ({ ok: true }),
      clearKey: async () => undefined,
      testKey: async () => ({ ok: true }),
      navigationGuard: new NavigationGuardService(),
      initialTab: 'about',
      onClose: () => undefined
    })
    await view.settle()
    // The sidebar is its own component (specs/006-settings-focus); its props are the interface a click reaches.
    const sidebar = view.one((el) => el.type === SettingsSidebar, 'sidebar')
    sidebar.props.onSelect?.('privacy', 'click')
    await view.settle()
    expect(view.all().some((el) => el.type === AboutTab)).toBe(false)
    requestReporter('crash')
    await view.settle()
    const modals = view.all().filter((el) => el.type === SettingsReportModal)
    expect(modals).toHaveLength(1)
    expect(modals[0]?.props.kind).toBe('crash')
    view.unmount()
  })

  it('opens an inline report modal from header, sidebar, and About button without duplicating ReporterForm on About', async () => {
    const headerView = mountComponent(SettingsReportHeaderButton, { onClick: () => undefined })
    expect(headerView.one((el) => el.type === 'button', 'header btn').props['data-settings-report-issue']).toBe(
      'header'
    )
    expect(headerView.one((el) => el.type === 'button', 'header btn').props['aria-label']).toBe(
      'Report an issue or suggest a feature'
    )
    expect(headerView.text()).toContain('Report issue')
    headerView.unmount()

    const sidebarView = mountComponent(SettingsReportSidebarFooter, { onClick: () => undefined })
    expect(sidebarView.one((el) => el.type === 'button', 'sidebar btn').props['data-settings-report-issue']).toBe(
      'sidebar'
    )
    expect(sidebarView.one((el) => el.type === 'button', 'sidebar btn').props['aria-label']).toBe(
      'Report an issue or suggest a feature'
    )
    expect(sidebarView.text()).toContain('Report issue / idea')
    sidebarView.unmount()

    const settings = provisionalOnboardingSettings()
    const view = mountComponent(Settings, {
      settings,
      refreshSettings: async () => undefined,
      patch: async () => settings,
      saveKey: async () => undefined,
      recoverEncryptedProfile: async () => ({ ok: true }),
      clearKey: async () => undefined,
      testKey: async () => ({ ok: true }),
      navigationGuard: new NavigationGuardService(),
      initialTab: 'personalize',
      onClose: () => undefined
    })
    await view.settle()
    const headerBtn = view.one((el) => el.type === SettingsReportHeaderButton, 'header report button')
    // The sidebar's report button (SettingsReportSidebarFooter, checked above) reaches Settings through onReport.
    const sidebar = view.one((el) => el.type === SettingsSidebar, 'sidebar')
    expect(sidebar.props.onReport).toBeTypeOf('function')

    headerBtn.props.onClick?.()
    await view.settle()
    const modals = view.all().filter((el) => el.type === SettingsReportModal)
    expect(modals).toHaveLength(1)
    expect(modals[0]?.props.kind).toBe('bug')

    modals[0]?.props.onClose?.()
    await view.settle()
    expect(view.all().filter((el) => el.type === SettingsReportModal)).toHaveLength(0)

    view.one((el) => el.type === SettingsSidebar, 'sidebar').props.onSelect?.('about', 'click')
    await view.settle()

    view.one((el) => el.type === SettingsSidebar, 'sidebar on about').props.onReport?.()
    await view.settle()
    expect(view.all().filter((el) => el.type === SettingsReportModal)).toHaveLength(1)
    expect(view.all().filter((el) => el.type === ReporterForm)).toHaveLength(0)
    view.unmount()
  })

  it('keeps a crash request for About when another subscriber is listening', async () => {
    const seen: string[] = []
    const stop = subscribeReporterRequest((kind) => {
      seen.push(kind)
    })
    try {
      requestReporter('crash')
      expect(seen).toEqual(['crash'])
      const about = mountComponent(AboutTab, {})
      await about.settle()
      const forms = about.all().filter((el) => el.type === ReporterForm)
      expect(forms).toHaveLength(1)
      expect(forms[0]?.props.initialKind).toBe('crash')
      about.unmount()
    } finally {
      stop()
    }
  })

  it('hides the form before begin runs again after a dismissed save', async () => {
    const next = '22222222-2222-4222-8222-222222222222'
    const seen: number[] = []
    let mounted: ReturnType<typeof mountComponent> | null = null
    begin.mockImplementation(() => {
      const areas = mounted?.all().filter((el) => el.type === 'textarea').length ?? 0
      seen.push(areas)
      const draftId = seen.length === 1 ? DRAFT : next
      return Promise.resolve({ ok: true, draftId, availability: { transport: 'none' } })
    })
    const onCancel = vi.fn()
    mounted = mountComponent(ReporterForm, { initialKind: 'bug', onCancel })
    await mounted.settle()
    const box = mounted.one((el) => el.type === 'textarea', 'text')
    box.props.onChange?.({ target: { value: 'A note for later.' } })
    await mounted.settle()
    save.mockResolvedValueOnce({ ok: false, status: 'cancelled' })
    press(mounted, 'Save report…')
    await mounted.settle()
    expect(seen).toEqual([0, 0])
    press(mounted, 'Save report…')
    await mounted.settle()
    expect(save.mock.calls.at(-1)?.[0].draftId).toBe(next)
    mounted.unmount()
  })

  it('does not save the dead id when the replacement draft is refused', async () => {
    begin.mockReset()
    begin
      .mockResolvedValueOnce({ ok: true, draftId: DRAFT, availability: { transport: 'none' } })
      .mockResolvedValueOnce({ ok: false })
    const { view } = await form('bug')
    await type(view, 'A note for later.')
    save.mockResolvedValueOnce({ ok: false, status: 'cancelled' })
    press(view, 'Save report…')
    await view.settle()
    expect(begin).toHaveBeenCalledTimes(2)
    expect(view.text()).toContain('The report could not be sent.')
    press(view, 'Save report…')
    await view.settle()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]?.[0].draftId).toBe(DRAFT)
    view.unmount()
  })

  it('starts a new draft when save rejects, and does not show the rejection text', async () => {
    const next = '33333333-3333-4333-8333-333333333333'
    begin.mockReset()
    begin
      .mockResolvedValueOnce({ ok: true, draftId: DRAFT, availability: { transport: 'none' } })
      .mockResolvedValueOnce({ ok: true, draftId: next, availability: { transport: 'none' } })
    const { view } = await form('bug')
    await type(view, 'A note for later.')
    save.mockRejectedValueOnce(new Error('timeout'))
    press(view, 'Save report…')
    await view.settle()
    expect(view.text()).not.toContain('timeout')
    press(view, 'Save report…')
    await view.settle()
    expect(save.mock.calls.at(-1)?.[0].draftId).toBe(next)
    view.unmount()
  })

  it('prefills crash reports automatically, offers 1-click templates, and renders Outlook Web, Mail, and Copy actions after send', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    const crash = await form('crash')
    const crashBox = crash.view.one((el) => el.type === 'textarea', 'crash textarea')
    expect(String(crashBox.props.value)).toContain('before Metis crashed or froze')
    crash.view.unmount()

    const { view } = await form('bug')
    press(view, 'Prefill bug')
    await view.settle()
    const box = view.one((el) => el.type === 'textarea', 'bug textarea')
    expect(String(box.props.value)).toContain('Steps to reproduce:')

    send.mockResolvedValueOnce({
      ok: true,
      status: 'sent',
      ticketId: 'MFB-1234ABCD',
      delivery: 'outlook-desktop-eml',
      attachedLogName: 'Metis-Diagnostics-MFB-1234ABCD.log',
      attachedLogFiles: 3,
      attachedLogBytes: 24576,
      outlookWebUrl: 'https://outlook.office.com/mail/deeplink/compose?to=twalteur%40amaris.com',
      mailtoUrl: 'mailto:twalteur@amaris.com?subject=Ticket',
      copyText: 'To: twalteur@amaris.com\nSubject: Ticket'
    })

    press(view, 'Send')
    await view.settle()
    const receiptEl = view.one((el) => el.props['data-reporter'] === 'sent-receipt', 'sent receipt')
    expect(textOf(receiptEl)).toContain('Ticket MFB-1234ABCD')
    expect(textOf(receiptEl)).toContain('Opened in Outlook with log file attached')
    expect(textOf(receiptEl)).toContain('Metis-Diagnostics-MFB-1234ABCD.log')
    expect(textOf(receiptEl)).toContain('3 files, 24 KB')
    expect(textOf(receiptEl)).toContain('Open in Outlook Web')
    expect(textOf(receiptEl)).toContain('Open in Mail app')
    press(view, 'Copy report')
    await view.settle()
    expect(writeText).toHaveBeenCalledWith('To: twalteur@amaris.com\nSubject: Ticket')
    expect(view.text()).toContain('Copied')
    view.unmount()
  })

  it.each([
    ['outlook-desktop-eml', 'Your report is ready as a mail in Outlook. It is sent only when you press Send there.'],
    ['outlook-web', 'Your report is ready as a mail in Outlook Web. It is sent only when you press Send there.'],
    ['mailto', 'Your report is ready as a mail. It is sent only when you press Send in your mail app.']
  ] as const)('says the report is not sent yet when only a draft was opened (%s)', async (delivery, expected) => {
    send.mockResolvedValueOnce({ ok: true, status: 'sent', ticketId: 'MFB-1234ABCD', delivery })
    const { view } = await form('bug')
    await type(view, 'once')
    press(view, 'Send')
    await view.settle()
    expect(textOf(view.one((el) => el.props['aria-live'] === 'polite', 'result line'))).toBe(expected)
    const receipt = textOf(view.one((el) => el.props['data-reporter'] === 'sent-receipt', 'receipt'))
    expect(receipt).toContain('Not sent yet')
    view.unmount()
  })

  it('keeps Sent for a report Métis delivered itself, and says when it is still waiting', async () => {
    for (const [status, line, card] of [
      ['sent', 'Sent', 'Sent to Operator & local log bundle saved'],
      ['queued', 'Queued; it will send when Métis is online.', 'Waiting to go to Operator & local log bundle saved']
    ] as const) {
      send.mockResolvedValueOnce({ ok: true, status, ticketId: 'MFB-1234ABCD', delivery: 'operator' })
      const { view } = await form('bug')
      await type(view, 'once')
      press(view, 'Send')
      await view.settle()
      expect(textOf(view.one((el) => el.props['aria-live'] === 'polite', 'result line'))).toBe(line)
      expect(textOf(view.one((el) => el.props['data-reporter'] === 'sent-receipt', 'receipt'))).toContain(card)
      view.unmount()
    }
  })

  it('PLATFORM-AC-37: a crash report sends with logs on, previews the zip entries and names the zip in the receipt', async () => {
    preview.mockResolvedValue({
      ok: true,
      ...previewOf(),
      kind: 'crash',
      zip: {
        name: 'diagnostics-MFB-1234ABCD.zip',
        bytes: 4096,
        entries: [
          { name: 'main.log', bytes: 3000, redactions: 4, truncated: false },
          { name: 'README.txt', bytes: 900, redactions: 0, truncated: false }
        ],
        note: null
      }
    })
    const { view } = await form('crash')
    expect(switched(view, 'Include logs').props.on).toBe(true)
    press(view, 'Preview')
    await view.settle()
    const shown = view.one((el) => el.props['data-preview'] === 'feedback', 'preview')
    expect(textOf(shown)).toContain('diagnostics-MFB-1234ABCD.zip')
    expect(textOf(shown)).toContain('main.log')
    expect(textOf(shown)).toContain('4 redacted')

    send.mockResolvedValueOnce({
      ok: true,
      status: 'sent',
      ticketId: 'MFB-1234ABCD',
      delivery: 'outlook-web',
      attachedZipName: 'diagnostics-MFB-1234ABCD.zip',
      attachedZipBytes: 4096,
      outlookWebUrl: 'https://outlook.office.com/mail/deeplink/compose?to=twalteur%40amaris.com'
    })
    press(view, 'Send')
    await view.settle()
    expect(send.mock.calls[0]?.[0]).toMatchObject({ kind: 'crash', includeLogs: true })
    const receiptEl = view.one((el) => el.props['data-reporter'] === 'sent-receipt', 'sent receipt')
    expect(textOf(receiptEl)).toContain('diagnostics-MFB-1234ABCD.zip')
    expect(textOf(receiptEl)).toContain('4 KB')
    view.unmount()
  })
})
