import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DictationHudCommand, DictationHudEvent, HudViewState } from '@shared/dictation-hud'
import {
  CHAMFER_INNER_DOTS,
  CHAMFER_OUTER_DOTS,
  CIRCLE_TICKS,
  METER_BARS,
  POOF_PARTICLES,
  SLIVER_DOTS
} from './hud-model'

/**
 * The HUD page runs in the node test environment, which has no DOM. This stands in for the few document and audio
 * calls main.ts makes at load, so a status change can be observed without a browser.
 */
class El {
  readonly attrs = new Map<string, string>()
  readonly children: El[] = []
  parent: El | null = null
  readonly dataset: Record<string, string> = {}
  readonly style = { setProperty(): void {} }
  textWrites = 0
  #text = ''

  constructor(readonly tag: string) {}

  get className(): string {
    return this.attrs.get('class') ?? ''
  }

  set className(value: string) {
    this.attrs.set('class', value)
  }

  get textContent(): string {
    if (this.children.length > 0) {
      return this.children.map((child) => child.textContent).join('')
    }
    return this.#text
  }

  set textContent(value: string) {
    this.textWrites += 1
    this.children.length = 0
    this.#text = String(value)
  }

  appendChild(child: El): El {
    child.parent = this
    this.children.push(child)
    return child
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null
  }

  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  querySelectorAll(selector: string): El[] {
    const found: El[] = []
    const visit = (node: El): void => {
      if (node.matches(selector)) found.push(node)
      for (const child of node.children) visit(child)
    }
    for (const child of this.children) visit(child)
    return found
  }

  matches(selector: string): boolean {
    const classes = this.className.split(/\s+/).filter(Boolean)
    if (selector.startsWith('.') && !selector.includes(' ')) {
      return classes.includes(selector.slice(1))
    }
    if (selector.endsWith(' i') && selector.startsWith('.')) {
      const parentClass = selector.slice(1, -2)
      return this.tag === 'i' && (this.parent?.className.split(/\s+/).includes(parentClass) ?? false)
    }
    return false
  }

  set innerHTML(html: string) {
    this.children.length = 0
    const stack: El[] = [this]
    for (const match of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)\b([^>]*)>/g)) {
      const closing = match[1] === '/'
      const tag = match[2].toLowerCase()
      const parent = stack[stack.length - 1]
      if (!parent) break
      if (closing) {
        if (stack.length > 1 && parent.tag === tag) stack.pop()
        continue
      }
      const el = new El(tag)
      for (const attr of (match[3] ?? '').matchAll(/([^\s=]+)="([^"]*)"/g)) el.attrs.set(attr[1], attr[2])
      el.parent = parent
      parent.children.push(el)
      stack.push(el)
    }
  }
}

let cueOscillators = 0

class FakeCueContext {
  state = 'running'
  currentTime = 0
  destination = {}
  resume(): Promise<void> {
    return Promise.resolve()
  }
  createOscillator(): {
    type: string
    frequency: { value: number }
    connect: () => { connect: () => void }
    start: () => void
    stop: () => void
  } {
    cueOscillators += 1
    return {
      type: 'sine',
      frequency: { value: 0 },
      connect: () => ({ connect: () => undefined }),
      start: () => undefined,
      stop: () => undefined
    }
  }
  createGain(): { gain: Record<string, () => void> } {
    return {
      gain: {
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        exponentialRampToValueAtTime() {}
      }
    }
  }
}

interface Hud {
  host: El
  label: El
  sent: DictationHudEvent[]
  send(command: DictationHudCommand): void
}

async function boot(): Promise<Hud> {
  vi.resetModules()
  cueOscillators = 0
  const host = new El('div')
  const sent: DictationHudEvent[] = []
  let listener: ((command: DictationHudCommand) => void) | null = null
  vi.stubGlobal('window', {
    metisDictationHud: {
      onCommand(next: (command: DictationHudCommand) => void): () => void {
        listener = next
        return () => {
          listener = null
        }
      },
      send(event: DictationHudEvent): void {
        sent.push(event)
      }
    }
  })
  vi.stubGlobal('document', {
    getElementById(id: string): El | null {
      return id === 'hud' ? host : null
    },
    createElement(tag: string): El {
      return new El(tag.toLowerCase())
    },
    createTextNode(text: string): El {
      const node = new El('#text')
      node.textContent = text
      return node
    }
  })
  vi.stubGlobal('AudioContext', FakeCueContext)
  await import('./main')
  const label = host.querySelector('.hud-label')
  if (!label) throw new Error('hud label was not created')
  return {
    host,
    label,
    sent,
    send(command) {
      if (!listener) throw new Error('hud command listener missing')
      listener(command)
    }
  }
}

const view = (state: HudViewState, message: string | null = null): DictationHudCommand => ({
  type: 'view',
  view: { state, message }
})

describe('dictation HUD status', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('the label is a polite status and the meter stays hidden from assistive tech', async () => {
    const hud = await boot()
    expect(hud.sent).toEqual([{ type: 'ready' }])
    expect(hud.host.querySelectorAll('.hud-bars i')).toHaveLength(METER_BARS)
    expect(hud.host.querySelector('.hud-bars')?.getAttribute('aria-hidden')).toBe('true')
    expect(hud.label.getAttribute('role')).toBe('status')
    expect(hud.label.getAttribute('aria-live')).toBe('polite')
    expect(hud.label.getAttribute('aria-hidden')).toBeNull()
    expect(hud.label.getAttribute('tabindex')).toBeNull()
    expect(hud.host.getAttribute('tabindex')).toBeNull()
    expect(hud.label.textContent).toBe('')
    expect(hud.label.textWrites).toBe(0)
  })

  it('the same status twice writes the text once, and a new sentence writes again', async () => {
    const hud = await boot()
    const states: HudViewState[] = ['starting', 'listening', 'thinking', 'inserting', 'done', 'failed']
    for (const state of states) hud.send(view(state))
    expect(hud.label.textWrites).toBe(states.length)
    expect(hud.label.textContent).toBe('Not typed')
    hud.send(view('failed'))
    expect(hud.label.textWrites).toBe(states.length)
    expect(hud.label.textContent).toBe('Not typed')
    hud.send(view('failed', 'The microphone is not available.'))
    expect(hud.label.textContent).toBe('The microphone is not available.')
    expect(hud.label.textWrites).toBe(states.length + 1)
    hud.send(view('failed', 'The microphone is not available.'))
    expect(hud.label.textWrites).toBe(states.length + 1)
    hud.send(view('failed', ''))
    expect(hud.label.textContent).toBe('Not typed')
    expect(hud.label.textWrites).toBe(states.length + 2)
    hud.send(view('listening'))
    expect(hud.host.dataset.state).toBe('listening')
    expect(hud.label.textContent).toBe('Listening')
    expect(hud.label.textWrites).toBe(states.length + 3)
  })

  it('a repeated view still updates the visible state when the sentence did not change', async () => {
    const hud = await boot()
    hud.send(view('listening'))
    hud.send(view('failed', 'Listening'))
    expect(hud.host.dataset.state).toBe('failed')
    expect(hud.label.textContent).toBe('Listening')
    expect(hud.label.textWrites).toBe(1)
  })

  it('a cue toggle between two identical statuses does not announce the status again', async () => {
    const hud = await boot()
    hud.send(view('listening'))
    hud.send({ type: 'cues', enabled: false })
    hud.send(view('listening'))
    expect(hud.label.textContent).toBe('Listening')
    expect(hud.label.textWrites).toBe(1)
    expect(hud.host.dataset.state).toBe('listening')
  })

  it('cues still sound on a real change and stay quiet when the same status is repeated', async () => {
    const hud = await boot()
    hud.send({ type: 'cues', enabled: true })
    expect(cueOscillators).toBe(0)
    hud.send(view('listening'))
    expect(cueOscillators).toBe(2)
    hud.send(view('listening'))
    expect(cueOscillators).toBe(2)
    hud.send(view('thinking'))
    expect(cueOscillators).toBe(4)
    hud.send(view('failed'))
    expect(cueOscillators).toBe(6)
    expect(hud.label.textContent).toBe('Not typed')
  })

  it('a failure sentence that repeats the visible words is written once', async () => {
    const hud = await boot()
    hud.send(view('failed'))
    expect(hud.label.textContent).toBe('Not typed')
    expect(hud.label.textWrites).toBe(1)
    hud.send(view('failed', 'Not typed'))
    expect(hud.host.dataset.state).toBe('failed')
    expect(hud.label.textWrites).toBe(1)
    hud.send(view('listening'))
    hud.send(view('listening'))
    expect(hud.label.textContent).toBe('Listening')
    expect(hud.label.textWrites).toBe(2)
    hud.send(view('done'))
    expect(hud.label.textContent).toBe('Done')
    expect(hud.label.textWrites).toBe(3)
  })

  it('an empty failure message uses the fixed sentence and a later one replaces it once', async () => {
    const hud = await boot()
    hud.send(view('failed', '   '))
    expect(hud.label.textContent).toBe('   ')
    expect(hud.label.textWrites).toBe(1)
    hud.send(view('failed', '   '))
    expect(hud.label.textWrites).toBe(1)
    hud.send(view('failed', ''))
    expect(hud.label.textContent).toBe('Not typed')
    expect(hud.label.textWrites).toBe(2)
  })

  it('applies presentation, memory whisper, paste hint, meeting dock, audio warning, and explicit cues', async () => {
    const hud = await boot()
    hud.send({ type: 'cues', enabled: true })
    hud.send({
      type: 'presentation',
      presentation: {
        style: 'caret',
        pillLayout: 'glass',
        glassTint: 'mint',
        glassSize: 'large',
        glassIdleOpacity: 0.7,
        edgeSide: 'left',
        handsFree: true,
        engineLabel: 'Local',
        languageLabel: 'FR'
      }
    })
    expect(hud.host.dataset.style).toBe('caret')
    expect(hud.host.dataset.glassTint).toBe('mint')
    expect(hud.host.dataset.handsFree).toBe('true')
    expect(hud.host.querySelector('.hud-meta')?.textContent).toBe('Local · FR')

    hud.send({ type: 'cue', cue: 'lock' })
    expect(cueOscillators).toBe(3)

    hud.send({ type: 'whisper', whisper: { heard: 'metiss', written: 'Métis', undoId: 'u1' } })
    expect(hud.host.dataset.whisper).toBe('true')
    expect(hud.host.querySelector('.hud-whisper-text')?.textContent).toBe('metiss -> Métis')

    hud.send({ type: 'pasteHint', hint: { shortcut: 'Cmd+V' } })
    expect(hud.host.dataset.pasteHint).toBe('true')
    expect(hud.host.querySelector('.hud-paste-hint')?.textContent).toBe('Copied. Press Cmd+V')

    hud.send({
      type: 'meetingDock',
      dock: { active: true, paused: false, elapsedSec: 125, speaker: 'them', level: 0.65 }
    })
    expect(hud.host.dataset.meetingDock).toBe('true')
    expect(hud.host.dataset.speaker).toBe('them')
    expect(hud.host.querySelector('.hud-dock-clock')?.textContent).toBe('02:05')

    hud.send({ type: 'audioWarning', warning: { kind: 'clipping', message: 'Mic input too loud' } })
    expect(hud.host.dataset.warning).toBe('clipping')
    expect(hud.host.querySelector('.hud-warn')?.textContent).toBe('Mic input too loud')
  })

  it('renders V1 gooey drop menu, V3/V4 presence shapes, V5 notch ears, and V6 particle poof dismiss', async () => {
    const hud = await boot()
    expect(hud.host.querySelector('.hud-goo-svg')).not.toBeNull()
    expect(hud.host.querySelectorAll('.hud-drop-lang')).toHaveLength(5)
    expect(hud.host.querySelectorAll('.hud-circle-ticks i')).toHaveLength(CIRCLE_TICKS)
    expect(hud.host.querySelectorAll('.hud-sliver-dots i')).toHaveLength(SLIVER_DOTS)
    expect(hud.host.querySelectorAll('.hud-chamfer-arc--inner i')).toHaveLength(CHAMFER_INNER_DOTS)
    expect(hud.host.querySelectorAll('.hud-chamfer-arc--outer i')).toHaveLength(CHAMFER_OUTER_DOTS)
    expect(hud.host.querySelector('.hud-pip-core')).not.toBeNull()
    expect(hud.host.querySelectorAll('.hud-poof i')).toHaveLength(POOF_PARTICLES)

    hud.send({ type: 'preview', text: 'Send the summary to legal' })
    expect(hud.host.dataset.hasPreview).toBe('true')
    expect(hud.host.querySelector('.hud-drop-preview')?.textContent).toBe('Send the summary to legal')
    expect(hud.host.querySelector('.hud-notch-preview')?.textContent).toBe('Send the summary to legal')
    expect(hud.host.querySelectorAll('.hud-notch-wave i')).toHaveLength(METER_BARS)

    hud.send({
      type: 'presentation',
      presentation: {
        style: 'notch',
        pillLayout: 'glass',
        glassTint: 'violet',
        glassSize: 'medium',
        glassIdleOpacity: 0.85,
        edgeSide: 'bottom'
      }
    })
    expect(hud.host.dataset.style).toBe('notch')

    hud.send({
      type: 'notchEars',
      notchEars: { active: true, elapsedSec: 305, micLabel: 'AirPods', paused: false, systemAudio: true }
    })
    expect(hud.host.dataset.notchEars).toBe('true')
    expect(hud.host.dataset.notchSystemAudio).toBe('true')
    expect(hud.host.querySelector('.hud-notch-clock')?.textContent).toBe('05:05')
    expect(hud.host.querySelector('.hud-notch-mic')?.textContent).toBe('AirPods')

    hud.send({ type: 'dismiss', style: 'poof' })
    expect(hud.host.dataset.dismiss).toBe('poof')
  })

  it('animates entered and ITN-snapped preview tokens while preserving exact textContent', async () => {
    const hud = await boot()
    const preview = hud.host.querySelector('.hud-preview')
    if (!preview) throw new Error('hud preview was not created')

    hud.send({ type: 'preview', text: 'Budget is five hundred euros' })
    expect(preview.textContent).toBe('Budget is five hundred euros')
    expect(preview.querySelectorAll('.hud-tok-entered').map((el) => el.textContent)).toEqual([
      'Budget',
      'is',
      'five',
      'hundred',
      'euros'
    ])
    expect(preview.querySelectorAll('.hud-tok-snapped')).toHaveLength(0)

    hud.send({ type: 'preview', text: 'Budget is €500' })
    expect(preview.textContent).toBe('Budget is €500')
    expect(preview.querySelectorAll('.hud-tok-stable').map((el) => el.textContent)).toEqual(['Budget', 'is'])
    expect(preview.querySelectorAll('.hud-tok-snapped').map((el) => el.textContent)).toEqual(['€500'])

    hud.send({ type: 'preview', text: 'Budget is €500 tomorrow' })
    expect(preview.textContent).toBe('Budget is €500 tomorrow')
    expect(preview.querySelectorAll('.hud-tok-stable').map((el) => el.textContent)).toEqual(['Budget', 'is', '€500'])
    expect(preview.querySelectorAll('.hud-tok-entered').map((el) => el.textContent)).toEqual(['tomorrow'])

    hud.send({ type: 'preview', text: '' })
    expect(preview.textContent).toBe('')
    expect(hud.host.dataset.hasPreview).toBe('false')

    hud.send({ type: 'preview', text: 'Budget is' })
    expect(preview.textContent).toBe('Budget is')
    expect(preview.querySelectorAll('.hud-tok-entered').map((el) => el.textContent)).toEqual(['Budget', 'is'])
  })
})
