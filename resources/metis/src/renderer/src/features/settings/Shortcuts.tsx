import { useEffect, useId, useRef, useState } from 'react'
import type { VoiceShortcut } from '@shared/voice/voice-turn'
import {
  AlertCircle,
  AlignLeft,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  CircleCheck,
  Eye,
  FileSearch,
  House,
  Lightbulb,
  MessageSquare,
  MessageSquareQuote,
  Mic,
  Pencil,
  RotateCcw,
  Settings2,
  type LucideIcon
} from 'lucide-react'
import type { HotkeyAction, PublicSettings, ShortcutFailure } from '@shared/ipc'
import { DEFAULT_SHORTCUTS, HOTKEY_ACTIONS } from '@shared/ipc'
import { SCREEN_READER_ABSENT } from '@shared/ocr-availability'
import { isDustReady } from '@shared/providers'
import { spotlightRefUnavailableMessage } from '@shared/quick-actions'
import { voiceReasonCopy } from '@shared/voice/voice-turn'
import { screenReaderFromAvailability } from '../../lib/ask-placeholder'
import { listenDeviceBlock } from '../../lib/listen-tool-hint'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { displayAccelerator, isWindows } from '../../lib/keys'
import { SHORTCUT_LABELS } from '../../lib/shortcut-labels'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { ChordChips } from './HoldChordRecorder'
import { voiceShortcutListNote } from './VoiceActionsSection'

type ShortcutGroup = 'General' | 'Window'

/** An unset Summarize screen shortcut must not invite a binding when the screen cannot be read. */
export function unsetScreenShortcutNote(
  action: HotkeyAction,
  readerOff: boolean,
  hasBinding: boolean
): string | null {
  if (action !== 'summarize' || !readerOff || hasBinding) return null
  return SCREEN_READER_ABSENT
}

/** An unset deals shortcut must not invite a binding when Dust is not set up. */
export function unsetDealShortcutNote(action: HotkeyAction, dustReady: boolean, hasBinding: boolean): string | null {
  if (action !== 'spotlight-ref' || dustReady || hasBinding) return null
  return spotlightRefUnavailableMessage()
}

/**
 * A shortcut names why it cannot finish. Explain and What to say next stay editable.
 * An unknown device list stays quiet. Open settings stays a normal shortcut.
 */
export function shortcutRunNote(
  action: HotkeyAction,
  input: {
    readerOff: boolean
    devices: { input: number; output: number } | null
    audioSource: 'mic' | 'system' | 'both'
    dustReady?: boolean
  }
): string | null {
  if (action === 'toggle-listen') return listenDeviceBlock(input.audioSource, input.devices)
  if (action === 'metis-command') {
    if (!input.devices || input.devices.input > 0) return null
    return voiceReasonCopy('device_missing')
  }
  if (action === 'spotlight-ref' && input.dustReady === false) return spotlightRefUnavailableMessage()
  if (!input.readerOff) return null
  if (
    action === 'capture' ||
    action === 'factcheck' ||
    action === 'summarize' ||
    action === 'explain' ||
    action === 'whatnext'
  ) {
    return SCREEN_READER_ABSENT
  }
  return null
}

const SHORTCUT_GROUPS: Record<HotkeyAction, ShortcutGroup> = {
  ask: 'General',
  hide: 'General',
  reset: 'General',
  settings: 'General',
  home: 'General',
  'toggle-listen': 'General',
  'metis-command': 'General',
  capture: 'General',
  factcheck: 'General',
  whatnext: 'General',
  explain: 'General',
  summarize: 'General',
  'spotlight-ref': 'General',
  'scroll-up': 'Window',
  'scroll-down': 'Window',
  'scroll-left': 'Window',
  'scroll-right': 'Window',
  agenda: 'General'
}

const SHORTCUT_ICONS: Partial<Record<HotkeyAction, LucideIcon>> = {
  ask: MessageSquare,
  hide: Eye,
  reset: RotateCcw,
  settings: Settings2,
  home: House,
  'toggle-listen': Mic,
  capture: Camera,
  factcheck: CircleCheck,
  whatnext: MessageSquareQuote,
  explain: Lightbulb,
  summarize: AlignLeft,
  'spotlight-ref': FileSearch,
  'scroll-up': ArrowUp,
  'scroll-down': ArrowDown,
  'scroll-left': ArrowLeft,
  'scroll-right': ArrowRight
}

// Maps a KeyboardEvent key value to the Electron accelerator token.
// Lone modifiers, PrintScreen, etc. are not valid as the main key.
const LONE_MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph', 'CapsLock'])

/**
 * Control and the Command/Windows key are different keys and stay different tokens (Electron accelerators):
 * macOS Command is `CommandOrControl` and Control is `Control`; on Windows Ctrl is `CommandOrControl` and the
 * Windows key is `Super`. Collapsing them recorded Ctrl+Option+K as Cmd+Option+K and Win+Shift+S as Ctrl+Shift+S.
 */
export function keyEventToAccelerator(
  e: React.KeyboardEvent<HTMLInputElement>,
  windows: boolean = isWindows
): string | null {
  const key = e.key
  if (LONE_MODIFIERS.has(key)) return null // lone modifier — not a complete combo

  const parts: string[] = []
  if (windows) {
    if (e.ctrlKey) parts.push('CommandOrControl')
    if (e.metaKey) parts.push('Super')
  } else {
    if (e.metaKey) parts.push('CommandOrControl')
    if (e.ctrlKey) parts.push('Control')
  }
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')

  // Must have at least one modifier — bare keys would conflict with typing
  if (parts.length === 0) return null

  // Normalise the main key to Electron accelerator notation
  let main = key
  if (key === ' ') main = 'Space'
  else if (key === 'Enter') main = 'Return'
  else if (key === 'ArrowUp') main = 'Up'
  else if (key === 'ArrowDown') main = 'Down'
  else if (key === 'ArrowLeft') main = 'Left'
  else if (key === 'ArrowRight') main = 'Right'
  else if (key === 'Escape') main = 'Escape'
  else if (key === 'Backspace') main = 'Backspace'
  else if (key === 'Delete') main = 'Delete'
  else if (key.length === 1) main = key.toUpperCase() // A-Z, 0-9, punctuation
  // Function keys (F1-F24), PageUp/PageDown, Home, End, Insert — pass through as-is

  parts.push(main)
  return parts.join('+')
}

function KeyChips({ accelerator, id }: { accelerator: string; id?: string }): JSX.Element {
  if (!accelerator) {
    return (
      <span id={id} className="text-[11px] text-[color:var(--cl-muted-foreground)]">
        Click to set a shortcut
      </span>
    )
  }
  const parts = displayAccelerator(accelerator).split('+')
  return (
    <span id={id} className="flex flex-wrap items-center gap-0.5">
      {parts.map((part, i) => (
        <span
          key={i}
          className="inline-flex items-center rounded border border-[var(--cl-border)] bg-[var(--cl-card)] px-1.5 text-[11px] font-medium text-[color:var(--cl-foreground)]"
        >
          {part}
        </span>
      ))}
    </span>
  )
}

function KeyRecorder({
  value,
  label,
  onChange
}: {
  value: string
  // The action's name; the recorder is named by it ("Ask (global) shortcut") so a screen reader does not
  // announce only the key combination or the changing recording text.
  label: string
  // Returns a conflict message to display inline (and block the change) or null once the accelerator
  // was accepted and committed.
  onChange: (v: string) => string | null
}): JSX.Element {
  const [recording, setRecording] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const [conflictMsg, setConflictMsg] = useState<string | null>(null)
  const chipsId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // True when recording ended by keypress (cancel or commit) rather than because focus had already moved
  // away. The input unmounts either way, so without this focus falls to <body> and a keyboard user restarts
  // from the top of a nine-tab Settings panel.
  const returnFocus = useRef(false)

  // Auto-focus the capture input when recording starts; hand focus back to the row's trigger when a
  // keypress ends it, so the keyboard user stays where they were.
  useEffect(() => {
    if (recording) {
      inputRef.current?.focus()
      return
    }
    if (!returnFocus.current) return
    returnFocus.current = false
    triggerRef.current?.focus()
  }, [recording])

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    // Tab stays sequential-focus navigation. Cancelling it here made the recorder a keyboard trap
    // (WCAG 2.1.2, No Keyboard Trap): Tab did nothing, and Shift+Tab did not escape but RECORDED, binding
    // reverse-tab as an OS-global hotkey. Let the browser move focus — the resulting blur ends recording.
    if (e.key === 'Tab') return
    e.preventDefault()
    // Escape is the advertised way out (the hint under the field says so), so it stops here. Left to bubble
    // it also reaches App's window-level Escape handler, which closes the entire Settings panel — an exit
    // that throws away the user's place is not an exit.
    e.stopPropagation()
    if (e.key === 'Escape') {
      returnFocus.current = true
      setRecording(false)
      setPreview(null)
      setConflictMsg(null)
      return
    }
    const acc = keyEventToAccelerator(e, settingsCopyPlatform() !== 'mac')
    if (acc === null) {
      setPreview(null)
      return
    }
    const err = onChange(acc)
    if (err) {
      // Blocked by a collision with another action's binding — stay in recording mode so the user can
      // immediately try a different combination, and name what it collided with.
      setPreview(acc)
      setConflictMsg(err)
      return
    }
    setConflictMsg(null)
    setPreview(acc)
    setTimeout(() => {
      returnFocus.current = true
      setRecording(false)
      setPreview(null)
    }, 120)
  }

  const onBlur = (): void => {
    // Focus has already gone somewhere the user chose (Tab, or a click) — pulling it back to the trigger
    // would fight them.
    returnFocus.current = false
    setRecording(false)
    setPreview(null)
    setConflictMsg(null)
  }

  if (recording) {
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <input
          ref={inputRef}
          type="text"
          readOnly
          value={preview !== null ? displayAccelerator(preview) : 'Recording… press keys'}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          title="Press your desired key combination"
          aria-label={`${label} shortcut`}
          className="no-drag cl-input font-ui min-w-0 flex-1 cursor-pointer select-none px-2 py-1 text-[12px] border-[var(--cl-primary)] bg-[var(--cl-primary-soft)] text-[color:var(--cl-primary)] outline-none ring-1 ring-[var(--cl-primary)] transition-colors"
        />
        <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
          Press Esc to cancel · Tab to move on
        </span>
        {/* Always mounted so a collision message is announced when it appears. */}
        <span aria-live="polite" className="text-[11px] text-[color:var(--cl-destructive)]">
          {conflictMsg}
        </span>
      </div>
    )
  }

  return (
    <button
      ref={triggerRef}
      type="button"
      onClick={() => setRecording(true)}
      aria-label={`Edit ${label} shortcut`}
      aria-describedby={chipsId}
      className="no-drag cl-focus cl-input flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 px-2 py-1 text-left transition-colors hover:bg-white/[0.04]"
    >
      <KeyChips accelerator={value} id={chipsId} />
      <Pencil size={12} aria-hidden="true" className="shrink-0 text-[color:var(--cl-muted-foreground)]" />
    </button>
  )
}

export function Shortcuts({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const user = settings.shortcuts ?? {}
  const voiceHost = settingsCopyPlatform()
  const voiceChord = (settings.voiceActions ?? DEFAULT_VOICE_ACTIONS_SETTINGS).holdChord[
    voiceHost === 'mac' ? 'mac' : 'win'
  ]
  const audioDevices = useAudioDeviceCounts()
  const noMic: boolean | null = audioDevices == null ? null : audioDevices.input === 0
  const [voiceShortcut, setVoiceShortcut] = useState<VoiceShortcut | null>(null)
  useEffect(() => {
    let cancelled = false
    const read = window.toto?.voiceActions?.getState
    if (!read) return
    void read()
      .then((snapshot) => {
        if (!cancelled) setVoiceShortcut(snapshot?.shortcut ?? null)
      })
      .catch(() => {
        if (!cancelled) setVoiceShortcut(null)
      })
    return () => {
      cancelled = true
    }
  }, [])
  const voiceNote = voiceShortcutListNote({ noMic, shortcut: voiceShortcut })
  const readerOff = screenReaderFromAvailability(settings.ocrAvailable, settingsCopyPlatform()) === 'off'
  const dustReady = isDustReady(
    settings.hasKeys ?? {},
    settings.dustWorkspaceId ?? '',
    settings.providerModelsSpotlightRef ?? {}
  )
  // Bindings main could NOT register globally (another app or the OS already owns the combo — Electron
  // fails silently, so without this the row looks bound but the key does nothing). Keyed on
  // settings.shortcuts rather than a manual refetch-after-save: patch() only updates settings once the
  // settingsSet handler has already re-run registerShortcuts(), so this effect fires on mount AND after
  // every save, always reading the post-registration failure list.
  const [failures, setFailures] = useState<ShortcutFailure[]>([])
  useEffect(() => {
    let cancelled = false
    void window.toto.getShortcutFailures().then((f) => {
      if (!cancelled) setFailures(f)
    })
    return () => {
      cancelled = true
    }
  }, [settings.shortcuts])
  // An action's currently-resolved binding — its own override, or the shipped default.
  const resolvedShortcut = (a: HotkeyAction): string => user[a] ?? DEFAULT_SHORTCUTS[a] ?? ''
  // Rebinding one action must never silently steal another's hotkey (Electron's registerShortcuts()
  // just rebinds duplicates to whichever registers last, with no error), so validate against every
  // other action's resolved binding before committing. Returns a conflict message to surface inline
  // (and blocks the save) instead of committing, or null once the value is safely persisted.
  const set = (action: HotkeyAction, value: string): string | null => {
    if (value) {
      const other = HOTKEY_ACTIONS.find((a) => a !== action && resolvedShortcut(a) === value)
      if (other) return `Already used by ${SHORTCUT_LABELS[other]}.`
    }
    patch({ shortcuts: { ...user, [action]: value } })
    return null
  }
  // Reset is a rebind to the default, so it goes through the same collision check and says so in the row.
  const [resetConflict, setResetConflict] = useState<{ action: HotkeyAction; message: string } | null>(null)
  const reset = (action: HotkeyAction): void => {
    setResetConflict(null)
    const message = set(action, DEFAULT_SHORTCUTS[action] ?? '')
    if (message) setResetConflict({ action, message })
  }

  const groups: ShortcutGroup[] = ['General', 'Window']

  return (
    <div className="flex flex-col gap-4">
      {failures.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--cl-destructive)]/30 bg-[var(--cl-destructive)]/5 px-3 py-2.5">
          <div className="flex items-start gap-1.5 text-[11px] leading-snug text-[color:var(--cl-destructive)]">
            <AlertCircle size={13} className="mt-px shrink-0" />
            <span>
              {failures.length === 1 ? "This shortcut couldn't" : "These shortcuts couldn't"} be registered. Either
              another app already owns the combo, or it is a navigation key Métis will not take over globally. Rebind{' '}
              {failures.length === 1 ? 'it' : 'them'} below.
            </span>
          </div>
          {failures.map((f) => (
            <div
              key={f.action}
              className="flex items-center gap-2 pl-5 text-[11px] text-[color:var(--cl-muted-foreground)]"
            >
              <span className="min-w-[110px]">{SHORTCUT_LABELS[f.action as HotkeyAction] ?? f.action}</span>
              <KeyChips accelerator={f.accel} />
            </div>
          ))}
        </div>
      )}
      {groups.map((group) => {
        const actions = HOTKEY_ACTIONS.filter((a) => SHORTCUT_GROUPS[a] === group)
        if (actions.length === 0) return null
        return (
          <div key={group} className="flex flex-col gap-1">
            <div
              className="cl-eyebrow mb-1 px-1 text-[11px] font-semibold text-[color:var(--cl-muted-foreground)]"
              style={{ textTransform: 'none', letterSpacing: '0' }}
            >
              {group}
            </div>
            {actions.map((action) => {
              const current = user[action] ?? DEFAULT_SHORTCUTS[action] ?? ''
              const isDefault = current === (DEFAULT_SHORTCUTS[action] ?? '')
              const Icon = SHORTCUT_ICONS[action]
              const hasBinding = current.trim().length > 0
              const heldNote =
                unsetScreenShortcutNote(action, readerOff, hasBinding) ??
                unsetDealShortcutNote(action, dustReady, hasBinding)
              const runNote = heldNote
                ? null
                : shortcutRunNote(action, {
                    readerOff,
                    devices: audioDevices,
                    audioSource: settings.audioSource,
                    dustReady
                  })
              return (
                <div key={action}>
                  <div className="flex items-center justify-between gap-3 px-1 py-1.5 text-[13px]">
                    <span className="flex min-w-[140px] items-center gap-1.5 text-[12px] text-[color:var(--cl-muted-foreground)]">
                      {Icon && <Icon size={14} className="shrink-0" />}
                      {SHORTCUT_LABELS[action]}
                    </span>
                    <div className="flex flex-1 items-center gap-2">
                      {heldNote ? (
                        <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">{heldNote}</p>
                      ) : (
                      <KeyRecorder
                        value={current}
                        label={SHORTCUT_LABELS[action]}
                        onChange={(v) => {
                          setResetConflict(null)
                          return set(action, v)
                        }}
                      />
                      )}
                      {heldNote ? null : (
                      <button
                        type="button"
                        onClick={() => set(action, '')}
                        disabled={!current}
                        className="no-drag cl-focus rounded-md px-2 py-1 text-[11px] text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.06] hover:text-[color:var(--cl-foreground)] disabled:opacity-40"
                      >
                        Clear
                      </button>
                      )}
                      {!heldNote && !isDefault && (
                        <button
                          type="button"
                          onClick={() => reset(action)}
                          className="no-drag cl-focus rounded-md px-2 py-1 text-[11px] text-[color:var(--cl-primary)] hover:bg-white/[0.06]"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>
                  {resetConflict?.action === action && (
                    <p role="alert" className="m-0 px-1 pb-1 text-[11px] text-[color:var(--cl-destructive)]">
                      {resetConflict.message}
                    </p>
                  )}
                  {runNote ? (
                    <p className="m-0 px-1 pb-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                      {runNote}
                    </p>
                  ) : null}
                </div>
              )
            })}
          </div>
        )
      })}
      <div className="flex flex-col gap-1" data-voice-shortcut-row>
        <div
          className="cl-eyebrow mb-1 px-1 text-[11px] font-semibold text-[color:var(--cl-muted-foreground)]"
          style={{ textTransform: 'none', letterSpacing: '0' }}
        >
          Hold
        </div>
        <div className="flex items-center justify-between gap-3 px-1 py-1.5 text-[13px]">
          <span className="flex min-w-[140px] items-center gap-1.5 text-[12px] text-[color:var(--cl-muted-foreground)]">
            <Mic size={14} className="shrink-0" />
            Voice actions
          </span>
          {voiceNote ? (
            <p className="m-0 flex-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">{voiceNote}</p>
          ) : (
            <div className="flex flex-1 items-center gap-2">
              <ChordChips tokens={voiceChord} platform={voiceHost === 'mac' ? 'darwin' : 'win32'} />
              <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">Change it in Settings → Speech.</span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
