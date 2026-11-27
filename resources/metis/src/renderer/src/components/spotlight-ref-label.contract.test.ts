import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { SHORTCUT_LABELS } from '../lib/shortcut-labels'

const DEAL_LABEL = 'Find similar past deals'

describe('Find similar past deals keeps one name on the ask failure', () => {
  it('uses the shortcut label when the reference ask cannot run', () => {
    expect(SHORTCUT_LABELS['spotlight-ref']).toBe(DEAL_LABEL)
    const actions = readModuleSource(__dirname, '../features/answer/useQuickActions').text
    const menu = readModuleSource(__dirname, './MoreMenu').text
    const start = actions.indexOf('const spotlightRef = useCallback')
    const end = actions.indexOf('const onQuickAction = useCallback', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const body = actions.slice(start, end)
    expect(body).toContain(`ask.fail(spotlightRefUnavailableMessage(), '${DEAL_LABEL}')`)
    expect(menu).toContain(`label: '${DEAL_LABEL}'`)
  })
})
