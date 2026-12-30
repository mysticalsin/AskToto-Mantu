import { ManagedNote } from '../ui/ManagedChip'

export type StealthTheme = 'aurora' | 'christmas'

const STEALTH_THEMES: ReadonlyArray<{
  readonly id: StealthTheme
  readonly title: string
  readonly desc: string
}> = [
  {
    id: 'aurora',
    title: 'Aurora',
    desc: 'Multi-colour violet, cyan, and magenta glow when hidden from screen sharing.'
  },
  {
    id: 'christmas',
    title: 'Christmas',
    desc: 'Draped pine garland, twinkling Christmas lights, and festive glow when hidden from screen sharing.'
  }
]

export function parseStealthTheme(value: unknown): StealthTheme {
  return value === 'christmas' ? 'christmas' : 'aurora'
}

export function StealthThemePicker({
  value,
  locked,
  onChange
}: {
  value: unknown
  locked: boolean
  onChange: (id: StealthTheme) => void
}): JSX.Element {
  const selected = parseStealthTheme(value)
  return (
    <>
      <p className="mt-3 mb-0 text-[12px] font-medium text-[color:var(--cl-foreground)]">Hidden mode glow</p>
      <ManagedNote locked={locked} />
      <div role="radiogroup" aria-label="Hidden mode glow" className="overlay-chrome-grid overlay-chrome-grid--two">
        {STEALTH_THEMES.map((theme) => {
          const on = selected === theme.id
          return (
            <button
              key={theme.id}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={locked}
              data-stealth-theme-option={theme.id}
              onClick={() => onChange(theme.id)}
              className={
                'overlay-chrome-card no-drag focus-ring ' +
                (on ? 'overlay-chrome-card--selected' : '') +
                (locked ? ' opacity-60' : '')
              }
            >
              <div className={`stealth-theme-diagram stealth-theme-diagram--${theme.id}`} aria-hidden="true">
                <span className={`stealth-theme-bar stealth-theme-bar--${theme.id}`}>
                  {theme.id === 'christmas' ? (
                    <span className="stealth-theme-lights">
                      <span className="stealth-theme-bulb stealth-theme-bulb--red" />
                      <span className="stealth-theme-bulb stealth-theme-bulb--gold" />
                      <span className="stealth-theme-bulb stealth-theme-bulb--green" />
                      <span className="stealth-theme-bulb stealth-theme-bulb--red" />
                      <span className="stealth-theme-bulb stealth-theme-bulb--gold" />
                    </span>
                  ) : null}
                </span>
              </div>
              <span className="overlay-chrome-card__title">
                {theme.title}
                {theme.id === 'aurora' ? <span className="overlay-chrome-card__default">Default</span> : null}
              </span>
              <span className="overlay-chrome-card__desc">{theme.desc}</span>
            </button>
          )
        })}
      </div>
    </>
  )
}
