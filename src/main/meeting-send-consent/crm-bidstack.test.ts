import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('crm-bidstack', () => {
  const body = between(
    read('src/renderer/src/components/Review.tsx'),
    'const sendToCrm = async (): Promise<void> => {',
    'const taskConnections = useMemo('
  )
  expect(body.includes('window.toto.mcpPush(')).toBe(true)
  expect(agreedBeforeSend(body, 'window.toto.mcpPush(')).toBe(true)
})
