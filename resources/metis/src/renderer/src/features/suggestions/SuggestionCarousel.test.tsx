import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { CardRef, CardView } from '@shared/suggestions'
import type { QuietPolicy } from '@shared/quiet-mode-settings'
import { SuggestionCarousel, SuggestionCarouselView, createOfferLatch, quietGate } from './SuggestionCarousel'
import { carouselReducer, createShownTracker, currentCard, initialCarousel, refOf } from './carousel-model'
import { AdjustSession, ackShown } from './suggestion-actions'
import { acceptOutcomeCopy } from './suggestion-copy'

describe('suggestion polling stays off until suggestions are on', () => {
  it('the overlay passes the saved switch and an empty list does not keep a clock', () => {
    const carousel = readFileSync(new URL('./SuggestionCarousel.tsx', import.meta.url), 'utf8')
    const overlay = readFileSync(new URL('../../components/OverlayToasts.tsx', import.meta.url), 'utf8')
    expect(carousel).toContain('useSuggestionList(suggestionsEnabled && !source)')
    expect(carousel).toContain('if (!suggestionsEnabled || state.cards.length === 0) return')
    expect(overlay).toContain('suggestionsEnabled={props.suggestionsEnabled === true}')
  })
})

const NOW = Date.UTC(2026, 9, 24, 12, 0)
const card = (n: number, over: Partial<CardView> = {}): CardView => ({
  id: String(n).padStart(24, '0'),
  revision: 1,
  nonce: 'f'.repeat(32),
  title: `Card ${n}`,
  evidence: [{ sourceKind: 'calendar', label: 'Budget review', eventAt: NOW, retrievedAt: NOW }],
  createdAt: NOW,
  expiresAt: NOW + 3_600_000,
  ...over
})
const policy = (proactiveSuggestion: QuietPolicy['proactiveSuggestion']): QuietPolicy => ({
  toast: 'allow',
  sound: 'allow',
  spokenReply: 'allow',
  proactiveSuggestion,
  autoAnswerCard: 'allow',
  coachCue: 'allow'
})
const handlers = {
  onPrev: vi.fn(),
  onNext: vi.fn(),
  onAccept: vi.fn(),
  onDismiss: vi.fn(),
  onEdit: vi.fn(),
  onEditChange: vi.fn(),
  onEditSave: vi.fn(),
  onEditCancel: vi.fn()
}
function view(cards: CardView[], extra: { announcement?: string; now?: number } = {}) {
  const state = carouselReducer(initialCarousel(extra.now ?? NOW), { type: 'loaded', cards, lastShownId: null })
  return renderToStaticMarkup(
    createElement(SuggestionCarouselView, {
      state,
      mode: 'settings',
      announcement: extra.announcement ?? '',
      editing: null,
      reducedMotion: false,
      ...handlers
    })
  )
}
function suggestionsApi(over: Record<string, unknown> = {}) {
  return {
    list: vi.fn(),
    checkNow: vi.fn(),
    shown: vi.fn(async () => ({ ok: true }) as const),
    accept: vi.fn(),
    dismiss: vi.fn(),
    adjust: vi.fn(async () => ({ ok: true, revision: 2 }) as const),
    ...over
  } as unknown as Window['toto']['suggestions']
}

/** Main's rule in miniature: one shown slot, and accept is honoured only for the card in it, then empties it. */
function slotApi() {
  let slot: CardRef | null = null
  return suggestionsApi({
    shown: vi.fn(async (ref: CardRef) => {
      slot = ref
      return { ok: true } as const
    }),
    accept: vi.fn(async (ref: CardRef) => {
      if (!slot || slot.id !== ref.id || slot.revision !== ref.revision || slot.nonce !== ref.nonce)
        return { ok: false, reason: 'stale' } as const
      slot = null
      return { ok: true, sources: [] } as const
    })
  })
}

describe('suggestion carousel (G69)', () => {
  it('overlay renders nothing and offers once when proactiveSuggestion is not allow', () => {
    expect(
      renderToStaticMarkup(createElement(SuggestionCarousel, { mode: 'overlay', quietPolicy: policy('defer') }))
    ).toBe('')
    expect(quietGate('overlay', policy('defer'))).toBe('hold')
    expect(quietGate('overlay', null)).toBe('hold')
    expect(quietGate('overlay', policy('allow'))).toBe('show')
    const offer = vi.fn()
    const latch = createOfferLatch(offer)
    latch.update('hold', true)
    latch.update('hold', true)
    expect(offer).toHaveBeenCalledTimes(1)
    latch.update('hold', false)
    latch.update('hold', true)
    expect(offer).toHaveBeenCalledTimes(2)
    latch.update('show', true)
    expect(offer).toHaveBeenCalledTimes(2)
  })

  it('settings mode ignores quiet', () => {
    expect(quietGate('settings', policy('drop'))).toBe('show')
    expect(quietGate('settings', null)).toBe('show')
  })

  it('carousel and slide ARIA roles and labels', () => {
    const html = view([card(1), card(2)])
    expect(html).toContain('role="region"')
    expect(html).toContain('aria-roledescription="carousel"')
    expect(html).toContain('aria-label="Suggestions"')
    expect(html).toContain('aria-roledescription="slide"')
    expect(html).toContain('aria-label="Suggestion 1 of 2"')
    expect(html).toContain('aria-label="Previous suggestion"')
    expect(html).toContain('aria-label="Next suggestion"')
    expect(html).toContain('aria-live="polite"')
  })

  it('stale card has Accept disabled', () => {
    const fresh = view([card(1)])
    expect(fresh.match(/<button\b[^>]*>Accept<\/button>/)?.[0]).not.toMatch(/\sdisabled(?:=|>)/)
    const expired = view([card(1, { expiresAt: NOW })])
    expect(expired).toContain('Expired')
    expect(expired.match(/<button\b[^>]*>Accept<\/button>/)?.[0]).toMatch(/\sdisabled(?:=|>)/)
  })

  it('accept ok announces Sources list', () => {
    const text = acceptOutcomeCopy({ ok: true, sources: ['Budget review'] })
    expect(view([card(1)], { announcement: text })).toContain('Accepted. Sources: Budget review')
  })

  it('adjust cancel keeps original title', async () => {
    const api = suggestionsApi()
    const original = card(1)
    const session = new AdjustSession(api, original)
    expect((await session.draft('Prep the forecast')).ok).toBe(true)
    await session.cancel()
    const ref = { id: original.id, revision: 1, nonce: original.nonce }
    expect(vi.mocked(api.adjust).mock.calls).toEqual([
      [{ ...ref, action: 'draft', title: 'Prep the forecast' }],
      [{ ...ref, action: 'cancel' }]
    ])
    expect(view([original])).toContain('Card 1')
    const saved = new AdjustSession(api, original)
    await saved.draft('Prep the forecast')
    await saved.save()
    expect(vi.mocked(api.adjust).mock.calls.at(-1)).toEqual([{ ...ref, action: 'commit' }])
    // A session with no draft sends nothing on cancel.
    const idle = new AdjustSession(api, original)
    const before = vi.mocked(api.adjust).mock.calls.length
    await idle.cancel()
    expect(vi.mocked(api.adjust).mock.calls.length).toBe(before)
  })

  it('shown is acked once per revision', async () => {
    const api = suggestionsApi()
    const tracker = createShownTracker()
    await ackShown(api, tracker, card(1))
    await ackShown(api, tracker, card(1))
    await ackShown(api, tracker, card(1, { revision: 2 }))
    expect(vi.mocked(api.shown).mock.calls).toEqual([
      [{ id: card(1).id, revision: 1, nonce: card(1).nonce }],
      [{ id: card(1).id, revision: 2, nonce: card(1).nonce }]
    ])
  })

  it('a card shown again after Previous is acked again, so Accept is honoured', async () => {
    const api = slotApi()
    const tracker = createShownTracker()
    let state = carouselReducer(initialCarousel(NOW), { type: 'loaded', cards: [card(1), card(2)], lastShownId: null })
    const ack = () => ackShown(api, tracker, currentCard(state)!)
    await ack()
    state = carouselReducer(state, { type: 'next' })
    await ack()
    state = carouselReducer(state, { type: 'prev' })
    await ack()
    expect(vi.mocked(api.shown).mock.calls.map(([ref]) => ref.id)).toEqual([card(1).id, card(2).id, card(1).id])
    expect(await api.accept(refOf(card(1)))).toEqual({ ok: true, sources: [] })
  })

  it('the card the carousel falls back to after an accept is acked again', async () => {
    const api = slotApi()
    const tracker = createShownTracker()
    let state = carouselReducer(initialCarousel(NOW), { type: 'loaded', cards: [card(1), card(2)], lastShownId: null })
    const ack = () => ackShown(api, tracker, currentCard(state)!)
    await ack()
    state = carouselReducer(state, { type: 'next' })
    await ack()
    expect(await api.accept(refOf(card(2)))).toEqual({ ok: true, sources: [] })
    state = carouselReducer(state, { type: 'removed', id: card(2).id })
    await ack()
    expect(vi.mocked(api.shown).mock.calls.at(-1)?.[0].id).toBe(card(1).id)
    expect(await api.accept(refOf(card(1)))).toEqual({ ok: true, sources: [] })
  })
})
