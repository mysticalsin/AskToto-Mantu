import { describe, expect, it } from 'vitest'
import { SCREEN_TEXT_MAX_CHARS, formatScreenText, type ScreenTextLine } from './screen-layout'

const line = (text: string, x: number, y: number, w: number, h = 14): ScreenTextLine => ({ text, x, y, w, h })

// A 1920x1080 Teams-like screen: a top bar, a left rail, a heading, a paragraph, a table and a status bar.
const SCREEN = {
  width: 1920,
  height: 1080,
  lines: [
    line('Weekly sync | Microsoft Teams', 700, 10, 400, 16),
    line('Chat', 16, 120, 40),
    line('Calendrier', 16, 150, 80),
    line('Fichiers', 16, 180, 60),
    line('Revue trimestrielle - Q3 2026', 500, 120, 430, 27),
    line("Le chiffre d'affaires a progressé de 12 % en Europe.", 500, 170, 380),
    line("Prochaine étape : réunion à Genève, validée par l'équipe.", 500, 190, 420),
    line('Région', 500, 260, 60),
    line('T2', 800, 260, 20),
    line('T3', 1000, 260, 20),
    line('EMEA', 500, 290, 50),
    line('4,1 M€', 800, 290, 60),
    line('4,6 M€', 1000, 290, 60),
    line('Connecté', 20, 1050, 70)
  ]
}

describe('screen layout', () => {
  it('orders blocks as a person scans: top bar, left rail, main content, bottom bar', () => {
    const text = formatScreenText(SCREEN) ?? ''
    const order = ['Weekly sync', 'Chat', 'Revue trimestrielle', "Le chiffre d'affaires", 'Région', 'EMEA', 'Connecté']
    const positions = order.map((s) => text.indexOf(s))
    expect(positions.every((p) => p >= 0)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
  })

  it('keeps a stacked list or paragraph together under one position tag', () => {
    const text = formatScreenText(SCREEN) ?? ''
    expect(text).toContain('[1-5%, 11-18%]\nChat\nCalendrier\nFichiers')
    expect(text).toContain(
      "[26-48%, 16-19%]\nLe chiffre d'affaires a progressé de 12 % en Europe.\nProchaine étape : réunion à Genève, validée par l'équipe."
    )
  })

  it('marks larger single-line text as a heading', () => {
    expect(formatScreenText(SCREEN)).toContain('[26-48%, 11-14%] # Revue trimestrielle - Q3 2026')
  })

  it('joins cells on one row with | so a table survives', () => {
    const text = formatScreenText(SCREEN) ?? ''
    expect(text).toContain('Région | T2 | T3')
    expect(text).toContain('EMEA | 4,1 M€ | 4,6 M€')
  })

  it('stacks table rows into one block under one tag', () => {
    expect(formatScreenText(SCREEN)).toContain('[26-55%, 24-28%]\nRégion | T2 | T3\nEMEA | 4,1 M€ | 4,6 M€')
  })

  it('never makes a table row of a sidebar item level with a paragraph line', () => {
    const text = formatScreenText({
      width: 1920,
      height: 1080,
      lines: [
        line('Calendrier', 16, 300, 80),
        line('The meeting notes are shared with every participant today.', 600, 300, 600)
      ]
    })
    const body = (text ?? '').split('\n').slice(1).join('\n')
    expect(body).not.toContain(' | ')
    expect(body).toContain('[1-5%, 28-29%] Calendrier')
  })

  it('tells the model what it is reading, including that it may hold misreads', () => {
    const text = formatScreenText(SCREEN) ?? ''
    expect(text.split('\n')[0]).toMatch(
      /^Text visible on the user's screen \(on-device OCR, may contain small misreads\)/
    )
  })

  it('returns null for a screen with too little text (the vision caption reads those better)', () => {
    const sparse = { width: 1920, height: 1080, lines: [line('OK', 10, 10, 20), line('Cancel', 40, 10, 50)] }
    expect(formatScreenText(sparse)).toBeNull()
    expect(formatScreenText({ width: 0, height: 0, lines: SCREEN.lines })).toBeNull()
  })

  it('drops empty and off-screen lines and collapses whitespace', () => {
    const text = formatScreenText({
      width: 1000,
      height: 800,
      lines: [
        line('   ', 10, 10, 50),
        line('Ghost line outside the frame entirely', 5000, 10, 300),
        line('A   line   with   wide   gaps that still says enough', 10, 100, 400)
      ]
    })
    expect(text).toContain('A line with wide gaps that still says enough')
    expect(text).not.toContain('Ghost')
  })

  it('caps a dense screen and says it was cut', () => {
    const lines = Array.from({ length: 400 }, (_, i) =>
      line(`Row ${i} of a very long document with plenty of words in it`, 100 + (i % 2) * 900, 20 + i * 40, 600)
    )
    const text = formatScreenText({ width: 1920, height: 20_000, lines }) ?? ''
    const body = text.slice(text.indexOf('\n') + 1)
    expect(body.length).toBeLessThanOrEqual(SCREEN_TEXT_MAX_CHARS + 4)
    expect(text.endsWith('[…]')).toBe(true)
  })

  it('is deterministic for the same lines in any order', () => {
    const shuffled = { ...SCREEN, lines: [...SCREEN.lines].reverse() }
    expect(formatScreenText(shuffled)).toBe(formatScreenText(SCREEN))
  })
})
