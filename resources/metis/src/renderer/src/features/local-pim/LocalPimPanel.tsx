import { LOCAL_PIM_SECTION_COPY, type LocalPimSnapshot } from '@shared/local-pim'

function when(iso: string, allDay: boolean): string {
  if (allDay) return 'All day'
  if (!iso) return ''
  const time = iso.slice(11, 16)
  return /^\d{2}:\d{2}$/.test(time) ? time : ''
}

/**
 * Presentational agenda and to-dos. It does not read the operating system.
 * The live coach panel is owned by another worker, so this is not mounted there in phase 1.
 */
export function LocalPimPanel({
  snapshot,
  onAllow
}: {
  snapshot: LocalPimSnapshot
  onAllow?: () => void
}): JSX.Element {
  // A refusal shows the static sentence and no button. Allow access is only while the system has not asked.
  const refused = snapshot.agendaAccess === 'denied' || snapshot.taskAccess === 'denied'
  const allow =
    !refused && (snapshot.agendaAccess === 'not-determined' || snapshot.taskAccess === 'not-determined')
  const sections = snapshot.state === 'ready' || snapshot.state === 'empty'
  return (
    <section data-testid="local-pim-panel" data-state={snapshot.state}>
      <p>{snapshot.message}</p>
      {sections && (
        <>
          <h3>{LOCAL_PIM_SECTION_COPY.agendaTitle}</h3>
          {snapshot.agenda.length === 0 ? (
            <p>{LOCAL_PIM_SECTION_COPY.agendaEmpty}</p>
          ) : (
            <ul>
              {snapshot.agenda.map((item) => (
                <li key={`${item.title}|${item.start}`}>
                  <span>{when(item.start, item.allDay)}</span>
                  <span>{item.title}</span>
                  {item.location ? <span>{item.location}</span> : null}
                  <span>{item.calendar}</span>
                </li>
              ))}
            </ul>
          )}
          <h3>{LOCAL_PIM_SECTION_COPY.tasksTitle}</h3>
          {snapshot.tasks.length === 0 ? (
            <p>{LOCAL_PIM_SECTION_COPY.tasksEmpty}</p>
          ) : (
            <ul>
              {snapshot.tasks.map((item) => (
                <li key={`${item.title}|${item.due}`}>
                  <span>{item.title}</span>
                  <span>{item.list}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {allow ? (
        <button type="button" onClick={onAllow}>
          {LOCAL_PIM_SECTION_COPY.allow}
        </button>
      ) : null}
    </section>
  )
}
