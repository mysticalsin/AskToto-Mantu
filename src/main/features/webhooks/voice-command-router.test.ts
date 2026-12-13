import { describe, expect, it, vi } from 'vitest'
import type { VoiceCommandRoute } from '@shared/local-tools'
import { verifyWebhookSignature } from './meeting-webhooks'
import { dispatchVoiceCommand, matchVoiceCommandRoute, type VoiceCommandFetch } from './voice-command-router'

const ROUTES: VoiceCommandRoute[] = [
  {
    id: 'r1',
    triggerPhrase: 'send to webhook',
    targetKind: 'webhook',
    target: 'https://hooks.example.com/voice',
    enabled: true
  },
  {
    id: 'r2',
    triggerPhrase: 'send to webhook urgent',
    targetKind: 'webhook',
    target: 'https://hooks.example.com/urgent',
    enabled: true
  },
  { id: 'r3', triggerPhrase: 'ask claude code', targetKind: 'cli', target: 'claude', enabled: true },
  { id: 'r4', triggerPhrase: 'disabled route', targetKind: 'cli', target: 'codex', enabled: false }
]

describe('voice-command-router', () => {
  it('matches longest enabled trigger phrase ignoring case and punctuation', () => {
    const m1 = matchVoiceCommandRoute('Send to webhook, urgent: summarize the Q4 roadmap', ROUTES)
    expect(m1?.route.id).toBe('r2')
    expect(m1?.prompt).toBe('summarize the Q4 roadmap')

    const m2 = matchVoiceCommandRoute('Ask Claude Code: explain sender-auth', ROUTES)
    expect(m2?.route.id).toBe('r3')
    expect(m2?.prompt).toBe('explain sender-auth')

    expect(matchVoiceCommandRoute('disabled route do something', ROUTES)).toBeNull()
    expect(matchVoiceCommandRoute('unrelated dictation sentence', ROUTES)).toBeNull()
  })

  it('dispatches HMAC-signed SSE streaming webhooks and emits chunks incrementally', async () => {
    const match = matchVoiceCommandRoute('send to webhook draft follow up', ROUTES)!
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"delta":"Hello "}\n\n'))
        controller.enqueue(encoder.encode('data: {"delta":"world"}\n\ndata: [DONE]\n\n'))
        controller.close()
      }
    })

    let capturedHeaders: Record<string, string> = {}
    let capturedBody = ''
    const fetchImpl: VoiceCommandFetch = vi.fn(async (_url, init) => {
      capturedHeaders = init.headers
      capturedBody = init.body
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        text: async () => '',
        body: stream
      }
    })

    const received: string[] = []
    const res = await dispatchVoiceCommand({
      match,
      fetchImpl,
      secret: 'voice-secret',
      now: () => 1_765_224_000_000,
      onChunk: (c) => received.push(c)
    })

    expect(res).toEqual({
      ok: true,
      kind: 'webhook',
      routeId: 'r1',
      httpStatus: 200,
      responseText: 'Hello world',
      chunks: ['Hello ', 'world']
    })
    expect(received).toEqual(['Hello ', 'world'])
    expect(capturedHeaders['X-Metis-Event']).toBe('voice.command')
    expect(
      verifyWebhookSignature(
        'voice-secret',
        Number(capturedHeaders['X-Metis-Timestamp']),
        capturedBody,
        capturedHeaders['X-Metis-Signature']
      )
    ).toBe(true)
  })

  it('parses JSON webhook responses and rejects unsafe webhook schemes', async () => {
    const match = matchVoiceCommandRoute('send to webhook ping', ROUTES)!
    const fetchImpl: VoiceCommandFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({ response: 'Queued successfully' })
    }))

    const jsonRes = await dispatchVoiceCommand({ match, fetchImpl })
    expect(jsonRes).toEqual({
      ok: true,
      kind: 'webhook',
      routeId: 'r1',
      httpStatus: 200,
      responseText: 'Queued successfully',
      chunks: ['Queued successfully']
    })

    const unsafeRes = await dispatchVoiceCommand({
      match: {
        route: { ...ROUTES[0], target: 'http://insecure.example.com/voice' },
        prompt: 'test',
        rawUtterance: 'send to webhook test'
      },
      fetchImpl
    })
    expect(unsafeRes.ok).toBe(false)
  })

  it('formats local CLI handoff payloads safely without spawning processes', async () => {
    const match = matchVoiceCommandRoute('ask claude code review this diff', ROUTES)!
    const res = await dispatchVoiceCommand({ match })
    expect(res).toEqual({
      ok: true,
      kind: 'cli',
      routeId: 'r3',
      cli: 'claude',
      prompt: 'review this diff',
      args: ['review this diff'],
      argvPreview: 'claude "review this diff"'
    })

    const badCli = await dispatchVoiceCommand({
      match: {
        route: { id: 'bad', triggerPhrase: 'run', targetKind: 'cli', target: 'rm -rf /', enabled: true },
        prompt: 'x',
        rawUtterance: 'run x'
      }
    })
    expect(badCli.ok).toBe(false)
  })
})
