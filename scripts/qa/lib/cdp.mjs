// Minimal Chromium DevTools client over the global WebSocket, for QA scripts that drive a packaged app through
// --remote-debugging-port. No dependency.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The overlay page's DevTools websocket URL, once the app lists it. */
export async function overlayTarget(port, timeoutMs = 90_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url))
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // The port is not open yet.
    }
    await sleep(100)
  }
  throw new Error(`the overlay page did not appear on the debugging port within ${timeoutMs} ms`)
}

export function connect(url) {
  return new Promise((ready, fail) => {
    const ws = new WebSocket(url)
    const waiting = new Map()
    let id = 0
    ws.onmessage = (message) => {
      const data = JSON.parse(message.data)
      const pending = waiting.get(data.id)
      if (!pending) return
      waiting.delete(data.id)
      clearTimeout(pending.timer)
      if (data.error) pending.reject(new Error(data.error.message))
      else pending.resolve(data.result)
    }
    ws.onerror = () => fail(new Error('the DevTools connection failed'))
    ws.onopen = () => {
      const send = (method, params = {}, timeoutMs = 20_000) =>
        new Promise((resolve, reject) => {
          const key = ++id
          const timer = setTimeout(() => {
            waiting.delete(key)
            reject(new Error(`DevTools timeout: ${method}`))
          }, timeoutMs)
          waiting.set(key, { resolve, reject, timer })
          ws.send(JSON.stringify({ id: key, method, params }))
        })
      const evaluate = async (expression, timeoutMs) => {
        const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs)
        if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.text)
        return reply.result.value
      }
      /** Poll until the expression is truthy. */
      const until = async (expression, timeoutMs = 30_000) => {
        const end = Date.now() + timeoutMs
        while (Date.now() < end) {
          if (await evaluate(expression).catch(() => false)) return
          await sleep(100)
        }
        throw new Error(`the page never satisfied: ${expression}`)
      }
      ready({ send, evaluate, until, close: () => ws.close() })
    }
  })
}
