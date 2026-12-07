import { VELOCITY_LABELS } from '@shared/brain'

/** The deal velocity choices, in plain words, for the record page's velocity select. */
export function VelocityOptions(): JSX.Element {
  return (
    <>
      {Object.entries(VELOCITY_LABELS).map(([signal, label]) => (
        <option key={signal} value={signal}>
          {label}
        </option>
      ))}
    </>
  )
}
