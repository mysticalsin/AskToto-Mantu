/**
 * Synchronous window pre-growth before starting a live listening session or opening the live transcript.
 *
 * The transparent overlay hugs the idle Bar (~138px). Starting live listening expands the Bar + Copilot +
 * QuickActions to ~264px on Frame 1 before ResizeObserver -> rAF -> IPC.windowResize can complete.
 * Pre-growing the transparent window synchronously on click avoids clipping the bottom half during the
 * initial render, and useAutoResize settles to the exact height on the next frame.
 */

export const LISTEN_START_MIN_HEIGHT = 288
export const TRANSCRIPT_OPEN_MIN_HEIGHT = 432

export interface PrepareListenStartWindowInput {
  listening: boolean
  minimized: boolean
  rightEdgePresentation: boolean
  view: string
  innerHeight: number
  resize: (height: number) => void
  preloadCopilot: () => void
}

export interface PrepareTranscriptOpenWindowInput {
  transcriptShown: boolean
  minimized: boolean
  rightEdgePresentation: boolean
  innerHeight: number
  resize: (height: number) => void
  preloadCopilot: () => void
}

export function prepareListenStartWindow(input: PrepareListenStartWindowInput): void {
  if (input.listening || input.minimized || input.rightEdgePresentation) return
  input.preloadCopilot()
  if (input.view !== 'settings' && input.innerHeight > 0 && input.innerHeight < LISTEN_START_MIN_HEIGHT) {
    input.resize(LISTEN_START_MIN_HEIGHT)
  }
}

export function prepareTranscriptOpenWindow(input: PrepareTranscriptOpenWindowInput): void {
  if (input.transcriptShown || input.minimized || input.rightEdgePresentation) return
  input.preloadCopilot()
  if (input.innerHeight > 0 && input.innerHeight < TRANSCRIPT_OPEN_MIN_HEIGHT) {
    input.resize(TRANSCRIPT_OPEN_MIN_HEIGHT)
  }
}
