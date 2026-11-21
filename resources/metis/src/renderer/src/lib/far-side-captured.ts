import { useRef } from 'react'

/**
 * Remembers that the other side's audio was missing for the rest of this meeting.
 * Stop clears the live capture flag before Review draws, so the latch has to outlive it.
 * A new Listen starts the memory over.
 */
export function useFarSideCaptured(
  degraded: { side: 'them' | 'you' } | null,
  listening: boolean
): boolean {
  const missed = useRef(false)
  const wasListening = useRef(false)
  if (listening && !wasListening.current) missed.current = false
  wasListening.current = listening
  if (degraded?.side === 'them') missed.current = true
  return !missed.current
}
