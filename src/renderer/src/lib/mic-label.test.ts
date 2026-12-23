/** The dictation window finds the chosen microphone by name, so the main window saves the name when it sees one. */
import { afterEach, describe, expect, it, vi } from 'vitest'

async function run(settings: Record<string, unknown>, label: string): Promise<ReturnType<typeof vi.fn>> {
  const setSettings = vi.fn(async () => undefined)
  vi.stubGlobal('window', { toto: { getSettings: async () => settings, setSettings } })
  vi.stubGlobal('navigator', {
    mediaDevices: { enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'desk', label }] }
  })
  const path = './mic-label'
  const { rememberMicLabel } = (await import(/* @vite-ignore */ path)) as { rememberMicLabel(): Promise<void> }
  await rememberMicLabel()
  return setSettings
}

describe('rememberMicLabel', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('saves the name of a microphone chosen before names were saved', async () => {
    const set = await run({ micDeviceId: 'desk', micDeviceLabel: '' }, 'Desk Headset')
    expect(set).toHaveBeenCalledWith({ micDeviceLabel: 'Desk Headset' })
  })

  it('writes nothing without a choice, without a name or when already saved', async () => {
    expect(await run({ micDeviceId: '', micDeviceLabel: '' }, 'Desk Headset')).not.toHaveBeenCalled()
    expect(await run({ micDeviceId: 'desk', micDeviceLabel: '' }, '')).not.toHaveBeenCalled()
    expect(await run({ micDeviceId: 'desk', micDeviceLabel: 'Desk Headset' }, 'Desk Headset')).not.toHaveBeenCalled()
  })
})
