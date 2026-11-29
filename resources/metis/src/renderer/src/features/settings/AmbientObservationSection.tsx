/**
 * AmbientObservationSection.tsx — Settings › Privacy › Background observation (R111, D-19).
 * Read-only rows in the same plain style as Organisation reporting: one sentence on what is read, one on what is kept.
 */
import { AMBIENT_OBSERVATION_ROWS } from '@shared/ambient-observation'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'

export function AmbientObservationSection(): JSX.Element {
  const linux = settingsCopyPlatform() === 'linux'
  return (
    <div className="flex flex-col gap-2">
      {AMBIENT_OBSERVATION_ROWS.map((row) => (
        <div key={row.id} className="flex flex-col gap-1">
          <p className="m-0 px-1 text-[12px] font-medium text-[color:var(--cl-foreground)]">{row.label}</p>
          <p className="m-0 px-1 text-[12px] leading-relaxed text-[color:var(--cl-foreground)]">
            {linux && row.id === 'foreground-app'
              ? 'This computer cannot tell which app is in front.'
              : row.detail}
          </p>
          <p className="m-0 px-1 text-[11px] leading-relaxed text-[color:var(--cl-muted-foreground)]">
            {linux && row.id === 'foreground-app' ? 'Nothing is read here.' : row.keeps}
          </p>
        </div>
      ))}
    </div>
  )
}
