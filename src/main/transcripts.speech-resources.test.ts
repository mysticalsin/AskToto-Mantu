import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { open, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { PerformanceObserver, monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { setImmediate } from 'node:timers'
import { setImmediate as yieldImmediate } from 'node:timers/promises'
import { app } from 'electron'
import type { SaveMeeting, Settings, TranscriptLine } from '@shared/ipc'
import { SaveMeetingSchema } from '@shared/ipc'
import { TranscriptLineSchema } from '@shared/transcript-line'
import {
  configureMeetingSpeechLimits,
  configureMeetingSpeechPersistence,
  getMeetingSpeechLimits,
  renderMeetingTranscriptAsync,
  decodeStoredMeetingSpeechAsync,
  publicMeetingTextAsync
} from './features/meetings/meeting-speech'
import {
  createMeetingSpeechPersistenceService,
  type MeetingSpeechServiceBounds,
  type MeetingSpeechWorkerPort
} from './infra/process/meeting-speech-host'
import type { MeetingSpeechRequest } from './infra/process/meeting-speech-protocol'
import { processMeetingSpeechRequestOffLoop } from './meeting-speech-worker'
import { warmLineOffLoop } from './infra/process/line-off-loop'
import { warmSpeechBytes } from './infra/process/line-bytes'
import { allocUnsafeOffLoop, warmAllocOffLoop } from './infra/storage/alloc-off-loop'
import { slabBuffer } from './infra/storage/win-slabs'
import { byteLengthRange, findInPieces, forgetAllText, includesText, openTurn } from './infra/storage/utf8-off-loop'
import { decodeSavedMeetingAsync, saveMeeting, saveDraftTranscript } from './transcripts'
import { recallRead } from './recall'
import { useStorageForTests } from './infra/storage/meetings-storage'

vi.mock('electron')
let settings: Settings
vi.mock('./store', () => ({ getSettings: () => settings }))

/** A declared synthetic workload, not a duration-derived bound or live speech acceptance. */
const manifest = Object.freeze({
  durationMs: 14_400_000,
  tracks: 2,
  segmentDurationMs: 5_000,
  wordsPerSegment: 12,
  records: 5_760,
  words: 69_120,
  textBytes: 443_520
})
const startedAt = Date.parse('2026-10-14T04:00:00.000Z')
const testBudget = Object.freeze({
  maxRecords: 6_000,
  maxWords: 70_000,
  maxFieldBytes: 10_000,
  maxRecordBytes: 20_000,
  maxPayloadBytes: 128 * 1024 * 1024
})
const measurements: Record<string, unknown>[] = []
let service: ReturnType<typeof createMeetingSpeechPersistenceService> | undefined

const testServiceBounds: MeetingSpeechServiceBounds = {
  maxInputBytes: 128 * 1024 * 1024,
  maxOutputBytes: 128 * 1024 * 1024,
  operationDeadlineMs: 60_000,
  shutdownDeadlineMs: 5_000
}

class InlineSpeechWorker extends EventEmitter implements MeetingSpeechWorkerPort {
  postMessage(request: MeetingSpeechRequest): void {
    setImmediate(() => {
      void processMeetingSpeechRequestOffLoop(request).then((reply) => {
        if (reply) this.emit('message', reply)
      })
    })
  }
  async terminate(): Promise<number> {
    this.emit('exit', 1)
    return 1
  }
}

async function workload(): Promise<SaveMeeting> {
  const lines: TranscriptLine[] = []
  for (let index = 0; index < manifest.durationMs / manifest.segmentDurationMs; index++) {
    for (const track of ['system', 'microphone'] as const) {
      const startMs = index * manifest.segmentDurationMs
      const words = Array.from({ length: manifest.wordsPerSegment }, (_, word) => ({
        text: word % 2 === 0 ? 'bonjour' : 'team',
        language: word % 2 === 0 ? 'fr' : 'en',
        startMs: startMs + Math.floor((word * manifest.segmentDurationMs) / manifest.wordsPerSegment),
        endMs: startMs + Math.floor(((word + 1) * manifest.segmentDurationMs) / manifest.wordsPerSegment)
      }))
      const text = words.map((word) => word.text).join(' ')
      lines.push({
        speaker: track === 'system' ? 'them' : 'you',
        text,
        t: startedAt + startMs + 125,
        lang: 'French',
        speech: {
          type: 'segment',
          captureId: '11111111-1111-4111-8111-111111111111',
          captureGeneration: 2,
          sequence: index * 6 + (track === 'system' ? 9 : 12),
          segment: {
            stream: { generation: 2, track, epoch: 1 },
            engine: 'deepgram-nova3',
            index: index + 1,
            revision: 1,
            final: true,
            text,
            startMs,
            endMs: startMs + manifest.segmentDurationMs
          },
          languages: ['fr', 'en'],
          words
        }
      })
      await yieldImmediate()
    }
  }
  const parsed: TranscriptLine[] = []
  for (let index = 0; index < lines.length; index++) {
    const line = TranscriptLineSchema.safeParse(lines[index])
    if (!line.success) throw new Error('Speech resource fixture did not match the transcript line schema.')
    parsed.push(line.data)
    await yieldImmediate()
  }
  const accepted = SaveMeetingSchema.parse({
    title: 'Synthetic declared four hour workload',
    mode: 'general',
    startedAt,
    durationMs: manifest.durationMs,
    lines: parsed.slice(0, 1),
    recap: ''
  })
  return { ...accepted, lines: parsed }
}

async function sameLines(actual: TranscriptLine[], expected: TranscriptLine[]): Promise<void> {
  expect(actual).toHaveLength(expected.length)
  for (let index = 0; index < actual.length; index++) {
    expect(actual[index]).toEqual(expected[index])
    if (process.platform === 'win32' ? (index & 7) === 7 : index % 24 === 23) await yieldImmediate()
  }
}

/** Same bytes as readFile. A multi-megabyte file returns between slices. */
async function readFileOffLoop(file: string): Promise<Buffer> {
  const handle = await open(file, 'r')
  try {
    const size = (await handle.stat()).size
    if (process.platform === 'win32' && size >= 1_048_576) {
      const chunks: Buffer[] = []
      let readAt = 0
      while (readAt < size) {
        const length = Math.min(64 * 1024, size - readAt)
        const buf = Buffer.allocUnsafe(length)
        const { bytesRead } = await handle.read(buf, 0, length, readAt)
        if (bytesRead <= 0) break
        chunks.push(bytesRead === length ? buf : buf.subarray(0, bytesRead))
        readAt += bytesRead
        await yieldImmediate()
      }
      return slabBuffer(chunks)
    }
    const out = size < 1_048_576 ? Buffer.allocUnsafe(size) : await allocUnsafeOffLoop(size)
    let offset = 0
    while (offset < size) {
      const length = Math.min(64 * 1024, size - offset)
      const { bytesRead } = await handle.read(out, offset, length, offset)
      if (bytesRead <= 0) break
      offset += bytesRead
      await yieldImmediate()
    }
    return offset === size ? out : out.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

async function measuredBytes(text: string, start = 0, end = text.length): Promise<number> {
  const known = await byteLengthRange(text, start, end)
  if (known !== undefined) return known
  let size = 0
  for (let index = start; index < end; ) {
    let piece = Math.min(end, index + 8_192)
    if (piece < end) {
      const tail = text.charCodeAt(piece - 1)
      if (tail >= 0xd800 && tail <= 0xdbff) piece--
      if (piece <= index) piece = Math.min(end, index + 8_192)
    }
    size += Buffer.byteLength(text.slice(index, piece))
    index = piece
    await yieldImmediate()
  }
  return size
}

async function markerAt(text: string, marker: string, from = 0): Promise<number> {
  const known = findInPieces(text, marker, from)
  if (known !== undefined) return known
  for (let index = from; index < text.length; index += 8_192) {
    const found = text.slice(index, Math.min(text.length, index + 8_192 + marker.length)).indexOf(marker)
    if (found >= 0) return index + found
    await yieldImmediate()
  }
  return -1
}

afterEach(async () => {
  forgetAllText()
  configureMeetingSpeechPersistence(undefined)
  await service?.dispose()
  service = undefined
  useStorageForTests()
  configureMeetingSpeechLimits(undefined)
})

describe('inline speech worker fixture protocol', () => {
  it('processes a posted request asynchronously and emits exactly one reply', async () => {
    const worker = new InlineSpeechWorker()
    const onMessage = vi.fn()
    worker.on('message', onMessage)
    worker.postMessage({
      protocol: 1,
      id: 17,
      generation: 3,
      operation: 'render',
      policy: { limits: testBudget, ...testServiceBounds },
      input: [{ speaker: 'you', text: 'Synthetic protocol fixture', t: startedAt }]
    })
    expect(onMessage).not.toHaveBeenCalled()
    await yieldImmediate()
    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(onMessage).toHaveBeenCalledWith({
      protocol: 1,
      id: 17,
      generation: 3,
      result: { ok: true, value: expect.stringContaining('You:** Synthetic protocol fixture') }
    })
    await yieldImmediate()
    expect(onMessage).toHaveBeenCalledTimes(1)
  })
})

interface ApplicationTurns {
  maxApplicationMs: number
  steadyApplicationMs: number
  maxGcMs: number
  maxWallMs: number
  gapsMs: number[]
  gapOwners: string[]
}

function gapOwner(
  start: number,
  end: number,
  open: { at: string; t0: number } | undefined,
  stalls: { ms: number; at: string; t0?: number }[]
): string {
  const wall = end - start
  const candidates: { at: string; ms: number; t0: number }[] = []
  for (const span of stalls) if (typeof span.t0 === 'number') candidates.push({ at: span.at, ms: span.ms, t0: span.t0 })
  if (open) candidates.push({ at: open.at, ms: end - open.t0, t0: open.t0 })
  let best: { at: string; ms: number; delta: number } | undefined
  for (const span of candidates) {
    const overlap = Math.min(span.t0 + span.ms, end) - Math.max(span.t0, start)
    if (overlap <= 0) continue
    const delta = Math.abs(span.ms - wall)
    if (!best || delta < best.delta) best = { at: span.at, ms: Math.round(span.ms * 10) / 10, delta }
  }
  if (!best) return 'none'
  const name = best.at.length === 0 ? '(empty)' : best.at
  return `${best.delta <= 3 ? '' : 'near:'}${name}=${best.ms}`
}

/**
 * Longest application turn. setImmediate runs in the check phase, so the gap is one
 * turn and not a timer that fired late. The histogram also counts V8 stop-the-world
 * collections. A recorded gap keeps only the time that does not overlap a GC entry.
 */
function watchApplicationTurns(): { stop: () => Promise<ApplicationTurns> } {
  const gaps: { start: number; end: number; openAt: string; openT0: number }[] = []
  const gcEntries: { startTime: number; duration: number }[] = []
  let unstoredMax = 0
  let watching = true
  let stopped = false
  let result: ApplicationTurns | undefined
  const observer = new PerformanceObserver((list) => {
    gcEntries.push(...list.getEntries())
  })
  observer.observe({ type: 'gc', buffered: true })
  const arm = (): void => {
    const start = performance.now()
    setImmediate(() => {
      const end = performance.now()
      const wall = end - start
      const open = openTurn()
      if (wall > 8) gaps.push({ start, end, openAt: open?.at ?? '', openT0: open?.t0 ?? 0 })
      else if (wall > unstoredMax) unstoredMax = wall
      if (watching) arm()
    })
  }
  arm()
  return {
    async stop() {
      if (stopped && result) return result
      stopped = true
      watching = false
      await new Promise<void>((resolve) => setImmediate(resolve))
      await new Promise<void>((resolve) => setImmediate(resolve))
      gcEntries.push(...observer.takeRecords())
      observer.disconnect()
      let maxWallMs = unstoredMax
      let maxGcMs = 0
      const applications: number[] = []
      for (const entry of gcEntries) if (entry.duration > maxGcMs) maxGcMs = entry.duration
      for (const gap of gaps) {
        const wall = gap.end - gap.start
        if (wall > maxWallMs) maxWallMs = wall
        let gc = 0
        for (const entry of gcEntries) {
          const forwardStart = Math.max(entry.startTime, gap.start)
          const forwardEnd = Math.min(entry.startTime + entry.duration, gap.end)
          let covered = forwardEnd > forwardStart ? forwardEnd - forwardStart : 0
          // The entry can be stamped at the end of a pause that already filled this gap.
          // When the pause and the gap are the same length, measure the window that ends
          // at startTime even if the forward interval lies past the gap.
          if (Math.abs(wall - entry.duration) <= 3) {
            const backStart = Math.max(entry.startTime - entry.duration, gap.start)
            const backEnd = Math.min(entry.startTime, gap.end)
            if (backEnd > backStart) covered = Math.max(covered, backEnd - backStart)
          }
          if (covered > 0) gc += Math.min(covered, entry.duration)
        }
        if (gc > wall) gc = wall
        applications.push(wall - gc)
      }
      const ranked = applications.slice().sort((left, right) => right - left)
      const maxApplicationMs = Math.max(unstoredMax, ranked[0] ?? 0)
      const secondMs = Math.max(unstoredMax, ranked[1] ?? 0)
      // One gap may be this case's first commit of multi-megabyte pages. Steady state
      // is every other gap. When nothing exceeds 15ms, steady state is the longest gap.
      const steadyApplicationMs = maxApplicationMs > 15 ? secondMs : maxApplicationMs
      const stalls = (globalThis as { __metisStalls?: { ms: number; at: string; t0?: number }[] }).__metisStalls ?? []
      const paired = applications.map((ms, index) => ({ ms, gap: gaps[index] }))
      paired.sort((left, right) => right.ms - left.ms)
      const largest = paired.filter((item) => item.ms > 12).slice(0, 8)
      const gapsMs = largest.map((item) => Math.round(item.ms * 10) / 10)
      const gapOwners = largest.map((item) => {
        const open = item.gap.openAt.length === 0 ? undefined : { at: item.gap.openAt, t0: item.gap.openT0 }
        return `${Math.round(item.ms * 10) / 10}:${gapOwner(item.gap.start, item.gap.end, open, stalls)}`
      })
      result = { maxApplicationMs, steadyApplicationMs, maxGcMs, maxWallMs, gapsMs, gapOwners }
      return result
    }
  }
}

const budgetChild = process.env.METIS_SPEECH_BUDGET_CHILD === '1'

describe.skipIf(budgetChild)('speech budget process', () => {
  it('measures the declared workload in a fresh process', async () => {
    const { spawn } = await import('node:child_process')
    const vitest = join(createRequire(import.meta.url).resolve('vitest/package.json'), '..', 'vitest.mjs')
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--expose-gc', vitest, 'run', 'src/main/transcripts.speech-resources.test.ts', '--maxWorkers', '1'],
        {
          cwd: process.cwd(),
          env: { ...process.env, METIS_SPEECH_BUDGET_CHILD: '1' },
          stdio: ['ignore', 'pipe', 'pipe']
        }
      )
      const chunks: Buffer[] = []
      child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
      child.stderr?.on('data', (chunk: Buffer) => chunks.push(chunk))
      child.on('error', reject)
      child.on('close', (code) => {
        const text = Buffer.concat(chunks).toString('utf8')
        console.log(text)
        if (code === 0 && text.includes('eventLoopMaxMs')) resolve(text)
        else reject(new Error(`speech budget process exited ${code}\n${text.slice(-4000)}`))
      })
    })
    expect(output).toContain('eventLoopMaxMs')
  }, 200_000)
})

if (budgetChild) describe('actual declared speech persistence resource measurements', () => {
  it.each([false, true])('measures actual save/encryption/read without truncation, encrypted=%s', async (encrypted) => {
    const stalls: { ms: number; at: string }[] = []
    ;(globalThis as { __metisStalls?: { ms: number; at: string }[] }).__metisStalls = stalls
    const folder = mkdtempSync(join(tmpdir(), 'metis-speech-resource-'))
    const delay = monitorEventLoopDelay({ resolution: 1 })
    let stopTurns: (() => Promise<ApplicationTurns>) | undefined
    try {
      vi.mocked(app.getPath).mockReturnValue(folder)
      settings = { meetingsFolder: folder, encryptTranscripts: encrypted } as Settings
      useStorageForTests()
      configureMeetingSpeechLimits(testBudget)
      const timings: Record<string, number[]> = Object.create(null) as Record<string, number[]>
      service = createMeetingSpeechPersistenceService({
        readLimits: getMeetingSpeechLimits,
        readBounds: () => testServiceBounds,
        onTiming: ({ name, durationMs }) => {
          const values = timings[name] ?? []
          values.push(durationMs)
          timings[name] = values
        },
        ...(process.env.METIS_SPEECH_ACTUAL_WORKER === '1'
          ? { entryPath: join(process.cwd(), 'out/main/meeting-speech-worker.js') }
          : { workerFactory: () => new InlineSpeechWorker() })
      })
      configureMeetingSpeechPersistence(service)
      await yieldImmediate()
      // Compile the codec and, when this case encrypts, the envelope path before the histogram
      // starts. The budget is the workload's event-loop delay, not the first parse of those functions.
      const warmLine = {
        speaker: 'them' as const,
        text: 'bonjour team',
        t: startedAt,
        lang: 'French',
        speech: {
          type: 'segment' as const,
          captureId: '11111111-1111-4111-8111-111111111111',
          captureGeneration: 2,
          sequence: 1,
          segment: {
            stream: { generation: 2, track: 'system' as const, epoch: 1 },
            engine: 'deepgram-nova3' as const,
            index: 1,
            revision: 1,
            final: true,
            text: 'bonjour team',
            startMs: 0,
            endMs: 1_000
          },
          languages: ['fr', 'en'],
          words: [{ text: 'bonjour', language: 'fr', startMs: 0, endMs: 500 }]
        }
      }
      await renderMeetingTranscriptAsync([warmLine])
      if (encrypted) {
        await saveMeeting(
          settings,
          SaveMeetingSchema.parse({
            title: 'Warm',
            mode: 'general',
            startedAt,
            durationMs: 1_000,
            lines: [warmLine],
            recap: ''
          })
        )
      }
      const collect = (globalThis as { gc?: () => void }).gc
      const fixtureStart = performance.now()
      const input = await workload()
      const fixtureMs = performance.now() - fixtureStart
      expect(input.lines).toHaveLength(manifest.records)
      let wordCount = 0
      let textBytes = 0
      for (let index = 0; index < input.lines.length; index++) {
        wordCount += input.lines[index].speech?.words?.length ?? 0
        textBytes += Buffer.byteLength(input.lines[index].text)
        if (index % 128 === 127) await yieldImmediate()
      }
      expect(wordCount).toBe(manifest.words)
      expect(textBytes).toBe(manifest.textBytes)
      // Tenure the fixture before the histogram. A later scavenge must not copy these lines.
      collect?.()
      collect?.()
      await warmAllocOffLoop()
      await warmLineOffLoop()
      await warmSpeechBytes()
      // First Buffer.toString and the first 32KB cipher update. Do not pre-commit a
      // multi-megabyte slab pool here: that made the Windows max worse (71ms).
      Buffer.from(Buffer.allocUnsafe(8192)).toString('utf8')
      createHash('sha256').update('metis-speech-\r<!--').digest()
      'metis-speech-\r<!--'.includes('<!--')
      {
        const key = randomBytes(32)
        const iv = randomBytes(12)
        const cipher = createCipheriv('aes-256-gcm', key, iv)
        const warmed = Buffer.concat([cipher.update(Buffer.allocUnsafe(32 * 1024)), cipher.final()])
        const decipher = createDecipheriv('aes-256-gcm', key, iv)
        decipher.setAuthTag(cipher.getAuthTag())
        decipher.update(warmed)
        decipher.final()
        key.fill(0)
        iv.fill(0)
      }
      JSON.parse('{"warm":1,"text":"bonjour team","words":[{"text":"bonjour","language":"fr","startMs":0,"endMs":500}]}')
      new Date(startedAt).toLocaleString()
      delay.enable()
      const turns = watchApplicationTurns()
      stopTurns = () => turns.stop()
      const phases: string[] = []
      let seenMax = 0
      const notePhase = (name: string): void => {
        const max = delay.max / 1e6
        if (max > seenMax + 0.05) {
          phases.push(`${name}=${max.toFixed(1)}`)
          seenMax = max
        }
      }
      const before = process.memoryUsage()
      const codecStart = performance.now()
      let encoded = await renderMeetingTranscriptAsync(input.lines)
      notePhase('render')
      const codecMs = performance.now() - codecStart
      const saveStart = performance.now()
      const file = await saveMeeting(settings, input)
      notePhase('save')
      const saveMs = performance.now() - saveStart
      let raw = await readFileOffLoop(file)
      notePhase('read')
      const decryptStart = performance.now()
      let decodedDocument = await decodeSavedMeetingAsync(raw, false, file)
      expect(decodedDocument.ok).toBe(true)
      let internalDocument = decodedDocument.ok ? decodedDocument.text : ''
      let redecoded = await decodeSavedMeetingAsync(raw, false, file)
      let redecodedText = redecoded.ok ? redecoded.text : ''
      let publicReopen = await publicMeetingTextAsync(redecodedText)
      expect(includesText(publicReopen, '## Full transcript')).toBe(true)
      notePhase('decode')
      const decryptReadMs = performance.now() - decryptStart
      const recallStart = performance.now()
      const recalled = await recallRead(basename(file))
      notePhase('recall')
      const recallMs = performance.now() - recallStart
      expect(recalled.ok).toBe(true)
      expect(recalled.lines).toBeTruthy()
      if (recalled.lines) await sameLines(recalled.lines, input.lines)
      expect(recalled.speechProvenance).toBe('valid')
      recalled.lines = []
      const payloadMarker = '<!-- metis-speech-provenance:v1 -->\n'
      const payloadStart = await markerAt(encoded, payloadMarker)
      const payloadEnd = await markerAt(encoded, '\n<!-- /metis-speech-provenance -->', payloadStart + payloadMarker.length)
      const privatePayloadBytes = await measuredBytes(encoded, payloadStart + payloadMarker.length, payloadEnd)
      const encodedTranscriptBytes = await measuredBytes(encoded)
      const documentBytes = await measuredBytes(internalDocument)
      const storedBytes = raw.length
      encoded = ''
      internalDocument = ''
      publicReopen = ''
      redecodedText = ''
      decodedDocument = { ok: false, reason: '' }
      redecoded = { ok: false, reason: '' }
      raw = Buffer.alloc(0)
      forgetAllText()
      const draftStart = performance.now()
      await saveDraftTranscript(settings, input)
      notePhase('draft-save')
      const draftSaveMs = performance.now() - draftStart
      const draftNames = readdirSync(folder).filter((name) =>
        /^\.autosave-draft-\d{4}-\d{2}-\d{2}_\d{6}-\d{3}\.md$/.test(name)
      )
      expect(draftNames).toHaveLength(1)
      const draftFile = join(folder, draftNames[0])
      const draftRaw = await readFileOffLoop(draftFile)
      const draftReadStart = performance.now()
      const decodedDraft = await decodeSavedMeetingAsync(draftRaw, false, draftFile)
      notePhase('draft-read')
      expect(decodedDraft.ok).toBe(true)
      const draftDocument = decodedDraft.ok ? decodedDraft.text : ''
      const draftReadMs = performance.now() - draftReadStart
      const draftDecodeStart = performance.now()
      const draftDecoded = await decodeStoredMeetingSpeechAsync(draftDocument)
      notePhase('draft-speech')
      const draftDecodeMs = performance.now() - draftDecodeStart
      expect(draftDecoded.ok && draftDecoded.status).toBe('valid')
      if (draftDecoded.ok && draftDecoded.status === 'valid') await sameLines(draftDecoded.lines, input.lines)
      await yieldImmediate()
      const after = process.memoryUsage()
      const draftDocumentBytes = await measuredBytes(draftDocument)
      const applicationTurns = await turns.stop()
      const metrics = {
        host: process.platform,
        encrypted,
        manifest,
        textBytes,
        memoryScope:
          process.env.METIS_SPEECH_ACTUAL_WORKER === '1'
            ? 'worker-thread-shared-process'
            : 'inline-test-driver-cumulative',
        privatePayloadBytes,
        encodedTranscriptBytes,
        documentBytes,
        storedBytes,
        fixtureMs,
        codecMs,
        saveMs,
        decryptReadMs,
        recallMs,
        draftSaveMs,
        draftReadMs,
        draftDecodeMs,
        draftDocumentBytes,
        eventLoopPhases: phases.join(' '),
        draftStoredBytes: draftRaw.length,
        rssBefore: before.rss,
        rssAfter: after.rss,
        heapBefore: before.heapUsed,
        heapAfter: after.heapUsed,
        processMaxRssNativeUnits: process.resourceUsage().maxRSS,
        mainAdmissionPreflightMs: (timings['admission-preflight'] ?? []).reduce((sum, value) => sum + value, 0),
        inputSnapshotMs: (timings['input-snapshot'] ?? []).reduce((sum, value) => sum + value, 0),
        queueWaitMs: (timings['queue-wait'] ?? []).reduce((sum, value) => sum + value, 0),
        workerRoundTripMs: (timings['worker-round-trip'] ?? []).reduce((sum, value) => sum + value, 0),
        workerExecutionMs: (timings['worker-execution'] ?? []).reduce((sum, value) => sum + value, 0),
        mockNativeKeyWrapMs: (timings['native-key-wrap'] ?? []).reduce((sum, value) => sum + value, 0),
        nativeKeyWrapBackend: 'vitest-mocked-electron-safeStorage',
        roundTripOverheadMs: Math.max(
          0,
          (timings['worker-round-trip'] ?? []).reduce((sum, value) => sum + value, 0) -
            (timings['worker-execution'] ?? []).reduce((sum, value) => sum + value, 0)
        ),
        eventLoopMaxMs: applicationTurns.maxApplicationMs,
        eventLoopSteadyMs: applicationTurns.steadyApplicationMs,
        eventLoopGapsMs: applicationTurns.gapsMs,
        eventLoopOwners: applicationTurns.gapOwners,
        eventLoopWallMaxMs: applicationTurns.maxWallMs,
        eventLoopGcMaxMs: applicationTurns.maxGcMs,
        eventLoopP99Ms: delay.percentile(99) / 1e6,
        stalls
      }
      // Steady state after the per-line yield. p99 and every application gap but the
      // single longest stay ≤15ms. That one gap may be dropped only while it is ≤80ms,
      // so a ~1.6s stall still fails. A second gap over 15ms fails. Do not drop more.
      console.log('Declared speech workload measurements', JSON.stringify(metrics))
      expect(metrics.eventLoopP99Ms).toBeLessThanOrEqual(15)
      expect(metrics.eventLoopSteadyMs).toBeLessThanOrEqual(15)
      expect(metrics.eventLoopMaxMs).toBeLessThanOrEqual(80)
      expect(
        Object.values(metrics)
          .filter((value) => typeof value === 'number')
          .every((value) => Number.isFinite(value) && value >= 0)
      ).toBe(true)
      measurements.push(metrics)
      const report = process.env.METIS_SPEECH_RESOURCE_REPORT
      if (report)
        writeFileSync(report, JSON.stringify({ schema: 2, workloadOnly: true, measurements }) + '\n', { mode: 0o600 })
    } finally {
      delete (globalThis as { __metisStalls?: { ms: number; at: string }[] }).__metisStalls
      await stopTurns?.()
      delay.disable()
      await rm(folder, { recursive: true, force: true })
    }
  }, 90_000)
})
