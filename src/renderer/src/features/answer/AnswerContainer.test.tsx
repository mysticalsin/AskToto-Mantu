import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { transcriptStateKey } from '@shared/hash'
import { DEMO_ANSWER, DEMO_SUG } from '../../lib/app-demo'
import { deriveIslandAnswer, useAnswerContainer } from './AnswerContainer'

vi.mock('../../lib/lazy-views', () => {
  const React = require('react') as typeof import('react')
  return {
    Answer: (props: Record<string, unknown>) => React.createElement('div', props),
    Copilot: (props: Record<string, unknown>) => React.createElement('div', props),
    RecallView: () => React.createElement('div', { 'data-recall': '1' })
  }
})

type Answer = {
  id: string
  text: string
  streaming: boolean
  error: string | null
  prompt: string
  instant?: boolean
  label?: string
}

function answer(over: Partial<Answer> = {}): Answer {
  return { id: 'a1', text: 'Visible answer', streaming: false, error: null, prompt: 'Question', ...over }
}

function props(over: Record<string, unknown> = {}) {
  return {
    listen: {
      lines: [],
      text: () => '',
      listening: false,
      loading: false,
      loadingPct: null,
      recoverSystem: () => undefined
    },
    suggest: { answer: null as Answer | null },
    speculative: { answer: null as Answer | null },
    ask: { answer: answer() },
    showSpec: false,
    specWatermarkRef: { current: { meetingStart: 0, runId: '', key: 0 } },
    meetingStartRef: { current: 0 },
    mode: 'general',
    liveError: null,
    captureError: null as string | null,
    setCaptureError: vi.fn(),
    autosaveWarn: null,
    transcriptShown: false,
    settings: null,
    endReview: vi.fn(),
    capturing: false,
    retryAnswer: vi.fn(),
    goDeeper: vi.fn(),
    captureAccel: 'Meta+Shift+S',
    rightEdgePresentation: false,
    openSettings: vi.fn(),
    ...over
  }
}

function views(over: Record<string, unknown> = {}) {
  const input = props(over)
  let body: ReturnType<typeof useAnswerContainer> | undefined
  function Host() {
    body = useAnswerContainer(input as unknown as Parameters<typeof useAnswerContainer>[0])
    return body.answerBody ?? body.demoBody ?? createElement('div')
  }
  renderToStaticMarkup(createElement(Host))
  return body!
}

describe('AnswerContainer', () => {
  it('remounts Answer when the answer id changes and forwards instant verbatim', () => {
    const first = views().answerBody as ReactElement
    const second = views({ ask: { answer: answer({ id: 'a2', instant: true }) } }).answerBody as ReactElement
    expect(first.key).toBe('a1')
    expect(second.key).toBe('a2')
    expect(first.key).not.toBe(second.key)
    expect(first.props.instant).toBeUndefined()
    expect(second.props.instant).toBe(true)
    const pending = views({ capturing: true, ask: { answer: null } }).answerBody as ReactElement
    expect(pending.key).toBe('pending')
    expect(pending.props.text).toBe('')
    expect(pending.props.streaming).toBe(true)
    expect(pending.props.onRetry).toBeUndefined()
  })

  it('hides the answer body when nothing is on screen and withholds retry without a prompt', () => {
    expect(views({ ask: { answer: null }, capturing: false, captureError: null }).answerBody).toBeNull()
    expect(
      views({
        ask: { answer: answer({ id: 'recap-1', prompt: 'Summarize this meeting.' }) },
        liveRecapRunId: 'recap-1'
      }).answerBody
    ).toBeNull()
    const failed = views({ ask: { answer: answer({ prompt: '', error: 'Nothing to answer from.' }) } })
      .answerBody as ReactElement
    expect(failed.props.onRetry).toBeUndefined()
    expect(failed.props.error).toBe('Nothing to answer from.')
  })

  it('shows a blank streaming answer while a new capture replaces a finished one', () => {
    const body = views({
      capturing: true,
      ask: { answer: answer({ id: 'old', text: 'previous answer', instant: false }) }
    }).answerBody as ReactElement
    expect(body.key).toBe('old')
    expect(body.props.text).toBe('')
    expect(body.props.streaming).toBe(true)
    expect(body.props.instant).toBe(false)
    expect(body.props.onRetry).toBeUndefined()
    expect(body.props.onGoDeeper).toBeUndefined()
  })

  it('paints the speculative card only while its watermark still matches this meeting', () => {
    const key = transcriptStateKey('')
    const spec = answer({ id: 'spec', text: 'precomputed' })
    const live = answer({ id: 'live', text: 'live suggestion' })
    const listen = {
      lines: [],
      text: () => '',
      listening: true,
      loading: false,
      loadingPct: null,
      recoverSystem: () => undefined
    }
    const matched = views({
      listen,
      showSpec: true,
      speculative: { answer: spec },
      suggest: { answer: live },
      specWatermarkRef: { current: { meetingStart: 4, runId: 'spec', key } },
      meetingStartRef: { current: 4 }
    }).copilotBody as ReactElement
    expect(matched.props.suggestion).toBe(spec)
    const stale = views({
      listen,
      showSpec: true,
      speculative: { answer: spec },
      suggest: { answer: live },
      specWatermarkRef: { current: { meetingStart: 1, runId: 'spec', key } },
      meetingStartRef: { current: 4 }
    }).copilotBody as ReactElement
    expect(stale.props.suggestion).toBe(live)
  })
})

describe('deriveIslandAnswer', () => {
  const suggest = answer({ id: 's1', text: 'Say this' })
  const live = answer({ text: 'Done', streaming: false, error: null })

  it('matches the inline island for demo, streaming, complete, error, and empty states', () => {
    expect(
      deriveIslandAnswer({
        demo: 'answer',
        view: 'answer',
        suggestAnswer: suggest,
        capturing: false,
        askAnswer: live,
        captureError: null
      })
    ).toEqual({ text: DEMO_ANSWER, streaming: false, error: null })
    expect(
      deriveIslandAnswer({
        demo: 'copilot',
        view: 'answer',
        suggestAnswer: suggest,
        capturing: false,
        askAnswer: live,
        captureError: null
      })
    ).toEqual({ text: DEMO_SUG, streaming: false, error: null })
    const copilot = deriveIslandAnswer({
      demo: null,
      view: 'copilot',
      suggestAnswer: suggest,
      capturing: true,
      askAnswer: live,
      captureError: 'x'
    })
    expect(copilot).toBe(suggest)
    expect(
      deriveIslandAnswer({
        demo: null,
        view: 'answer',
        suggestAnswer: suggest,
        capturing: true,
        askAnswer: live,
        captureError: 'busy'
      })
    ).toEqual({ text: '', streaming: true, error: null })
    expect(
      deriveIslandAnswer({
        demo: null,
        view: 'answer',
        suggestAnswer: null,
        capturing: false,
        askAnswer: live,
        captureError: 'soft'
      })
    ).toEqual({ text: 'Done', streaming: false, error: 'soft' })
    expect(
      deriveIslandAnswer({
        demo: null,
        view: 'answer',
        suggestAnswer: null,
        capturing: false,
        askAnswer: answer({ error: 'hard' }),
        captureError: 'soft'
      })?.error
    ).toBe('hard')
    expect(
      deriveIslandAnswer({
        demo: null,
        view: 'answer',
        suggestAnswer: null,
        capturing: false,
        askAnswer: null,
        captureError: 'missed'
      })
    ).toEqual({ text: '', streaming: false, error: 'missed' })
    expect(
      deriveIslandAnswer({
        demo: null,
        view: 'answer',
        suggestAnswer: null,
        capturing: false,
        askAnswer: null,
        captureError: null
      })
    ).toBeNull()
  })
})
