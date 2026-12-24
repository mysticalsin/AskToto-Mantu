interface DecodedWindow<S extends string> {
  speaker: S
  partial?: boolean
}

/**
 * A preview belongs to one turn, and the final of that turn replaces it. A final that gave no line (silence, a refused
 * or a failed window) replaces nothing: the preview would stay on screen and the speaker's next final would take its
 * words into the saved line. So a final always ends its speaker's preview, whatever it gave.
 *
 * Every local engine ends a window by clearing `busy` and calling pump, which settles the window decoded last.
 */
export function createTurnPreview<S extends string>(
  busy: { readonly current: boolean },
  dropPreview: (speaker: S) => void
): { decode(window: DecodedWindow<S>): void; settle(): void } {
  let decoding: DecodedWindow<S> | null = null
  return {
    decode(window) {
      decoding = window
    },
    settle() {
      if (busy.current || !decoding) return
      if (!decoding.partial) dropPreview(decoding.speaker)
      decoding = null
    }
  }
}
