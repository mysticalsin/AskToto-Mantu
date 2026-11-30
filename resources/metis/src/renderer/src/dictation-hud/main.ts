import type { DictationHudCommand, DictationHudEvent, HudViewState } from '@shared/dictation-hud'
import { HudCapture } from './capture'
import { cueForView, playCue } from './hud-cues'
import { METER_BARS, meterBars, viewLabel } from './hud-model'
import '../tokens.css'
import './hud.css'

interface HudBridge {
  onCommand(listener: (command: DictationHudCommand) => void): () => void
  send(event: DictationHudEvent): void
}

const bridge = (window as unknown as { metisDictationHud?: HudBridge }).metisDictationHud
const host = document.getElementById('hud')

if (bridge && host) {
  host.innerHTML =
    '<div class="hud-bars" aria-hidden="true">' +
    '<i></i>'.repeat(METER_BARS) +
    '</div><div class="hud-label" role="status" aria-live="polite"></div>'
  const bars = Array.from(host.querySelectorAll<HTMLElement>('.hud-bars i'))
  const label = host.querySelector<HTMLElement>('.hud-label')
  const history: number[] = []
  // Sounds are off until main says so. One audio context for the page, made on the first cue.
  let cuesOn = false
  let cueContext: AudioContext | null = null
  let lastView: HudViewState | null = null
  const sound = (view: HudViewState): void => {
    const cue = cueForView(lastView, view)
    lastView = view
    if (!cuesOn || cue === null) return
    try {
      cueContext ??= new AudioContext()
      playCue(cueContext, cue)
    } catch {
      /* no audio output: stay silent */
    }
  }
  const draw = (): void => {
    meterBars(history).forEach((h, i) => bars[i]?.style.setProperty('--h', String(h)))
  }
  const capture = new HudCapture({
    send: (event) => bridge.send(event),
    onLevel: (level) => {
      history.push(level)
      if (history.length > METER_BARS * 2) history.splice(0, history.length - METER_BARS * 2)
      draw()
    }
  })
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
        // Made ahead of the first cue so the sound is not late by the time an audio output takes to open.
        if (cuesOn && !cueContext) {
          try {
            cueContext = new AudioContext()
          } catch {
            /* no audio output: cues stay silent */
          }
        }
        return
      case 'view': {
        sound(command.view.state)
        host.dataset.state = command.view.state
        const text = viewLabel(command.view)
        // Rewriting the same sentence would make a live region announce it again.
        if (label && label.textContent !== text) label.textContent = text
        return
      }
    }
  })
  draw()
  bridge.send({ type: 'ready' })
}
