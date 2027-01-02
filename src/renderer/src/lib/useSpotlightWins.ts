import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { isSpotlightRefReady } from '@shared/providers'
import { fetchSpotlightWinsFrom } from './spotlight-wins'

/** The customer wins woven into a follow-up email, and whether the person wants them. */
export function useSpotlightWins(settings: PublicSettings | null): {
  includeWins: boolean
  setIncludeWins: Dispatch<SetStateAction<boolean>>
  spotlightRefReady: boolean
  fetchSpotlightWins: (topic: string) => Promise<string>
} {
  // Whether to weave our wins / case studies (held by the Spotlight Ref agent) into a grounded summary.
  // On by default when Spotlight Ref is reachable — the user asked for wins surfaced by default while
  // still being able to turn them off. Ignored when Spotlight Ref is not connected (nothing to ground).
  const [includeWins, setIncludeWins] = useState(true)
  const spotlightRefReady = isSpotlightRefReady(
    settings?.hasKeys ?? {},
    settings?.dustWorkspaceId ?? '',
    settings?.providerModelsSpotlightRef ?? {},
    null
  )

  // Best-effort one-shot lookup of relevant customer wins from the Spotlight Ref agent — the ONLY agent
  // that holds our success stories. Runs a self-contained ask on a unique id and collects its text; it
  // does not go through any useAsk hook, and every stream handler filters by that id, so it can never
  // pollute the live answer/suggest/follow-up streams. Never rejects: a Dust hiccup just yields '' and the
  // email is drafted without wins. Returns '' when nothing relevant is on file.
  const fetchSpotlightWins = useCallback(
    async (topic: string): Promise<string> => {
      const refAgent = settings?.providerModelsSpotlightRef?.['dust'] ?? ''
      return spotlightRefReady && refAgent ? fetchSpotlightWinsFrom(refAgent, topic) : ''
    },
    [spotlightRefReady, settings?.providerModelsSpotlightRef]
  )
  return { includeWins, setIncludeWins, spotlightRefReady, fetchSpotlightWins }
}
