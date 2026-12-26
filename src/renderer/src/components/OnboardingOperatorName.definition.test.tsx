import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { METIS_NAME_DEFINITION, OnboardingOperatorName } from './OnboardingOperatorName'

const decode = (html: string): string => html.replace(/&#x27;|&apos;/g, "'")

const renderName = (showDefinition = false): string =>
  renderToStaticMarkup(
    createElement(OnboardingOperatorName, { name: '', onName: () => {}, showDefinition })
  )

const labelOf = (html: string): string => html.match(/<label\b[^>]*>[\s\S]*?<\/label>/)?.[0] ?? ''

describe('the name section gives the real Métis definition', () => {
  it('keeps the mythology facts in English, with no em dash and no French', () => {
    expect(METIS_NAME_DEFINITION).toContain('Greek mythology')
    expect(METIS_NAME_DEFINITION).toContain('Titaness of wisdom and deep counsel')
    expect(METIS_NAME_DEFINITION).toContain('Oceanid')
    expect(METIS_NAME_DEFINITION).toContain('daughter of Oceanus and Tethys')
    expect(METIS_NAME_DEFINITION).toContain('wise counsel')
    expect(METIS_NAME_DEFINITION).toContain('cunning intelligence')
    expect(METIS_NAME_DEFINITION).toContain("Zeus's first wife")
    expect(METIS_NAME_DEFINITION).toContain('mother of Athena')
    expect(METIS_NAME_DEFINITION).not.toMatch(/[—–]/)
    expect(METIS_NAME_DEFINITION).not.toMatch(/déesse|mythologie|conseil/)
  })

  it('leaves the name label as the field only, until a scene asks for the definition', () => {
    const html = renderName(false)
    expect(html).toContain('Your name')
    expect(html).toContain('Your lines in meeting transcripts are labelled with it.')
    expect(html).not.toContain('Titaness')
    expect(html).not.toContain('Oceanid')
    expect(html).toMatch(/<input[^>]*required/)
  })

  it('omits the definition for a blank name when the scene does not ask', () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingOperatorName, { name: '   ', onName: () => {} })
    )
    expect(html).toContain('Your name')
    expect(html).toContain('value="   "')
    expect(html).not.toContain('Titaness')
    expect(html).not.toContain('Oceanid')
  })

  it('renders each fact beside the label, not as the field name', () => {
    const html = decode(renderName(true))
    const label = labelOf(html)
    expect(html).toContain(METIS_NAME_DEFINITION)
    expect(html).toContain('Greek mythology')
    expect(html).toContain('Titaness of wisdom and deep counsel')
    expect(html).toContain('Oceanid')
    expect(html).toContain('daughter of Oceanus and Tethys')
    expect(html).toContain('wise counsel')
    expect(html).toContain('cunning intelligence')
    expect(html).toContain("Zeus's first wife")
    expect(html).toContain('mother of Athena')
    expect(html).not.toMatch(/[—–]/)
    expect(html).not.toMatch(/déesse|mythologie|conseil/)
    expect(label).toContain('Your name')
    expect(label).toContain('Your lines in meeting transcripts are labelled with it.')
    expect(label).not.toContain('Titaness')
    expect(label).not.toContain('Oceanid')
    expect(html.indexOf('</label>')).toBeLessThan(html.indexOf('Titaness'))
  })

  it('puts the definition after the label, and only when the prop is on', () => {
    const source = readModuleSource(__dirname, './OnboardingOperatorName').text
    const fn = source.slice(source.indexOf('export function OnboardingOperatorName'))
    const labelEnd = fn.indexOf('</label>')
    expect(labelEnd).toBeGreaterThan(0)
    expect(fn.indexOf('{METIS_NAME_DEFINITION}')).toBeGreaterThan(labelEnd)
    expect(fn).toContain('showDefinition = false')
  })

  it('shows the definition on the personalize field and not on the later field', () => {
    const experience = readModuleSource(__dirname, './OnboardingExperience').text
    const persistentAt = experience.indexOf('showsOperatorNameField(scene)')
    const personalizeAt = experience.indexOf("scene === 'personalize'")
    const interviewAt = experience.indexOf("scene === 'interview'")
    const persistent = experience.slice(persistentAt, personalizeAt)
    const personalize = experience.slice(personalizeAt, interviewAt)
    expect(persistent).toContain('<OnboardingOperatorName')
    expect(personalize).toContain('<OnboardingOperatorName')
    expect(personalize).toContain('showDefinition')
    expect(persistent).not.toContain('showDefinition')
  })
})
