import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { handoffAfterSignIn } from './auth-sign-in-handoff'

describe('post-auth handoff', () => {
  it('returns when the handoff finishes inside the budget', async () => {
    let ran = false
    await handoffAfterSignIn(async () => {
      ran = true
    })
    expect(ran).toBe(true)
  })

  it('returns at the budget when account-switch work never settles', async () => {
    let released = false
    const hung = handoffAfterSignIn(
      () => new Promise(() => undefined),
      async () => {
        released = true
      },
      2_000
    )
    await hung
    expect(released).toBe(true)
  })

  it('the sign-in handler does not await the handoff with no budget', () => {
    const index = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    const at = index.indexOf('ipcMain.handle(IPC.authSignIn')
    const body = index.slice(at, at + 900)
    expect(body).toMatch(/handoffAfterSignIn\(\(\) => credentialLifecycle\.onSignedIn\(enrollmentOnSignedIn\)\)/)
    expect(body).not.toMatch(/await credentialLifecycle\.onSignedIn/)
  })
})
