import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const PRELOAD = readFileSync(join(__dirname, '..', 'preload', 'index.ts'), 'utf8')
const SETTINGS = readFileSync(join(__dirname, '..', 'renderer', 'src', 'features', 'settings', 'AiSection.tsx'), 'utf8')

/**
 * MQA-261 — the shipped key could be destroyed in one click and never come back.
 *
 * A fresh install finishes onboarding with a working Cloudflare key nobody typed. That is the whole point
 * of the embed — and it means the user has no copy of it. The Settings key card offered an unconfirmed
 * trash icon, `clearApiKey` removed the only credential they had, and the one-shot seed marker guaranteed
 * it never returned. The card then told them to paste a `METIS_PROXY_KEY` "from your operator", which for
 * a self-serve install does not exist.
 *
 * The visible result was not an error. Asks kept working, on the on-device model, at roughly 12.2s against
 * ~0.9s through the Worker (measured on packaged 1.6.2) — so the product silently became an order of
 * magnitude slower, with nothing on screen connecting that to the click.
 *
 * The fix deliberately does NOT loosen the seed marker. The marker protects the user's intent against the
 * app on every launch; the restore is the user asking, where there is no intent to protect.
 */
describe('MQA-261 — a removed shipped key has a way back', () => {
  it('is reachable from the renderer', () => {
    expect(PRELOAD).toMatch(/restoreEmbeddedCloudflareKey: \(\)/)
    expect(SETTINGS).toMatch(/window\.toto\.restoreEmbeddedCloudflareKey\(\)/)
  })

  it('asks before removing, instead of destroying on one click', () => {
    expect(SETTINGS).toMatch(/setConfirmRemove\(true\)/)
    expect(SETTINGS).toMatch(/confirmRemove \?/)
    // The confirm must be per-provider: one armed on a different tile must not be spendable here.
    expect(SETTINGS).toMatch(/setConfirmRemove\(false\)\s*\n\s*setRestoreMsg\(null\)\s*\n\s*\}, \[provider\]\)/)
  })

  it('offers restore only when a key is available AND not currently stored', () => {
    // Restoring over a key the user chose would be exactly the overwrite the marker exists to prevent.
    expect(SETTINGS).toMatch(
      /provider === 'cloudflare' && settings\.embeddedCloudflareKeyAvailable && !settings\.hasKeys\.cloudflare/
    )
  })

  it('tells the user the key came with the app, and what losing it costs', () => {
    // Without provenance the card's own advice ("paste your METIS_PROXY_KEY from your operator") is
    // impossible to follow on a self-serve install.
    expect(SETTINGS).toMatch(/came with Metis rather than from you/)
    expect(SETTINGS).toMatch(/shipped with a Cloudflare key/)
    expect(SETTINGS).toMatch(/Restore it to keep Cloudflare answering/)
  })
})
