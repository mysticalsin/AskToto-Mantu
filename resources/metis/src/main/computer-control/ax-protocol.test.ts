import { describe, expect, it } from 'vitest'
import { COMPUTER_LIMITS } from '@shared/computer-control'
import { axRequestLine, parseAxReply } from './ax-protocol'

const TOKEN_A = 'a'.repeat(32)
const TOKEN_B = 'b'.repeat(32)
const WINDOW = 'w0123456789abcdef'

const node = (over: Record<string, unknown> = {}) => ({
  token: TOKEN_A,
  role: 'AXWindow',
  enabled: true,
  focused: false,
  secure: false,
  frame: [0, 0, 100, 80],
  actions: [],
  ...over
})

const snapshotReply = (nodes: unknown[], over: Record<string, unknown> = {}) =>
  JSON.stringify({
    v: 1,
    id: 'c1',
    op: 'snapshot',
    status: 'ok',
    pid: 4242,
    bundleId: 'com.example.app',
    processStartMs: 1_700_000_000_000,
    windowId: WINDOW,
    revision: 3,
    truncated: false,
    secureInput: false,
    nodes,
    ...over
  })

describe('axRequestLine', () => {
  it('writes one JSON line per request with the protocol version and no newline inside', () => {
    const line = axRequestLine({ id: 'c1', op: 'snapshot', bundleId: 'com.example.app', pid: 4242 })
    expect(line).not.toContain('\n')
    expect(JSON.parse(line)).toEqual({ v: 1, id: 'c1', op: 'snapshot', bundleId: 'com.example.app', pid: 4242 })
  })

  it('carries the act binding and value, and escapes a value that contains a newline', () => {
    const line = axRequestLine({
      id: 'c2',
      op: 'act',
      pid: 4242,
      processStartMs: 1_700_000_000_000,
      windowId: WINDOW,
      revision: 3,
      token: TOKEN_A,
      action: 'set-value',
      value: 'one\ntwo'
    })
    expect(line).not.toContain('\n')
    expect(JSON.parse(line)).toMatchObject({ op: 'act', action: 'set-value', value: 'one\ntwo', revision: 3 })
  })
})

describe('parseAxReply: hello', () => {
  it('accepts the documented shape and echoes the id', () => {
    const line = JSON.stringify({ v: 1, id: 'c1', op: 'hello', status: 'ok', trusted: true, secureInput: false })
    expect(parseAxReply(line, 'hello', 'c1')).toEqual({ op: 'hello', trusted: true, secureInput: false })
  })

  it('rejects another id, another op, another version and anything that is not JSON', () => {
    const line = JSON.stringify({ v: 1, id: 'c1', op: 'hello', status: 'ok', trusted: true, secureInput: false })
    expect(parseAxReply(line, 'hello', 'c2')).toBeNull()
    expect(parseAxReply(line, 'snapshot', 'c1')).toBeNull()
    expect(parseAxReply(line.replace('"v":1', '"v":2'), 'hello', 'c1')).toBeNull()
    expect(parseAxReply('not json', 'hello', 'c1')).toBeNull()
    expect(parseAxReply('', 'hello', 'c1')).toBeNull()
  })
})

describe('parseAxReply: snapshot', () => {
  it('parses a tree, turning an omitted optional into null', () => {
    const parsed = parseAxReply(
      snapshotReply([node(), node({ token: TOKEN_B, parent: 0, role: 'AXButton', label: 'Save', actions: ['press'] })]),
      'snapshot',
      'c1'
    )
    expect(parsed).toMatchObject({ op: 'snapshot', status: 'ok', pid: 4242, revision: 3, windowId: WINDOW })
    if (parsed?.op !== 'snapshot' || parsed.status !== 'ok') throw new Error('expected a snapshot')
    expect(parsed.nodes[0]).toMatchObject({ parent: null, subrole: null, label: null, value: null })
    expect(parsed.nodes[1]).toMatchObject({ parent: 0, label: 'Save', actions: ['press'] })
  })

  it('parses a typed refusal', () => {
    const line = JSON.stringify({ v: 1, id: 'c1', op: 'snapshot', status: 'refused', reason: 'not_frontmost' })
    expect(parseAxReply(line, 'snapshot', 'c1')).toEqual({ op: 'snapshot', status: 'refused', reason: 'not_frontmost' })
  })

  it('rejects a refusal reason the helper does not have', () => {
    const line = JSON.stringify({ v: 1, id: 'c1', op: 'snapshot', status: 'refused', reason: 'because' })
    expect(parseAxReply(line, 'snapshot', 'c1')).toBeNull()
  })

  it('rejects a secure element that carries a value, however it got there', () => {
    expect(parseAxReply(snapshotReply([node({ secure: true, value: 'hunter2' })]), 'snapshot', 'c1')).toBeNull()
  })

  it('rejects a value while secure keyboard input is on', () => {
    expect(
      parseAxReply(snapshotReply([node({ role: 'AXTextField', value: 'x' })], { secureInput: true }), 'snapshot', 'c1')
    ).toBeNull()
  })

  it('rejects a secure element that offers an action', () => {
    expect(parseAxReply(snapshotReply([node({ secure: true, actions: ['set-value'] })]), 'snapshot', 'c1')).toBeNull()
  })

  it('rejects more nodes than the limit', () => {
    const nodes = Array.from({ length: COMPUTER_LIMITS.maxNodes + 1 }, (_, i) =>
      node({ token: i.toString(16).padStart(32, '0'), parent: i === 0 ? undefined : 0 })
    )
    expect(parseAxReply(snapshotReply(nodes), 'snapshot', 'c1')).toBeNull()
  })

  it('rejects a duplicate token, a non-hex token and a parent that is not an earlier node', () => {
    expect(parseAxReply(snapshotReply([node(), node({ parent: 0 })]), 'snapshot', 'c1')).toBeNull()
    expect(parseAxReply(snapshotReply([node({ token: 'XYZ' })]), 'snapshot', 'c1')).toBeNull()
    expect(parseAxReply(snapshotReply([node(), node({ token: TOKEN_B, parent: 1 })]), 'snapshot', 'c1')).toBeNull()
    expect(parseAxReply(snapshotReply([node(), node({ token: TOKEN_B, parent: -1 })]), 'snapshot', 'c1')).toBeNull()
  })

  it('rejects a label, a value or a frame outside the documented bounds', () => {
    const long = 'x'.repeat(COMPUTER_LIMITS.maxLabelChars + 1)
    expect(parseAxReply(snapshotReply([node({ label: long })]), 'snapshot', 'c1')).toBeNull()
    expect(
      parseAxReply(snapshotReply([node({ value: 'x'.repeat(COMPUTER_LIMITS.maxValueChars + 1) })]), 'snapshot', 'c1')
    ).toBeNull()
    expect(parseAxReply(snapshotReply([node({ frame: [0, 0, 1] })]), 'snapshot', 'c1')).toBeNull()
    expect(parseAxReply(snapshotReply([node({ frame: [0, 0, 1, null] })]), 'snapshot', 'c1')).toBeNull()
  })

  it('rejects an unknown action, a malformed window id and a non-positive revision', () => {
    expect(parseAxReply(snapshotReply([node({ actions: ['drag'] })]), 'snapshot', 'c1')).toBeNull()
    expect(parseAxReply(snapshotReply([node()], { windowId: 'window-1' }), 'snapshot', 'c1')).toBeNull()
    expect(parseAxReply(snapshotReply([node()], { revision: 0 }), 'snapshot', 'c1')).toBeNull()
  })

  it('rejects an empty tree: a window always has a root', () => {
    expect(parseAxReply(snapshotReply([]), 'snapshot', 'c1')).toBeNull()
  })
})

describe('parseAxReply: act', () => {
  const readback = {
    exists: true,
    enabled: true,
    focused: true,
    selected: false,
    valueHash: 'c'.repeat(64),
    valueLength: 5,
    stateChanged: true
  }

  it('parses a done act with its readback', () => {
    const line = JSON.stringify({ v: 1, id: 'c2', op: 'act', status: 'ok', attempted: true, readback })
    expect(parseAxReply(line, 'act', 'c2')).toEqual({
      op: 'act',
      status: 'ok',
      attempted: true,
      readback: { ...readback }
    })
  })

  it('parses a refusal as nothing attempted, and a failure as attempted', () => {
    const refused = JSON.stringify({ v: 1, id: 'c2', op: 'act', status: 'refused', reason: 'stale_token' })
    expect(parseAxReply(refused, 'act', 'c2')).toEqual({ op: 'act', status: 'refused', reason: 'stale_token' })
    const failed = JSON.stringify({ v: 1, id: 'c2', op: 'act', status: 'failed', attempted: true, readback })
    expect(parseAxReply(failed, 'act', 'c2')).toMatchObject({ op: 'act', status: 'failed', attempted: true })
  })

  it('rejects an ok act with no readback, a malformed hash and a negative length', () => {
    expect(
      parseAxReply(JSON.stringify({ v: 1, id: 'c2', op: 'act', status: 'ok', attempted: true }), 'act', 'c2')
    ).toBeNull()
    const bad = (over: Record<string, unknown>) =>
      JSON.stringify({ v: 1, id: 'c2', op: 'act', status: 'ok', attempted: true, readback: { ...readback, ...over } })
    expect(parseAxReply(bad({ valueHash: 'nothex' }), 'act', 'c2')).toBeNull()
    expect(parseAxReply(bad({ valueLength: -1 }), 'act', 'c2')).toBeNull()
  })

  it('rejects an ok act that says nothing was attempted', () => {
    const line = JSON.stringify({ v: 1, id: 'c2', op: 'act', status: 'ok', attempted: false, readback })
    expect(parseAxReply(line, 'act', 'c2')).toBeNull()
  })
})

describe('parseAxReply: release', () => {
  it('parses ok', () => {
    const line = JSON.stringify({ v: 1, id: 'c3', op: 'release', status: 'ok' })
    expect(parseAxReply(line, 'release', 'c3')).toEqual({ op: 'release' })
  })
})
