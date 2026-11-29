import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('clickup', () => {
  const body = between(
    read('src/renderer/src/components/review/useClickupPush.ts'),
    'const send = async (): Promise<void> => {',
    'return { open, setOpen, state, setState, destName, resolving, pushed, ensureDest, send }'
  )
  expect(body.includes('window.toto.mcpPush(')).toBe(true)
  expect(agreedBeforeSend(body, 'window.toto.mcpPush(')).toBe(true)
})
