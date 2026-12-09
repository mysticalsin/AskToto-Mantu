import { PROVIDERS, detectProvider, type ProviderId } from '@shared/providers'

const CLI_PROVIDERS = new Set<ProviderId>(['dust', 'claude-cli', 'codex-cli'])

/** Friendly hint for an auto-detected or ambiguous pasted key. */
export function detectHint(
  value: string,
  current: ProviderId,
  allowed: string[] | null
): { kind: 'ok' | 'tip'; text: string } | null {
  const v = value.trim()
  if (!v) return null
  const id = detectProvider(v)
  if (id) {
    if (id === current || CLI_PROVIDERS.has(id)) return { kind: 'ok', text: `Detected ${PROVIDERS[id].label}.` }
    if (allowed && !allowed.includes(id)) {
      return { kind: 'tip', text: `Detected ${PROVIDERS[id].label}, restricted by your organization.` }
    }
    return { kind: 'ok', text: `Detected ${PROVIDERS[id].label}. Selected automatically.` }
  }
  if (/^sk-/.test(v)) {
    return {
      kind: 'tip',
      text: 'This key shape is shared by several providers. Paste it in API keys to detect automatically.'
    }
  }
  return null
}
