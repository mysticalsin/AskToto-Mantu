import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { OverlayChromePicker } from '../../components/OverlayChromePicker'
import { OverlayOrbPicker } from '../../components/OverlayOrbPicker'
import { StealthThemePicker } from '../../components/StealthThemePicker'
import { AudioTab } from './AudioTab'
import { CustomInstructionsSection } from './CustomInstructionsSection'
import { OperatorUrlField } from './OperatorUrlField'
import { ProfileEditor } from './ProfileEditor'
import { ShowOnDisplay } from './ShowOnDisplay'

const nothing = (): void => undefined
const settings = (managedKeys: string[]): PublicSettings =>
  PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    managedKeys
  })
const said = (el: ReactElement): number => renderToStaticMarkup(el).split('Managed by your organization').length - 1

/** Each of these is greyed out under a company lock, so each must say who decided. */
const CONTROLS: Array<[string, (locked: boolean) => ReactElement]> = [
  ['profile', (locked) => <ProfileEditor profile={DEFAULT_SETTINGS.profile} onChange={nothing} disabled={locked} />],
  [
    'custom instructions',
    (locked) => <CustomInstructionsSection settings={settings(locked ? ['systemPrompt'] : [])} patch={nothing} />
  ],
  [
    'how Métis rests',
    (locked) => <OverlayChromePicker value="hide" placement="top-center" locked={locked} onChange={nothing} />
  ],
  ['show Métis on', (locked) => <ShowOnDisplay value={null} locked={locked} onChange={nothing} />],
  ['minimized bar look', (locked) => <OverlayOrbPicker value="jakub" locked={locked} onChange={nothing} />],
  ['hidden mode glow', (locked) => <StealthThemePicker value="aurora" locked={locked} onChange={nothing} />]
]

describe('a control locked by the company says so', () => {
  it.each(CONTROLS)('%s', (_name, control) => {
    expect(said(control(true))).toBe(1)
    expect(said(control(false))).toBe(0)
  })

  it('microphone', () => {
    vi.stubGlobal('window', { toto: {} })
    const tab = (managedKeys: string[]) =>
      createElement(AudioTab, {
        settings: settings(managedKeys),
        part: 'capture',
        patch: async () => settings(managedKeys),
        refreshSettings: async () => undefined
      })
    expect(said(tab(['micDeviceId'])) - said(tab([]))).toBe(1)
    vi.unstubAllGlobals()
  })

  it.each(['asrCorrections', 'cloudflareAccountId', 'cfAiGatewayId'])('speech engine: %s', (key) => {
    vi.stubGlobal('window', { toto: {} })
    const tab = (managedKeys: string[]) =>
      createElement(AudioTab, {
        // The Cloudflare id fields show only under a cloud-only company profile.
        settings: {
          ...settings(managedKeys),
          enterpriseLive: { ...DEFAULT_SETTINGS.enterpriseLive, managed: true, inferenceMode: 'cloud-only' }
        },
        part: 'engine',
        patch: async () => settings(managedKeys),
        refreshSettings: async () => undefined
      })
    expect(said(tab([key])) - said(tab([]))).toBe(1)
    vi.unstubAllGlobals()
  })

  it('operator address', () => {
    const field = (locked: boolean) => <OperatorUrlField value="" disabled={locked} patch={nothing} />
    expect(said(field(true)) - said(field(false))).toBe(1)
  })

  it('does not blame the company for a picker that is only busy saving', () => {
    expect(
      said(<OverlayChromePicker value="hide" placement="top-center" locked managed={false} onChange={nothing} />)
    ).toBe(0)
  })
})
