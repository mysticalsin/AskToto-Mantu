import { createReadStream } from 'node:fs'
import type { BrowserWindow } from 'electron'
import type { ImportJob } from '../import-jobs'
import { openFileByteSource, openImportAudioStream, type ImportAudioStream } from '../import-demux'
import { IMPORT_NOT_MEDIA, sniffMediaFile } from '../import-magic'

export interface ImportSourceAckSlot {
  jobId: string
  resolve: () => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export interface ImportSourceStreamerDeps {
  getDecoderWindow: () => BrowserWindow | null
  getDecoderJobId: () => string | null
  getSourceAck: () => ImportSourceAckSlot | null
  setSourceAck: (slot: ImportSourceAckSlot | null) => void
  /** 0–99 as decoded audio reaches transcription (100 is the saved transcript plus recap). */
  reportProgress?: (pct: number) => Promise<void> | void
}

/** Encoded packets per batch: about half a minute of a typical AAC or MP3 recording. */
const STREAM_BATCH_BYTES = 256 * 1024
/** A raw source segment is only copied, so its acknowledgement is immediate. */
const SOURCE_ACK_TIMEOUT_MS = 30_000
/** A packet batch is acknowledged after it is decoded and its chunks were accepted, which can include transcription. */
const STREAM_ACK_TIMEOUT_MS = 10 * 60_000

/**
 * Feeds the hidden decoder window (MEETINGS-FR-26). MP4/M4A/MOV, MP3 and WAV stream as the audio track's packets,
 * one acknowledged batch at a time; anything else is sent as raw bytes for the whole-file Chromium decoder.
 */
export async function streamSourceAudioToDecoder(job: ImportJob, deps: ImportSourceStreamerDeps): Promise<void> {
  const send = async (channel: string, payload: unknown, timeoutMs: number): Promise<void> => {
    const decoderWin = deps.getDecoderWindow()
    if (!decoderWin || decoderWin.isDestroyed() || deps.getDecoderJobId() !== job.jobId) {
      throw new Error('Import decoder is unavailable.')
    }
    await new Promise<void>((resolveAck, rejectAck) => {
      const timer = setTimeout(() => {
        if (deps.getSourceAck()?.jobId === job.jobId) deps.setSourceAck(null)
        rejectAck(new Error('Import decoder did not acknowledge source audio.'))
      }, timeoutMs)
      deps.setSourceAck({ jobId: job.jobId, resolve: resolveAck, reject: rejectAck, timer })
      decoderWin.webContents.send(channel, payload)
    })
  }

  // Re-checked here, not only at pick time: the file may have been swapped since, and nothing reaches a decoder
  // until its magic bytes say audio or video.
  const media = await sniffMediaFile(job.sourcePath).catch(() => {
    throw new Error('The selected recording is no longer available.')
  })
  if (!media) throw new Error(IMPORT_NOT_MEDIA)
  const file = await openFileByteSource(job.sourcePath)
  try {
    const stream = await openImportAudioStream(file).catch(() => null)
    if (stream) {
      await sendStream(job.jobId, stream, send, deps.reportProgress)
      return
    }
  } finally {
    await file.close()
  }

  for await (const chunk of createReadStream(job.sourcePath, { highWaterMark: 1024 * 1024 })) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
    await send('import-decoder:source-chunk', { jobId: job.jobId, bytes, done: false }, SOURCE_ACK_TIMEOUT_MS)
  }
  await send(
    'import-decoder:source-chunk',
    { jobId: job.jobId, bytes: new Uint8Array(0), done: true },
    SOURCE_ACK_TIMEOUT_MS
  )
}

async function sendStream(
  jobId: string,
  stream: ImportAudioStream,
  send: (channel: string, payload: unknown, timeoutMs: number) => Promise<void>,
  reportProgress: ImportSourceStreamerDeps['reportProgress']
): Promise<void> {
  await send('import-decoder:stream-config', { jobId, config: stream.config }, SOURCE_ACK_TIMEOUT_MS)
  const durationUs = stream.config.durationSec ? stream.config.durationSec * 1e6 : 0
  let lastPct = -1
  for await (const packets of stream.batches(STREAM_BATCH_BYTES)) {
    await send('import-decoder:packets', { jobId, packets, done: false }, STREAM_ACK_TIMEOUT_MS)
    const last = packets[packets.length - 1]
    if (durationUs > 0 && last && reportProgress) {
      const pct = Math.min(99, Math.floor(((last.timestampUs + last.durationUs) / durationUs) * 100))
      if (pct > lastPct) {
        lastPct = pct
        await reportProgress(pct)
      }
    }
  }
  await send('import-decoder:packets', { jobId, packets: [], done: true }, STREAM_ACK_TIMEOUT_MS)
}
