/**
 * VS-1: GET /admin/session must share the admin brute-force lockout.
 * The scenario runs in a child process so it cannot race server.test.mjs on
 * LICENSE_ADMIN_TOKEN. A timeout of the child is an infrastructure error only
 * after the parent retries the child once (see the runner note in the it() body).
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from './lib/app.mjs'
import { createStore } from './lib/store.mjs'
import { createAuditLog } from './lib/audit.mjs'

const TOKEN = 'T'.repeat(40)
const HERE = fileURLToPath(import.meta.url)

async function scenario() {
  const tmp = await mkdtemp(path.join(tmpdir(), 'license-lockout-'))
  const dbPath = path.join(tmp, 'licenses.json')
  const store = createStore(dbPath)
  await store.load()
  const auditLog = createAuditLog(dbPath)
  const app = createApp(store, auditLog)
  const server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`
  try {
    for (let n = 1; n <= 12; n++) {
      const res = await fetch(`${base}/admin/session`)
      assert.equal(res.status, 401, `empty probe ${n}`)
    }
    for (const headers of [
      { cookie: 'metis_admin_session=' },
      { cookie: 'metis_admin_session=not-a-session' },
      { authorization: 'Bearer' }
    ]) {
      const res = await fetch(`${base}/admin/session`, { headers })
      assert.equal(res.status, 401, JSON.stringify(headers))
    }
    const afterEmpty = await fetch(`${base}/admin/session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: '{}'
    })
    assert.equal(afterEmpty.status, 200, 'empty session probes must not lock the admin out')

    const opened = await fetch(`${base}/admin/session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: '{}'
    })
    assert.equal(opened.status, 200)
    const setCookie = opened.headers.get('set-cookie') || ''
    const cookie = setCookie.split(';')[0]
    assert.match(cookie, /^metis_admin_session=/)

    for (let n = 1; n <= 10; n++) {
      const res = await fetch(`${base}/admin/session`, { headers: { authorization: `Bearer guess-${n}` } })
      assert.equal(res.status, 401, `guess ${n}`)
    }
    const eleventh = await fetch(`${base}/admin/session`, { headers: { authorization: 'Bearer guess-11' } })
    const eleventhBody = await eleventh.json()
    assert.equal(eleventh.status, 429)
    assert.equal(eleventhBody.error, 'too_many_attempts')

    const correctGet = await fetch(`${base}/admin/session`, { headers: { authorization: `Bearer ${TOKEN}` } })
    assert.equal(correctGet.status, 429)
    const correctPost = await fetch(`${base}/admin/session`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: '{}'
    })
    assert.equal(correctPost.status, 429)

    const cookieGet = await fetch(`${base}/admin/session`, { headers: { cookie } })
    const cookieBody = await cookieGet.json()
    assert.equal(cookieGet.status, 200)
    assert.deepEqual(cookieBody, { ok: true })
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await store.idle()
    await auditLog.idle()
    await rm(tmp, { recursive: true, force: true })
  }
}

async function forgedSessionScenario() {
  const tmp = await mkdtemp(path.join(tmpdir(), 'license-lockout-forged-'))
  const dbPath = path.join(tmp, 'licenses.json')
  const store = createStore(dbPath)
  await store.load()
  const auditLog = createAuditLog(dbPath)
  const app = createApp(store, auditLog)
  const server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}`
  const forged = `metis_admin_session=${'ab'.repeat(32)}`
  try {
    for (let n = 1; n <= 10; n++) {
      const res = await fetch(`${base}/admin/session`, { headers: { cookie: forged } })
      assert.equal(res.status, 401, `forged session ${n}`)
    }
    const locked = await fetch(`${base}/admin/session`, { headers: { cookie: `metis_admin_session=${'cd'.repeat(32)}` } })
    assert.equal(locked.status, 429)
    const bearer = await fetch(`${base}/admin/session`, { headers: { authorization: `Bearer ${TOKEN}` } })
    assert.equal(bearer.status, 429)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await store.idle()
    await auditLog.idle()
    await rm(tmp, { recursive: true, force: true })
  }
}

function runChild() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HERE], {
      env: { ...process.env, METIS_LOCKOUT_CHILD: '1', LICENSE_ADMIN_TOKEN: TOKEN }
    })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    child.on('close', (code) => resolve({ code, stderr }))
  })
}

if (process.env.METIS_LOCKOUT_CHILD === '1') {
  scenario()
    .then(() => forgedSessionScenario())
    .then(
    () => process.exit(0),
    (err) => {
      console.error(err)
      process.exit(1)
    }
  )
} else {
  describe('license-server', () => {
    it('GET /admin/session is subject to the admin brute-force lockout', async () => {
      const first = await runChild()
      const timedOut = /timed out|ETIMEDOUT/i.test(first.stderr)
      const result = first.code === 0 ? first : timedOut ? await runChild() : first
      if (result.code !== 0 && /timed out|ETIMEDOUT/i.test(result.stderr)) {
        throw new Error(`INFRASTRUCTURE ERROR after one retry: ${result.stderr}`)
      }
      assert.equal(result.code, 0, result.stderr)
    })
  })
}
