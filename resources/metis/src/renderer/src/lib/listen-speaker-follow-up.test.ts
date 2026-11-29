import { describe, expect, it } from 'vitest'
import { followWarmingSpeaker } from './listen-speaker-follow-up'

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('followWarmingSpeaker', () => {
  it('attaches a later speaker label and drops operator echo', async () => {
    const attached: string[] = []
    let dropped = 0
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 5,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve({ name: 'Speaker 2' }),
      attach: (name) => attached.push(name),
      drop: () => {
        dropped += 1
      }
    })
    await flush()
    expect(attached).toEqual(['Speaker 2'])
    expect(dropped).toBe(0)

    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 6,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve({ echo: true, name: 'Speaker 1' }),
      attach: (name) => attached.push(name),
      drop: () => {
        dropped += 1
      }
    })
    await flush()
    expect(dropped).toBe(1)
    expect(attached).toEqual(['Speaker 2'])
  })

  it('ignores a settled name, a stale epoch, an empty commit, and a you-channel line', async () => {
    const attached: string[] = []
    const pending = Promise.resolve({ name: 'Speaker 9' })
    const base = {
      epoch: 1,
      currentEpoch: () => 1,
      pending,
      attach: (name: string) => attached.push(name),
      drop: () => undefined
    }
    followWarmingSpeaker({ ...base, name: 'Speaker 1', committedAt: 5, speaker: 'them' })
    followWarmingSpeaker({
      ...base,
      name: 'Speaker separation is warming up',
      committedAt: 5,
      speaker: 'them',
      currentEpoch: () => 2
    })
    followWarmingSpeaker({ ...base, name: 'Speaker separation is warming up', committedAt: null, speaker: 'them' })
    followWarmingSpeaker({ ...base, name: 'Speaker separation is warming up', committedAt: 5, speaker: 'you' })
    followWarmingSpeaker({
      ...base,
      name: 'Speaker separation is warming up',
      committedAt: 5,
      speaker: 'them',
      partial: true
    })
    await flush()
    expect(attached).toEqual([])
  })

  it('does not apply a label promise when the feed already returned echo', async () => {
    const attached: string[] = []
    let dropped = 0
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 5,
      speaker: 'them',
      echo: true,
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve({ name: 'Speaker 2' }),
      attach: (name) => attached.push(name),
      drop: () => {
        dropped += 1
      }
    })
    await flush()
    expect(attached).toEqual([])
    expect(dropped).toBe(0)
  })

  it('drops a label that arrives after the meeting epoch moves', async () => {
    let epoch = 1
    let resolveLabel: (value: { name: string }) => void = () => undefined
    const attached: string[] = []
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 5,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => epoch,
      pending: new Promise((resolve) => {
        resolveLabel = resolve
      }),
      attach: (name) => attached.push(name),
      drop: () => undefined
    })
    epoch = 2
    resolveLabel({ name: 'Speaker 2' })
    await flush()
    expect(attached).toEqual([])
  })

  it('ignores a blank follow-up name and attaches the unavailable notice', async () => {
    const attached: string[] = []
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 5,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve({ name: '   ' }),
      attach: (name) => attached.push(name),
      drop: () => undefined
    })
    await flush()
    expect(attached).toEqual([])
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 6,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve({ name: 'Speaker separation unavailable' }),
      attach: (name) => attached.push(name),
      drop: () => undefined
    })
    await flush()
    expect(attached).toEqual(['Speaker separation unavailable'])
  })

  it('records unavailable when the same label promise rejects, on either platform', async () => {
    const attached: string[] = []
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 4,
      speaker: 'them',
      epoch: 3,
      currentEpoch: () => 3,
      pending: Promise.reject(new Error(process.platform === 'win32' ? 'win timeout' : 'mac timeout')),
      attach: (name) => attached.push(name),
      drop: () => undefined
    })
    await flush()
    expect(attached).toEqual(['Speaker separation unavailable'])
  })

  it('uses the roster display name on the same label instead of the cluster key', async () => {
    const attached: string[] = []
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 8,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve({ name: 'Speaker 2', displayName: 'Nia Moss' }),
      attach: (name) => attached.push(name),
      drop: () => undefined
    })
    await flush()
    expect(attached).toEqual(['Nia Moss'])
  })

  it('clears warming when the settled label is an empty object', async () => {
    const attached: string[] = []
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 9,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve({}),
      attach: (name) => attached.push(name),
      drop: () => undefined
    })
    await flush()
    expect(attached).toEqual(['Speaker separation unavailable'])
    let dropped = 0
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 11,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve({ echo: false }),
      attach: (name) => attached.push(name),
      drop: () => {
        dropped += 1
      }
    })
    await flush()
    expect(dropped).toBe(0)
    expect(attached).toEqual(['Speaker separation unavailable', 'Speaker separation unavailable'])
  })

  it('clears warming when the settled label has empty name strings', async () => {
    const attached: string[] = []
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 10,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve({ name: '', displayName: '' }),
      attach: (name) => attached.push(name),
      drop: () => undefined
    })
    await flush()
    expect(attached).toEqual(['Speaker separation unavailable'])
  })

  it('records unavailable when the same label settles null', async () => {
    const attached: string[] = []
    followWarmingSpeaker({
      name: 'Speaker separation is warming up',
      committedAt: 8,
      speaker: 'them',
      epoch: 1,
      currentEpoch: () => 1,
      pending: Promise.resolve(null),
      attach: (name) => attached.push(name),
      drop: () => undefined
    })
    await flush()
    expect(attached).toEqual(['Speaker separation unavailable'])
  })
})
