/**
 * default-provider.contract.test.ts — MQA-219.
 *
 * What a profile with nothing set up holds. A profile that never chose gets the first ready provider when settings
 * are read (first-ready-provider.store.test.ts); this pins the placeholder under that rule.
 */
import { describe, it, expect } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from './ipc'
import { PROVIDERS, requiresUserBaseUrl } from './providers'

/** What a partial/corrupt settings.json heals this one field to. Read the field rather than parsing an
 *  empty object: several sibling fields are deliberately required, so a whole-object parse would throw. */
const schemaDefault = BaseSettingsSchema.shape.provider.parse(undefined)

describe('MQA-219 — the default provider is one decision, in one state, and is actually reachable', () => {
  it('the schema default and DEFAULT_SETTINGS agree, so a healed profile and a fresh one match', () => {
    expect(schemaDefault).toBe(DEFAULT_SETTINGS.provider)
  })

  it('the default is a real registry entry', () => {
    expect(PROVIDERS[DEFAULT_SETTINGS.provider]).toBeDefined()
  })

  it('the default is offered where the user can see it, never inside the collapsed drawer', () => {
    // 'more' is rendered behind "Experience: more models", shut by default. A default the user is
    // already on, hidden there, is a provider they cannot configure without first going hunting.
    expect(PROVIDERS[DEFAULT_SETTINGS.provider].tier).not.toBe('more')
  })

  it('the default needs no endpoint from anyone, so pasting a key is the whole setup', () => {
    expect(requiresUserBaseUrl(DEFAULT_SETTINGS.provider)).toBe(false)
  })

  it('Local AI routing is opt-in (weights still download on open)', () => {
    expect(DEFAULT_SETTINGS.provider).toBe('anthropic')
    expect(DEFAULT_SETTINGS.localLlm.enabled).toBe(false)
    expect(DEFAULT_SETTINGS.localLlm.fallback).toBe(false)
  })

  it('the on-device model still only PREEMPTS when the user asks it to', () => {
    // Tony's routing order: a toggled-on local model wins, otherwise the default provider does. These
    // must stay false or local silently becomes primary for everyone.
    expect(DEFAULT_SETTINGS.localLlm.useFor).toEqual({ suggest: false, summary: false })
  })
})

describe('Apple-grade defaults (METIS-PLATFORM-NORTH-STAR §3.4)', () => {
  it('fresh install recedes and fails closed', () => {
    expect(DEFAULT_SETTINGS.overlayLayout).toBe('hide')
    expect(DEFAULT_SETTINGS.overlayOrbStyle).toBe('jakub')
    expect(DEFAULT_SETTINGS.overlayPlacement).toBe('top-center')
    expect(DEFAULT_SETTINGS.overlayRightEdgeYByDisplay).toEqual({})
    expect(DEFAULT_SETTINGS.providerPriority).toBe('api')
    expect(DEFAULT_SETTINGS.encryptTranscripts).toBe(true)
    expect(DEFAULT_SETTINGS.operatorUrl).toBe('')
    expect(DEFAULT_SETTINGS.localLlm.enabled).toBe(false)
  })

  it('schema heals garbage overlay and orb keys to the friendly defaults', () => {
    expect(BaseSettingsSchema.shape.overlayLayout.parse(undefined)).toBe('hide')
    expect(BaseSettingsSchema.shape.overlayOrbStyle.parse(undefined)).toBe('jakub')
    expect(BaseSettingsSchema.shape.overlayPlacement.parse(undefined)).toBe('top-center')
    expect(BaseSettingsSchema.shape.overlayRightEdgeYByDisplay.parse(undefined)).toEqual({})
    expect(BaseSettingsSchema.shape.providerPriority.parse(undefined)).toBe('api')
    expect(BaseSettingsSchema.shape.encryptTranscripts.parse(undefined)).toBe(true)
  })
})
