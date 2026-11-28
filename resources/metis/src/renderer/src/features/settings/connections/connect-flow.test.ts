import { describe, expect, it } from 'vitest'
import { CUSTOM_MCP_REFUSALS } from '@shared/custom-mcp'
import {
  canConnect,
  catalogTestPayload,
  connectFlow,
  initialConnectFlow,
  refusalQuiet,
  type ConnectFlowEvent,
  type ConnectFlowState
} from './connect-flow'

const ID = `cmcp-${'ab'.repeat(12)}`
const KEY = 'a'.repeat(24)

function run(events: ConnectFlowEvent[], start: ConnectFlowState = initialConnectFlow()): ConnectFlowState {
  return events.reduce(connectFlow, start)
}

describe('connect flow', () => {
  it('starts on the form and refuses Connect before a successful Test', () => {
    const start = initialConnectFlow()
    expect(start).toEqual({ step: 'form', epoch: 0, serverId: null, refusal: null, rule: null })
    expect(canConnect(start)).toBe(false)
    const skipped = connectFlow(start, { type: 'begin-connect' })
    expect(skipped).toBe(start)
    expect(canConnect(run([{ type: 'begin-test' }]))).toBe(false)
  })

  it('walks form, testing, reviewed, connecting and connected', () => {
    const testing = run([{ type: 'begin-test' }])
    expect(testing.step).toBe('testing')
    expect(testing.epoch).toBe(0)
    const reviewed = connectFlow(testing, { type: 'test-ok', epoch: 0, serverId: ID })
    expect(reviewed).toMatchObject({ step: 'reviewed', serverId: ID, refusal: null })
    expect(canConnect(reviewed)).toBe(true)
    const connecting = connectFlow(reviewed, { type: 'begin-connect' })
    expect(connecting.step).toBe('connecting')
    expect(canConnect(connecting)).toBe(false)
    const connected = connectFlow(connecting, { type: 'connect-ok', epoch: 0 })
    expect(connected.step).toBe('connected')
    expect(canConnect(connected)).toBe(false)
  })

  it('returns to reviewed when the confirm card is declined', () => {
    const connecting = run([
      { type: 'begin-test' },
      { type: 'test-ok', epoch: 0, serverId: ID },
      { type: 'begin-connect' }
    ])
    const declined = connectFlow(connecting, { type: 'confirm-declined', epoch: 0 })
    expect(declined.step).toBe('reviewed')
    expect(declined.refusal).toBe('not_approved')
    expect(canConnect(declined)).toBe(true)
    expect(refusalQuiet(declined.refusal!, declined.rule)).toBe('Not approved.')
  })

  it('ignores a Test or Connect result that arrives after cancel', () => {
    const testing = run([{ type: 'begin-test' }])
    const cancelled = connectFlow(testing, { type: 'cancel' })
    expect(cancelled.step).toBe('form')
    expect(cancelled.epoch).toBe(testing.epoch + 1)
    const lateOk = connectFlow(cancelled, { type: 'test-ok', epoch: testing.epoch, serverId: ID })
    const lateFail = connectFlow(cancelled, {
      type: 'test-fail',
      epoch: testing.epoch,
      refusal: 'dial tcp 10.1.2.3 refused token=abc',
      rule: 'customMcp.serverNotListed'
    })
    expect(lateOk).toEqual(cancelled)
    expect(lateFail).toEqual(cancelled)
    const connecting = run([
      { type: 'begin-test' },
      { type: 'test-ok', epoch: 0, serverId: ID },
      { type: 'begin-connect' }
    ])
    const left = connectFlow(connecting, { type: 'cancel' })
    const lateConnect = connectFlow(left, { type: 'connect-ok', epoch: connecting.epoch })
    expect(lateConnect).toEqual(left)
    expect(lateConnect.step).not.toBe('connected')
  })

  it('keeps only a closed refusal, never the server text or an unlisted rule', () => {
    const testing = run([{ type: 'begin-test' }])
    const leaked = connectFlow(testing, {
      type: 'test-fail',
      epoch: 0,
      refusal: 'secret host db.internal said no',
      rule: 'the server said hello'
    })
    expect(leaked.step).toBe('failed')
    expect(leaked.refusal).toBe('call_failed')
    expect(leaked.rule).toBeNull()
    expect(leaked.serverId).toBeNull()
    const quiet = refusalQuiet(leaked.refusal!, leaked.rule)
    expect(quiet).toBe('Something went wrong.')
    expect(quiet).not.toMatch(/secret|db\.internal|hello/)
    const listed = connectFlow(run([{ type: 'begin-test' }]), {
      type: 'test-fail',
      epoch: 0,
      refusal: 'policy_blocked',
      rule: 'customMcp.serverNotListed'
    })
    expect(listed.rule).toBe('customMcp.serverNotListed')
    const sentence = refusalQuiet(listed.refusal!, listed.rule)
    expect(sentence).toBe("Not on your organisation's list")
    expect(sentence).not.toContain('serverNotListed')
    const notConfigured = refusalQuiet('call_failed', 'customMcp.notConfigured')
    expect(notConfigured).toBe("Not on your organisation's list")
  })

  it('maps every closed refusal to a fixed sentence and drops an unknown one', () => {
    for (const code of CUSTOM_MCP_REFUSALS) {
      const sentence = refusalQuiet(code, null)
      expect(sentence.length).toBeGreaterThan(0)
      expect(sentence).not.toContain(code)
      expect(sentence).not.toMatch(/https?:|\\\\|[A-Za-z]:\\/)
    }
    expect(refusalQuiet('nope' as never, 'customMcp.serverNotListed')).toBe("Not on your organisation's list")
  })

  it('rejects a Test that names an id main would not have issued', () => {
    const failed = connectFlow(run([{ type: 'begin-test' }]), {
      type: 'test-ok',
      epoch: 0,
      serverId: '../secret'
    })
    expect(failed.step).toBe('failed')
    expect(failed.refusal).toBe('invalid_input')
    expect(failed.serverId).toBeNull()
    expect(canConnect(failed)).toBe(false)
  })

  it('ignores a result for a step or epoch that is no longer current', () => {
    const testing = run([{ type: 'begin-test' }])
    expect(connectFlow(testing, { type: 'test-ok', epoch: 4, serverId: ID })).toBe(testing)
    expect(connectFlow(testing, { type: 'begin-test' })).toBe(testing)
    expect(connectFlow(testing, { type: 'confirm-declined', epoch: 0 })).toBe(testing)
    expect(connectFlow(testing, { type: 'connect-ok', epoch: 0 })).toBe(testing)
    const reviewed = connectFlow(testing, { type: 'test-ok', epoch: 0, serverId: ID })
    expect(connectFlow(reviewed, { type: 'test-fail', epoch: 0, refusal: 'probe_failed' })).toBe(reviewed)
    const connected = run([
      { type: 'begin-test' },
      { type: 'test-ok', epoch: 0, serverId: ID },
      { type: 'begin-connect' },
      { type: 'connect-ok', epoch: 0 }
    ])
    expect(connectFlow(connected, { type: 'begin-test' })).toBe(connected)
    expect(connectFlow(connected, { type: 'begin-connect' })).toBe(connected)
  })

  it('allows another Test after failure or review, and reset drops the draft', () => {
    const failed = connectFlow(run([{ type: 'begin-test' }]), {
      type: 'test-fail',
      epoch: 0,
      refusal: 'probe_failed',
      rule: 'customMcp.probeFailed'
    })
    expect(failed.refusal).toBe('probe_failed')
    expect(failed.rule).toBe('customMcp.probeFailed')
    expect(connectFlow(failed, { type: 'begin-test' }).step).toBe('testing')
    const reviewed = run([{ type: 'begin-test' }, { type: 'test-ok', epoch: 0, serverId: ID }])
    expect(connectFlow(reviewed, { type: 'begin-test' }).step).toBe('testing')
    const reset = connectFlow(reviewed, { type: 'reset' })
    expect(reset.step).toBe('form')
    expect(reset.serverId).toBeNull()
    expect(reset.epoch).toBe(reviewed.epoch + 1)
    const again = connectFlow(run([{ type: 'begin-connect' }, { type: 'begin-test' }]), { type: 'cancel' })
    expect(again.step).toBe('form')
  })

  it('builds a catalog Test payload with only the fields that auth needs', () => {
    expect(catalogTestPayload('none', KEY, { kind: '', secret: 'nope', headerName: 'X-Nope' })).toEqual({ key: KEY })
    expect(catalogTestPayload('entra', KEY, { kind: 'bearer', secret: 'nope', headerName: '' })).toEqual({ key: KEY })
    expect(catalogTestPayload('choose', KEY, { kind: '', secret: '', headerName: '' })).toBeNull()
    expect(catalogTestPayload('choose', KEY, { kind: 'none', secret: 'ignored', headerName: '' })).toEqual({
      key: KEY,
      auth: { type: 'none' }
    })
    expect(catalogTestPayload('choose', KEY, { kind: 'bearer', secret: '', headerName: '' })).toBeNull()
    expect(catalogTestPayload('choose', KEY, { kind: 'bearer', secret: 'tok', headerName: '' })).toEqual({
      key: KEY,
      auth: { type: 'bearer' },
      secret: 'tok'
    })
    expect(catalogTestPayload('choose', KEY, { kind: 'header', secret: 'tok', headerName: 'Authorization' })).toBeNull()
    expect(catalogTestPayload('choose', KEY, { kind: 'header', secret: 'tok', headerName: 'X-Api-Key' })).toEqual({
      key: KEY,
      auth: { type: 'header', headerName: 'X-Api-Key' },
      secret: 'tok'
    })
    expect(catalogTestPayload('none', 'not-a-key', { kind: '', secret: '', headerName: '' })).toBeNull()
    expect(catalogTestPayload('none', `Z${'a'.repeat(23)}`, { kind: '', secret: '', headerName: '' })).toBeNull()
    for (const auth of ['none', 'entra', 'choose'] as const) {
      const payload = catalogTestPayload(auth, KEY, { kind: 'none', secret: '', headerName: '' })
      expect(payload && 'transport' in payload).toBe(false)
      expect(payload && 'url' in payload).toBe(false)
      expect(JSON.stringify(payload)).not.toMatch(/path|\\\\/)
    }
  })
})
