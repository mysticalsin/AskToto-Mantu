/**
 * ask-step-up.ts: one ask's hand-over from the cheap model to the step-up model.
 *
 * The ask path opens a leg for each attempt. A leg that may hand over carries the rule, runs the stream through
 * the gate, and on the marker stops its own stream and asks again one step up. There is at most one step up per
 * ask, and the request after it carries no rule.
 */
import type { AskStart, Settings } from '@shared/ipc'
import { claudeParams, wireParams } from '@shared/model-ladder'
import {
  applyInteractiveGuardrail,
  type ModelTier,
  pinsDustBaseAgent,
  PROVIDERS,
  type ProviderId,
  reasoningEffortFor,
  resolveModelTier
} from '@shared/providers'
import { createStepUpGate, mayAskForStepUp, STEP_UP_RULE } from '@shared/step-up-signal'

type ModelSettings = Pick<Settings, 'providerModels' | 'providerModelsThinking' | 'providerModelsDeep'>

/** True when asking `model` again one step up sends a different request. A CLI's flags follow the model. */
function sendsMoreEffort(provider: ProviderId, model: string, mode: string): boolean {
  const { kind } = PROVIDERS[provider]
  if (kind === 'cli') return false
  const sent = (tier: ModelTier): string => {
    const effort = reasoningEffortFor(provider, tier, false)
    return JSON.stringify(
      kind === 'anthropic' ? claudeParams(model, { mode, effort }).body : wireParams(provider, model, effort).fields
    )
  }
  return sent('think') !== sent('base')
}

/** True when one step up is a different model on `provider`, or the same model with more effort. */
export function hasStepUpModel(
  provider: ProviderId,
  settings: ModelSettings,
  ask: { mode: string; agentOverride?: string }
): boolean {
  if (provider === 'local' || ask.agentOverride) return false
  const at = (tier: ModelTier): string =>
    provider === 'dust' && pinsDustBaseAgent({ mode: ask.mode, tier })
      ? (settings.providerModels.dust || '').trim()
      : applyInteractiveGuardrail(
          provider,
          tier,
          resolveModelTier(
            provider,
            settings.providerModels,
            settings.providerModelsThinking,
            tier,
            settings.providerModelsDeep
          )
        )
  const up = at('think')
  return up !== '' && (up !== at('base') || sendsMoreEffort(provider, up, ask.mode))
}

export interface StepUpLeg {
  /** Appended to the request's instructions; empty when this leg may not hand over. */
  readonly rule: string
  readonly handedOver: boolean
  /** What of this piece may be shown now. */
  push(text: string): string
  /** The stream ended: what was still held. */
  end(): string
  /** Keeps the stream handle so a hand-over can stop it. False when it has already handed over. */
  attach(handle: { abort(): void }): boolean
  /** Goes one step up now (marker, or an empty or declined cheap answer). False when this leg may not. */
  escalate(): boolean
}

export function createAskStepUp(input: {
  req: Pick<AskStart, 'mode' | 'kind' | 'routeOn' | 'agentOverride'>
  settings: ModelSettings & Pick<Settings, 'thinkingMode'>
  localOnly: boolean
  /** A company policy or the operator chose this provider's model: that choice stands. */
  pinned(provider: ProviderId): boolean
}): { readonly taken: boolean; leg(provider: ProviderId, tier: ModelTier, goUp: () => void): StepUpLeg } {
  const { req, settings } = input
  let taken = false
  return {
    get taken() {
      return taken
    },
    leg(provider, tier, goUp) {
      const allowed = mayAskForStepUp({
        mode: req.mode,
        kind: req.kind,
        routeOn: req.routeOn,
        tier,
        thinkingMode: settings.thinkingMode,
        stepUpReady: !input.pinned(provider) && hasStepUpModel(provider, settings, req),
        localOnly: input.localOnly,
        isStepUp: taken
      })
      const gate = allowed ? createStepUpGate() : null
      let stream: { abort(): void } | null = null
      let handedOver = false
      const escalate = (): boolean => {
        if (!allowed || handedOver) return false
        handedOver = true
        taken = true
        gate?.abort()
        stream?.abort()
        goUp()
        return true
      }
      return {
        rule: allowed ? `\n\n${STEP_UP_RULE}` : '',
        get handedOver() {
          return handedOver
        },
        push(text) {
          if (handedOver) return ''
          if (!gate) return text
          const out = gate.push(text)
          if (out.handOver) escalate()
          return out.text
        },
        end: () => (handedOver || !gate ? '' : gate.end().text),
        attach(handle) {
          if (handedOver) handle.abort()
          else stream = handle
          return !handedOver
        },
        escalate
      }
    }
  }
}
