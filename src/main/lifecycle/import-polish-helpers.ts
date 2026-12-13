import type { Settings, TranscriptLine } from '@shared/ipc'
import { PROVIDERS, providerBaseUrl, requiresUserBaseUrl, type ProviderId } from '@shared/providers'
import {
  listEntities as listBrainEntities,
  readAccount as readBrainAccount,
  readPerson as readBrainPerson
} from '../brain/store'
import { localEligibleFor, localFallbackEligibleFor } from '../llm/local-routing'
import { polishBatches, type PolishLine } from '../polish'

export function resolveImportPolishCandidates(input: {
  settings: Settings
  allowed: string[] | null
  getApiKey: (provider: ProviderId) => string
}): ProviderId[] {
  const { settings, allowed, getApiKey } = input
  const localReady =
    localEligibleFor({ mode: 'summary' }, settings, 'base', allowed) ||
    localFallbackEligibleFor({ mode: 'summary' }, settings, 'base', allowed)
  const cloudReady =
    (!allowed || allowed.includes(settings.provider)) &&
    (PROVIDERS[settings.provider]?.kind === 'cli'
      ? !!settings.cliConnected[settings.provider]
      : getApiKey(settings.provider).length > 0) &&
    (!requiresUserBaseUrl(settings.provider) || !!providerBaseUrl(settings.provider, settings))
  return settings.redactSensitive
    ? localReady
      ? (['local'] as ProviderId[])
      : []
    : [...(cloudReady ? [settings.provider] : []), ...(localReady ? (['local'] as ProviderId[]) : [])]
}

export function loadPolishEntityNames(getSettings: () => Settings): string[] {
  try {
    const s2 = getSettings()
    const people = listBrainEntities(s2, 'person').map((slug) => readBrainPerson(s2, slug)?.name)
    const accounts = listBrainEntities(s2, 'account').map((slug) => readBrainAccount(s2, slug)?.name)
    return Array.from(new Set([...people, ...accounts].filter((n): n is string => !!n))).slice(0, 60)
  } catch {
    return []
  }
}

export async function runSplitBatchPolish(input: {
  lines: TranscriptLine[]
  polishOne: (batch: PolishLine[]) => Promise<string[] | null>
  logWarn: (message: string) => void
}): Promise<TranscriptLine[]> {
  const { lines, polishOne, logWarn } = input
  const out = [...lines]
  const asPolish = (l: TranscriptLine): PolishLine => ({
    speaker: l.name || l.speaker,
    t: new Date(l.t).toISOString().slice(11, 19),
    text: l.text
  })
  const applyCleaned = (cleaned: string[], at: number, count: number): void => {
    for (let i = 0; i < count; i++) {
      const next = cleaned[i]?.trim()
      if (next) out[at + i] = { ...out[at + i], text: next }
    }
  }
  let offset = 0
  for (const batch of polishBatches(lines.map(asPolish), 8)) {
    const cleaned = await polishOne(batch)
    if (cleaned) {
      applyCleaned(cleaned, offset, batch.length)
    } else if (batch.length > 1) {
      const mid = Math.ceil(batch.length / 2)
      const first = await polishOne(batch.slice(0, mid))
      if (first) applyCleaned(first, offset, mid)
      const second = await polishOne(batch.slice(mid))
      if (second) applyCleaned(second, offset + mid, batch.length - mid)
      if (!first || !second) logWarn('[polish] a split batch still failed - its lines stay raw')
    } else {
      logWarn('[polish] single-line batch unparseable - line stays raw')
    }
    offset += batch.length
  }
  return out
}
