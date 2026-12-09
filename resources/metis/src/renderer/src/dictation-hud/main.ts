import {
  DEFAULT_HUD_PRESENTATION,
  PILL_QUICK_LANGUAGES,
  type AudioHealthWarning,
  type DictationHudCommand,
  type DictationHudEvent,
  type DictationHudPresentation,
  type HudActionKind,
  type HudCueKind,
  type HudViewState,
  type MeetingEdgeDockState,
  type MeetingNotchEarsState,
  type MemoryWhisperPayload,
  type PasteHintPayload
} from '@shared/dictation-hud'
import { opticalCenterForMark } from '../ui/optical-center'
import { HudCapture } from './capture'
import { cueForView, playCue } from './hud-cues'
import {
  CARET_DOTS,
  CHAMFER_INNER_DOTS,
  CHAMFER_OUTER_DOTS,
  CIRCLE_TICKS,
  GLASS_PILL_BARS,
  METER_BARS,
  POOF_PARTICLES,
  SLIT_SEGMENTS,
  SLIVER_DOTS,
  SPINNER_DOTS,
  caretMicroDots,
  chamferArcDots,
  circleRadialTicks,
  diffFormattedTokens,
  formatElapsedClock,
  formatMemoryWhisper,
  formatPasteHint,
  gaussianWaveformBars,
  meterBars,
  slitSegments,
  sliverDots,
  viewLabel,
  type PreviewToken
} from './hud-model'
import '../tokens.css'
import './hud.css'
import './hud-shapes.css'

interface HudBridge {
  onCommand(listener: (command: DictationHudCommand) => void): () => void
  send(event: DictationHudEvent): void
}

const bridge = (window as unknown as { metisDictationHud?: HudBridge }).metisDictationHud
const host = document.getElementById('hud')

const indexedDots = (count: number): string =>
  Array.from({ length: count }, (_, i) => `<i style="--i:${i}"></i>`).join('')

function buildHudMarkup(): string {
  const langButtons = PILL_QUICK_LANGUAGES.map(
    (lang) =>
      `<button type="button" class="hud-drop-lang" data-hud-action="set-language" data-hud-value="${lang}" data-active="${lang === 'auto' ? 'true' : 'false'}">${lang}</button>`
  ).join('')

  return (
    '<svg class="hud-goo-svg" aria-hidden="true" width="0" height="0">' +
    '<defs><filter id="hud-goo-filter">' +
    '<feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur"></feGaussianBlur>' +
    '<feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" result="goo"></feColorMatrix>' +
    '<feComposite in="SourceGraphic" in2="goo" operator="atop"></feComposite>' +
    '</filter></defs></svg>' +
    '<div class="hud-core">' +
    '<div class="hud-drop-wrap" aria-hidden="true">' +
    '<div class="hud-goo-meniscus">' +
    '<div class="hud-drop-menu">' +
    '<div class="hud-drop-preview"></div>' +
    `<div class="hud-drop-langs">${langButtons}</div>` +
    '<div class="hud-drop-audio"><span class="hud-drop-mic">Default mic</span><span class="hud-drop-status">Ready</span></div>' +
    '</div></div></div>' +
    '<div class="hud-mark" aria-hidden="true">' +
    '<span class="hud-dot"></span>' +
    `<span class="hud-spinner">${indexedDots(SPINNER_DOTS)}</span>` +
    '</div>' +
    `<div class="hud-caret" aria-hidden="true"><span class="hud-caret-ring"></span><span class="hud-caret-dots">${indexedDots(CARET_DOTS)}</span></div>` +
    '<div class="hud-glass-sphere" aria-hidden="true"><span class="hud-glass-ring"></span><span class="hud-glass-lock"></span><span class="hud-glass-body"></span></div>' +
    `<div class="hud-circle" aria-hidden="true"><span class="hud-circle-ticks">${indexedDots(CIRCLE_TICKS)}</span><span class="hud-circle-lock"></span><span class="hud-circle-disc"><span class="hud-circle-mark"></span></span></div>` +
    `<div class="hud-sliver" aria-hidden="true"><span class="hud-sliver-dots">${indexedDots(SLIVER_DOTS)}</span><span class="hud-sliver-actions"><button type="button" class="hud-sliver-btn" data-hud-action="sliver-lock" aria-label="Lock">L</button><button type="button" class="hud-sliver-btn hud-sliver-btn--stop" data-hud-action="sliver-stop" aria-label="Stop">S</button></span></div>` +
    `<div class="hud-chamfer" aria-hidden="true"><span class="hud-chamfer-lock"></span><span class="hud-chamfer-arc hud-chamfer-arc--inner">${indexedDots(CHAMFER_INNER_DOTS)}</span><span class="hud-chamfer-arc hud-chamfer-arc--outer">${indexedDots(CHAMFER_OUTER_DOTS)}</span></div>` +
    '<div class="hud-pip" aria-hidden="true"><span class="hud-pip-ring"></span><span class="hud-pip-core"></span></div>' +
    '<div class="hud-notch-drop" aria-hidden="true">' +
    '<span class="hud-notch-dot"></span>' +
    `<span class="hud-notch-wave">${'<i></i>'.repeat(METER_BARS)}</span>` +
    '<span class="hud-notch-preview"></span>' +
    '</div>' +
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
    '<button type="button" class="hud-dock-btn" data-hud-action="dock-pause" aria-label="Pause"><svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true"><rect x="2" y="1.5" width="2.2" height="7" rx="0.8"/><rect x="5.8" y="1.5" width="2.2" height="7" rx="0.8"/></svg></button>' +
    '<button type="button" class="hud-dock-btn" data-hud-action="dock-bookmark" aria-label="Bookmark"><svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true"><path d="M2.5 1.5h5a.8.8 0 0 1 .8.8v6.4l-3.3-2-3.3 2V2.3a.8.8 0 0 1 .8-.8z"/></svg></button>' +
    '<button type="button" class="hud-dock-btn hud-dock-btn--stop" data-hud-action="dock-stop" aria-label="Stop"><svg width="9" height="9" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true"><rect x="1.8" y="1.8" width="6.4" height="6.4" rx="1.4"/></svg></button>' +
    '</div></div>' +
    '<div class="hud-notch-ears" aria-hidden="true">' +
    '<div class="hud-notch-ear hud-notch-ear--left"><span class="hud-notch-rec"></span><span class="hud-notch-clock">00:00</span></div>' +
    '<div class="hud-notch-gap"></div>' +
    '<div class="hud-notch-ear hud-notch-ear--right"><span class="hud-notch-mic">Mic</span><span class="hud-notch-sys">SYS</span></div>' +
    '</div>' +
    '<div class="hud-whisper" aria-hidden="true">' +
    '<span class="hud-whisper-text"></span>' +
    '<button type="button" class="hud-whisper-undo" data-hud-action="undo-whisper">Undo</button>' +
    '</div>' +
    '<div class="hud-paste-hint" aria-hidden="true"></div>' +
    `<div class="hud-poof" aria-hidden="true">${indexedDots(POOF_PARTICLES)}</div>`
  )
}

const VALID_ACTIONS = new Set<HudActionKind>([
  'undo-whisper',
  'dock-pause',
  'dock-bookmark',
  'dock-stop',
  'set-language',
  'sliver-lock',
  'sliver-stop'
])

if (bridge && host) {
  host.innerHTML = buildHudMarkup()
  const bars = Array.from(host.querySelectorAll<HTMLElement>('.hud-bars i'))
  const waveBars = Array.from(host.querySelectorAll<HTMLElement>('.hud-wave i'))
  const notchWaveBars = Array.from(host.querySelectorAll<HTMLElement>('.hud-notch-wave i'))
  const dockWaveBars = Array.from(host.querySelectorAll<HTMLElement>('.hud-dock-wave i'))
  const caretDots = Array.from(host.querySelectorAll<HTMLElement>('.hud-caret-dots i'))
  const slitBars = Array.from(host.querySelectorAll<HTMLElement>('.hud-slit i'))
  const circleTicks = Array.from(host.querySelectorAll<HTMLElement>('.hud-circle-ticks i'))
  const sliverDotEls = Array.from(host.querySelectorAll<HTMLElement>('.hud-sliver-dots i'))
  const chamferInner = Array.from(host.querySelectorAll<HTMLElement>('.hud-chamfer-arc--inner i'))
  const chamferOuter = Array.from(host.querySelectorAll<HTMLElement>('.hud-chamfer-arc--outer i'))
  const langButtons = Array.from(host.querySelectorAll<HTMLElement>('.hud-drop-lang'))
  const markEl = host.querySelector<HTMLElement>('.hud-mark')
  const circleMarkEl = host.querySelector<HTMLElement>('.hud-circle-mark')
  const label = host.querySelector<HTMLElement>('.hud-label')
  const preview = host.querySelector<HTMLElement>('.hud-preview')
  const notchPreview = host.querySelector<HTMLElement>('.hud-notch-preview')
  const dropPreview = host.querySelector<HTMLElement>('.hud-drop-preview')
  const dropMic = host.querySelector<HTMLElement>('.hud-drop-mic')
  const dropStatus = host.querySelector<HTMLElement>('.hud-drop-status')
  const meta = host.querySelector<HTMLElement>('.hud-meta')
  const warn = host.querySelector<HTMLElement>('.hud-warn')
  const dockClock = host.querySelector<HTMLElement>('.hud-dock-clock')
  const notchClock = host.querySelector<HTMLElement>('.hud-notch-clock')
  const notchMic = host.querySelector<HTMLElement>('.hud-notch-mic')
  const whisperText = host.querySelector<HTMLElement>('.hud-whisper-text')
  const pasteHintEl = host.querySelector<HTMLElement>('.hud-paste-hint')

  // Apply optical centroid centering offsets to circular mark discs (V6)
  const applyOpticalOffset = (el: HTMLElement | null, mark: 'dot' | 'mic', discPx: number): void => {
    if (!el?.style?.setProperty) return
    const { dx, dy } = opticalCenterForMark(mark, discPx)
    el.style.setProperty('--opt-dx', `${dx}px`)
    el.style.setProperty('--opt-dy', `${dy}px`)
  }
  applyOpticalOffset(markEl, 'dot', 14)
  applyOpticalOffset(circleMarkEl, 'mic', 34)

  const history: number[] = []
  let cuesOn = false
  let cueContext: AudioContext | null = null
  let lastView: HudViewState | null = null
  let phase = 0
  let activeWhisperUndoId: string | null = null
  let rafId = 0
  let lastRafMs = 0
  let lastHistoryPushMs = 0
  let targetLevel = 0
  let displayLevel = 0
  let dockActive = false
  let dockPaused = false
  let lastMicAt = 0
  let previewUntil = 0
  let previewStart = 0
  let lastPreviewText = ''

  const reducedMotionOn = (): boolean => {
    try {
      return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false
    } catch {
      return false
    }
  }

  const pushLevel = (level: number): void => {
    const clamped = Math.min(1, Math.max(0, level))
    history.push(clamped)
    if (history.length > GLASS_PILL_BARS * 2) history.splice(0, history.length - GLASS_PILL_BARS * 2)
  }

  const stopAnimLoop = (): void => {
    previewUntil = 0
    if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
    }
    rafId = 0
    lastRafMs = 0
  }

  const shouldRunAnimLoop = (): boolean => {
    if (previewUntil > 0) return true
    if (dockActive && !dockPaused) return true
    const st = host.dataset.state
    return st === 'listening' || st === 'starting'
  }

  const paintDockWave = (): void => {
    if (!dockActive) return
    gaussianWaveformBars(history, GLASS_PILL_BARS).forEach((h, i) =>
      dockWaveBars[i]?.style.setProperty('--h', String(h))
    )
  }

  const tickAnim = (nowMs: number): void => {
    rafId = 0
    if (reducedMotionOn() || !shouldRunAnimLoop()) {
      stopAnimLoop()
      return
    }
    const dt = lastRafMs > 0 ? Math.min(0.05, Math.max(0.001, (nowMs - lastRafMs) * 0.001)) : 1 / 120
    lastRafMs = nowMs
    const wallNow = Date.now()

    if (previewUntil > 0) {
      if (wallNow >= previewUntil) {
        stopAnimLoop()
        return
      }
      const total = Math.max(1, previewUntil - previewStart)
      const progress = (wallNow - previewStart) / total
      const env = Math.sin(progress * Math.PI)
      const wave = 0.52 + 0.48 * Math.sin(progress * Math.PI * 6.5) * Math.cos(progress * Math.PI * 2.5)
      targetLevel = Math.max(0.16, env * wave)
    } else if (!dockActive && wallNow - lastMicAt > 140) {
      // Subtle living pulse between syllables so the indicator glides smoothly at 120 Hz instead of freezing.
      targetLevel = 0.14 + 0.14 * (0.5 + 0.5 * Math.sin(phase * 1.4))
    }

    const alpha = 1 - Math.exp(-22 * dt)
    displayLevel += (targetLevel - displayLevel) * alpha
    if (nowMs - lastHistoryPushMs >= 28 || history.length === 0) {
      lastHistoryPushMs = nowMs
      pushLevel(displayLevel)
    } else {
      history[history.length - 1] = displayLevel
    }

    draw(dt)
    paintDockWave()
    if (shouldRunAnimLoop() && typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tickAnim)
    }
  }

  const ensureAnimLoop = (): void => {
    if (rafId !== 0 || reducedMotionOn() || typeof requestAnimationFrame !== 'function') return
    if (!shouldRunAnimLoop()) return
    lastRafMs = typeof performance !== 'undefined' ? performance.now() : 0
    rafId = requestAnimationFrame(tickAnim)
  }

  const setActiveLanguage = (langRaw: string | null | undefined): void => {
    const normalized = (langRaw ?? 'auto').trim().toLowerCase() || 'auto'
    for (const btn of langButtons) {
      const value = btn.getAttribute?.('data-hud-value') ?? ''
      btn.dataset.active = value === normalized ? 'true' : 'false'
    }
  }

  const renderPreviewTokens = (
    el: HTMLElement | null,
    tokens: readonly PreviewToken[],
    fallbackText: string
  ): void => {
    if (!el) return
    if (tokens.length === 0) {
      if (el.textContent !== '') el.textContent = ''
      return
    }
    const canBuildNodes =
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function' &&
      typeof el.appendChild === 'function'
    if (!canBuildNodes) {
      if (el.textContent !== fallbackText) el.textContent = fallbackText
      return
    }
    el.textContent = ''
    for (let i = 0; i < tokens.length; i++) {
      if (i > 0) {
        if (typeof document.createTextNode === 'function') {
          el.appendChild(document.createTextNode(' '))
        } else {
          const sp = document.createElement('span')
          sp.textContent = ' '
          el.appendChild(sp)
        }
      }
      const token = tokens[i]!
      const span = document.createElement('span')
      span.className = `hud-tok hud-tok-${token.kind}`
      span.textContent = token.text
      el.appendChild(span)
    }
  }

  const applyPreviewText = (raw: string): void => {
    const clean = raw.trim()
    const normalized = clean.replace(/\s+/g, ' ')
    host.dataset.hasPreview = clean.length > 0 ? 'true' : 'false'
    if (clean.length === 0) {
      lastPreviewText = ''
      renderPreviewTokens(preview, [], '')
      renderPreviewTokens(notchPreview, [], '')
      renderPreviewTokens(dropPreview, [], '')
      return
    }
    if (normalized === lastPreviewText) return
    const tokens = diffFormattedTokens(lastPreviewText, normalized)
    lastPreviewText = normalized
    renderPreviewTokens(preview, tokens, raw)
    renderPreviewTokens(notchPreview, tokens, clean)
    renderPreviewTokens(dropPreview, tokens, clean)
  }

  const applyNotchEars = (ears: MeetingNotchEarsState | null | undefined): void => {
    if (!ears || !ears.active) {
      host.dataset.notchEars = 'false'
      host.dataset.notchPaused = 'false'
      host.dataset.notchSystemAudio = 'false'
      return
    }
    host.dataset.notchEars = 'true'
    host.dataset.notchPaused = ears.paused ? 'true' : 'false'
    host.dataset.notchSystemAudio = ears.systemAudio ? 'true' : 'false'
    if (notchClock) {
      const clock = formatElapsedClock(ears.elapsedSec)
      if (notchClock.textContent !== clock) notchClock.textContent = clock
    }
    if (notchMic) {
      const micText = ears.micLabel?.trim() || 'Mic'
      if (notchMic.textContent !== micText) notchMic.textContent = micText
    }
  }

  const applyPresentation = (p: DictationHudPresentation): void => {
    host.dataset.style = p.style
    host.dataset.pillLayout = p.pillLayout
    host.dataset.glassTint = p.glassTint
    host.dataset.glassSize = p.glassSize
    host.dataset.edgeSide = p.edgeSide
    host.dataset.handsFree = p.handsFree ? 'true' : 'false'
    host.dataset.livePreview = p.livePillPreview === false ? 'false' : 'true'
    host.style?.setProperty('--hud-idle-opacity', String(Math.min(1, Math.max(0.35, p.glassIdleOpacity))))
    const metaText = [p.engineLabel, p.languageLabel].filter(Boolean).join(' · ')
    if (meta && meta.textContent !== metaText) meta.textContent = metaText
    if (p.languageLabel !== undefined) setActiveLanguage(p.languageLabel)
    if (dropMic && p.micLabel) {
      const nextMic = p.micLabel.trim() || 'Default mic'
      if (dropMic.textContent !== nextMic) dropMic.textContent = nextMic
    }
    if (p.notchEars !== undefined) applyNotchEars(p.notchEars)
  }

  const applyAudioWarning = (warning: AudioHealthWarning | null | undefined): void => {
    if (!warning) {
      host.dataset.warning = ''
      if (warn && warn.textContent !== '') warn.textContent = ''
      if (dropStatus && dropStatus.textContent !== 'Ready') dropStatus.textContent = 'Ready'
      return
    }
    host.dataset.warning = warning.kind
    if (warn && warn.textContent !== warning.message) warn.textContent = warning.message
    if (dropStatus && dropStatus.textContent !== warning.message) dropStatus.textContent = warning.message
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
      dockActive = false
      dockPaused = false
      host.dataset.meetingDock = 'false'
      host.dataset.speaker = 'idle'
      if (!shouldRunAnimLoop()) stopAnimLoop()
      return
    }
    dockActive = true
    dockPaused = dock.paused
    host.dataset.meetingDock = 'true'
    host.dataset.dockPaused = dock.paused ? 'true' : 'false'
    host.dataset.speaker = dock.speaker
    if (dockClock) {
      const clock = formatElapsedClock(dock.elapsedSec)
      if (dockClock.textContent !== clock) dockClock.textContent = clock
    }
    targetLevel = Math.min(1, Math.max(0, dock.level))
    displayLevel = targetLevel
    pushLevel(targetLevel)
    paintDockWave()
    if (!dock.paused) ensureAnimLoop()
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

  const draw = (dt = 1 / 60): void => {
    const latest = history[history.length - 1] ?? 0
    phase = (phase + dt * 4.8) % (Math.PI * 2)
    host.style?.setProperty('--lvl', String(Math.round(latest * 100) / 100))
    meterBars(history).forEach((h, i) => bars[i]?.style.setProperty('--h', String(h)))
    gaussianWaveformBars(history, GLASS_PILL_BARS).forEach((h, i) => waveBars[i]?.style.setProperty('--h', String(h)))
    gaussianWaveformBars(history, METER_BARS).forEach((h, i) => notchWaveBars[i]?.style.setProperty('--h', String(h)))
    caretMicroDots(latest, phase, CARET_DOTS).forEach((s, i) => caretDots[i]?.style.setProperty('--s', String(s)))
    slitSegments(history, SLIT_SEGMENTS).forEach((v, i) => slitBars[i]?.style.setProperty('--h', String(v)))
    circleRadialTicks(latest, phase, CIRCLE_TICKS).forEach((v, i) => circleTicks[i]?.style.setProperty('--h', String(v)))
    sliverDots(history, SLIVER_DOTS).forEach((v, i) => sliverDotEls[i]?.style.setProperty('--h', String(v)))
    const chamfer = chamferArcDots(latest, phase)
    chamfer.inner.forEach((v, i) => chamferInner[i]?.style.setProperty('--h', String(v)))
    chamfer.outer.forEach((v, i) => chamferOuter[i]?.style.setProperty('--h', String(v)))
  }

  if (typeof host.addEventListener === 'function') {
    host.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null
      const action = target?.getAttribute?.('data-hud-action') as HudActionKind | null
      if (!action || !VALID_ACTIONS.has(action)) return
      if (action === 'set-language') {
        const value = target?.getAttribute?.('data-hud-value') ?? 'auto'
        setActiveLanguage(value)
        bridge.send({ type: 'action', action, id: value })
        return
      }
      bridge.send({
        type: 'action',
        action,
        ...(action === 'undo-whisper' && activeWhisperUndoId ? { id: activeWhisperUndoId } : {})
      })
    })
  }

  const capture = new HudCapture({
    send: (event) => bridge.send(event),
    onLevel: (raw) => {
      lastMicAt = Date.now()
      previewUntil = 0
      // Perceptual voice curve: normal speech (-42 to -22 dBFS) drives vivid, responsive movement across all 9 shapes.
      const boosted = raw > 0.005 ? Math.min(1, Math.pow(raw, 0.56) * 1.25) : 0.08 + 0.06 * (0.5 + 0.5 * Math.sin(phase))
      targetLevel = boosted
      if (rafId === 0) {
        displayLevel = boosted
        pushLevel(boosted)
        draw()
      }
      ensureAnimLoop()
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
        previewUntil = 0
        lastMicAt = 0
        host.dataset.dismiss = ''
        history.length = 0
        draw()
        void capture.open(command.turnId, command.maxMs, command.warmMs)
        return
      case 'seal':
        stopAnimLoop()
        void capture.seal(command.turnId)
        return
      case 'cancel':
        stopAnimLoop()
        host.dataset.dismiss = 'poof'
        capture.cancel(command.turnId)
        return
      case 'dismiss':
        stopAnimLoop()
        host.dataset.dismiss = command.style ?? 'poof'
        return
      case 'previewPulse': {
        const dur = Math.min(4000, Math.max(400, command.durationMs ?? 2200))
        host.dataset.dismiss = ''
        host.dataset.state = 'listening'
        if (label && label.textContent !== 'Listening') label.textContent = 'Listening'
        previewStart = Date.now()
        previewUntil = previewStart + dur
        targetLevel = 0.62
        displayLevel = 0.62
        pushLevel(0.62)
        draw()
        ensureAnimLoop()
        return
      }
      case 'preview':
        applyPreviewText(command.text)
        return
      case 'release':
        stopAnimLoop()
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
      case 'notchEars':
        applyNotchEars(command.notchEars)
        return
      case 'audioWarning':
        applyAudioWarning(command.warning)
        return
      case 'view': {
        sound(command.view.state)
        previewUntil = 0
        host.dataset.dismiss = ''
        host.dataset.state = command.view.state
        if (command.view.state === 'starting' || command.view.state === 'listening') {
          ensureAnimLoop()
        } else {
          stopAnimLoop()
        }
        if (command.view.handsFree !== undefined) host.dataset.handsFree = command.view.handsFree ? 'true' : 'false'
        if (command.view.audioWarning !== undefined) applyAudioWarning(command.view.audioWarning)
        const text = viewLabel(command.view)
        // Rewriting the same sentence would make a live region announce it again.
        if (label && label.textContent !== text) label.textContent = text
        applyPreviewText(command.view.previewText ?? '')
        const metaText = [command.view.engineLabel, command.view.languageLabel].filter(Boolean).join(' · ')
        if (meta && metaText && meta.textContent !== metaText) meta.textContent = metaText
        if (command.view.languageLabel) setActiveLanguage(command.view.languageLabel)
        if (dropStatus && !host.dataset.warning) {
          const st = command.view.state === 'listening' ? 'Listening' : 'Ready'
          if (dropStatus.textContent !== st) dropStatus.textContent = st
        }
        return
      }
    }
  })
  draw()
  bridge.send({ type: 'ready' })
}
