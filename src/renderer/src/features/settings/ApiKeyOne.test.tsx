/**
 * One paste field: detect the provider, verify, then save. The stored secret never comes back
 * into the field. Effects do not run; the handlers a user would hit are what this exercises.
 */
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SETTINGS,
  PublicSettingsSchema,
  type DetectApiKeyResponse,
  type PublicSettings,
  type TestKeyResponse
} from '@shared/ipc'
import { PROVIDERS, type ProviderId } from '@shared/providers'
vi.mock('../../lib/keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/keys')>()),
  isWindows: false
}))

import { ApiKeyOne } from './ApiKeyOne'
import { CustomEndpointField } from './CustomEndpointField'

const hooks = vi.hoisted(() => ({
  slots: new Map<number, { current: unknown }>(),
  next: 0
}))

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  const slot = <T,>(init: () => T): { current: T } => {
    const key = hooks.next++
    if (!hooks.slots.has(key)) hooks.slots.set(key, { current: init() })
    return hooks.slots.get(key) as { current: T }
  }
  return {
    ...react,
    useEffect: () => {},
    useLayoutEffect: () => {},
    useId: () => `id${hooks.next++}`,
    useRef: (init: unknown) => slot(() => init),
    useState: (init: unknown) => {
      const s = slot(() => (typeof init === 'function' ? (init as () => unknown)() : init))
      return [
        s.current,
        (next: unknown) => {
          s.current = typeof next === 'function' ? (next as (prev: unknown) => unknown)(s.current) : next
        }
      ]
    }
  }
})

type Props = Record<string, unknown>
type El = ReactElement<Props>

function elements(node: ReactNode, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((child) => elements(child, out))
  else if (isValidElement(node)) {
    out.push(node as El)
    elements((node as El).props.children, out)
  }
  return out
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node as El).props.children)
  return ''
}

function classesOf(node: ReactNode, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((child) => classesOf(child, out))
  else if (isValidElement(node)) {
    const name = (node as El).props.className
    if (typeof name === 'string') out.push(name)
    classesOf((node as El).props.children, out)
  }
  return out
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

function settings(overrides: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    masterKeyInKeychain: true,
    resolvedMeetingsFolder: '',
    ...overrides
  })
}

const anthropic = 'sk-ant-' + 'x'.repeat(24)
const shared = 'sk-' + 'x'.repeat(24)

function mount(props: {
  settings?: PublicSettings
  testKey?: (provider: ProviderId, key: string) => Promise<TestKeyResponse>
  detectKey?: (key: string) => Promise<DetectApiKeyResponse>
  saveKey?: (provider: ProviderId, key: string) => Promise<void>
  clearKey?: (provider: ProviderId) => Promise<void>
  confirmRemove?: ProviderId | null
  onActivate?: (id: ProviderId) => void
}) {
  hooks.slots.clear()
  const testKey = vi.fn(props.testKey ?? (async () => ({ ok: true }) as TestKeyResponse))
  const detectKey = props.detectKey ? vi.fn(props.detectKey) : undefined
  const saveKey = vi.fn(props.saveKey ?? (async () => {}))
  const clearKey = vi.fn(props.clearKey ?? (async () => {}))
  const patch = vi.fn()
  const onArmRemove = vi.fn()
  const onCancelRemove = vi.fn()
  const onActivate = props.onActivate ? vi.fn(props.onActivate) : undefined
  const current = props.settings ?? settings()
  const view = () => {
    hooks.next = 0
    const tree = ApiKeyOne({
      settings: current,
      saveKey,
      clearKey,
      testKey,
      ...(detectKey ? { detectKey } : {}),
      patch,
      recoverEncryptedProfile: async () => ({ ok: true }),
      confirmRemove: props.confirmRemove ?? null,
      onArmRemove,
      onCancelRemove,
      ...(onActivate ? { onActivate } : {})
    })
    return { all: elements(tree), text: textOf(tree), classes: classesOf(tree) }
  }
  const input = () => {
    const found = view().all.find((el) => el.type === 'input')
    if (!found) throw new Error('missing key field')
    return found
  }
  const chooseCustom = async (): Promise<void> => {
    const custom = view().all.find((el) => el.type === 'button' && textOf(el.props.children).includes('Custom'))
    if (!custom) throw new Error('missing Custom choice')
    await custom.props.onClick()
    await flush()
  }
  const endpoint = () => view().all.find((el) => (el.type as { name?: string }).name === 'CustomEndpointField')
  /** The address field saved a valid address, as it does on Enter or when the field is left. */
  const giveAddress = async (url: string): Promise<void> => {
    const field = endpoint()
    if (!field) throw new Error('missing endpoint address field')
    await (field.props.onSaved as (url: string) => void)(url)
    await flush()
  }
  return {
    view,
    input,
    chooseCustom,
    endpoint,
    giveAddress,
    testKey,
    detectKey,
    saveKey,
    clearKey,
    patch,
    onArmRemove,
    onCancelRemove,
    onActivate
  }
}

async function paste(input: El, text: string): Promise<void> {
  await input.props.onPaste({ clipboardData: { getData: () => text } })
  await flush()
}

describe('ApiKeyOne', () => {
  it('names the field, shows the detected provider, and saves only after a working check', async () => {
    const order: string[] = []
    const ui = mount({
      testKey: async () => {
        order.push('test')
        return { ok: true }
      },
      saveKey: async () => {
        order.push('save')
      }
    })
    const first = ui.view()
    expect(first.text).toContain('Paste any API key')
    const field = first.all.find((el) => el.type === 'input')
    expect(field?.props['aria-label']).toBe('Paste any API key')
    expect(field?.props.id).toBe('api-key-one')
    expect(first.all.some((el) => el.type === 'label' && el.props.htmlFor === 'api-key-one')).toBe(true)
    expect(first.all.some((el) => el.props.role === 'status' && el.props['aria-live'] === 'polite')).toBe(true)
    expect(first.classes.join(' ')).not.toMatch(/animate-/)
    expect(first.text).toContain('login Keychain')
    await paste(ui.input(), anthropic)
    expect(order).toEqual(['test', 'save'])
    expect(ui.testKey).toHaveBeenCalledWith('anthropic', anthropic)
    expect(ui.saveKey).toHaveBeenCalledWith('anthropic', anthropic)
    const after = ui.view()
    expect(after.text).toContain('Claude · Anthropic')
    expect(after.text).toContain('Works ✓')
    expect(ui.input().props.value).toBe('')
    expect(after.text).not.toContain(anthropic)
  })

  it('shows the error and does not save when the check fails', async () => {
    const ui = mount({ testKey: async () => ({ ok: false, error: 'This key was rejected.' }) })
    await paste(ui.input(), anthropic)
    expect(ui.saveKey).not.toHaveBeenCalled()
    expect(ui.view().text).toContain('This key was rejected.')
    expect(ui.view().text).not.toContain('Works ✓')
  })

  it('asks which provider for a shared sk- shape and waits for that choice', async () => {
    const ui = mount({})
    await paste(ui.input(), shared)
    expect(ui.testKey).not.toHaveBeenCalled()
    const group = ui.view().all.find((el) => el.props.role === 'group')
    expect(group?.props['aria-label']).toBe('Which provider is this key for?')
    const dust = ui.view().all.find((el) => el.type === 'button' && textOf(el.props.children).includes('Dust'))
    if (!dust) throw new Error('missing Dust choice')
    await dust.props.onClick()
    await flush()
    expect(ui.testKey).toHaveBeenCalledWith('dust', shared)
  })

  it('does not check or save an empty or malformed paste', async () => {
    const ui = mount({})
    await paste(ui.input(), '   ')
    await paste(ui.input(), 'abc')
    await paste(ui.input(), '!!!nope!!!')
    expect(ui.testKey).not.toHaveBeenCalled()
    expect(ui.saveKey).not.toHaveBeenCalled()
    expect(ui.view().text).toContain('Paste a full API key.')
  })

  it('refuses a provider the organization does not allow', async () => {
    const ui = mount({ settings: settings({ allowedProviders: ['openai'] }) })
    await paste(ui.input(), anthropic)
    expect(ui.testKey).not.toHaveBeenCalled()
    expect(ui.saveKey).not.toHaveBeenCalled()
    expect(ui.view().text).toContain('restricted by your organization')
  })

  it('does not replace a key that comes from the environment', async () => {
    const ui = mount({ settings: settings({ envKeys: ['anthropic'] }) })
    await paste(ui.input(), anthropic)
    expect(ui.saveKey).not.toHaveBeenCalled()
    expect(ui.view().text).toContain('set in the environment')
  })

  it('lists a saved key with its last four characters and removes it only after confirm', async () => {
    const secretTail = 'wxyz'
    const ui = mount({
      settings: settings({ hasKeys: { anthropic: true }, keyTails: { anthropic: secretTail } }),
      confirmRemove: 'anthropic'
    })
    const listed = ui.view()
    expect(listed.text).toContain('Claude · Anthropic')
    expect(listed.text).toContain('•••• wxyz')
    expect(listed.text).not.toContain('sk-ant-')
    const remove = listed.all.find((el) => el.type === 'button' && textOf(el.props.children) === 'Remove key')
    if (!remove) throw new Error('confirm was not required')
    await remove.props.onClick()
    await flush()
    expect(ui.clearKey).toHaveBeenCalledWith('anthropic')
  })

  it('ignores a stale check when a second paste has already started', async () => {
    let release: (value: TestKeyResponse) => void = () => {}
    const first = new Promise<TestKeyResponse>((resolve) => {
      release = resolve
    })
    let calls = 0
    const ui = mount({
      testKey: () => {
        calls += 1
        if (calls === 1) return first
        return Promise.resolve({ ok: true })
      }
    })
    const groq = 'gsk_' + 'y'.repeat(24)
    void ui.input().props.onPaste({ clipboardData: { getData: () => anthropic } })
    await flush()
    void ui.input().props.onPaste({ clipboardData: { getData: () => groq } })
    await flush()
    release({ ok: true })
    await flush()
    expect(ui.saveKey).toHaveBeenCalledTimes(1)
    expect(ui.saveKey).toHaveBeenCalledWith('groq', groq)
    expect(ui.view().text).toContain('Works ✓')
  })

  it('still shows Works when the key is saved and the provider switch fails', async () => {
    const ui = mount({
      testKey: async () => ({ ok: true }),
      saveKey: async () => {}
    })
    ui.patch.mockRejectedValue(new Error('settings write failed'))
    await paste(ui.input(), anthropic)
    expect(ui.saveKey).toHaveBeenCalledWith('anthropic', anthropic)
    expect(ui.view().text).toContain('Works ✓')
    expect(ui.view().text).not.toContain('settings write failed')
  })

  it('does not save when the field is cleared while the check is still running', async () => {
    let release: (value: TestKeyResponse) => void = () => {}
    const pending = new Promise<TestKeyResponse>((resolve) => {
      release = resolve
    })
    const ui = mount({ testKey: () => pending })
    void ui.input().props.onPaste({ clipboardData: { getData: () => anthropic } })
    await flush()
    await ui.input().props.onChange({ target: { value: '' } })
    release({ ok: true })
    await flush()
    expect(ui.saveKey).not.toHaveBeenCalled()
    expect(ui.view().text).not.toContain('Works ✓')
  })

  it('does not save when the field is edited while the check is still running', async () => {
    let release: (value: TestKeyResponse) => void = () => {}
    const pending = new Promise<TestKeyResponse>((resolve) => {
      release = resolve
    })
    const ui = mount({ testKey: () => pending })
    void ui.input().props.onPaste({ clipboardData: { getData: () => anthropic } })
    await flush()
    await ui.input().props.onChange({ target: { value: 'x' } })
    release({ ok: true })
    await flush()
    expect(ui.saveKey).not.toHaveBeenCalled()
    expect(ui.view().text).not.toContain('Works ✓')
  })

  it('still saves when the only change event repeats the pasted text', async () => {
    let release: (value: TestKeyResponse) => void = () => {}
    const pending = new Promise<TestKeyResponse>((resolve) => {
      release = resolve
    })
    const ui = mount({ testKey: () => pending })
    void ui.input().props.onPaste({ clipboardData: { getData: () => anthropic } })
    await flush()
    await ui.input().props.onChange({ target: { value: anthropic } })
    release({ ok: true })
    await flush()
    expect(ui.saveKey).toHaveBeenCalledTimes(1)
    expect(ui.saveKey).toHaveBeenCalledWith('anthropic', anthropic)
    expect(ui.view().text).toContain('Works ✓')
  })

  it('still saves when the pasted text is reported twice by the field', async () => {
    let release: (value: TestKeyResponse) => void = () => {}
    const pending = new Promise<TestKeyResponse>((resolve) => {
      release = resolve
    })
    const ui = mount({ testKey: () => pending })
    void ui.input().props.onPaste({ clipboardData: { getData: () => anthropic } })
    await flush()
    const field = ui.input()
    await field.props.onChange({ target: { value: anthropic } })
    await field.props.onChange({ target: { value: anthropic } })
    release({ ok: true })
    await flush()
    expect(ui.saveKey).toHaveBeenCalledTimes(1)
    expect(ui.saveKey).toHaveBeenCalledWith('anthropic', anthropic)
    expect(ui.view().text).toContain('Works ✓')
  })

  it('still saves when the field drops a trailing newline from the paste', async () => {
    let release: (value: TestKeyResponse) => void = () => {}
    const pending = new Promise<TestKeyResponse>((resolve) => {
      release = resolve
    })
    const ui = mount({ testKey: () => pending })
    void ui.input().props.onPaste({ clipboardData: { getData: () => anthropic + '\n' } })
    await flush()
    await ui.input().props.onChange({ target: { value: anthropic } })
    release({ ok: true })
    await flush()
    expect(ui.saveKey).toHaveBeenCalledTimes(1)
    expect(ui.saveKey).toHaveBeenCalledWith('anthropic', anthropic)
    expect(ui.view().text).toContain('Works ✓')
  })

  it('does not show a late rejection after the field was cleared', async () => {
    let release: (value: TestKeyResponse) => void = () => {}
    const pending = new Promise<TestKeyResponse>((resolve) => {
      release = resolve
    })
    const ui = mount({ testKey: () => pending })
    void ui.input().props.onPaste({ clipboardData: { getData: () => anthropic } })
    await flush()
    await ui.input().props.onChange({ target: { value: '' } })
    release({ ok: false, error: 'This key was rejected.' })
    await flush()
    expect(ui.saveKey).not.toHaveBeenCalled()
    expect(ui.view().text).not.toContain('This key was rejected.')
    expect(ui.view().text).not.toContain('Works ✓')
  })

  it('does not save a check that finishes after the user pasted an ambiguous key', async () => {
    let release: (value: TestKeyResponse) => void = () => {}
    const first = new Promise<TestKeyResponse>((resolve) => {
      release = resolve
    })
    const ui = mount({ testKey: () => first })
    void ui.input().props.onPaste({ clipboardData: { getData: () => anthropic } })
    await flush()
    void ui.input().props.onPaste({ clipboardData: { getData: () => shared } })
    release({ ok: true })
    await flush()
    expect(ui.saveKey).not.toHaveBeenCalled()
    const group = ui.view().all.find((el) => el.props.role === 'group')
    expect(group?.props['aria-label']).toBe('Which provider is this key for?')
  })

  it('lists each saved provider and a model menu only where that provider can choose', () => {
    const ids: ProviderId[] = [
      'anthropic',
      'openai',
      'nvidia',
      'kimi',
      'openrouter',
      'groq',
      'grok',
      'gemini',
      'minimax',
      'deepseek',
      'mistral',
      'dust',
      'custom'
    ]
    const hasKeys = Object.fromEntries(ids.map((id) => [id, true]))
    const ui = mount({ settings: settings({ hasKeys, provider: 'anthropic' }) })
    const view = ui.view()
    for (const id of ids) {
      expect(view.text, id).toContain(PROVIDERS[id].label)
      const menu = view.all.find((el) => el.props['aria-label'] === `${PROVIDERS[id].label} model`)
      const canChoose = id !== 'anthropic' && PROVIDERS[id].models.length > 0
      expect(Boolean(menu), id).toBe(canChoose)
    }
    expect(view.text).not.toContain('Métis Local')
    const openai = view.all.find((el) => el.props['aria-label'] === 'GPT · OpenAI model')
    openai?.props.onChange({ target: { value: 'gpt-4o-mini' } })
    expect(ui.patch).toHaveBeenCalledWith(
      expect.objectContaining({ providerModels: expect.objectContaining({ openai: 'gpt-4o-mini' }) })
    )
  })

  it('makes a saved key the active provider and rechecks it without the secret', async () => {
    const ui = mount({
      settings: settings({ hasKeys: { nvidia: true }, provider: 'anthropic', keyTails: { nvidia: '1234' } })
    })
    const use = ui.view().all.find((el) => el.type === 'button' && textOf(el.props.children) === 'Use')
    if (!use) throw new Error('missing Use')
    use.props.onClick()
    expect(ui.patch).toHaveBeenCalledWith({ provider: 'nvidia' })
    const test = ui.view().all.find((el) => el.props['aria-label'] === 'Test NVIDIA · NIM connection')
    if (!test) throw new Error('missing Test')
    await test.props.onClick()
    await flush()
    expect(ui.testKey).toHaveBeenCalledWith('nvidia', '')
    expect(ui.view().text).toContain('Works ✓')
    expect(ui.view().text).not.toContain('nvapi-')
  })

  it('drops a late recheck when a newer paste has already started', async () => {
    let release: (value: TestKeyResponse) => void = () => {}
    const pending = new Promise<TestKeyResponse>((resolve) => {
      release = resolve
    })
    const ui = mount({
      settings: settings({ hasKeys: { nvidia: true }, keyTails: { nvidia: '1234' } }),
      testKey: () => pending
    })
    const test = ui.view().all.find((el) => el.props['aria-label'] === 'Test NVIDIA · NIM connection')
    if (!test) throw new Error('missing Test')
    void test.props.onClick()
    await flush()
    await paste(ui.input(), anthropic)
    release({ ok: true })
    await flush()
    expect(ui.saveKey).toHaveBeenCalledWith('anthropic', anthropic)
    expect(ui.testKey).toHaveBeenCalledWith('nvidia', '')
    expect(ui.view().text).toContain('Works ✓')
    expect(ui.view().text).toContain('Claude · Anthropic')
  })

  it('reports a recheck that throws, including a timeout, and does not remove the key', async () => {
    const ui = mount({
      settings: settings({ hasKeys: { gemini: true }, keyTails: { gemini: 'abcd' } }),
      testKey: async () => {
        throw new Error('The connection timed out.')
      }
    })
    const test = ui.view().all.find((el) => el.props['aria-label'] === 'Test Gemini · Google connection')
    if (!test) throw new Error('missing Test')
    await test.props.onClick()
    await flush()
    expect(ui.clearKey).not.toHaveBeenCalled()
    expect(ui.saveKey).not.toHaveBeenCalled()
    expect(ui.view().text).toContain('The connection timed out.')
  })

  it('keeps a rejected recheck on the row and does not remove the key', async () => {
    const ui = mount({
      settings: settings({ hasKeys: { gemini: true }, keyTails: { gemini: 'abcd' } }),
      testKey: async () => ({ ok: false, error: 'This key was rejected.' })
    })
    const test = ui.view().all.find((el) => el.props['aria-label'] === 'Test Gemini · Google connection')
    if (!test) throw new Error('missing Test')
    await test.props.onClick()
    await flush()
    expect(ui.clearKey).not.toHaveBeenCalled()
    expect(ui.view().text).toContain('This key was rejected.')
  })

  it('does not offer Use when the organization locks the provider', () => {
    const ui = mount({
      settings: settings({
        hasKeys: { anthropic: true, openai: true },
        provider: 'anthropic',
        managedKeys: ['provider']
      })
    })
    const use = ui.view().all.find((el) => el.type === 'button' && textOf(el.props.children) === 'Use')
    expect(use).toBeUndefined()
    expect(ui.view().text).toContain('In use')
  })

  it('puts the custom endpoint on the saved custom key', () => {
    const ui = mount({
      settings: settings({
        hasKeys: { custom: true },
        customBaseUrl: 'https://llm.example/v1',
        keyTails: { custom: 'cust' }
      })
    })
    const field = ui.view().all.find((el) => (el.type as { name?: string }).name === 'CustomEndpointField')
    expect(field?.props.value).toBe('https://llm.example/v1')
    expect(field?.props.disabled).toBe(false)
  })

  it('seeds an https placeholder when Use selects custom without one', () => {
    const ui = mount({
      settings: settings({ hasKeys: { custom: true }, provider: 'anthropic', customBaseUrl: '' })
    })
    const row = ui.view().all.find((el) => el.props['data-provider'] === 'custom')
    const use = elements(row).find((el) => el.type === 'button' && textOf(el.props.children) === 'Use')
    if (!use) throw new Error('missing custom Use')
    use.props.onClick()
    expect(ui.patch).toHaveBeenCalledWith({ provider: 'custom', customBaseUrl: 'https://your-endpoint/v1' })
  })

  it('asks for the endpoint address before a custom key is checked, then checks and saves both', async () => {
    for (const customBaseUrl of ['', 'https://your-endpoint/v1']) {
      const ui = mount({ settings: settings({ customBaseUrl }) })
      await paste(ui.input(), shared)
      await ui.chooseCustom()
      expect(ui.testKey).not.toHaveBeenCalled()
      expect(ui.endpoint()?.props.required).toBe(true)
      expect(ui.view().text).toContain('Enter your endpoint address.')
      await ui.giveAddress('https://llm.example/v1')
      expect(ui.testKey).toHaveBeenCalledWith('custom', shared)
      expect(ui.saveKey).toHaveBeenCalledWith('custom', shared)
      expect(ui.patch).toHaveBeenCalledTimes(1)
      expect(ui.patch).toHaveBeenCalledWith({ provider: 'custom' })
    }
  })

  it('probes no provider with a key pasted or typed for the own endpoint', async () => {
    const own = 'own-server-' + 'k'.repeat(24)
    for (const provider of ['custom', 'anthropic'] as const) {
      const current = settings({ provider, hasKeys: { custom: true }, customBaseUrl: 'https://llm.example/v1' })
      const ui = mount({ settings: current, detectKey: async () => ({ ok: false }) })
      // The address was changed, so the key is gone and the card asks for the new one.
      await ui.giveAddress('https://llm.example/v2')
      Object.assign(current, { hasKeys: {}, customBaseUrl: 'https://llm.example/v2' })
      await paste(ui.input(), shared)
      await ui.input().props.onChange({ target: { value: own } })
      await ui.input().props.onKeyDown({ key: 'Enter' })
      await flush()
      expect(ui.detectKey).not.toHaveBeenCalled()
      await ui.chooseCustom()
      expect(ui.testKey).toHaveBeenCalledWith('custom', own)
    }
    // Opened again later: Custom is in use and still has no key.
    const later = mount({
      settings: settings({ provider: 'custom', customBaseUrl: 'https://llm.example/v2' }),
      detectKey: async () => ({ ok: false })
    })
    await paste(later.input(), own)
    expect(later.detectKey).not.toHaveBeenCalled()
  })

  it('probes no provider again once Custom was chosen and the address is still missing', async () => {
    const ui = mount({ settings: settings({ customBaseUrl: '' }), detectKey: async () => ({ ok: false }) })
    await paste(ui.input(), shared)
    await ui.chooseCustom()
    await paste(ui.input(), shared + 'x')
    expect(ui.detectKey).toHaveBeenCalledTimes(1)
  })

  it('does not ask for a key when the saved address was cleared, only when it was changed', async () => {
    for (const [url, asked] of [
      ['', false],
      ['https://llm.example/v2', true]
    ] as const) {
      const current = settings({ hasKeys: { custom: true }, customBaseUrl: 'https://llm.example/v1' })
      const ui = mount({ settings: current })
      await ui.giveAddress(url)
      expect(ui.view().text.includes('Paste the key for this address.')).toBe(asked)
    }
  })

  it('keeps the address field after the endpoint refuses the check', async () => {
    const ui = mount({
      settings: settings({ customBaseUrl: 'https://llm.example/v1' }),
      testKey: async () => ({ ok: false, error: 'That address did not answer.' })
    })
    await paste(ui.input(), shared)
    await ui.chooseCustom()
    expect(ui.view().text).toContain('That address did not answer.')
    expect(ui.endpoint()?.props.value).toBe('https://llm.example/v1')
  })

  it('takes a short key for the own endpoint once Custom is chosen', async () => {
    const ui = mount({ settings: settings({ customBaseUrl: 'https://llm.example/v1' }) })
    await paste(ui.input(), 'local-key-1')
    expect(ui.testKey).not.toHaveBeenCalled()
    expect(ui.view().text).toContain('Paste a full API key.')
    await ui.chooseCustom()
    expect(ui.testKey).toHaveBeenCalledWith('custom', 'local-key-1')
    expect(ui.saveKey).toHaveBeenCalledWith('custom', 'local-key-1')
  })

  it('keeps an existing https URL when a pasted key is saved as custom', async () => {
    for (const customBaseUrl of ['https://llm.example/v1', 'HTTPS://llm.example/v1', 'https://']) {
      const ui = mount({ settings: settings({ customBaseUrl }) })
      await paste(ui.input(), shared)
      const custom = ui.view().all.find((el) => el.type === 'button' && textOf(el.props.children).includes('Custom'))
      if (!custom) throw new Error('missing Custom choice')
      await custom.props.onClick()
      await flush()
      expect(ui.saveKey).toHaveBeenCalledWith('custom', shared)
      expect(ui.patch).toHaveBeenCalledWith({ provider: 'custom' })
    }
  })

  it('asks for an address when the stored custom URL is not https', async () => {
    const current = settings({ customBaseUrl: '' })
    const ui = mount({ settings: { ...current, customBaseUrl: 'http://llm.example/v1' } })
    await paste(ui.input(), shared)
    await ui.chooseCustom()
    expect(ui.testKey).not.toHaveBeenCalled()
    expect(ui.endpoint()).toBeDefined()
  })

  it('asks for an address when custom is the only allowed provider and the URL is empty', async () => {
    const ui = mount({ settings: settings({ allowedProviders: ['custom'], customBaseUrl: '' }) })
    await paste(ui.input(), shared)
    expect(ui.testKey).not.toHaveBeenCalled()
    expect(ui.saveKey).not.toHaveBeenCalled()
    await ui.giveAddress('https://llm.example/v1')
    expect(ui.saveKey).toHaveBeenCalledWith('custom', shared)
    expect(ui.patch).toHaveBeenCalledWith({ provider: 'custom' })
  })

  it('still shows Works when a custom key is saved and the switch to it fails', async () => {
    const ui = mount({ settings: settings({ customBaseUrl: '' }) })
    ui.patch.mockRejectedValue(new Error('settings write failed'))
    await paste(ui.input(), shared)
    await ui.chooseCustom()
    await ui.giveAddress('https://llm.example/v1')
    expect(ui.saveKey).toHaveBeenCalledWith('custom', shared)
    expect(ui.view().text).toContain('Works ✓')
    expect(ui.view().text).not.toContain('settings write failed')
  })

  it('does not switch through the parent when a pasted key is saved as custom', async () => {
    const ui = mount({ settings: settings({ customBaseUrl: '' }), onActivate: () => {} })
    await paste(ui.input(), shared)
    await ui.chooseCustom()
    await ui.giveAddress('https://llm.example/v1')
    if (!ui.onActivate) throw new Error('missing onActivate')
    expect(ui.onActivate).not.toHaveBeenCalled()
    expect(ui.patch).toHaveBeenCalledWith({ provider: 'custom' })
  })

  it('saves a custom key and does not switch when the organization locks the provider', async () => {
    const ui = mount({ settings: settings({ customBaseUrl: 'https://llm.example/v1', managedKeys: ['provider'] }) })
    await paste(ui.input(), shared)
    const custom = ui.view().all.find((el) => el.type === 'button' && textOf(el.props.children).includes('Custom'))
    if (!custom) throw new Error('missing Custom choice')
    await custom.props.onClick()
    await flush()
    expect(ui.saveKey).toHaveBeenCalledWith('custom', shared)
    expect(ui.patch).not.toHaveBeenCalled()
    expect(ui.view().text).toContain('Works ✓')
  })

  it('does not attach a custom URL when the pasted key is saved as another provider', async () => {
    const ui = mount({ settings: settings({ customBaseUrl: '' }) })
    await paste(ui.input(), shared)
    const dust = ui.view().all.find((el) => el.type === 'button' && textOf(el.props.children).includes('Dust'))
    if (!dust) throw new Error('missing Dust choice')
    await dust.props.onClick()
    await flush()
    expect(ui.patch).toHaveBeenCalledWith({ provider: 'dust' })
  })

  it('auto-detects a bare sk- key via detectKey, saves, activates, and populates live models', async () => {
    const ui = mount({
      settings: settings({ hasKeys: { deepseek: true }, keyTails: { deepseek: '9999' } }),
      detectKey: async () => ({
        ok: true,
        provider: 'deepseek',
        models: ['deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-live-preview'],
        defaultModel: 'deepseek-v4-flash'
      })
    })
    await paste(ui.input(), shared)
    expect(ui.detectKey).toHaveBeenCalledWith(shared)
    expect(ui.saveKey).toHaveBeenCalledWith('deepseek', shared)
    expect(ui.patch).toHaveBeenCalledWith({ provider: 'deepseek' })
    const after = ui.view()
    expect(after.text).toContain('DeepSeek')
    expect(after.text).toContain('Works ✓')
    expect(after.text).toContain('deepseek-live-preview')
    expect(after.classes.join(' ')).not.toMatch(/animate-/)
  })

  it('falls back to manual provider choice pills when auto-detection cannot verify a bare sk- key', async () => {
    const ui = mount({
      detectKey: async () => ({
        ok: false,
        error: 'Could not verify this key automatically. Pick a provider below.',
        candidates: ['openai', 'deepseek', 'custom']
      })
    })
    await paste(ui.input(), shared)
    expect(ui.saveKey).not.toHaveBeenCalled()
    const after = ui.view()
    expect(after.text).toContain('Could not verify this key automatically. Pick a provider below.')
    const group = after.all.find((el) => el.props.role === 'group')
    expect(group?.props['aria-label']).toBe('Which provider is this key for?')
  })

  it('refreshes live models when Test succeeds on a saved provider card and supports quick model pills', async () => {
    const ui = mount({
      settings: settings({ hasKeys: { openai: true }, provider: 'openai', keyTails: { openai: '1234' } }),
      testKey: async () => ({ ok: true, models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.5-live'] })
    })
    const test = ui.view().all.find((el) => el.props['aria-label'] === 'Test GPT · OpenAI connection')
    if (!test) throw new Error('missing Test')
    await test.props.onClick()
    await flush()
    const after = ui.view()
    expect(after.text).toContain('gpt-4.5-live')
    const pill = after.all.find((el) => el.type === 'button' && textOf(el.props.children) === 'gpt-6.1-terra')
    if (!pill) throw new Error('missing quick model pill')
    pill.props.onClick()
    expect(ui.patch).toHaveBeenCalledWith(
      expect.objectContaining({ providerModels: expect.objectContaining({ openai: 'gpt-6.1-terra' }) })
    )
  })

  it('calls preventDefault on paste and strips quotes/Bearer prefix so the key is never doubled', async () => {
    const ui = mount({
      detectKey: async (key) => ({
        ok: true,
        provider: 'deepseek',
        models: ['deepseek-v4-flash', 'deepseek-v4-pro'],
        defaultModel: 'deepseek-v4-flash'
      })
    })
    const preventDefault = vi.fn()
    await ui.input().props.onPaste({
      preventDefault,
      clipboardData: { getData: () => `"Bearer ${shared}\n"` }
    })
    await flush()
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(ui.detectKey).toHaveBeenCalledWith(shared)
    expect(ui.saveKey).toHaveBeenCalledWith('deepseek', shared)
    expect(ui.patch).toHaveBeenCalledWith({ provider: 'deepseek' })
    expect(ui.view().text).toContain('Works ✓')
  })

  it('strips smart curly quotes and Bearer-outside-quotes on paste', async () => {
    const ui = mount({
      detectKey: async (key) => ({
        ok: true,
        provider: 'deepseek',
        models: ['deepseek-chat'],
        defaultModel: 'deepseek-chat'
      })
    })
    for (const raw of [`  \u201C${shared}\u201D  `, `Bearer "${shared}"\n`, `\u00ABBearer ${shared}\u00BB`]) {
      await ui.input().props.onPaste({
        preventDefault: vi.fn(),
        clipboardData: { getData: () => raw }
      })
      await flush()
      expect(ui.detectKey).toHaveBeenLastCalledWith(shared)
    }
  })

  it('asks before a new address removes the saved key, and saves nothing until it is confirmed', async () => {
    hooks.slots.clear()
    const patch = vi.fn()
    const onSaved = vi.fn()
    const view = () => {
      hooks.next = 0
      const props = { value: 'https://llm.example/v1', required: true, disabled: false, hasKey: true, patch, onSaved }
      const tree = CustomEndpointField(props)
      return { all: elements(tree), text: textOf(tree) }
    }
    const input = () => view().all.find((el) => el.type === 'input')!
    const button = (label: string) => view().all.find((el) => el.type === 'button' && textOf(el) === label)!
    const edit = async (): Promise<void> => {
      input().props.onChange({ target: { value: 'https://llm.example/v2' } })
      input().props.onKeyDown({ key: 'Enter' })
      input().props.onBlur()
      await flush()
    }
    await edit()
    expect(patch).not.toHaveBeenCalled()
    expect(view().text).toContain('Changing the address removes the saved key')
    button('Cancel').props.onClick()
    expect(input().props.value).toBe('https://llm.example/v1')
    expect(view().text).not.toContain('removes the saved key')
    await edit()
    button('Save address and remove key').props.onClick()
    await flush()
    expect(patch).toHaveBeenCalledWith({ customBaseUrl: 'https://llm.example/v2' })
    expect(onSaved).toHaveBeenCalledWith('https://llm.example/v2')
  })

  it('keeps the address field and asks for the key again after the address changed', async () => {
    const stored = settings({
      hasKeys: { custom: true },
      customBaseUrl: 'https://llm.example/v1',
      keyTails: { custom: 'cust' }
    })
    const ui = mount({ settings: stored })
    const testButton = ui.view().all.find((el) => String(el.props['aria-label']).startsWith('Test Custom'))!
    await testButton.props.onClick()
    await flush()
    expect(ui.view().text).toContain('Works ✓')
    expect(ui.endpoint()?.props.hasKey).toBe(true)
    // The new address is stored and main removes the key that was bound to the old one.
    const saved = ui.endpoint()!.props.onSaved as (url: string) => void
    stored.customBaseUrl = 'https://llm.example/v2'
    stored.hasKeys = {}
    saved('https://llm.example/v2')
    await flush()
    expect(ui.view().text).toContain('Paste the key for this address.')
    expect(ui.view().text).not.toContain('Works ✓')
    expect(ui.endpoint()?.props.value).toBe('https://llm.example/v2')
  })
})
