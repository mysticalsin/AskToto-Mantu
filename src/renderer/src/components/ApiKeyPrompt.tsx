import { KeyRound } from 'lucide-react'
import {
  COMPANY_AI_REMOVED_NOTICE,
  CONNECT_AI_NOTICE,
  ORG_ALLOWS_NO_AI_NOTICE,
  nothingConnected
} from '@shared/ask-routing'
import { PROVIDERS, type ProviderId } from '@shared/providers'

export { CONNECT_AI_NOTICE, orgBlockedNotice } from '@shared/ask-routing'

/**
 * The "add your key" prompt under the bar: a quiet inline action, never a banner. It states what is missing
 * and opens the Settings place that fixes it. A small neutral glass chip (the overlay floats over any desktop,
 * so bare text would vanish on a light one), no accent fill and no full width: the question in the bar stays
 * the loudest thing on screen. It is a real button, so keyboard and screen-reader users reach it in order.
 */
export function ApiKeyPrompt({
  label,
  connections,
  onOpen
}: {
  label: string
  /** When given and nothing at all is connected, the prompt says so instead of naming one provider. */
  connections?: Parameters<typeof nothingConnected>[0] & { allowedProviders?: readonly string[] | null }
  onOpen: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      data-api-key-prompt
      onClick={onOpen}
      className="no-drag focus-ring fade-up flex w-fit items-center gap-1.5 rounded-full border border-[var(--color-hair-soft)] bg-[var(--glass-fill-strong)] px-3 py-1 text-[12px] text-[color:var(--color-ink-2)] transition-colors hover:text-[color:var(--color-ink)]"
    >
      <KeyRound size={12} aria-hidden="true" />
      {connections?.allowedProviders?.length === 0
        ? 'Your organization allows no AI. Ask IT'
        : connections && nothingConnected(connections)
          ? 'Connect an AI'
          : label}
    </button>
  )
}

/**
 * Said once to someone Company AI answered for. It shows even when the on-device model can answer, or their
 * answers would change without a word. A plain function so the bar can fall through to its usual prompt.
 */
export function removedAiPrompt(
  settings: {
    companyAiRemovedNotice?: boolean
    allowedProviders?: readonly string[] | null
    provider?: ProviderId
    hasKeys?: Partial<Record<string, boolean>>
  } | null,
  hidden: boolean,
  open: (tab: 'ai', notice: string) => void,
  patch: (p: { companyAiRemovedNotice: boolean }) => unknown
): JSX.Element | null {
  if (hidden || !settings?.companyAiRemovedNotice) return null
  const { provider, allowedProviders: allowed, hasKeys } = settings
  const none = allowed?.length === 0
  // Another provider may already be answering: name it, so the move is never a silent one.
  const now =
    provider && hasKeys?.[provider] && (!allowed || allowed.includes(provider))
      ? `Company AI was removed. ${PROVIDERS[provider].label} is selected now`
      : null
  return (
    <ApiKeyPrompt
      label={
        none ? 'Company AI was removed. Your organization allows no AI. Ask IT' : (now ?? COMPANY_AI_REMOVED_NOTICE)
      }
      onOpen={() => {
        void patch({ companyAiRemovedNotice: false })
        const next = now ? `${now}. Choose another here if you prefer.` : CONNECT_AI_NOTICE
        open('ai', none ? ORG_ALLOWS_NO_AI_NOTICE : next)
      }}
    />
  )
}
