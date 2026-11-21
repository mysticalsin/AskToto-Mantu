import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LOCAL_PIM_COPY, LOCAL_PIM_SECTION_COPY, localPimSnapshot, type LocalPimSnapshot } from '@shared/local-pim'
import { LocalPimPanel } from './LocalPimPanel'

function html(snapshot: LocalPimSnapshot): string {
  return renderToStaticMarkup(<LocalPimPanel snapshot={snapshot} onAllow={() => undefined} />)
}

const ready: LocalPimSnapshot = {
  ...localPimSnapshot('ready'),
  agendaAccess: 'full',
  taskAccess: 'full',
  agenda: [
    {
      title: 'Design review',
      start: '2026-11-21T15:00:00.000Z',
      end: '2026-11-21T15:30:00.000Z',
      allDay: false,
      calendar: 'Outlook',
      sourceKind: 'exchange',
      location: 'Room 4',
      via: 'eventkit'
    }
  ],
  tasks: [
    { title: 'Send the notes', due: '2026-11-21T18:00:00.000Z', list: 'Tasks', sourceKind: 'exchange', via: 'eventkit' }
  ]
}

describe('LocalPimPanel', () => {
  it('shows the agenda and the to-dos when a read succeeded', () => {
    const markup = html(ready)
    expect(markup).toContain('data-state="ready"')
    expect(markup).toContain(LOCAL_PIM_COPY.ready)
    expect(markup).toContain(LOCAL_PIM_SECTION_COPY.agendaTitle)
    expect(markup).toContain('Design review')
    expect(markup).toContain('Room 4')
    expect(markup).toContain(LOCAL_PIM_SECTION_COPY.tasksTitle)
    expect(markup).toContain('Send the notes')
    expect(markup).not.toContain('Join')
    expect(markup).not.toContain(LOCAL_PIM_SECTION_COPY.allow)
  })

  it('shows the empty state', () => {
    const markup = html({ ...localPimSnapshot('empty'), agendaAccess: 'full', taskAccess: 'full' })
    expect(markup).toContain(LOCAL_PIM_COPY.empty)
    expect(markup).toContain(LOCAL_PIM_SECTION_COPY.agendaEmpty)
    expect(markup).toContain(LOCAL_PIM_SECTION_COPY.tasksEmpty)
  })

  it('shows a permission refusal and an explicit Allow button only when the system has not asked', () => {
    const asked = html({ ...localPimSnapshot('permission-denied'), agendaAccess: 'denied', taskAccess: 'denied' })
    expect(asked).toContain(LOCAL_PIM_COPY['permission-denied'])
    expect(asked).not.toContain(LOCAL_PIM_SECTION_COPY.allow)
    const mixed = html({
      ...localPimSnapshot('permission-denied'),
      agendaAccess: 'denied',
      taskAccess: 'not-determined'
    })
    expect(mixed).toContain(LOCAL_PIM_COPY['permission-denied'])
    expect(mixed).not.toContain(LOCAL_PIM_SECTION_COPY.allow)
    const fresh = html({
      ...localPimSnapshot('permission-denied'),
      agendaAccess: 'not-determined',
      taskAccess: 'not-determined'
    })
    expect(fresh).toContain(LOCAL_PIM_SECTION_COPY.allow)
    expect(fresh).not.toContain('Hidden meeting')
  })

  it('shows the missing-app, not-running, and off states', () => {
    expect(html(localPimSnapshot('app-missing'))).toContain('Microsoft To Do')
    expect(html(localPimSnapshot('new-outlook'))).toContain('will not sign in')
    expect(html(localPimSnapshot('app-not-running'))).toContain('will not launch')
    expect(html(localPimSnapshot('timeout'))).toContain('Nothing was saved')
    expect(html(localPimSnapshot('off'))).toContain(LOCAL_PIM_COPY.off)
    expect(html(localPimSnapshot('unsupported'))).toContain(LOCAL_PIM_COPY.unsupported)
  })
})
