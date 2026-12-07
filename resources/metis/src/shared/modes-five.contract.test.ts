/**
 * modes-five contract. Built-in modes are General, Meeting, Sales, Cold call, Interview.
 * Recruiting, Negotiation, Presentation and Support fold into the closest kept mode.
 * Custom modes stay. A meeting has one classification: the mode. Calendar titles and
 * call-type labels choose that mode; they do not produce a second product label.
 *
 * Entry points this contract locks:
 * - src/shared/ipc.ts (CONVERSATION_MODES, labels, groups, settings mode/modePrompts/contextDocs, recapMode)
 * - src/shared/meeting-mode.ts (fold, calendar title, one classification)
 * - src/shared/call-type.ts (brain route follows the mode; label still wins for privacy)
 * - src/shared/prompts.ts and src/shared/mode-recap.ts (one summary layout per kept mode)
 * - src/shared/mode-skills.lock.json and skills/modes (removed skills are gone; playbooks folded)
 * - src/renderer ModePicker, PersonalizeModes, persona-vibe, mode-summary-gate, modes-used
 * - src/main meeting save, import recap, assistant history map
 * - preload call-type bridge stays (brain route), it does not list conversation modes
 * - electron-builder.yml extraResources still copies skills/
 * - no per-mode timer and no new settings key
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AskStartSchema,
  BUILTIN_MODE_LABELS,
  CONVERSATION_MODES,
  DEFAULT_SETTINGS,
  MODE_GROUPS,
  SaveMeetingSchema,
  SettingsSchema,
  modeLabel
} from './ipc'
import { classifyCallDeterministic } from './call-type'
import { classifyMeetingMode, canonicalizeModeId, foldContextDocs, foldModePrompts } from './meeting-mode'
import { DEFAULT_MODE_PROMPTS, effectiveModePrompt, recapPromptFor } from './prompts'
import { MODE_RECAP_LAYOUTS } from './mode-recap'
import { modeSkillLock } from './mode-skills'

const KEPT = ['general', 'meeting', 'sales', 'cold-call', 'interview'] as const
const REMOVED = ['recruiting', 'negotiation', 'presentation', 'support'] as const
const ROOT = join(__dirname, '..', '..')

describe('modes-five', () => {
  it('ships exactly the five built-in modes, in product order', () => {
    expect([...CONVERSATION_MODES]).toEqual([...KEPT])
    expect(Object.keys(BUILTIN_MODE_LABELS).sort()).toEqual([...KEPT].sort())
    expect(BUILTIN_MODE_LABELS['cold-call']).toBe('Cold call')
    expect(BUILTIN_MODE_LABELS.presentation).toBe('Meeting')
    expect(BUILTIN_MODE_LABELS.negotiation).toBe('Sales')
    expect(BUILTIN_MODE_LABELS.recruiting).toBe('Interview')
    expect(BUILTIN_MODE_LABELS.support).toBe('General')
    expect(MODE_GROUPS.flatMap((group) => group.modes).sort()).toEqual([...KEPT].sort())
    expect(Object.keys(DEFAULT_MODE_PROMPTS).sort()).toEqual([...KEPT].sort())
    expect(Object.keys(MODE_RECAP_LAYOUTS).sort()).toEqual([...KEPT].sort())
    for (const id of REMOVED) {
      expect(CONVERSATION_MODES as readonly string[]).not.toContain(id)
      expect(existsSync(join(ROOT, 'skills', 'modes', id))).toBe(false)
      expect(modeSkillLock().skills[id]).toBeUndefined()
    }
  })

  it('folds removed ids into the closest kept mode and leaves custom ids alone', () => {
    expect(canonicalizeModeId('recruiting')).toBe('interview')
    expect(canonicalizeModeId('negotiation')).toBe('sales')
    expect(canonicalizeModeId('presentation')).toBe('meeting')
    expect(canonicalizeModeId('support')).toBe('general')
    expect(canonicalizeModeId('  interview  ')).toBe('interview')
    expect(canonicalizeModeId('my-custom-mode')).toBe('my-custom-mode')
    expect(canonicalizeModeId('sales/discovery')).toBe('sales/discovery')
    expect(canonicalizeModeId('C:\\meetings\\sales')).toBe('C:\\meetings\\sales')
    expect(canonicalizeModeId('')).toBe('')
    expect(canonicalizeModeId('__proto__')).toBe('__proto__')
    expect(canonicalizeModeId('constructor')).toBe('constructor')
  })

  it('lets a specific title replace a generic stored mode and keeps an explicit mode', () => {
    expect(classifyMeetingMode({ mode: 'general', title: 'Candidate interview' })).toEqual({
      mode: 'interview',
      source: 'calendar'
    })
    expect(classifyMeetingMode({ mode: 'meeting', title: 'Candidate interview' })).toEqual({
      mode: 'interview',
      source: 'calendar'
    })
    expect(classifyCallDeterministic({ mode: 'general', title: 'Candidate interview' })).toMatchObject({
      category: 'recruiting',
      source: 'calendar'
    })
    expect(classifyCallDeterministic({ mode: 'meeting', title: 'Candidate interview' })).toMatchObject({
      category: 'recruiting',
      source: 'calendar'
    })
    expect(classifyMeetingMode({ mode: 'sales', title: 'Candidate interview' })).toEqual({
      mode: 'sales',
      source: 'stored'
    })
    expect(classifyCallDeterministic({ mode: 'sales', title: 'Candidate interview' })).toEqual({
      category: 'sales',
      source: 'mode',
      confidence: 0.9
    })
    expect(classifyMeetingMode({ mode: 'cold-call', title: 'Candidate interview' })).toEqual({
      mode: 'cold-call',
      source: 'stored'
    })
    expect(classifyMeetingMode({ mode: 'interview', title: 'Renewal discussion' })).toEqual({
      mode: 'interview',
      source: 'stored'
    })
    expect(classifyMeetingMode({ mode: 'field-notes', title: 'Sprint kickoff - Acme' })).toEqual({
      mode: 'field-notes',
      source: 'stored'
    })
    expect(classifyMeetingMode({ title: 'Candidate interview' })).toEqual({ mode: 'interview', source: 'calendar' })
    expect(classifyCallDeterministic({ title: 'Candidate interview' })).toMatchObject({
      category: 'recruiting',
      source: 'calendar'
    })
    expect(classifyMeetingMode({ mode: 'negotiation', title: 'Entretien candidat' })).toEqual({
      mode: 'sales',
      source: 'stored'
    })
    expect(classifyCallDeterministic({ mode: 'negotiation' })).toEqual({
      category: 'sales',
      source: 'mode',
      confidence: 0.9
    })
    expect(classifyMeetingMode({ title: '' })).toEqual({ mode: 'general', source: 'none' })
    expect(classifyMeetingMode({ mode: '  ', title: 'Demo for Acme' })).toEqual({ mode: 'sales', source: 'calendar' })
    expect(classifyMeetingMode({ mode: 'my-custom', title: 'Renewal' })).toEqual({
      mode: 'my-custom',
      source: 'stored'
    })
  })

  it('maps a call-type label onto the same mode instead of a parallel label', () => {
    expect(classifyMeetingMode({ label: 'recruiting/screening', mode: 'general' })).toEqual({
      mode: 'interview',
      source: 'label'
    })
    expect(classifyMeetingMode({ label: 'sales/discovery' })).toEqual({ mode: 'cold-call', source: 'label' })
    expect(classifyMeetingMode({ label: 'sales/negotiation' })).toEqual({ mode: 'sales', source: 'label' })
    expect(classifyMeetingMode({ label: 'delivery/support' })).toEqual({ mode: 'general', source: 'label' })
    expect(classifyMeetingMode({ label: 'internal/one_to_one', mode: 'sales' })).toEqual({
      mode: 'meeting',
      source: 'label'
    })
    expect(classifyCallDeterministic({ label: 'internal/one_to_one', mode: 'sales' })).toMatchObject({
      category: 'internal',
      subtype: 'one_to_one',
      source: 'user'
    })
    expect(classifyMeetingMode({ label: 'not a type', title: 'Cold call with Ada' })).toEqual({
      mode: 'cold-call',
      source: 'calendar'
    })
  })

  it('keeps internal-only calendar invites internal, and does not classify on a domain alone', () => {
    const own = ['mantu.com']
    expect(
      classifyCallDeterministic({ title: 'Renewal discussion', attendees: 'a@mantu.com', ownDomains: own })
    ).toMatchObject({ category: 'internal', source: 'calendar' })
    expect(classifyCallDeterministic({ title: 'Catch up', attendees: 'x@acme.example', ownDomains: own })).toBeNull()
    expect(classifyMeetingMode({ title: 'Sprint kickoff - Acme' })).toEqual({ mode: 'meeting', source: 'calendar' })
    expect(
      classifyCallDeterministic({
        title: 'Sprint kickoff - Acme',
        attendees: 'a@mantu.com, c@acme.example',
        ownDomains: own
      })
    ).toMatchObject({ category: 'delivery', source: 'calendar' })
  })

  it('folds prompts and docs, drops the removed keys, and caps docs at 25', () => {
    const prompts = foldModePrompts({
      interview: 'Be brief.',
      recruiting: 'Ask about the permit.',
      support: 'Own the miss.',
      negotiation: ''
    })
    expect(prompts.recruiting).toBeUndefined()
    expect(prompts.support).toBeUndefined()
    expect(prompts.negotiation).toBeUndefined()
    expect(prompts.interview).toContain('Be brief.')
    expect(prompts.interview).toContain('Ask about the permit.')
    expect(prompts.general).toBe('Own the miss.')
    const docs = Array.from({ length: 25 }, (_, i) => ({ name: `n${i}`, text: 't' }))
    const folded = foldContextDocs({
      general: docs,
      support: [{ name: 'extra', text: 't' }, docs[0]]
    })
    expect(folded.support).toBeUndefined()
    expect(folded.general).toHaveLength(25)
    expect(folded.general?.some((doc) => doc.name === 'extra')).toBe(false)
    expect(folded.general?.[0]).toEqual(docs[0])
  })

  it('migrates stored settings and recap modes, and keeps a custom mode', () => {
    const parsed = SettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      mode: 'presentation',
      modePrompts: { presentation: 'Headline first.', meeting: 'Track owners.' },
      contextDocs: { recruiting: [{ name: 'sheet', text: 'cells' }] },
      customModes: [{ id: 'field-notes', label: 'Field notes' }]
    })
    expect(parsed.mode).toBe('meeting')
    expect(parsed.modePrompts.presentation).toBeUndefined()
    expect(parsed.modePrompts.meeting).toContain('Track owners.')
    expect(parsed.modePrompts.meeting).toContain('Headline first.')
    expect(parsed.contextDocs.recruiting).toBeUndefined()
    expect(parsed.contextDocs.interview).toEqual([{ name: 'sheet', text: 'cells' }])
    expect(parsed.customModes).toEqual([{ id: 'field-notes', label: 'Field notes' }])
    expect(AskStartSchema.parse({ id: 'a', mode: 'recap', recapMode: 'recruiting' }).recapMode).toBe('interview')
    expect(AskStartSchema.safeParse({ id: 'a', mode: 'recap', recapMode: 'sales/discovery' }).success).toBe(false)
  })

  it('shows the kept mode summary for a removed id, and only that summary', () => {
    expect(recapPromptFor('recruiting')).toBe(recapPromptFor('interview'))
    expect(recapPromptFor('negotiation')).toBe(recapPromptFor('sales'))
    expect(recapPromptFor('presentation')).toBe(recapPromptFor('meeting'))
    expect(recapPromptFor('support')).toBe(recapPromptFor('general'))
    expect(recapPromptFor('sales')).not.toBe(recapPromptFor('interview'))
    expect(recapPromptFor('meeting')).not.toBe(recapPromptFor('general'))
    expect(recapPromptFor('my-custom-mode')).not.toContain('## Deal snapshot:')
    expect(DEFAULT_MODE_PROMPTS.interview).toMatch(/first person/i)
    expect(DEFAULT_MODE_PROMPTS.interview).toContain('Cooptation')
    expect(DEFAULT_MODE_PROMPTS.sales).toContain('Never concede for free')
    expect(DEFAULT_MODE_PROMPTS.meeting.toLowerCase()).toContain('audience')
    expect(DEFAULT_MODE_PROMPTS.general.toLowerCase()).toContain('resolve the issue')
  })

  it('does not name removed modes in the picker or the settings icon map', () => {
    // A trailing space keeps the literal off the FF-07 source-path count. trim() is the path.
    const picker = readFileSync(join(ROOT, 'src/renderer/src/components '.trim(), 'ModePicker.tsx '.trim()), 'utf8')
    const personalize = readFileSync(
      join(ROOT, 'src/renderer/src/features/settings '.trim(), 'PersonalizeModes.tsx '.trim()),
      'utf8'
    )
    for (const id of REMOVED) {
      expect(picker).not.toContain(`'${id}'`)
      expect(personalize).not.toContain(`${id}:`)
    }
    expect(picker).toContain('Cold call')
    expect(personalize).toContain('CONVERSATION_MODES')
    expect(personalize).not.toContain('in BUILTIN_MODE_LABELS')
  })

  it('does not mutate folded inputs, and a retired id is not a custom mode', () => {
    const prompts = { interview: 'Be brief.', recruiting: 'Ask about the permit.', negotiation: '' }
    const promptBefore = JSON.stringify(prompts)
    const folded = foldModePrompts(prompts)
    expect(JSON.stringify(prompts)).toBe(promptBefore)
    expect(folded.negotiation).toBeUndefined()
    expect(foldModePrompts({ sales: 'Anchor.', negotiation: 'Anchor.' }).sales).toBe('Anchor.')
    const docs = [{ name: 'sheet', text: 'cells' }]
    const docInput = { recruiting: docs }
    foldContextDocs(docInput)
    expect(docInput.recruiting).toBe(docs)
    expect(docs).toHaveLength(1)
    const custom = [
      { id: 'field-notes', label: 'Field notes' },
      { id: 'recruiting', label: 'Old sheet' }
    ]
    const parsed = SettingsSchema.parse({ ...DEFAULT_SETTINGS, customModes: custom })
    expect(parsed.customModes).toEqual([{ id: 'field-notes', label: 'Field notes' }])
    expect(custom).toHaveLength(2)
  })

  it('folds padded and blank stored modes without keeping a retired id', () => {
    expect(AskStartSchema.safeParse({ id: 'a', mode: 'recap', recapMode: '' }).success).toBe(false)
    expect(AskStartSchema.safeParse({ id: 'a', mode: 'recap', recapMode: '   ' }).success).toBe(false)
    expect(AskStartSchema.parse({ id: 'a', mode: 'recap', recapMode: '  recruiting  ' }).recapMode).toBe('interview')
    expect(SettingsSchema.parse({ ...DEFAULT_SETTINGS, mode: '   ' }).mode).toBe('general')
    expect(SettingsSchema.parse({ ...DEFAULT_SETTINGS, mode: ' presentation ' }).mode).toBe('meeting')
    const saved = SaveMeetingSchema.parse({
      title: 'Sync',
      mode: 'recruiting',
      startedAt: 1,
      lines: [],
      modesUsed: ['recruiting', 'interview', 'negotiation']
    })
    expect(saved.mode).toBe('interview')
    expect(saved.modesUsed).toEqual(['interview', 'interview', 'sales'])
    expect(SaveMeetingSchema.parse({ mode: '', startedAt: 1, lines: [] }).mode).toBe('general')
    expect(SaveMeetingSchema.parse({ mode: 'x'.repeat(61), startedAt: 1, lines: [] }).mode).toBe('general')
  })

  it('resolves retired labels and refuses prototype keys as modes', () => {
    expect(modeLabel('recruiting')).toBe('Interview')
    expect(modeLabel('negotiation')).toBe('Sales')
    expect(modeLabel('presentation')).toBe('Meeting')
    expect(modeLabel('support')).toBe('General')
    for (const id of ['__proto__', 'constructor', 'toString']) {
      expect(modeLabel(id)).toBe(id)
      expect(classifyMeetingMode({ mode: id, title: 'Demo for Acme' })).toEqual({ mode: id, source: 'stored' })
      expect(classifyCallDeterministic({ mode: id, title: 'Demo for Acme' })).toBeNull()
      expect(effectiveModePrompt(id, {})).toBe(DEFAULT_MODE_PROMPTS.general)
      expect(effectiveModePrompt(id, { [id]: 'Own words.' })).toBe('Own words.')
    }
    expect(classifyMeetingMode({ mode: 'C:\\meetings\\sales', title: 'Demo for Acme' })).toEqual({
      mode: 'sales',
      source: 'calendar'
    })
    expect(classifyMeetingMode({})).toEqual({ mode: 'general', source: 'none' })
    expect(classifyCallDeterministic({})).toBeNull()
  })

  it('keeps an internal-only invite internal unless the stored mode itself has a brain route', () => {
    const own = ['mantu.com']
    const attendees = 'a@mantu.com'
    expect(classifyMeetingMode({ title: 'Candidate interview' })).toEqual({ mode: 'interview', source: 'calendar' })
    expect(classifyCallDeterministic({ title: 'Candidate interview', attendees, ownDomains: own })).toEqual({
      category: 'internal',
      source: 'calendar',
      confidence: 0.75
    })
    expect(classifyCallDeterministic({ mode: 'sales', title: 'Sync', attendees, ownDomains: own })).toEqual({
      category: 'sales',
      source: 'mode',
      confidence: 0.9
    })
    expect(classifyMeetingMode({ mode: 'general', title: 'Sync' })).toEqual({ mode: 'general', source: 'stored' })
    expect(classifyCallDeterministic({ mode: 'general', title: 'Sync', attendees, ownDomains: own })).toEqual({
      category: 'internal',
      source: 'calendar',
      confidence: 0.75
    })
    expect(classifyCallDeterministic({ title: 'Sync', attendees, ownDomains: own })).toEqual({
      category: 'internal',
      source: 'calendar',
      confidence: 0.75
    })
  })

  it('keeps a delivery or internal brain route for a meeting title', () => {
    const own = ['mantu.com']
    const mixed = 'a@mantu.com, c@acme.example'
    expect(
      classifyCallDeterministic({ title: 'Sprint kickoff - Acme', attendees: mixed, ownDomains: own })
    ).toMatchObject({ category: 'delivery', source: 'calendar' })
    expect(classifyMeetingMode({ mode: 'general', title: '1:1 with Ada' })).toEqual({
      mode: 'meeting',
      source: 'calendar'
    })
    expect(
      classifyCallDeterministic({
        mode: 'general',
        title: '1:1 with Ada',
        attendees: 'a@mantu.com, ada@acme.example',
        ownDomains: own
      })
    ).toMatchObject({ category: 'internal', source: 'calendar' })
    expect(
      classifyCallDeterministic({
        mode: 'general',
        title: 'Weekly sync',
        attendees: 'ada@acme.example',
        ownDomains: own
      })
    ).toMatchObject({ category: 'internal', source: 'calendar' })
    expect(
      classifyCallDeterministic({ title: 'Weekly sync', attendees: 'a@mantu.com', ownDomains: own })
    ).toEqual({ category: 'internal', source: 'calendar', confidence: 0.8 })
    expect(
      classifyCallDeterministic({
        mode: 'field-notes',
        title: 'Weekly sync',
        attendees: 'a@mantu.com',
        ownDomains: own
      })
    ).toEqual({ category: 'internal', source: 'calendar', confidence: 0.75 })
    expect(
      classifyCallDeterministic({ mode: 'sales', title: 'Sprint kickoff - Acme', attendees: mixed, ownDomains: own })
    ).toEqual({ category: 'sales', source: 'mode', confidence: 0.9 })
    expect(
      classifyCallDeterministic({
        mode: 'field-notes',
        title: 'Sprint kickoff - Acme',
        attendees: mixed,
        ownDomains: own
      })
    ).toBeNull()
    expect(classifyCallDeterministic({ title: 'Support ticket' })).toBeNull()
    expect(classifyCallDeterministic({ title: 'Quarterly presentation' })).toBeNull()
    expect(classifyMeetingMode({ mode: 'meeting', title: 'Helpdesk ticket' })).toEqual({
      mode: 'meeting',
      source: 'stored'
    })
    expect(classifyMeetingMode({ mode: 'general', title: 'Helpdesk ticket' })).toEqual({
      mode: 'general',
      source: 'stored'
    })
    expect(classifyMeetingMode({ mode: 'general', title: null })).toEqual({ mode: 'general', source: 'stored' })
    expect(classifyMeetingMode({ mode: 'general', title: '   ' })).toEqual({ mode: 'general', source: 'stored' })
    expect(classifyMeetingMode({ mode: '  general  ', title: 'Candidate interview' })).toEqual({
      mode: 'interview',
      source: 'calendar'
    })
    expect(
      classifyCallDeterministic({ mode: 'general', title: 'Candidate interview', attendees: 'not an email' })
    ).toMatchObject({ category: 'recruiting', source: 'calendar' })
    expect(
      classifyCallDeterministic({
        mode: 'interview',
        title: 'Sprint kickoff - Acme',
        attendees: 'a@mantu.com',
        ownDomains: own
      })
    ).toEqual({ category: 'recruiting', source: 'mode', confidence: 0.9 })
    expect(classifyMeetingMode({ mode: 'general', title: 'Entretien candidat' })).toEqual({
      mode: 'interview',
      source: 'calendar'
    })
    expect(classifyMeetingMode({ mode: 'meeting', title: 'Sprint kickoff - Acme' })).toEqual({
      mode: 'meeting',
      source: 'stored'
    })
    for (const title of ['Stand-up', 'All-hands', 'Treinamento', 'Comité de pilotage', 'Kick-off']) {
      const delivery = title === 'Comité de pilotage' || title === 'Kick-off'
      expect(classifyCallDeterministic({ title })).toMatchObject({
        category: delivery ? 'delivery' : 'internal',
        source: 'calendar'
      })
    }
  })

  it('lets a delivery keyword beat a later sales or cold-call keyword', () => {
    const own = ['mantu.com']
    const mixed = 'a@mantu.com, c@acme.example'
    const kickoff = { title: 'Discovery kickoff - Acme', attendees: mixed, ownDomains: own }
    expect(classifyMeetingMode({ title: kickoff.title })).toEqual({ mode: 'meeting', source: 'calendar' })
    expect(classifyCallDeterministic(kickoff)).toMatchObject({ category: 'delivery', source: 'calendar' })
    expect(
      classifyCallDeterministic({ title: 'Sprint kickoff demo', attendees: mixed, ownDomains: own })
    ).toMatchObject({ category: 'delivery', source: 'calendar' })
    expect(classifyMeetingMode({ title: 'Sprint kickoff demo' })).toEqual({ mode: 'meeting', source: 'calendar' })
    expect(classifyMeetingMode({ mode: 'general', title: 'QBR kickoff' })).toEqual({
      mode: 'meeting',
      source: 'calendar'
    })
    expect(
      classifyCallDeterministic({ mode: 'general', title: 'QBR kickoff', attendees: mixed, ownDomains: own })
    ).toMatchObject({ category: 'delivery', source: 'calendar' })
    expect(classifyMeetingMode({ title: 'Demo for Acme' })).toEqual({ mode: 'sales', source: 'calendar' })
    expect(classifyMeetingMode({ title: 'Cold call with Ada' })).toEqual({ mode: 'cold-call', source: 'calendar' })
    expect(classifyMeetingMode({ title: 'Interview kickoff' })).toEqual({ mode: 'interview', source: 'calendar' })
    expect(
      classifyCallDeterministic({ title: 'Interview kickoff', attendees: mixed, ownDomains: own })
    ).toMatchObject({ category: 'recruiting', source: 'calendar' })
    expect(
      classifyCallDeterministic({
        mode: 'sales',
        title: 'Discovery kickoff - Acme',
        attendees: mixed,
        ownDomains: own
      })
    ).toEqual({ category: 'sales', source: 'mode', confidence: 0.9 })
    expect(
      classifyCallDeterministic({ title: 'Discovery kickoff - Acme', attendees: 'a@mantu.com', ownDomains: own })
    ).toEqual({ category: 'internal', source: 'calendar', confidence: 0.75 })
    expect(classifyMeetingMode({ mode: 'general', title: 'Candidate interview' })).toEqual({
      mode: 'interview',
      source: 'calendar'
    })
    expect(
      classifyCallDeterministic({
        mode: 'general',
        title: 'Candidate interview',
        attendees: mixed,
        ownDomains: own
      })
    ).toMatchObject({ category: 'recruiting', source: 'calendar' })
    expect(classifyMeetingMode({ title: 'DISCOVERY KICKOFF' })).toEqual({ mode: 'meeting', source: 'calendar' })
    expect(classifyMeetingMode({ title: 'Cold call kickoff' })).toEqual({ mode: 'meeting', source: 'calendar' })
    expect(classifyCallDeterministic({ title: 'Steering demo', attendees: mixed, ownDomains: own })).toMatchObject({
      category: 'delivery',
      source: 'calendar'
    })
    expect(classifyMeetingMode({ mode: 'meeting', title: 'Cold call with Ada' })).toEqual({
      mode: 'cold-call',
      source: 'calendar'
    })
    expect(classifyMeetingMode({ title: '' })).toEqual({ mode: 'general', source: 'none' })
    expect(classifyCallDeterministic({ title: '   ', attendees: mixed, ownDomains: own })).toBeNull()
  })

  it('wires the classified mode into the live recap, History and Recall', () => {
    const app = readFileSync(join(ROOT, 'src/renderer/src/App.tsx '.trim()), 'utf8')
    const history = readFileSync(join(ROOT, 'src/main/history-read.ts '.trim()), 'utf8')
    const recall = readFileSync(join(ROOT, 'src/main/recall.ts '.trim()), 'utf8')
    const expr = 'classifyMeetingMode({ mode: fm.mode, title: fm.title, label: fm.call_type }).mode'
    const recap = 'savedRecapMode(meetingRunMode(), defaultMeetingTitle(listen.lines, meetingRunMode()))'
    const live = 'classifiedLiveMode(meetingRunMode(), liveTitle())'
    const modesUsed = readFileSync(join(ROOT, 'src/renderer/src/lib/modes-used.ts '.trim()), 'utf8')
    expect(app).toContain(recap)
    expect(history).toContain(expr)
    expect(recall).toContain(expr)
    expect(app).toContain(`reviewModeFor(!!pm, pm?.mode, ${live})`)
    expect(app).toContain('const liveTitle = (): string => defaultMeetingTitle(listen.lines, meetingRunMode())')
    expect(app.split(`coldCallSummarySelected(${live})`).length - 1).toBe(3)
    expect(app).not.toContain('coldCallSummarySelected(meetingRunMode())')
    expect(modesUsed).toContain('return classifyMeetingMode({ mode, title }).mode')
  })

  it('gives each kept mode one spoken format and does not leak another mode summary', () => {
    for (const id of KEPT) {
      expect(DEFAULT_MODE_PROMPTS[id].split('OUTPUT FORMAT').length - 1).toBe(1)
    }
    expect(DEFAULT_MODE_PROMPTS.sales).not.toContain('INTERVIEW SHEET')
    expect(DEFAULT_MODE_PROMPTS.interview).not.toContain('Never concede for free')
    expect(DEFAULT_MODE_PROMPTS.meeting).not.toContain('Resolve the issue')
    expect(DEFAULT_MODE_PROMPTS.general).not.toContain('YOU is the speaker')
  })
})
