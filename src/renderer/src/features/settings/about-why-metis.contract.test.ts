import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { AboutTab } from './AboutTab'

const decode = (html: string): string =>
  html.replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')

/** Facts shared with METIS_NAME_DEFINITION (M198). About may add only the brief's extra sentences. */
const SHARED_FACTS = [
  'Greek mythology',
  'Titaness of wisdom and deep counsel',
  'Oceanid',
  'daughter of Oceanus and Tethys',
  'wise counsel',
  'cunning intelligence',
  "Zeus's first wife",
  'mother of Athena'
] as const

const ABOUT_FACTS = [
  'In Greek mythology, Métis is the Titaness of wisdom and deep counsel',
  'an Oceanid, daughter of Oceanus and Tethys',
  'Her name means "wise counsel" or "cunning intelligence"',
  'the practical kind of wisdom that finds the right move in the moment',
  "She was Zeus's first wife and the mother of Athena.",
  "In Hesiod's telling, Zeus swallowed her",
  'from then on she counselled him from within',
  'a quiet adviser at your side in every meeting',
  'listening with you, remembering what matters',
  'bringing the right context and words when you need them.'
] as const

const RETIRED = ['wise timing', 'Greek goddess'] as const

function aboutSource(): string {
  return readModuleSource(__dirname, './AboutTab').text
}

function nameDefinition(): string {
  const source = readModuleSource(__dirname, '../../components/OnboardingOperatorName').text
  const start = source.indexOf('export const METIS_NAME_DEFINITION')
  const end = source.indexOf('export function OnboardingOperatorName')
  return source.slice(start, end).replace(/\\'/g, "'")
}

function copySource(): string {
  const about = aboutSource()
  const start = about.indexOf('export const WHY_METIS_COPY')
  const end = about.indexOf('export function AboutTab')
  return about.slice(start, end)
}

function sectionSource(): string {
  const about = aboutSource()
  const start = about.indexOf('title="Why')
  const end = about.indexOf('title="Thanks"')
  return about.slice(start, end)
}

function rendered(): string {
  return decode(renderToStaticMarkup(createElement(AboutTab)))
}

function storyHtml(): string {
  const html = rendered()
  const start = html.indexOf('Why')
  const end = html.indexOf('Thanks')
  return html.slice(start, end)
}

describe('Why Métis names the Titaness', () => {
  it('keeps the brief phrases in the section and drops wise timing', () => {
    const story = copySource()
    const html = storyHtml()
    expect(sectionSource()).toContain('{WHY_METIS_COPY}')
    for (const fact of ABOUT_FACTS) {
      expect(story).toContain(fact)
      expect(html).toContain(fact)
    }
    for (const gone of RETIRED) {
      expect(story).not.toContain(gone)
      expect(html).not.toContain(gone)
      expect(aboutSource()).not.toContain(gone)
    }
  })

  it('agrees with the onboarding name definition on every shared fact', () => {
    const story = copySource()
    const html = storyHtml()
    const definition = nameDefinition()
    for (const fact of SHARED_FACTS) {
      expect(definition).toContain(fact)
      expect(story).toContain(fact)
      expect(html).toContain(fact)
    }
    expect(definition).not.toContain('wise timing')
    expect(story).not.toContain('wise timing')
    expect(html).toContain("In Hesiod's telling, Zeus swallowed her")
  })

  it('keeps thanks, credits, and footer links after the story', () => {
    const html = rendered()
    const storyAt = html.indexOf('Titaness of wisdom and deep counsel')
    expect(storyAt).toBeGreaterThan(-1)
    const marks = ['Marc Bisiou', 'Benjamin Richard', 'Yanez Sondagur', 'Tony Walteur', 'Privacy', 'Data handling']
    let cursor = storyAt
    for (const mark of marks) {
      const at = html.indexOf(mark)
      expect(at).toBeGreaterThan(cursor)
      cursor = at
    }
    expect(html.indexOf('Built at Mantu')).toBeGreaterThan(cursor)
    expect(html).toContain('https://www.linkedin.com/in/tonywalteur/')
    expect(html).toContain('https://www.mantu.com/legal/privacy-policy')
    expect(html).toContain('https://www.mantu.com/legal/data-handling')
    expect(html).not.toContain('wise timing')
  })

  it('stays English, in the same muted paragraph, with the mark still shown', () => {
    const story = sectionSource()
    const html = storyHtml()
    expect(story).toContain('text-[13px] leading-relaxed text-[color:var(--cl-muted-foreground)]')
    expect(story).toContain('<MetisMark size={76} />')
    expect(story).not.toMatch(/déesse|mythologie|conseil|sagesse/)
    expect(html).not.toMatch(/déesse|mythologie|conseil|sagesse/)
    const paragraph = html.match(/<p class="text-\[13px\][^"]*">([\s\S]*?)<\/p>/)
    expect(paragraph?.[1]).toContain('Titaness of wisdom and deep counsel')
    expect(paragraph?.[0]).not.toContain('aria-hidden')
    expect(html).toContain('aria-hidden="true"')
  })

  it('puts no mailbox in the story and no literal address in About', () => {
    const about = aboutSource()
    const story = copySource()
    const mail = 'mail' + 'to:'
    expect(story).toContain('quiet adviser')
    expect(story).not.toMatch(/@/)
    expect(about).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/)
    expect(about).toContain('href={`' + mail + '${email}`}')
    expect(about).toContain('address={METIS_FEEDBACK_EMAIL}')
    expect(about).not.toContain(mail + 'someone')
  })

  it('uses one story on darwin and win32, with no motion hiding the paragraph', () => {
    const story = copySource()
    const section = sectionSource()
    expect(story).toContain('counselled him from within')
    expect(section).not.toMatch(/process\.platform|win32|darwin/)
    expect(section).not.toMatch(/animate-|motion-safe|motion-reduce|prefers-reduced-motion/)
    const previous = Object.getOwnPropertyDescriptor(process, 'platform')
    try {
      for (const platform of ['darwin', 'win32'] as const) {
        Object.defineProperty(process, 'platform', { value: platform, configurable: true })
        const html = storyHtml()
        expect(html).toContain('quiet adviser at your side in every meeting')
        expect(html).not.toContain('wise timing')
        const paragraph = html.match(/<p class="text-\[13px\][^"]*">([\s\S]*?)<\/p>/)
        expect(paragraph?.[1]?.trim().length).toBeGreaterThan(200)
      }
    } finally {
      if (previous) Object.defineProperty(process, 'platform', previous)
    }
  })

  it('rejects an empty or timing-only stand-in for the name story', () => {
    const story = storyHtml().replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    expect(story.length).toBeGreaterThan(400)
    expect(story).not.toContain('wise timing')
    const retired = 'Métis is named for wise timing, and it listens with you so the right words are within reach.'
    expect(story).not.toBe(retired)
    expect(story.startsWith('Why')).toBe(true)
    expect(story).toContain('Oceanus and Tethys')
    expect(story.endsWith('when you need them.')).toBe(true)
  })

  it('keeps the five sentences, including Hesiod, after quotes are decoded', () => {
    const story = storyHtml().replace(/<[^>]+>/g, ' ')
    const sentences = story
      .split(/[.!?](?:\s|$)/)
      .map((part) => part.trim())
      .filter((part) => part.length > 40)
    expect(sentences).toHaveLength(5)
    expect(sentences[3]).toContain("In Hesiod's telling")
    expect(sentences[3]).toContain('swallowed')
    expect(sentences.join(' ')).toContain('"wise counsel"')
    expect(sentences.join(' ')).toContain('"cunning intelligence"')
  })
})
