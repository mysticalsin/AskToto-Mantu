import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { DICTATION_COPY } from './dictation-section-model'
import { TASK_BROWSER_COPY } from '@shared/task-browser'

/** Section call sites. Live coach copy is batch-E-7 and is not scanned here. */
const SECTION_MODULES = [
  './AboutTab',
  './AiSection',
  './AudioTab',
  './AutomationSections',
  './CalendarTab',
  './CoachSourcesSection',
  './CodingLevelSetting',
  './CompanyIntelSection',
  './CustomMcpSection',
  './DangerZoneSection',
  './DataRightsSection',
  './DiagnosticsSection',
  './DictationSection',
  './DustSetup',
  './IntelligenceTab',
  './LicenseSection',
  './M365ConnectSection',
  './MeetingAudioSection',
  './MeetingsTab',
  './PersonalizeModes',
  './PrivacyObservationSections',
  './ProactiveControlsSection',
  './ProductConnections',
  './SensitiveDataSection',
  './SettingsRoot',
  './SpokenRepliesSection',
  './SupportBundleSection',
  './VoiceActionsSection'
] as const

const NOTICE_KIND = 'safety|consent|privacy|data-loss|error'

/** Copy about retention, sharing, consent, recording, permissions, or data loss. */
const DISCLOSURE = new RegExp(
  [
    'short-lived copy',
    'agents can read',
    'read-only access',
    'whose audio',
    'encrypted on this device',
    'sent only to the provider',
    'sent to ai providers',
    "other people's speech",
    'only thing sent',
    'nothing is sent or changed',
    'never includes meetings',
    'what it keeps',
    'kept per mode',
    'getting their consent',
    'never leaves this device',
    'reports to your organisation',
    'credential and endpoint',
    'fully erase'
  ].join('|'),
  'i'
)

const REQUIRED_PRIVACY = [
  'Sign in to Microsoft 365 with read-only access. Ask does not use it in this version.',
  'Whose audio Métis transcribes during a meeting.'
] as const

const VOCAB_HELPER = 'Words the transcriber keeps getting wrong. Fix them once, applied to every meeting.'

/** Section desc that is how-to copy. The privacy sentence for the task browser is a body paragraph. */
const ALLOW_UNRESOLVED = ['desc={DICTATION_COPY.desc}', 'desc={TASK_BROWSER_COPY.desc}']

type Hit = { file: string; notice: string | null; text: string }

function sectionOpenings(text: string): string[] {
  const openings: string[] = []
  const re = /<(?:Section|ExpandableSection)\b/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    let i = match.index
    let quote: '"' | "'" | '`' | null = null
    let brace = 0
    while (i < text.length) {
      const ch = text[i]
      if (quote) {
        if (ch === '\\') {
          i += 2
          continue
        }
        if (ch === quote) quote = null
        i += 1
        continue
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch
        i += 1
        continue
      }
      if (ch === '{') brace += 1
      else if (ch === '}') brace = Math.max(0, brace - 1)
      else if (ch === '>' && brace === 0) {
        openings.push(text.slice(match.index, i + 1))
        re.lastIndex = i + 1
        break
      }
      i += 1
    }
  }
  return openings
}

function noticeKind(opening: string): string | null {
  const found = opening.match(new RegExp(`\\bnotice\\s*=\\s*["'](${NOTICE_KIND})["']`))
  if (found) return found[1]
  // notice={condition ? 'error' : 'consent'} still shows the line. It is not a hidden description.
  const expr = opening.match(new RegExp(`\\bnotice\\s*=\\s*\\{[^}]*["'](${NOTICE_KIND})["']`))
  return expr?.[1] ?? null
}

function objectBody(fileText: string, name: string): string | null {
  const found = new RegExp(`(?:export\\s+)?const\\s+${name}\\s*=\\s*\\{`).exec(fileText)
  if (!found) return null
  let i = found.index + found[0].length
  let depth = 1
  let quote: '"' | "'" | '`' | null = null
  const start = i
  while (i < fileText.length && depth > 0) {
    const ch = fileText[i]
    if (quote) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === quote) quote = null
      i += 1
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      i += 1
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') depth -= 1
    i += 1
  }
  return fileText.slice(start, i - 1)
}

function propString(body: string, prop: string): string | null {
  const found = new RegExp(`\\b${prop}\\s*:\\s*(['"])((?:\\\\.|(?!\\1)[\\s\\S])*?)\\1`).exec(body)
  return found ? found[2] : null
}

function resolveDesc(opening: string, fileText: string): string | null {
  const literal = /\bdesc\s*=\s*(["'])((?:\\.|(?!\1)[\s\S])*?)\1/.exec(opening)
  if (literal) return literal[2]
  const member = /\bdesc\s*=\s*\{([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)\}/.exec(opening)
  if (member) {
    const body = objectBody(fileText, member[1])
    return body ? propString(body, member[2]) : null
  }
  // Context documents swap the sentence when this mode has none. The privacy line is still that desc.
  if (/\bdesc\s*=\s*\{contextDocumentsDesc\(/.test(opening)) {
    const fn = /function contextDocumentsDesc\([\s\S]*?\n\}/.exec(fileText)
    const phrase = 'Kept per mode and read on this device.'
    if (fn?.[0].includes(phrase)) return phrase
  }
  // Recording consent swaps the sentence when nothing can be heard. The consent line is still that desc.
  if (/\bdesc\s*=\s*\{recordingConsentSectionDesc\(/.test(opening)) {
    return 'This reminder is for you. It does not notify other participants, and getting their consent is on you.'
  }
  // Listen to swaps the sentence when no device can be heard. The privacy line is still that desc.
  if (/\bdesc\s*=\s*\{listenToSectionDesc\(/.test(opening)) {
    const fn = /function listenToSectionDesc\([\s\S]*?\n\}/.exec(fileText)
    const phrase = 'Whose audio Métis transcribes during a meeting.'
    if (fn?.[0].includes(phrase)) return phrase
  }
  return null
}

function classify(file: string, opening: string, fileText: string): Hit | null {
  if (!/\bdesc\s*=/.test(opening)) return null
  const notice = noticeKind(opening)
  const text = resolveDesc(opening, fileText)
  if (text == null) {
    if (notice) return null
    if (ALLOW_UNRESOLVED.some((expr) => opening.includes(expr))) return null
    return { file, notice: null, text: `unresolved ${opening.replace(/\s+/g, ' ').slice(0, 160)}` }
  }
  if (!notice && DISCLOSURE.test(text)) return { file, notice: null, text }
  if (notice && (DISCLOSURE.test(text) || REQUIRED_PRIVACY.some((phrase) => phrase === text))) {
    return { file, notice, text }
  }
  return null
}

describe('section privacy notices', () => {
  it('keeps retention, sharing, consent, recording, and data-loss section copy visible', () => {
    expect(() => readModuleSource(__dirname, './TapControlCard')).toThrow(/did not resolve/)
    const hidden: Hit[] = []
    const shown: Hit[] = []
    for (const specifier of SECTION_MODULES) {
      const source = readModuleSource(__dirname, specifier)
      for (const opening of sectionOpenings(source.text)) {
        const hit = classify(specifier, opening, source.text)
        if (!hit) continue
        if (hit.notice) shown.push(hit)
        else hidden.push(hit)
      }
    }

    expect(hidden.map((hit) => `${hit.file}: ${hit.text}`)).toEqual([])
    for (const phrase of REQUIRED_PRIVACY) {
      const hits = shown.filter((hit) => hit.text === phrase)
      expect(hits.length, phrase).toBeGreaterThan(0)
      expect(hits.every((hit) => hit.notice === 'privacy'), phrase).toBe(true)
    }
    const m365 = 'Sign in to Microsoft 365 with read-only access. Ask does not use it in this version.'
    expect(shown.filter((hit) => hit.text === m365)).toHaveLength(2)

    expect(DISCLOSURE.test(DICTATION_COPY.desc)).toBe(false)
    expect(DISCLOSURE.test(TASK_BROWSER_COPY.desc)).toBe(false)
    expect(DISCLOSURE.test(VOCAB_HELPER)).toBe(false)
    const privacy = readModuleSource(__dirname, './PrivacyObservationSections').text
    expect(privacy).not.toMatch(/TaskBrowserSection/)
    const audio = readModuleSource(__dirname, './AudioTab').text
    const vocab = sectionOpenings(audio).find((opening) => opening.includes('Vocabulary corrections'))
    expect(vocab).toBeTruthy()
    expect(vocab ?? '').not.toContain('notice=')
    const coach = readModuleSource(__dirname, './LiveCoachSection').text
    expect(coach).toContain('const desc = settings.liveCoach ? copy.descriptionOn : copy.description')
    expect(coach).toContain("notice: 'consent'")
    const meetingAudio = readModuleSource(__dirname, './MeetingAudioSection').text
    expect(meetingAudio).toContain('notice="privacy"')
    expect(meetingAudio).toContain(
      'Keeps a short-lived copy of the meeting audio so the transcript can be improved after you stop.'
    )
    const modes = readModuleSource(__dirname, './PersonalizeModes').text
    expect(modes).toContain('Nothing is kept for this mode yet.')
    expect(modes).toContain('desc={contextDocumentsDesc(docs.length)}')
    const meetings = readModuleSource(__dirname, './MeetingsTab').text
    expect(meetings).toContain(
      'desc={meetingsFolderNotice(settings.encryptTranscripts, settings.publishBrainPages, noAudio)}'
    )
    expect(meetings).toContain(
      'Meetings are saved here and stay encrypted. Dust cannot read them until you publish a copy in Settings → Brain.'
    )
  })
})
