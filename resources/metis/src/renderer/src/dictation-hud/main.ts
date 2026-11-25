import type { DictationHudCommand, DictationHudEvent } from '@shared/dictation-hud'
import { HudCapture } from './capture'
import { METER_BARS, meterBars, viewLabel } from './hud-model'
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
    '</div><div class="hud-label"></div>'
  const bars = Array.from(host.querySelectorAll<HTMLElement>('.hud-bars i'))
  const label = host.querySelector<HTMLElement>('.hud-label')
  const history: number[] = []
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
      case 'view':
        host.dataset.state = command.view.state
        if (label) label.textContent = viewLabel(command.view)
        return
    }
  })
  draw()
  bridge.send({ type: 'ready' })
}
