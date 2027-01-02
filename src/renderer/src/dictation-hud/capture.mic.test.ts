/** Dictation records from the microphone chosen in Settings. It is named by label: device ids differ per window. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HudCapture } from './capture'

type Prefers = HudCapture & { preferMic(label: string): void }

async function constraintsFor(label: string, onMicMissing: () => void = () => undefined): Promise<unknown> {
  const asked: unknown[] = []
  vi.stubGlobal('navigator', {
    mediaDevices: {
      enumerateDevices: async () => [
        { kind: 'audioinput', deviceId: 'built-in', label: 'Built-in Microphone' },
        { kind: 'audioinput', deviceId: 'headset-here', label: 'Desk Headset' }
      ],
      getUserMedia: (constraints: { audio: unknown }) => {
        asked.push(constraints.audio)
        return new Promise(() => undefined)
      }
    }
  })
  const options = { send: () => undefined, onLevel: () => undefined, onMicMissing }
  const capture = new HudCapture(options) as Prefers
  capture.preferMic(label)
  capture.arm()
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  capture.disarm()
  return asked[0]
}

describe('HudCapture microphone choice', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('asks for the chosen microphone', async () => {
    expect(await constraintsFor('Desk Headset')).toMatchObject({ deviceId: { ideal: 'headset-here' } })
  })

  it('uses the system default when none is chosen or it is not connected', async () => {
    expect(await constraintsFor('')).not.toHaveProperty('deviceId')
    expect(await constraintsFor('Unplugged Mic')).not.toHaveProperty('deviceId')
  })

  it('says once that the chosen microphone is not connected', async () => {
    const missing = vi.fn()
    await constraintsFor('Unplugged Mic', missing)
    expect(missing).toHaveBeenCalledTimes(1)
    await constraintsFor('Desk Headset', missing)
    expect(missing).toHaveBeenCalledTimes(1)
  })
})
