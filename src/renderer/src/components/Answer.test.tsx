import { STALE_CLAIM_MESSAGE } from '@shared/session-context-request'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { spotlightRefUnavailableMessage } from '@shared/quick-actions'
import { screenOffNotice } from '@shared/screen-observation'
import { Answer } from './Answer'

describe('Answer capture recovery', () => {
  it('keeps the capture failure visible when the text fallback also errors', () => {
    const html = renderToStaticMarkup(
      <Answer
        text=""
        streaming={false}
        error="No API key for Claude."
        captureNotice="Screen recording permission is off."
      />
    )

    expect(html).toContain('Screen recording permission is off.')
    expect(html).toContain('No API key for Claude.')
  })
})

describe('Answer instant answers are never credited to a provider', () => {
  it('drops the instant label and does not credit a provider', () => {
    const html = renderToStaticMarkup(<Answer text="4" streaming={false} error={null} provider="claude-cli" instant />)
    expect(html).not.toContain('Instant answer')
    expect(html).not.toContain('Answered by')
    expect(html).not.toContain('Claude Code')
  })
})

describe('Answer from memory and skipped notes', () => {
  it('shows the date of a saved answer and an Ask again control', () => {
    const html = renderToStaticMarkup(
      <Answer
        text="A saved answer."
        streaming={false}
        error={null}
        cached
        cachedAt={Date.UTC(2026, 10, 12, 12)}
        onRetry={() => {}}
      />
    )
    expect(html).toContain('Saved answer from')
    expect(html).toContain('12')
    expect(html).toContain('Ask again')
  })

  it('says when the answer was written without the meeting notes', () => {
    const html = renderToStaticMarkup(
      <Answer text="An answer." streaming={false} error={null} provider="nvidia" brainSkipped />
    )
    expect(html).toContain('without your meeting notes')
  })
})

describe('Answer provider attribution', () => {
  // MQA-053: a successful failover must not be silent. state.ts keeps the previous answer on screen while
  // the next request streams, so from the second ask of a session the "thinking" branch never renders —
  // the answering provider has to be named on the answer itself.
  it('names the provider on a finished answer (MQA-053)', () => {
    const html = renderToStaticMarkup(
      <Answer text="Here is the answer." streaming={false} error={null} provider="nvidia" />
    )

    expect(html).toContain('Answered by NVIDIA')
  })

  it('stays NEUTRAL while streaming — the provider is named only after the fact (MQA-269, revises MQA-053)', () => {
    // This test used to assert the opposite ("Asking your Dust agent…"). MQA-269 retired the streaming
    // byline deliberately: the row re-renders on every failover attempt, so naming the provider narrated
    // each hop — the user watched the brand change mid-wait for a failover that had worked. The orb
    // is the liveness signal; `Answered by X` remains the one attribution surface, after the answer,
    // when it is stable and true.
    const html = renderToStaticMarkup(
      <Answer text="The previous answer, still on screen." streaming={true} error={null} provider="dust" />
    )

    // Text is already on screen here, so the status says Answering (not Thinking). It still names nobody.
    expect(html).toContain('Answering')
    expect(html).toContain('data-orb-state="working"')
    expect(html).not.toContain('Asking')
    expect(html).not.toContain('Answered by')
    expect(html).not.toContain('Dust')
  })

  it('uses Thinking + solving on the first-token wait, not a pulse or skeleton', () => {
    const html = renderToStaticMarkup(<Answer text="" streaming={true} error={null} />)
    expect(html).toContain('Thinking')
    expect(html).toContain('data-agent-status="thinking"')
    expect(html).toContain('data-orb-state="solving"')
    expect(html).toContain('data-orb-size="64"')
    expect(html).not.toContain('Still working')
    expect(html).not.toContain('shimmer')
    expect(html).not.toContain('animate-pulse')
  })

  it('stays anonymous until streamMeta names a provider (MQA-053)', () => {
    const html = renderToStaticMarkup(<Answer text="Here is the answer." streaming={false} error={null} />)

    expect(html).not.toContain('Answered by')
  })
})

describe('Answer error hints', () => {
  // MQA-089: main crafts the Dust reconnect message on purpose — the credential is an OAuth token minted by
  // the Dust CLI, so appending "update your API key" sends the user to re-enter something they never typed.
  it('does not append the API-key hint to a Dust session expiry (MQA-089)', () => {
    const html = renderToStaticMarkup(
      <Answer
        text=""
        streaming={false}
        error="Your Dust session expired and could not refresh automatically. Open Settings and reconnect Dust once."
      />
    )

    expect(html).toContain('Open Settings and reconnect Dust once.')
    expect(html).not.toContain('Your API key may be invalid or expired.')
  })

  it('still hints at the key when the credential itself expired (MQA-089)', () => {
    const html = renderToStaticMarkup(
      <Answer
        text=""
        streaming={false}
        error="DeepSeek rejected your API key (it may have been revoked, expired, or run out of credit). Open Settings → AI to re-enter it."
      />
    )

    expect(html).toContain('Your API key may be invalid or expired.')
  })
})

describe('Answer stopped by the person (PE-2, PE-3)', () => {
  it('labels a stopped partial answer as partial, never "Answered by" (PE-2)', () => {
    const html = renderToStaticMarkup(
      <Answer text="Alternate pl" streaming={false} error={null} provider="nvidia" completion="stopped" />
    )
    expect(html).toContain('Stopped. Partial answer.')
    expect(html).not.toContain('Answered by')
    expect(html).toContain('Copy')
  })

  it('says so when the byline has no provider to name (PE-2)', () => {
    const html = renderToStaticMarkup(
      <Answer text="Alternate pl" streaming={false} error={null} completion="stopped" />
    )
    expect(html).toContain('Stopped. Partial answer.')
  })

  it('still names the provider on a finished answer (PE-2)', () => {
    const html = renderToStaticMarkup(
      <Answer text="Done." streaming={false} error={null} provider="nvidia" completion="complete" />
    )
    expect(html).toContain('Answered by NVIDIA')
    expect(html).not.toContain('Stopped')
  })

  it('shows "Stopped before an answer." when nothing arrived before the stop (PE-3)', () => {
    const html = renderToStaticMarkup(
      <Answer text="" streaming={false} error={null} label="Second question" completion="stopped" />
    )
    expect(html).toContain('Stopped before an answer.')
    expect(html).toContain('Second question')
    expect(html).not.toContain('Ask a question')
  })

  it('keeps the error card for a failed run, not the stopped line (PE-3)', () => {
    const html = renderToStaticMarkup(
      <Answer text="" streaming={false} error="The provider refused the request." completion="incomplete" />
    )
    expect(html).toContain('The provider refused the request.')
    expect(html).not.toContain('Stopped')
  })

  it('announces a stopped run to screen readers with role="status"', () => {
    const html = renderToStaticMarkup(
      <Answer text="Alternate pl" streaming={false} error={null} completion="stopped" />
    )
    expect(html).toContain('Stopped. Partial answer.')
    expect(html).toMatch(/role="status"[^>]*>[^<]*Stopped\. Partial answer\./)
  })

  it('does not say the person stopped a run the app cancelled, and still says it is partial', () => {
    const html = renderToStaticMarkup(
      <Answer text="Alternate pl" streaming={false} error={null} provider="nvidia" completion="incomplete" />
    )
    expect(html).not.toContain('Stopped')
    expect(html).not.toContain('Answered by')
    expect(html).toContain('Partial answer.')
  })

  it('shows the ordinary empty card, not a stop line, when the app cancelled before any output', () => {
    const html = renderToStaticMarkup(
      <Answer text="" streaming={false} error={null} label="Second question" completion="incomplete" />
    )
    expect(html).not.toContain('Stopped')
    expect(html).toContain('Ask a question')
  })
})

describe('Answer error card (P5)', () => {
  const noop = (): void => {}
  /** The error card is the one element tagged data-answer-error: its opening tag and everything inside. */
  function card(html: string): { open: string; inner: string } {
    const m = html.match(/(<div role="(?:alert|status)" data-answer-error[^>]*>)([\s\S]*?)<\/div>/)
    expect(m, html).not.toBeNull()
    return { open: m![1], inner: m![2] }
  }
  const actions = (inner: string): string[] =>
    [...inner.matchAll(/<(?:button|a)\b[^>]*>([\s\S]*?)<\/(?:button|a)>/g)].map((x) =>
      x[1].replace(/<[^>]+>/g, '').trim()
    )

  it('is one plain sentence with no Copy action anywhere', () => {
    const html = renderToStaticMarkup(
      <Answer text="" streaming={false} error="The provider refused the request." onRetry={noop} />
    )
    const { inner } = card(html)
    expect(inner).not.toMatch(/Copy|Copied/)
    expect(html).not.toMatch(/Copy|Copied/)
    expect(inner).toContain('The provider refused the request.')
  })

  it('offers at most one action: Retry for a transient failure', () => {
    const html = renderToStaticMarkup(
      <Answer
        text=""
        streaming={false}
        error="fetch failed: ENOTFOUND api.example.test"
        onRetry={noop}
        onOpenSettings={noop}
      />
    )
    expect(actions(card(html).inner)).toEqual(['Retry'])
    expect(card(html).inner).toContain('Looks like a network problem.')
  })

  it('does not blame the network when the provider answered with a fault of its own', () => {
    const error = 'Claude answered with a problem on its side. Wait a moment, then try again.' // transientSentence in main
    const html = renderToStaticMarkup(
      <Answer text="" streaming={false} error={error} onRetry={noop} onOpenSettings={noop} />
    )
    expect(card(html).inner).toContain('Claude answered with a problem on its side.')
    expect(card(html).inner).not.toMatch(/network|connection/i)
    expect(actions(card(html).inner)).toEqual(['Retry'])
  })

  it('offers Open Settings, and only that, when the fix lives in Settings', () => {
    const html = renderToStaticMarkup(
      <Answer
        text=""
        streaming={false}
        error="Anthropic rejected your API key (401 unauthorized)."
        onRetry={noop}
        onOpenSettings={noop}
      />
    )
    expect(actions(card(html).inner)).toEqual(['Open Settings'])
    expect(card(html).inner).toContain('Your API key may be invalid or expired.')
  })

  it('keeps the raw provider message behind a Details disclosure, not on the card', () => {
    const html = renderToStaticMarkup(
      <Answer text="" streaming={false} error="Anthropic rejected your API key (401 unauthorized)." onRetry={noop} />
    )
    expect(card(html).inner).not.toContain('401 unauthorized')
    expect(html).toMatch(/<details[^>]*>\s*<summary[^>]*>Details<\/summary>[\s\S]*401 unauthorized/)
  })

  it('shows no action when nothing can fix it from here', () => {
    const html = renderToStaticMarkup(<Answer text="" streaming={false} error="Nothing to answer from." />)
    expect(actions(card(html).inner)).toEqual([])
  })

  it('a setup prompt (Spotlight Ref not set up) is neutral, not red, with one Open Settings action', () => {
    const html = renderToStaticMarkup(
      <Answer text="" streaming={false} error={spotlightRefUnavailableMessage()} onRetry={noop} onOpenSettings={noop} />
    )
    const { open, inner } = card(html)
    expect(open).not.toMatch(/danger/)
    expect(open).toContain('role="status"')
    expect(inner).toContain('Set up Dust in Settings')
    expect(actions(inner)).toEqual(['Open Settings'])
  })

  it('a real error keeps the red treatment and role=alert', () => {
    const html = renderToStaticMarkup(<Answer text="" streaming={false} error="The provider refused the request." />)
    const { open } = card(html)
    expect(open).toContain('role="alert"')
    expect(open).toMatch(/danger/)
  })

  it('a partial answer keeps its own Copy above the card, never inside it', () => {
    const html = renderToStaticMarkup(
      <Answer text="Part of an answer." streaming={false} error="The provider refused the request." onRetry={noop} />
    )
    const { inner } = card(html)
    expect(inner).not.toMatch(/Copy|Copied/)
    expect(actions(inner)).toEqual(['Retry'])
    expect(html.indexOf('Copy')).toBeGreaterThan(-1)
    expect(html.indexOf('Copy')).toBeLessThan(html.indexOf('data-answer-error'))
    // The footer under the partial answer does not repeat the card's one action.
    expect(html.slice(0, html.indexOf('data-answer-error'))).not.toContain('Retry')
  })
})

describe('Answer thinking and failures are not answer content', () => {
  it('while waiting for the first token of a new ask, the previous answer is not shown as if it were the answer', () => {
    const html = renderToStaticMarkup(
      <Answer text="The previous answer." streaming={true} error={null} awaitingFirst />
    )
    expect(html).toContain('Thinking')
    expect(html).not.toContain('The previous answer.')
  })

  it('a provider limit failure is a quiet status line, not a red alert inside the bubble', () => {
    const html = renderToStaticMarkup(
      <Answer
        text=""
        streaming={false}
        error="Codex is at its cap (resets ~2:00 PM): wait until then, or sign in for company AI in Settings → AI."
      />
    )
    expect(html).toContain('data-answer-status')
    expect(html).toContain('role="status"')
    expect(html).not.toContain('role="alert"')
    expect(html).not.toContain('Answered by')
  })

  it('offers no Retry when the line a fact-check was about is gone: it could only refuse again', () => {
    const html = renderToStaticMarkup(
      <Answer text="" streaming={false} error={STALE_CLAIM_MESSAGE} onRetry={() => {}} onOpenSettings={() => {}} />
    )
    expect(html).toContain('Press Fact-check again.')
    expect(html).not.toContain('Retry')
    expect(html).not.toContain('Open Settings')
  })

  it('offers Retry, not Settings, when the AI is rate-limited: the sentence says to wait and try again', () => {
    const html = renderToStaticMarkup(
      <Answer
        text=""
        streaming={false}
        error="Claude is rate-limited right now and no backup is configured. Add another provider in Settings → AI, or wait a moment and try again."
        onRetry={() => {}}
        onOpenSettings={() => {}}
      />
    )
    expect(html).toContain('data-answer-status')
    expect(html).toContain('Retry')
    expect(html).not.toContain('Open Settings</button>')
  })

  it('offers no Retry when a replay is refused because screen access is off', () => {
    const card = (managed: string[]): string =>
      renderToStaticMarkup(
        <Answer
          text=""
          streaming={false}
          error={screenOffNotice(managed)}
          onRetry={() => {}}
          onOpenSettings={() => {}}
        />
      )
    expect(card([])).toContain('Open Settings')
    expect(card([])).not.toContain('Retry')
    expect(card(['screenAsk'])).not.toContain('Retry')
    expect(card(['screenAsk'])).not.toContain('Open Settings')
  })

  it('does not invite a capture under the sentence that says screen access is off', () => {
    for (const managed of [[], ['screenAsk']]) {
      const html = renderToStaticMarkup(
        <Answer text="" streaming={false} error={null} captureAccel="Alt+C" captureNotice={screenOffNotice(managed)} />
      )
      expect(html).toContain('Ask a question.')
      expect(html).not.toContain('to capture')
      expect(html).not.toContain('camera button')
    }
  })
})
