import { describe, expect, it } from 'vitest'
import { applySurfacePolish, classifyAppSurface, resolvePolishLevel } from './surface-polish'

describe('classifyAppSurface & resolvePolishLevel (R12)', () => {
  it('classifies code editors, terminals, chat, email, docs, and default accurately', () => {
    expect(classifyAppSurface({ bundleId: 'com.microsoft.VSCode' })).toBe('code')
    expect(classifyAppSurface({ processName: 'Cursor' })).toBe('code')
    expect(classifyAppSurface({ bundleId: 'com.apple.dt.Xcode' })).toBe('code')
    expect(classifyAppSurface({ bundleId: 'com.jetbrains.intellij' })).toBe('code')

    expect(classifyAppSurface({ bundleId: 'com.apple.Terminal' })).toBe('terminal')
    expect(classifyAppSurface({ processName: 'Warp' })).toBe('terminal')
    expect(classifyAppSurface({ bundleId: 'com.googlecode.iterm2' })).toBe('terminal')
    expect(classifyAppSurface({ processName: 'pwsh' })).toBe('terminal')

    expect(classifyAppSurface({ bundleId: 'com.tinyspeck.slackmacgap' })).toBe('chat')
    expect(classifyAppSurface({ bundleId: 'com.microsoft.teams2' })).toBe('chat')
    expect(classifyAppSurface({ processName: 'Discord' })).toBe('chat')
    expect(classifyAppSurface({ bundleId: 'net.whatsapp.WhatsApp' })).toBe('chat')

    expect(classifyAppSurface({ bundleId: 'com.microsoft.Outlook' })).toBe('email')
    expect(classifyAppSurface({ bundleId: 'com.apple.mail' })).toBe('email')
    expect(classifyAppSurface({ processName: 'Google Chrome', windowTitle: 'Inbox - Gmail' })).toBe('email')

    expect(classifyAppSurface({ bundleId: 'notion.id' })).toBe('docs')
    expect(classifyAppSurface({ bundleId: 'com.microsoft.Word' })).toBe('docs')
    expect(classifyAppSurface({ bundleId: 'md.obsidian' })).toBe('docs')

    expect(classifyAppSurface({ processName: 'Calculator' })).toBe('default')
  })

  it('resolves default and overridden polish levels per surface', () => {
    expect(resolvePolishLevel('code')).toBe('verbatim')
    expect(resolvePolishLevel('terminal')).toBe('verbatim')
    expect(resolvePolishLevel('chat')).toBe('clean')
    expect(resolvePolishLevel('email')).toBe('polished')
    expect(resolvePolishLevel('docs')).toBe('clean')
    expect(resolvePolishLevel('default')).toBe('clean')

    expect(resolvePolishLevel('chat', { chat: 'verbatim' })).toBe('verbatim')
    expect(resolvePolishLevel('email', { email: 'clean' })).toBe('clean')
  })
})

describe('applySurfacePolish (R12)', () => {
  it('verbatim preserves technical casing, symbols, and punctuation', () => {
    const input = 'const apiKey = getEnv("EUR_FX_RATE") // v2.1'
    expect(applySurfacePolish(input, { surface: 'code', level: 'verbatim' })).toBe(input)
  })

  it('clean produces crisp punctuation and preserves paragraph breaks', () => {
    const input = 'um hello team , we shipped it\n\nuh next step is QA'
    expect(applySurfacePolish(input, { surface: 'chat', level: 'clean' })).toBe(
      'Hello team, we shipped it\n\nNext step is QA'
    )
  })

  it('polished structures email greeting, adds terminal punctuation, appends optional sign-off, and preserves numbers/URLs/currencies', () => {
    const input =
      'hi Alex, budget is €45,000 EUR and see https://mantu.com/q4 for Mantu review'
    const out = applySurfacePolish(input, {
      surface: 'email',
      level: 'polished',
      emailSignOff: 'Best,\nTony'
    })
    expect(out).toBe(
      'Hi Alex,\n\nBudget is €45,000 EUR and see https://mantu.com/q4 for Mantu review.\n\nBest,\nTony'
    )
    expect(out).toContain('€45,000 EUR')
    expect(out).toContain('https://mantu.com/q4')
    expect(out).toContain('Mantu')
  })

  it('does not append emailSignOff on non-email surfaces or duplicate existing sign-off', () => {
    const chat = applySurfacePolish('quick update', {
      surface: 'chat',
      level: 'polished',
      emailSignOff: 'Best, Tony'
    })
    expect(chat).toBe('Quick update.')

    const alreadySigned = applySurfacePolish('Thanks for the call. Best, Tony', {
      surface: 'email',
      level: 'polished',
      emailSignOff: 'Best, Tony'
    })
    expect(alreadySigned.match(/Best, Tony/g)?.length).toBe(1)
  })
})
