/**
 * Loopback CDP helper. Screenshots, heap, mouse input and target lists only.
 * Expressions are built by this file and rejected if they would sign in, open
 * OS permission settings, or set a provider key.
 */
import { stressError } from './guards.mjs'

const BANNED_SNIPPETS = [
  'signIn',
  'requestPermissions',
  'openSystemSettings',
  'openPermission',
  'setApiKey',
  'dustLogin',
  'cliLogin',
  'ci_motion_profile',
  'spctl',
  'tccutil',
  'find-generic-password'
]

export function assertExpressionSafe(expression) {
  for (const snippet of BANNED_SNIPPETS) {
    if (expression.includes(snippet)) {
      throw stressError('STRESS_COMMAND', `refuse CDP expression containing ${snippet}`)
    }
  }
  return expression
}

export function pageProbeExpression() {
  return assertExpressionSafe(`(() => {
    const text = document.body ? String(document.body.innerText || '').slice(0, 4000) : ''
    return {
      osPermission: /system settings|screen recording|microphone access/i.test(text),
      consent: Boolean(document.querySelector('#cloud-speech-consent-title')),
      coach: Boolean(document.querySelector('[aria-label*="coach" i], [data-testid*="coach" i]')),
      listening: Boolean(document.querySelector('[aria-label="End meeting"]')),
      start: Boolean(document.querySelector('[aria-label="Start listening"]'))
    }
  })()`)
}

export function clickLabelExpression(label) {
  const allowed = new Set(['Start listening', 'End meeting', 'Cancel', 'Allow and start'])
  if (!allowed.has(label)) throw stressError('STRESS_COMMAND', `refuse to click ${label}`)
  return assertExpressionSafe(`(() => {
    const label = ${JSON.stringify(label)}
    const root = label === 'Cancel' || label === 'Allow and start'
      ? document.querySelector('[aria-labelledby="cloud-speech-consent-title"]')
      : document
    const node = root && [...root.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') || button.textContent || '').trim() === label)
    if (!node) return { applied: false, label }
    node.click()
    return { applied: true, label }
  })()`)
}

export function saveDraftExpression(payload) {
  return assertExpressionSafe(`(() => {
    const api = window.toto
    if (!api || typeof api.saveDraftTranscript !== 'function') return { applied: false, reason: 'saveDraftTranscript unavailable' }
    const payload = ${JSON.stringify(payload)}
    return api.saveDraftTranscript(payload).then((result) => ({ applied: true, status: result && result.status })).catch((error) => ({ applied: false, reason: String(error && error.message || error) }))
  })()`)
}

export function heapExpression() {
  return assertExpressionSafe(`(() => {
    const memory = performance && performance.memory
    return memory ? { usedBytes: memory.usedJSHeapSize, totalBytes: memory.totalJSHeapSize } : null
  })()`)
}

function once(socket, event, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(stressError('STRESS_TIMEOUT', `CDP ${event} timed out`)), timeoutMs)
    socket.addEventListener(event, () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
    socket.addEventListener('error', () => {
      clearTimeout(timer)
      reject(stressError('STRESS_CDP', 'CDP socket error'))
    }, { once: true })
  })
}

export function assertListenerOwned(port, listenerPids, ownedPids) {
  const allowed = ownedPids instanceof Set ? ownedPids : new Set(ownedPids || [])
  if (!listenerPids || listenerPids.length === 0) {
    throw stressError('STRESS_PORT', `port ${port} is not held by the launched app`)
  }
  const foreign = listenerPids.filter((pid) => !allowed.has(pid))
  if (foreign.length > 0) {
    throw stressError('STRESS_PORT', `port ${port} is held by pid ${foreign.join(', ')}; refusing to attach`)
  }
}

export function assertPortFree(listenerPids, port) {
  if (listenerPids?.length) {
    throw stressError('STRESS_PORT', `port ${port} is already in use by pid ${listenerPids.join(', ')}`)
  }
}

export async function connectCdp(port, { timeoutMs = 15_000, fetchImpl = globalThis.fetch, Socket = globalThis.WebSocket, listenerPids, ownedPids } = {}) {
  if (!ownedPids) throw stressError('STRESS_PORT', 'CDP attach requires the launched pid set')
  assertListenerOwned(port, listenerPids, ownedPids)
  const listResponse = await fetchImpl(`http://127.0.0.1:${port}/json/list`)
  if (!listResponse.ok) throw stressError('STRESS_CDP', `CDP list returned ${listResponse.status}`)
  const targets = await listResponse.json()
  const page = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl)
  if (!page) throw stressError('STRESS_CDP', 'CDP has no page target')
  const socket = new Socket(page.webSocketDebuggerUrl)
  await once(socket, 'open', timeoutMs)
  let nextId = 0
  const pending = new Map()
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (!message.id || !pending.has(message.id)) return
    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) reject(stressError('STRESS_CDP', message.error.message || 'CDP error'))
    else resolve(message.result)
  })
  const send = (method, params = {}, callTimeoutMs = timeoutMs) => {
    const id = ++nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(stressError('STRESS_TIMEOUT', `CDP ${method} timed out`))
      }, callTimeoutMs)
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        }
      })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
  return {
    port,
    targets,
    send,
    close: () => socket.close()
  }
}

export async function captureScreenshot(session) {
  await session.send('Page.enable')
  const shot = await session.send('Page.captureScreenshot', { format: 'png' })
  return Buffer.from(shot.data, 'base64')
}

export async function readHeap(session) {
  await session.send('HeapProfiler.enable').catch(() => {})
  await session.send('HeapProfiler.collectGarbage').catch(() => {})
  await session.send('Runtime.enable').catch(() => {})
  const evaluated = await session.send('Runtime.evaluate', {
    expression: heapExpression(),
    returnByValue: true
  })
  const usage = await session.send('Runtime.getHeapUsage').catch(() => null)
  return { performance: evaluated?.result?.value ?? null, usage }
}

export async function dispatchMouse(session, { type, x, y }) {
  await session.send('Input.dispatchMouseEvent', { type, x, y, button: 'none' })
}

export async function listTargets(port, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(`http://127.0.0.1:${port}/json/list`)
  if (!response.ok) throw stressError('STRESS_CDP', `CDP list returned ${response.status}`)
  return response.json()
}
