import type { StreamOptions, StreamHandle } from './llm/shared'
import { streamCli } from './llm/cli'
import { streamDust } from './llm/dust'
import { streamAnthropic } from './llm/anthropic'
import { streamOpenAI } from './llm/openai'
import { streamOperatorAsk } from './llm/operator-ask'
import { wrapEnterpriseStream } from './llm/enterprise-client'
import { auditLog } from './logger'
import { onDeviceSendRefusal } from './on-device-intent'

// Re-export the public types so existing `./llm` importers keep working after the strategy split.
export type { StreamHandlers, StreamOptions, StreamHandle } from './llm/shared'

/**
 * Raw strategy switch. Tests that want the unwrapped dispatcher can import this; production
 * always goes through createStream → wrapEnterpriseStream.
 */
export function dispatchStream(opts: StreamOptions): StreamHandle {
  // The last synchronous line before any provider is touched: a profile that still holds an on-device choice
  // sends nothing to any cloud AI, whoever the caller is (ask, screen check, ingest, recap, translation).
  const onDevice = onDeviceSendRefusal()
  if (onDevice) {
    queueMicrotask(() => opts.handlers.onError(onDevice))
    return { abort: () => undefined }
  }
  if (opts.viaOperator) return streamOperatorAsk(opts)
  switch (opts.kind) {
    case 'cli':
      return streamCli(opts)
    case 'dust':
      return streamDust(opts)
    case 'anthropic':
      return streamAnthropic(opts)
    case 'local':
      // No on-device model ships: a stray 'local' request fails cleanly and never reaches a cloud client.
      queueMicrotask(() => opts.handlers.onError('On-device models are not available.'))
      return { abort: () => undefined }
    default:
      return streamOpenAI(opts)
  }
}

/**
 * The one client every provider walks through: hard timeout, cancel, TTFT/TTA, answer-first
 * post-filter, secret-redacted errors. Strategies below this still own wire format.
 */
export function createStream(opts: StreamOptions): StreamHandle {
  return wrapEnterpriseStream(dispatchStream, opts, {
    onMetrics: (m) =>
      auditLog('llm.call', {
        provider: m.providerId,
        ttftMs: m.ttftMs,
        ttaMs: m.ttaMs,
        cancelled: m.cancelled,
        timedOut: m.timedOut,
        circuitOpen: m.circuitOpen
      })
  })
}
