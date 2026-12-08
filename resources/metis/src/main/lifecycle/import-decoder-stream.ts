import { createReadStream } from 'node:fs'
import type { BrowserWindow } from 'electron'
import type { ImportJob } from '../import-jobs'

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
}

export async function streamSourceAudioToDecoder(
  job: ImportJob,
  deps: ImportSourceStreamerDeps
): Promise<void> {
  const sendChunk = async (bytes: Uint8Array, done: boolean): Promise<void> => {
    const decoderWin = deps.getDecoderWindow()
    if (!decoderWin || decoderWin.isDestroyed() || deps.getDecoderJobId() !== job.jobId) {
      throw new Error('Import decoder is unavailable.')
    }
    await new Promise<void>((resolveAck, rejectAck) => {
      const timer = setTimeout(() => {
        if (deps.getSourceAck()?.jobId === job.jobId) deps.setSourceAck(null)
        rejectAck(new Error('Import decoder did not acknowledge source audio.'))
      }, 30_000)
      deps.setSourceAck({ jobId: job.jobId, resolve: resolveAck, reject: rejectAck, timer })
      decoderWin.webContents.send('import-decoder:source-chunk', { jobId: job.jobId, bytes, done })
    })
  }

  for await (const chunk of createReadStream(job.sourcePath, { highWaterMark: 1024 * 1024 })) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
    await sendChunk(bytes, false)
  }
  await sendChunk(new Uint8Array(0), true)
}
