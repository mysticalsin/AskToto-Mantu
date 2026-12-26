import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClipRecoveryStore } from './clip-recovery'

const dirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'metis-clip-recovery-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d) await rm(d, { recursive: true, force: true })
  }
})

describe('ClipRecoveryStore (R15)', () => {
  it('quarantines an interrupted active capture on boot and supports 1-click re-transcription', async () => {
    const dir = await makeTempDir()
    let now = 1_700_000_000_000
    const store = new ClipRecoveryStore({ rootDir: dir, now: () => now })

    const audio = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    const began = await store.beginCapture(
      'clip-crash-1',
      { language: 'en', engine: 'whisper', appName: 'Slack' },
      audio
    )
    expect(began.ok).toBe(true)

    // Verify 0o600 permissions on created active marker (POSIX)
    if (process.platform !== 'win32') {
      const st = await stat(join(dir, '.active.json'))
      expect(st.mode & 0o777).toBe(0o600)
    }

    // Simulate process restart before completeCapture ran
    now += 5_000
    const recovered = await store.quarantineInterruptedOnBoot()
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({
      id: 'clip-crash-1',
      status: 'interrupted',
      language: 'en',
      engine: 'whisper',
      appName: 'Slack',
      hasAudio: true
    })

    // 1-click re-transcribe with another engine & language
    const transcribeFn = vi.fn(
      async (buf: Uint8Array, opts: { engine: string; language: string; sampleRate: number }) => {
        expect(buf.byteLength).toBe(8)
        expect(opts).toEqual({ engine: 'parakeet', language: 'fr', sampleRate: 16_000 })
        return 'Bonjour tout le monde'
      }
    )
    const retried = await store.retranscribeClip('clip-crash-1', {
      engine: 'parakeet',
      language: 'fr',
      transcribeFn
    })
    expect(retried).toEqual({
      ok: true,
      clipId: 'clip-crash-1',
      text: 'Bonjour tout le monde',
      engine: 'parakeet',
      language: 'fr'
    })

    const listed = await store.listRecoverableClips()
    expect(listed[0].status).toBe('completed')
    expect(listed[0].engine).toBe('parakeet')
    expect(listed[0].language).toBe('fr')
    expect(listed[0].lastTranscript).toBe('Bonjour tout le monde')
  })

  it('caps retained clips to max 5 and prunes clips past 24h TTL', async () => {
    const dir = await makeTempDir()
    let now = 1_700_000_000_000
    const store = new ClipRecoveryStore({ rootDir: dir, now: () => now })

    for (let i = 1; i <= 7; i++) {
      now += 1_000
      await store.beginCapture(`clip-${i}`, { language: 'en' }, new Uint8Array([i]))
      await store.completeCapture(`clip-${i}`, { transcript: `text ${i}` })
    }

    const clips = await store.listRecoverableClips()
    expect(clips).toHaveLength(5)
    expect(clips.map((c) => c.id)).toEqual(['clip-7', 'clip-6', 'clip-5', 'clip-4', 'clip-3'])

    // Advance past 24h TTL -> all expired clips pruned
    now += 24 * 60 * 60 * 1000 + 10_000
    expect(await store.listRecoverableClips()).toEqual([])
  })

  it('respects clipRecovery disabled setting and rejects path traversal clip ids', async () => {
    const dir = await makeTempDir()
    const disabledStore = new ClipRecoveryStore({ rootDir: dir, enabled: () => false })
    expect(await disabledStore.beginCapture('clip-1', {})).toEqual({ ok: false, reason: 'disabled' })
    expect(await disabledStore.listRecoverableClips()).toEqual([])

    const activeStore = new ClipRecoveryStore({ rootDir: dir })
    expect(await activeStore.beginCapture('../evil', {})).toEqual({ ok: false, reason: 'invalid_id' })
  })
})
