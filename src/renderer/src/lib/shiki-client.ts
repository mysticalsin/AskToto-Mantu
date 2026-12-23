/** Asks the highlighter worker for html. The worker starts on the first request and ends when idle. */
const IDLE_MS = 30_000
// A request this late means the worker is stuck, and every later block is queued behind it. Long enough for a
// two-core PC to load all grammars on the first block.
const REQUEST_MS = 20_000

type Pending = {
  resolve: (html: string) => void
  reject: (error: Error) => void
  limit: ReturnType<typeof setTimeout>
}
const waiting = new Map<number, Pending>()
let worker: Worker | null = null
let idle: ReturnType<typeof setTimeout> | undefined
let lastId = 0

function stop(): void {
  clearTimeout(idle)
  worker?.terminate()
  worker = null
  for (const pending of waiting.values()) {
    clearTimeout(pending.limit)
    pending.reject(new Error('highlighter stopped'))
  }
  waiting.clear()
}

function start(): Worker {
  const started = new Worker(new URL('./shiki.worker.ts', import.meta.url), { type: 'module' })
  started.onmessage = (event: MessageEvent<{ id: number; html?: string; error?: string }>) => {
    const { id, html, error } = event.data
    const pending = waiting.get(id)
    if (!pending) return
    waiting.delete(id)
    clearTimeout(pending.limit)
    if (html === undefined) pending.reject(new Error(error))
    else pending.resolve(html)
    if (!waiting.size) idle = setTimeout(stop, IDLE_MS)
  }
  started.onerror = stop
  return started
}

export function highlightInWorker(code: string, lang: string, theme: string): Promise<string> {
  clearTimeout(idle)
  return new Promise((resolve, reject) => {
    worker ??= start()
    const id = ++lastId
    waiting.set(id, { resolve, reject, limit: setTimeout(stop, REQUEST_MS) })
    worker.postMessage({ id, code, lang, theme })
  })
}
