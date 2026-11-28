import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ExpandableSection, Section } from './Section'

describe('Section description lines', () => {
  it('renders no description when the caller does not mark it as safety copy', () => {
    const html = renderToStaticMarkup(
      <Section title="Modes" desc="Helper copy that should hide.">
        Body
      </Section>
    )
    expect(html).toContain('Modes')
    expect(html).toContain('Body')
    expect(html).not.toContain('Helper copy that should hide.')
    expect(html).not.toContain('data-section-notice')
  })

  it('keeps a description only when it is marked safety, consent, privacy, data-loss, or error', () => {
    const html = renderToStaticMarkup(
      <Section title="Recording consent" desc="Getting their consent is on you." notice="consent">
        Body
      </Section>
    )
    expect(html).toContain('Getting their consent is on you.')
    expect(html).toContain('data-section-notice="consent"')
  })

  it('keeps an expandable body closed until it is opened or the saved choice is inside it', () => {
    const closed = renderToStaticMarkup(
      <ExpandableSection title="Other providers">
        <span>GPT · OpenAI</span>
      </ExpandableSection>
    )
    expect(closed).toContain('Other providers')
    expect(closed).toContain('aria-expanded="false"')
    expect(closed).not.toContain('GPT · OpenAI')
    const open = renderToStaticMarkup(
      <ExpandableSection title="Other providers" defaultOpen>
        <span>GPT · OpenAI</span>
      </ExpandableSection>
    )
    expect(open).toContain('aria-expanded="true"')
    expect(open).toContain('GPT · OpenAI')
  })

  it('hides an expandable description unless the same notice flag is set', () => {
    const hidden = renderToStaticMarkup(
      <ExpandableSection title="More" desc="Developer explanation.">
        Body
      </ExpandableSection>
    )
    expect(hidden).not.toContain('Developer explanation.')
    const shown = renderToStaticMarkup(
      <ExpandableSection title="More" desc="This can erase the meeting." notice="data-loss">
        Body
      </ExpandableSection>
    )
    expect(shown).toContain('This can erase the meeting.')
    expect(shown).toContain('data-section-notice="data-loss"')
  })

  it('drops a description when the notice is not safety, consent, privacy, data-loss, or error', () => {
    const html = renderToStaticMarkup(
      <Section title="Modes" desc="Helper copy that should hide." notice={'helper' as 'safety'}>
        Body
      </Section>
    )
    expect(html).not.toContain('Helper copy that should hide.')
    expect(html).not.toContain('data-section-notice')
  })
})
