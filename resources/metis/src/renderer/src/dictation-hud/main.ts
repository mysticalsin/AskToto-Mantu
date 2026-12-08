import {
  DEFAULT_HUD_PRESENTATION,
  type AudioHealthWarning,
  type DictationHudCommand,
  type DictationHudEvent,
  type DictationHudPresentation,
  type HudCueKind,
  type HudViewState,
  type MeetingEdgeDockState,
  type MemoryWhisperPayload,
  type PasteHintPayload
} from '@shared/dictation-hud'
import { HudCapture } from './capture'
import { cueForView, playCue } from './hud-cues'
import {
  CARET_DOTS,
  GLASS_PILL_BARS,
  METER_BARS,
  SLIT_SEGMENTS,
  SPINNER_DOTS,
  caretMicroDots,
  formatElapsedClock,
  formatMemoryWhisper,
  formatPasteHint,
  gaussianWaveformBars,
  meterBars,
  slitSegments,
  viewLabel
} from './hud-model'
import '../tokens.css'
import './hud.css'

interface HudBridge {
  onCommand(listener: (command: DictationHudCommand) => void): () => void
  send(event: DictationHudEvent): void
}

const bridge = (window as unknown as { metisDictationHud?: HudBridge }).metisDictationHud
const host = document.getElementById('hud')

function buildHudMarkup(): string {
  const caretDots = Array.from({ length: CARET_DOTS }, (_, i) => `<i style="--i:${i}"></i>`).join('')
  const spinnerDots = Array.from({ length: SPINNER_DOTS }, (_, i) => `<i style="--i:${i}"></i>`).join('')
  return (
    '<div class="hud-core">' +
    '<div class="hud-mark" aria-hidden="true">' +
    '<span class="hud-dot"></span>' +
    `<span class="hud-spinner">${spinnerDots}</span>` +
    '</div>' +
    `<div class="hud-caret" aria-hidden="true"><span class="hud-caret-ring"></span><span class="hud-caret-dots">${caretDots}</span></div>` +
    '<div class="hud-glass-sphere" aria-hidden="true"><span class="hud-glass-ring"></span><span class="hud-glass-lock"></span><span class="hud-glass-body"></span></div>' +
    '<div class="hud-edge-strip" aria-hidden="true"><span class="hud-edge-glow"></span></div>' +
    `<div class="hud-slit" aria-hidden="true">${'<i></i>'.repeat(SLIT_SEGMENTS)}</div>` +
    `<div class="hud-bars" aria-hidden="true">${'<i></i>'.repeat(METER_BARS)}</div>` +
    `<div class="hud-wave" aria-hidden="true">${'<i></i>'.repeat(GLASS_PILL_BARS)}</div>` +
    '<div class="hud-copy">' +
    '<div class="hud-label" role="status" aria-live="polite"></div>' +
    '<div class="hud-preview" aria-hidden="true"></div>' +
    '</div>' +
    '<span class="hud-meta" aria-hidden="true"></span>' +
    '<span class="hud-warn" aria-hidden="true"></span>' +
    '</div>' +
    '<div class="hud-dock" aria-hidden="true">' +
    '<span class="hud-dock-rec"></span>' +
    `<div class="hud-dock-wave">${'<i></i>'.repeat(GLASS_PILL_BARS)}</div>` +
    '<span class="hud-dock-clock">00:00</span>' +
    '<div class="hud-dock-actions">' +
    '<button type="button" class="hud-dock-btn" data-hud-action="dock-pause" aria-label="Pause">||</button>' +
    '<button type="button" class="hud-dock-btn" data-hud-action="dock-bookmark" aria-label="Bookmark">*</button>' +
    '<button type="button" class="hud-dock-btn hud-dock-btn--stop" data-hud-action="dock-stop" aria-label="Stop">[]</button>' +
    '</div>' +
    '</div>' +
    '<div class="hud-whisper" aria-hidden="true">' +
    '<span class="hud-whisper-text"></span>' +
    '<button type="button" class="hud-whisper-undo" data-hud-action="undo-whisper">Undo</button>' +
    '</div>' +
    '<div class="hud-paste-hint" aria-hidden="true"></div>'
  )
}

if (bridge && host) {
  host.innerHTML = buildHudMarkup()
  const bars = Array.from(host.querySelectorAll<HTMLElement>('.hud-bars i'))
  const waveBars = Array.from(host.querySelectorAll<HTMLElement>('.hud-wave i'))
  const dockWaveBars = Array.from(host.querySelectorAll<HTMLElement>('.hud-dock-wave i'))
  const caretDots = Array.from(host.querySelectorAll<HTMLElement>('.hud-caret-dots i'))
  const slitBars = Array.from(host.querySelectorAll<HTMLElement>('.hud-slit i'))
  const label = host.querySelector<HTMLElement>('.hud-label')
  const preview = host.querySelector<HTMLElement>('.hud-preview')
  const meta = host.querySelector<HTMLElement>('.hud-meta')
  const warn = host.querySelector<HTMLElement>('.hud-warn')
  const dockClock = host.querySelector<HTMLElement>('.hud-dock-clock')
  const whisperText = host.querySelector<HTMLElement>('.hud-whisper-text')
  const pasteHintEl = host.querySelector<HTMLElement>('.hud-paste-hint')

  const history: number[] = []
  let cuesOn = false
  let cueContext: AudioContext | null = null
  let lastView: HudViewState | null = null
  let phase = 0
  let activeWhisperUndoId: string | null = null

  const applyPresentation = (p: DictationHudPresentation): void => {
    host.dataset.style = p.style
    host.dataset.pillLayout = p.pillLayout
    host.dataset.glassTint = p.glassTint
    host.dataset.glassSize = p.glassSize
    host.dataset.edgeSide = p.edgeSide
    host.dataset.handsFree = p.handsFree ? 'true' : 'false'
    host.style?.setProperty('--hud-idle-opacity', String(Math.min(1, Math.max(0.35, p.glassIdleOpacity))))
    const metaText = [p.engineLabel, p.languageLabel].filter(Boolean).join(' · ')
    if (meta && meta.textContent !== metaText) meta.textContent = metaText
  }

  const applyAudioWarning = (warning: AudioHealthWarning | null | undefined): void => {
    if (!warning) {
      host.dataset.warning = ''
      if (warn && warn.textContent !== '') warn.textContent = ''
      return
    }
    host.dataset.warning = warning.kind
    if (warn && warn.textContent !== warning.message) warn.textContent = warning.message
  }

  const applyWhisper = (whisper: MemoryWhisperPayload | null): void => {
    if (!whisper) {
      activeWhisperUndoId = null
      host.dataset.whisper = 'false'
      if (whisperText && whisperText.textContent !== '') whisperText.textContent = ''
      return
    }
    activeWhisperUndoId = whisper.undoId ?? null
    host.dataset.whisper = 'true'
    const text = formatMemoryWhisper(whisper)
    if (whisperText && whisperText.textContent !== text) whisperText.textContent = text
  }

  const applyPasteHint = (hint: PasteHintPayload | null): void => {
    if (!hint) {
      host.dataset.pasteHint = 'false'
      if (pasteHintEl && pasteHintEl.textContent !== '') pasteHintEl.textContent = ''
      return
    }
    host.dataset.pasteHint = 'true'
    const text = formatPasteHint(hint)
    if (pasteHintEl && pasteHintEl.textContent !== text) pasteHintEl.textContent = text
  }

  const applyMeetingDock = (dock: MeetingEdgeDockState | null): void => {
    if (!dock || !dock.active) {
      host.dataset.meetingDock = 'false'
      host.dataset.speaker = 'idle'
      return
    }
    host.dataset.meetingDock = 'true'
    host.dataset.dockPaused = dock.paused ? 'true' : 'false'
    host.dataset.speaker = dock.speaker
    if (dockClock) {
      const clock = formatElapsedClock(dock.elapsedSec)
      if (dockClock.textContent !== clock) dockClock.textContent = clock
    }
    history.push(dock.level)
    if (history.length > GLASS_PILL_BARS * 2) history.splice(0, history.length - GLASS_PILL_BARS * 2)
    gaussianWaveformBars(history, GLASS_PILL_BARS).forEach((h, i) =>
      dockWaveBars[i]?.style.setProperty('--h', String(h))
    )
  }

  const playSynthesized = (cue: HudCueKind): void => {
    if (!cuesOn) return
    try {
      cueContext ??= new AudioContext()
      playCue(cueContext, cue)
    } catch {
      /* no audio output: stay silent */
    }
  }

  const sound = (view: HudViewState): void => {
    const cue = cueForView(lastView, view)
    lastView = view
    if (cue !== null) playSynthesized(cue)
  }

  const draw = (): void => {
    const latest = history[history.length - 1] ?? 0
    phase = (phase + 0.35) % (Math.PI * 2)
    host.style?.setProperty('--lvl', String(Math.round(latest * 100) / 100))
    meterBars(history).forEach((h, i) => bars[i]?.style.setProperty('--h', String(h)))
    gaussianWaveformBars(history, GLASS_PILL_BARS).forEach((h, i) => waveBars[i]?.style.setProperty('--h', String(h)))
    caretMicroDots(latest, phase, CARET_DOTS).forEach((s, i) => caretDots[i]?.style.setProperty('--s', String(s)))
    slitSegments(history, SLIT_SEGMENTS).forEach((v, i) => slitBars[i]?.style.setProperty('--h', String(v)))
  }

  if (typeof host.addEventListener === 'function') {
    host.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null
      const action = target?.getAttribute?.('data-hud-action')
      if (action === 'undo-whisper' || action === 'dock-pause' || action === 'dock-bookmark' || action === 'dock-stop') {
        bridge.send({
          type: 'action',
          action,
          ...(action === 'undo-whisper' && activeWhisperUndoId ? { id: activeWhisperUndoId } : {})
        })
      }
    })
  }

  const capture = new HudCapture({
    send: (event) => bridge.send(event),
    onLevel: (level) => {
      history.push(level)
      if (history.length > GLASS_PILL_BARS * 2) history.splice(0, history.length - GLASS_PILL_BARS * 2)
      draw()
    }
  })

  applyPresentation(DEFAULT_HUD_PRESENTATION)

  bridge.onCommand((command) => {
    switch (command.type) {
      case 'arm':
        capture.arm()
        return
      case 'disarm':
        capture.disarm()
        return
      case 'open':
        history.length = 0
        draw()
        void capture.open(command.turnId, command.maxMs, command.warmMs)
        return
      case 'seal':
        void capture.seal(command.turnId)
        return
      case 'cancel':
        capture.cancel(command.turnId)
        return
      case 'release':
        capture.release()
        return
      case 'cues':
        cuesOn = command.enabled
        if (cuesOn && !cueContext) {
          try {
            cueContext = new AudioContext()
          } catch {
            /* no audio output: cues stay silent */
          }
        }
        return
      case 'cue':
        playSynthesized(command.cue)
        return
      case 'presentation':
        applyPresentation(command.presentation)
        return
      case 'whisper':
        applyWhisper(command.whisper)
        return
      case 'pasteHint':
        applyPasteHint(command.hint)
        return
      case 'meetingDock':
        applyMeetingDock(command.dock)
        return
      case 'audioWarning':
        applyAudioWarning(command.warning)
        return
      case 'view': {
        sound(command.view.state)
        host.dataset.state = command.view.state
        if (command.view.handsFree !== undefined) host.dataset.handsFree = command.view.handsFree ? 'true' : 'false'
        if (command.view.audioWarning !== undefined) applyAudioWarning(command.view.audioWarning)
        const text = viewLabel(command.view)
        // Rewriting the same sentence would make a live region announce it again.
        if (label && label.textContent !== text) label.textContent = text
        const previewCopy = command.view.previewText ?? ''
        if (preview && preview.textContent !== previewCopy) preview.textContent = previewCopy
        const metaText = [command.view.engineLabel, command.view.languageLabel].filter(Boolean).join(' · ')
        if (meta && metaText && meta.textContent !== metaText) meta.textContent = metaText
        return
      }
    }
  })
  draw()
  bridge.send({ type: 'ready' })
}
