/**
 * Settings page client controller (E12 + O05 Enrolment panel).
 *
 * Hydrates all `operator_settings` fields from `GET /v1/admin/settings.json`, auto-fills sensible
 * default FX rates when switching reporting currency, saves changes via `PATCH /v1/admin/settings.json`
 * with inline status + toast, applies density/reduced-motion attributes immediately, and refreshes
 * Overview and Impact so new EUR/FX/target assumptions appear without reloading.
 */
import type { DashboardPayload } from '../../src/dashboard'
import { DEFAULT_FX_RATES, type OperatorSettingsValue, type SettingsCurrency } from '../../src/routes/settings-store'
import { api } from '../api'
import { currentPage, rerender } from '../main'
import { toast } from '../toasts'

var onceToken = ''

function showOnce(section: HTMLElement, token: string): void {
  var box = section.querySelector<HTMLElement>('[data-enroll-once]')
  var input = section.querySelector<HTMLInputElement>('[data-enroll-once-value]')
  if (!box || !input) return
  input.value = token
  box.hidden = false
}

function applyDisplayPrefs(values: Partial<OperatorSettingsValue>): void {
  if (typeof document === 'undefined' || !document.documentElement) return
  if (values.density === 'compact') document.documentElement.setAttribute('data-density', 'compact')
  else if (values.density === 'comfortable') document.documentElement.removeAttribute('data-density')
  if (values.reducedMotion === 'reduce') document.documentElement.setAttribute('data-reduced-motion', 'reduce')
  else if (values.reducedMotion === 'system') document.documentElement.removeAttribute('data-reduced-motion')
}

function setStatus(section: HTMLElement, key: string, text: string): void {
  var el = section.querySelector<HTMLElement>('[data-settings-status="' + key + '"]')
  if (el) el.textContent = text
}

function populateSettingsForms(section: HTMLElement, s: OperatorSettingsValue): void {
  var setVal = function (selector: string, value: string): void {
    var el = section.querySelector<HTMLInputElement | HTMLSelectElement>(selector)
    if (el) el.value = value
  }
  setVal('[data-settings-value-form] select[name="currency"]', s.currency)
  setVal('[data-settings-value-form] input[name="usdToCurrencyRate"]', String(s.usdToCurrencyRate))
  setVal('[data-settings-value-form] input[name="hourlyRate"]', s.hourlyRate != null ? String(s.hourlyRate) : '')
  setVal('[data-settings-value-form] input[name="replacedToolName"]', s.replacedToolName || '')
  setVal(
    '[data-settings-value-form] input[name="replacedToolMonthlyPerSeat"]',
    s.replacedToolMonthlyPerSeat != null ? String(s.replacedToolMonthlyPerSeat) : ''
  )
  setVal('[data-settings-targets-form] input[name="targetAdoptionPct"]', String(s.targetAdoptionPct))
  setVal('[data-settings-targets-form] input[name="targetHabitualPct"]', String(s.targetHabitualPct))
  setVal('[data-settings-targets-form] input[name="dormantThresholdDays"]', String(s.dormantThresholdDays))
  setVal(
    '[data-settings-budget-form] input[name="dailyTokenBudgetPerSeat"]',
    s.dailyTokenBudgetPerSeat != null ? String(s.dailyTokenBudgetPerSeat) : ''
  )
  setVal('[data-settings-display-form] select[name="density"]', s.density)
  setVal('[data-settings-display-form] select[name="reducedMotion"]', s.reducedMotion)
  applyDisplayPrefs(s)
}

async function patchSettings(
  section: HTMLElement,
  statusKey: string,
  payload: Record<string, unknown>,
  successMsg: string
): Promise<void> {
  setStatus(section, statusKey, 'Saving...')
  var res = (await api('/v1/admin/settings.json', payload, 'PATCH')) as {
    ok?: boolean
    settings?: OperatorSettingsValue
    error?: string
  }
  if (res && res.ok && res.settings) {
    populateSettingsForms(section, res.settings)
    setStatus(section, statusKey, 'Saved.')
    toast({ kind: 'ok', text: successMsg })
    // Refresh Impact and Overview in the background so EUR/FX/targets propagate immediately.
    void rerender('impact')
    void rerender('overview')
  } else {
    var err = (res && res.error) || 'Could not save settings.'
    setStatus(section, statusKey, err)
    toast({ kind: 'error', text: err })
  }
}

export function initSettings(section: HTMLElement, data: DashboardPayload | null): void {
  void data

  // Hydrate full operator_settings from API (includes owner budget & display prefs)
  var root = section.querySelector<HTMLElement>('[data-settings-root]')
  if (root && !root.dataset.settingsHydrated) {
    root.dataset.settingsHydrated = '1'
    void api('/v1/admin/settings.json').then(function (res: unknown) {
      var body = res as { ok?: boolean; settings?: OperatorSettingsValue } | null
      if (body && body.ok && body.settings) {
        populateSettingsForms(section, body.settings)
      }
    })
  }

  // 1. Currency & Value Assumptions form (auto-fills sensible FX default on currency change)
  var valueForm = section.querySelector<HTMLFormElement>('[data-settings-value-form]')
  if (valueForm && !valueForm.dataset.setBound) {
    valueForm.dataset.setBound = '1'
    var curSel = valueForm.querySelector<HTMLSelectElement>('[data-settings-currency]')
    var fxInput = valueForm.querySelector<HTMLInputElement>('[data-settings-fx]')
    if (curSel && fxInput) {
      curSel.addEventListener('change', function () {
        var code = curSel!.value as SettingsCurrency
        var suggested = DEFAULT_FX_RATES[code]
        if (suggested != null) fxInput!.value = String(suggested)
      })
    }
    valueForm.addEventListener('submit', async function (e) {
      e.preventDefault()
      var fd = new FormData(valueForm!)
      var rawRate = String(fd.get('hourlyRate') || '').trim()
      var rawTool = String(fd.get('replacedToolName') || '').trim()
      var rawMonthly = String(fd.get('replacedToolMonthlyPerSeat') || '').trim()
      var rawFx = String(fd.get('usdToCurrencyRate') || '').trim()
      await patchSettings(
        section,
        'value',
        {
          currency: String(fd.get('currency') || 'EUR'),
          usdToCurrencyRate: Number(rawFx),
          hourlyRate: rawRate === '' ? null : Number(rawRate),
          replacedToolName: rawTool === '' ? null : rawTool,
          replacedToolMonthlyPerSeat: rawMonthly === '' ? null : Number(rawMonthly)
        },
        'Currency and value assumptions saved.'
      )
    })
  }

  // 2. Rollout Targets & Dormancy form
  var targetsForm = section.querySelector<HTMLFormElement>('[data-settings-targets-form]')
  if (targetsForm && !targetsForm.dataset.setBound) {
    targetsForm.dataset.setBound = '1'
    targetsForm.addEventListener('submit', async function (e) {
      e.preventDefault()
      var fd = new FormData(targetsForm!)
      await patchSettings(
        section,
        'targets',
        {
          targetAdoptionPct: Math.round(Number(fd.get('targetAdoptionPct'))),
          targetHabitualPct: Math.round(Number(fd.get('targetHabitualPct'))),
          dormantThresholdDays: Math.round(Number(fd.get('dormantThresholdDays')))
        },
        'Rollout targets saved.'
      )
    })
  }

  // 3. Owner-only Daily Token Budget form
  var budgetForm = section.querySelector<HTMLFormElement>('[data-settings-budget-form]')
  if (budgetForm && !budgetForm.dataset.setBound) {
    budgetForm.dataset.setBound = '1'
    budgetForm.addEventListener('submit', async function (e) {
      e.preventDefault()
      var fd = new FormData(budgetForm!)
      var raw = String(fd.get('dailyTokenBudgetPerSeat') || '').trim()
      await patchSettings(
        section,
        'budget',
        { dailyTokenBudgetPerSeat: raw === '' ? null : Math.round(Number(raw)) },
        'Daily token budget saved.'
      )
    })
  }

  // 4. Display Preferences form
  var displayForm = section.querySelector<HTMLFormElement>('[data-settings-display-form]')
  if (displayForm && !displayForm.dataset.setBound) {
    displayForm.dataset.setBound = '1'
    displayForm.addEventListener('submit', async function (e) {
      e.preventDefault()
      var fd = new FormData(displayForm!)
      await patchSettings(
        section,
        'display',
        {
          density: String(fd.get('density') || 'comfortable'),
          reducedMotion: String(fd.get('reducedMotion') || 'system')
        },
        'Display preferences saved.'
      )
    })
  }

  // 5. Existing Enrolment panel wiring (O05)
  var panel = section.querySelector<HTMLElement>('[data-enroll-panel]')
  if (!panel) return
  var msg = panel.querySelector<HTMLElement>('[data-enroll-msg]')
  var say = function (text: string): void {
    if (msg) msg.textContent = text
  }

  if (onceToken) {
    showOnce(section, onceToken)
    onceToken = ''
  }

  var settingsForm = panel.querySelector<HTMLFormElement>('[data-enroll-settings]')
  if (settingsForm && !settingsForm.dataset.enrollBound) {
    settingsForm.dataset.enrollBound = '1'
    settingsForm.addEventListener('submit', async function (e) {
      e.preventDefault()
      var fd = new FormData(settingsForm as HTMLFormElement)
      var j = await api('/v1/admin/settings/enroll', {
        ssoTier: String(fd.get('ssoTier') || ''),
        ssoMaxDevicesPerUser: Number(fd.get('ssoMaxDevicesPerUser'))
      })
      if (j && j.ok) {
        toast({ kind: 'ok', text: 'Enrolment settings saved.' })
        rerender(currentPage())
      } else {
        say((j && j.error) || 'Could not save the enrolment settings.')
        toast({ kind: 'error', text: (j && j.error) || 'Could not save the enrolment settings.' })
      }
    })
  }

  panel.querySelectorAll<HTMLElement>('[data-enroll-pause]').forEach(function (btn) {
    if (btn.dataset.enrollBound) return
    btn.dataset.enrollBound = '1'
    btn.addEventListener('click', async function () {
      var pause = btn.getAttribute('data-enroll-pause') === 'true'
      var j = await api('/v1/admin/settings/enroll', { paused: pause })
      if (j && j.ok) {
        toast({ kind: 'ok', text: pause ? 'Enrolment paused.' : 'Enrolment resumed.' })
        rerender(currentPage())
      } else {
        toast({ kind: 'error', text: (j && j.error) || 'Could not change enrolment.' })
      }
    })
  })

  var createForm = panel.querySelector<HTMLFormElement>('[data-enroll-create]')
  if (createForm && !createForm.dataset.enrollBound) {
    createForm.dataset.enrollBound = '1'
    createForm.addEventListener('submit', async function (e) {
      e.preventDefault()
      var fd = new FormData(createForm as HTMLFormElement)
      var j = await api('/v1/admin/enroll-tokens', {
        label: String(fd.get('label') || ''),
        channel: String(fd.get('channel') || ''),
        expiresInDays: Number(fd.get('expiresInDays')),
        maxDevices: Number(fd.get('maxDevices')),
        dailyCap: Number(fd.get('dailyCap'))
      })
      if (j && j.ok && j.token) {
        showOnce(section, String(j.token))
        onceToken = String(j.token)
        toast({ kind: 'ok', text: 'Token generated. Copy it now, it will not be shown again.' })
        rerender(currentPage())
      } else {
        say((j && j.error) || 'Could not generate a token.')
        toast({ kind: 'error', text: (j && j.error) || 'Could not generate a token.' })
      }
    })
  }

  panel.querySelectorAll<HTMLElement>('[data-enroll-once-copy]').forEach(function (btn) {
    if (btn.dataset.enrollBound) return
    btn.dataset.enrollBound = '1'
    btn.addEventListener('click', async function () {
      var box = btn.parentElement
      var input = box && box.querySelector<HTMLInputElement>('[data-enroll-once-value]')
      if (input && input.value && navigator.clipboard) await navigator.clipboard.writeText(input.value)
    })
  })

  panel.querySelectorAll<HTMLElement>('[data-enroll-revoke]').forEach(function (btn) {
    if (btn.dataset.enrollBound) return
    btn.dataset.enrollBound = '1'
    btn.addEventListener('click', async function () {
      var kid = btn.getAttribute('data-enroll-revoke') || ''
      var cascade = panel!.querySelector<HTMLInputElement>('[data-enroll-cascade="' + kid + '"]')
      var j = await api('/v1/admin/enroll-tokens/' + encodeURIComponent(kid) + '/revoke', {
        reason: 'revoked in the console',
        cascade: Boolean(cascade && cascade.checked)
      })
      if (j && j.ok) {
        toast({
          kind: 'ok',
          text: j.cascaded ? 'Token revoked. ' + j.cascaded + ' licences revoked with it.' : 'Token revoked.'
        })
        rerender(currentPage())
      } else {
        toast({ kind: 'error', text: (j && j.error) || 'Could not revoke the token.' })
      }
    })
  })
}
