/** Settings, Speech & dictation: every speech model, with its own download, use and remove. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SpeechModelAction, SpeechModelCard, SpeechModelsReply } from '@shared/speech-model-cards'
import type { SpeechModelProblem } from '@shared/speech-model-choice'
import type { SpeechModelEngine, SpeechModelId, SpeechModelRow } from '@shared/speech-model-table'
import { formatWhisperTierSize } from '@shared/whisper-device-tier'
import { TextButton } from '../../components/ui'
import { dispatchSpeechTierChanged } from './speech-tier-store'

export const WARNINGS: Readonly<Record<SpeechModelProblem, string>> = {
  slow: 'Too slow here for live meetings',
  memory: 'May slow this computer down',
  cores: 'May slow this computer down',
  'free-memory': 'May slow this computer down',
  disk: 'Not enough free disk space',
  'language-detection': 'Choose a language: this model cannot detect it',
  language: 'Does not cover your language',
  component: 'Cannot run on this computer.'
}

/** A card's warning. Whisper is named only where it does this model's meetings. */
export function warningOf(card: Pick<SpeechModelCard, 'problem' | 'whisperStandsIn'>): string | undefined {
  if (!card.problem) return undefined
  return card.whisperStandsIn ? `${WARNINGS[card.problem]} Whisper does the meetings.` : WARNINGS[card.problem]
}

function status(card: SpeechModelCard): string {
  const size = formatWhisperTierSize(card.downloadBytes)
  switch (card.state) {
    case 'not-downloaded':
      return `Not on this computer (${size})`
    case 'downloading':
      return `Downloading, ${Math.round(card.progress * 100)} %`
    case 'failed':
      return `Download failed: ${card.error ?? 'unknown reason'}`
    case 'ready':
      return 'Ready to use'
    case 'in-use':
      return 'In use'
    case 'selected':
      return 'Selected'
    case 'included':
      return 'Included with Métis'
    case 'blocked':
      return 'Your organization manages this'
  }
}

/** Codes read as a list up to about two lines; beyond that the count says more. */
function coverage(languages: SpeechModelRow['languages']): string {
  if (languages === 'all') return 'All languages'
  return languages.length > 30 ? `${languages.length} languages` : languages.join(', ').toUpperCase()
}

const ACTIONS: Readonly<Record<SpeechModelCard['state'], readonly (readonly [string, SpeechModelAction])[]>> = {
  'not-downloaded': [['Download', 'download']],
  downloading: [['Cancel', 'cancel']],
  failed: [['Try again', 'download']],
  ready: [
    ['Use', 'use'],
    ['Remove', 'remove']
  ],
  'in-use': [['Remove', 'remove']],
  selected: [['Remove', 'remove']],
  included: [['Use', 'use']],
  blocked: []
}

export function SpeechModelCardList({
  cards,
  removing,
  onAction
}: {
  cards: readonly SpeechModelCard[]
  removing?: SpeechModelId | null
  onAction: (action: SpeechModelAction, card: SpeechModelCard) => void
}): JSX.Element {
  return (
    <section data-testid="speech-model-cards" className="flex flex-col gap-2">
      <h3 className="m-0 text-[13px] font-medium text-[color:var(--cl-foreground)]">Speech on this computer</h3>
      {cards.map((card) => (
        <div
          key={card.id}
          data-testid={`speech-model-${card.id}`}
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cl-border)] bg-[color:var(--color-chip-wash)] p-3 text-[12px] text-[color:var(--cl-foreground)]"
        >
          <div className="flex flex-col gap-0.5">
            <span className="text-[13px] font-medium">
              {card.label}
              {card.picked ? ' · Picked for this computer' : ''}
            </span>
            <span>
              {status(card)} · {coverage(card.languages)}
            </span>
            {card.problem ? <span>{warningOf(card)}</span> : null}
          </div>
          <div className="flex gap-2">
            {card.update && card.state !== 'downloading' ? (
              <TextButton onClick={() => onAction('download', card)}>Update</TextButton>
            ) : null}
            {ACTIONS[card.state]
              // Parakeet ships or downloads as its own pack: it is not removed from here.
              .filter(([, action]) => action !== 'remove' || card.id !== 'parakeet-v3')
              // Nothing to fetch or use where it cannot run; its files can still be removed.
              .filter(([, action]) => card.problem !== 'component' || (action !== 'download' && action !== 'use'))
              .map(([label, action]) => (
                <TextButton key={action} onClick={() => onAction(action, card)}>
                  {action === 'remove' && removing === card.id ? 'Confirm removal' : label}
                </TextButton>
              ))}
          </div>
        </div>
      ))}
    </section>
  )
}

type Bridge = (request?: { action: SpeechModelAction; id?: SpeechModelId }) => Promise<SpeechModelsReply>

export function SpeechModelCards({
  onUse,
  onCards,
  choice
}: {
  /** Saves the engine through Settings too, so this window redraws. */
  onUse: (engine: SpeechModelEngine) => void
  /** The settings that decide which card is in use: a change asks main at once, not at the next poll. */
  choice?: string
  /** Main's answer, for the rest of the page. */
  onCards?: (cards: readonly SpeechModelCard[]) => void
}): JSX.Element | null {
  const [cards, setCards] = useState<readonly SpeechModelCard[]>([])
  const bridge = (): Bridge | undefined => (window as { toto?: { speechModels?: Bridge } }).toto?.speechModels
  // A ref: the page redraws on every answer, and a new callback must not ask main again each time.
  const use = useRef(onUse)
  use.current = onUse
  const run = useCallback((request?: { action: SpeechModelAction; id?: SpeechModelId }): void => {
    void bridge()?.(request)
      .then((reply) => {
        setCards(reply.cards)
        const used = request?.action === 'use' && reply.cards.find((card) => card.id === request.id)
        // Not only 'in-use': under cloud speech or a pinned language another state holds, and the choice is saved.
        if (used && ['in-use', 'selected', 'ready', 'included'].includes(used.state)) {
          use.current(used.id.split('-')[0] as SpeechModelEngine)
        }
      })
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    if (cards.length > 0) onCards?.(cards)
  }, [cards, onCards])
  // Remove takes a second click on the same card, in place of a native dialog.
  const [removing, setRemoving] = useState<SpeechModelId | null>(null)
  const moving = cards.some((card) => card.state === 'downloading')
  useEffect(() => {
    run()
    const poll = setInterval(run, moving ? 1000 : 5000)
    return () => clearInterval(poll)
  }, [run, moving, choice])
  // The catalog and the active-engine line read the tier store: tell it when a model moves, which for a
  // download is long after the click.
  const states = cards.map((card) => card.state).join()
  useEffect(() => {
    if (states) dispatchSpeechTierChanged()
  }, [states])
  if (cards.length === 0) return null
  return (
    <SpeechModelCardList
      cards={cards}
      removing={removing}
      onAction={(action, card) => {
        if (action === 'remove' && removing !== card.id) return setRemoving(card.id)
        setRemoving(null)
        run({ action, id: card.id })
      }}
    />
  )
}
