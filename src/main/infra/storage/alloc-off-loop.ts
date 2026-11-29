import { Worker } from 'node:worker_threads'

const SOURCE = `
const { parentPort } = require('node:worker_threads')
parentPort.on('message', (size) => {
  const bytes = new ArrayBuffer(size)
  parentPort.postMessage(bytes, [bytes])
})
`

let worker: Worker | undefined
let chain: Promise<void> = Promise.resolve()

function ensureWorker(): Worker {
  if (worker) return worker
  worker = new Worker(SOURCE, { eval: true })
  worker.unref()
  const drop = (): void => {
    worker = undefined
  }
  worker.on('error', drop)
  worker.on('exit', drop)
  return worker
}

/** A multi-megabyte zero-fill on the main thread is one Windows turn. The worker commits those pages. */
export function allocUnsafeOffLoop(size: number): Promise<Buffer> {
  if (size <= 0) return Promise.resolve(Buffer.allocUnsafe(0))
  // Linux allocUnsafe of this size stays under the turn budget. A worker round-trip there
  // added a longer turn than the allocation it replaced.
  if (size < 1_048_576 || process.platform !== 'win32') return Promise.resolve(Buffer.allocUnsafe(size))
  const run = chain.then(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        const current = ensureWorker()
        const fail = (error: Error): void => {
          current.off('message', done)
          reject(error)
        }
        const done = (bytes: ArrayBuffer): void => {
          current.off('error', fail)
          resolve(Buffer.from(bytes))
        }
        current.once('message', done)
        current.once('error', fail)
        current.postMessage(size)
      })
  )
  const settled = run.then(
    (buf) => buf,
    () => Buffer.allocUnsafe(size)
  )
  chain = settled.then(
    () => undefined,
    () => undefined
  )
  return settled
}

export function warmAllocOffLoop(): Promise<void> {
  if (process.platform !== 'win32') return Promise.resolve()
  ensureWorker()
  return allocUnsafeOffLoop(1_048_576).then(() => undefined)
}
