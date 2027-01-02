/** Keeps a long recording going when audio devices change under it. */
export const MIC_NOTICES = {
  moved: 'Microphone changed, now using the default',
  lost: 'Microphone changed, memo saved up to here',
  missing: 'Chosen microphone not found, using the default'
} as const

type Track = { readyState?: string; getSettings?: () => { deviceId?: string; groupId?: string } }
type Input = { deviceId: string; groupId?: string }

export async function listMicrophones(): Promise<Input[]> {
  const devices = await navigator.mediaDevices.enumerateDevices()
  return devices.filter((d) => d.kind === 'audioinput')
}

/** A microphone was chosen and the opened one is another. */
export function choiceMissed(chosen: string | undefined, track: unknown): boolean {
  const opened = (track as Track | undefined)?.getSettings?.().deviceId
  return Boolean(chosen && opened && opened !== chosen)
}

/** False when the recording track is over, its device is gone, or "default" now names other hardware. */
function stillThere(track: Track, inputs: Input[]): boolean {
  if (track.readyState === 'ended') return false
  const { deviceId, groupId } = track.getSettings?.() ?? {}
  if (!deviceId || inputs.length === 0) return true
  const now = inputs.find((d) => d.deviceId === deviceId)
  if (!now) return false
  return !(deviceId === 'default' && groupId && now.groupId && now.groupId !== groupId)
}

export function createMicFollower<S extends { getTracks(): unknown[] }>(io: {
  /** The stream being recorded, or null when nothing is being recorded. */
  current(): S | null
  list(): Promise<Input[]>
  openDefault(): Promise<S>
  /** Record from `next` instead. Throws when it cannot be connected. */
  swap(next: S): void
  discard(stream: S): void
  moved(): void
  lost(): void
}): () => Promise<void> {
  let busy = false
  let again = false

  const check = async (): Promise<void> => {
    const stream = io.current()
    if (!stream) return
    const inputs = await io.list().catch(() => [])
    const track = stream.getTracks()[0] as Track | undefined
    if (io.current() !== stream || !track || stillThere(track, inputs)) return
    try {
      const next = await io.openDefault()
      if (io.current() !== stream) return io.discard(next)
      try {
        io.swap(next)
      } catch (error) {
        io.discard(next)
        throw error
      }
      io.moved()
    } catch {
      if (io.current() === stream) io.lost()
    }
  }

  return async () => {
    // One unplug fires several events: look again after the current look, never twice at once.
    again = true
    if (busy) return
    busy = true
    while (again) {
      again = false
      await check()
    }
    busy = false
  }
}
