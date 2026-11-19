import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import {
  ON_DEVICE_MANAGED_COPY,
  ON_DEVICE_RETIRED_KEYS,
  ON_DEVICE_RETIRED_NOTICE,
  onDeviceFlagsManaged,
  onDeviceOffPatch
} from '@shared/on-device-exit'
import { OnDeviceRetiredNoticeView } from './OnDeviceRetiredNotice'

const noop = (): void => {}

function render(props: { managed?: boolean; confirming?: boolean } = {}): string {
  return renderToStaticMarkup(
    <OnDeviceRetiredNoticeView
      managed={props.managed ?? false}
      confirming={props.confirming ?? false}
      onSwitch={noop}
      onConfirm={noop}
      onCancel={noop}
    />
  )
}

function button(html: string, label: string): string {
  const found = html.match(new RegExp(`<button[^>]*>${label}</button>`))
  expect(found, `a "${label}" button`).not.toBeNull()
  return found![0]
}

describe('Settings notice for a profile that chose on-device processing', () => {
  it('says plainly that Métis is not indexing, with a primary and a secondary button', () => {
    const html = render()

    expect(html).toContain(ON_DEVICE_RETIRED_NOTICE)
    expect(ON_DEVICE_RETIRED_NOTICE).toBe(
      'On-device processing is no longer available. Métis is not indexing your meetings.'
    )
    expect(button(html, 'Use Company AI instead')).not.toContain('disabled=""')
    expect(button(html, 'Keep paused')).not.toContain('disabled=""')
    expect(html).not.toContain('role="dialog"')
    expect(html).not.toContain('—')
  })

  it('a managed lock disables the switch and says who manages it', () => {
    const html = render({ managed: true })

    expect(button(html, 'Use Company AI instead')).toContain('disabled=""')
    expect(button(html, 'Keep paused')).not.toContain('disabled=""')
    expect(html).toContain(ON_DEVICE_MANAGED_COPY)
    expect(ON_DEVICE_MANAGED_COPY).toBe('Your organisation manages this setting.')
    expect(render()).not.toContain(ON_DEVICE_MANAGED_COPY)
  })

  it('asks once, in a dialog whose Switch and Cancel buttons carry the same weight', () => {
    const html = render({ confirming: true })

    expect(html).toContain('role="dialog"')
    expect(html).toContain('Company AI')
    const classOf = (tag: string): string | undefined => tag.match(/class="([^"]*)"/)?.[1]
    const switchClass = classOf(button(html, 'Switch'))
    expect(switchClass).toBeTruthy()
    expect(classOf(button(html, 'Cancel'))).toBe(switchClass)
  })
})

describe('the switch writes every retired on-device flag off', () => {
  it('turns routing, local summaries and on-device consolidation off and keeps the rest of each object', () => {
    const chosen = {
      localLlm: { ...DEFAULT_SETTINGS.localLlm, enabled: true, useFor: { suggest: true, summary: true, vision: true } },
      brainConsolidation: { enabled: true, maxPassesPerDay: 3, preferLocal: true }
    }

    const patch = onDeviceOffPatch(chosen)

    expect(patch.routingMode).toBe('api')
    expect(patch.localLlm).toMatchObject({ enabled: false, fallback: false })
    expect(patch.localLlm.useFor).toEqual({ suggest: false, summary: false, vision: false })
    expect(patch.localLlm.modelId).toBe(DEFAULT_SETTINGS.localLlm.modelId)
    expect(patch.brainConsolidation).toEqual({ enabled: true, maxPassesPerDay: 3, preferLocal: false })
  })

  it('a managed pin on any one of the retired keys locks the switch', () => {
    expect(onDeviceFlagsManaged([])).toBe(false)
    expect(onDeviceFlagsManaged(['provider', 'overlayOpacity'])).toBe(false)
    for (const key of ON_DEVICE_RETIRED_KEYS) expect(onDeviceFlagsManaged(['provider', key])).toBe(true)
  })
})
