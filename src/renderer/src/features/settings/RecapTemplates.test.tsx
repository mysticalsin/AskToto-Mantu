import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RecapTemplate, SaveRecapTemplateInput } from '@shared/meeting-workflows'
import { mountComponent, textOf, type Mounted, type Props } from '../../test-helpers/hook-runtime'
import { ConnectedMeetingsSmartSection } from './ConnectedMeetingsSmartSection'
import { MeetingsSmartSection, type MeetingsSmartSectionProps } from './MeetingsSmartSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const OWN: RecapTemplate = {
  id: 'custom-adr',
  name: 'ADR Review',
  description: 'Custom',
  sections: ['Context'],
  matchKeywords: [],
  builtIn: false
}

type View = Mounted<MeetingsSmartSectionProps & Props>

const field = (view: View, label: string) => view.one((el) => el.props['aria-label'] === label, label)
const button = (view: View, label: string) =>
  view.one((el) => el.type === 'button' && textOf(el).trim() === label, label)
const alerts = (view: View) =>
  view
    .all()
    .filter((el) => el.props.role === 'alert')
    .map(textOf)

async function typeAndSave(view: View, name: string, sections: string): Promise<void> {
  field(view, 'Template name').props.onChange({ target: { value: name } })
  field(view, 'Template sections').props.onChange({ target: { value: sections } })
  await view.settle()
  button(view, 'Save template').props.onClick()
  await view.settle()
}

async function openForm(props: MeetingsSmartSectionProps): Promise<View> {
  const view = mountComponent<MeetingsSmartSectionProps & Props>(MeetingsSmartSection, { templates: [OWN], ...props })
  button(view, 'New template').props.onClick()
  await view.settle()
  return view
}

describe('Recap template form', () => {
  it.each([
    ['', 'Context', 'Give the template a name and at least one section.'],
    ['n'.repeat(81), 'Context', 'Use a name of up to 80 characters.'],
    ['Weekly', Array.from({ length: 17 }, (_, i) => `S${i}`).join(','), 'Use up to 16 sections.'],
    ['Weekly', 's'.repeat(101), 'Keep each section to 100 characters or fewer.'],
    ['adr review', 'Context', 'A template with this name already exists.']
  ])('keeps the form and what was typed, and says why (%#)', async (name, sections, sentence) => {
    const onSaveTemplate = vi.fn()
    const view = await openForm({ onSaveTemplate })
    await typeAndSave(view, name, sections)
    expect(alerts(view)).toEqual([sentence])
    expect(field(view, 'Template name').props.value).toBe(name)
    expect(field(view, 'Template sections').props.value).toBe(sections)
    expect(onSaveTemplate).not.toHaveBeenCalled()
    view.unmount()
  })

  it('keeps the form when the save fails, and closes it once the template is saved', async () => {
    const onSaveTemplate = vi.fn<(input: SaveRecapTemplateInput) => Promise<void>>()
    onSaveTemplate.mockRejectedValueOnce(new Error('disk')).mockResolvedValue(undefined)
    const view = await openForm({ onSaveTemplate })
    await typeAndSave(view, 'Weekly', 'Context, Risks')
    expect(alerts(view)).toEqual(['Could not save the template. Try again.'])
    expect(field(view, 'Template name').props.value).toBe('Weekly')
    button(view, 'Save template').props.onClick()
    await view.settle()
    expect(view.all().some((el) => el.props['aria-label'] === 'Template name')).toBe(false)
    expect(alerts(view)).toEqual([])
    view.unmount()
  })

  it('says when choosing or deleting a template failed', async () => {
    const view = mountComponent<MeetingsSmartSectionProps & Props>(MeetingsSmartSection, {
      templates: [OWN],
      onSelectTemplate: () => Promise.reject(new Error('disk')),
      onDeleteTemplate: () => Promise.reject(new Error('disk'))
    })
    button(view, 'ADR Review').props.onClick()
    await view.settle()
    expect(alerts(view)).toEqual(['Could not choose that template. Try again.'])
    field(view, 'Delete template ADR Review').props.onClick()
    await view.settle()
    expect(alerts(view)).toEqual(['Could not delete that template. Try again.'])
    view.unmount()
  })
})

describe('Recap templates, connected', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('hands a refused save, choice or delete to the form as a failure', async () => {
    vi.stubGlobal('window', {
      toto: {
        meetingWorkflows: {
          getDetectionConfig: async () => ({}),
          saveRecapTemplate: async () => null,
          setDefaultRecapTemplate: async () => ({ ok: false }),
          deleteRecapTemplate: async () => Promise.reject(new Error('disk'))
        }
      }
    })
    const view = mountComponent(ConnectedMeetingsSmartSection, {})
    await view.settle()
    const { props } = view.one((el) => el.type === MeetingsSmartSection, 'section')
    const input = { name: 'Weekly', description: '', sections: ['Context'], matchKeywords: [] }
    await expect(props.onSaveTemplate(input)).rejects.toThrow()
    await expect(props.onSelectTemplate('custom-adr')).rejects.toThrow()
    await expect(props.onDeleteTemplate('custom-adr')).rejects.toThrow()
    view.unmount()
  })
})
