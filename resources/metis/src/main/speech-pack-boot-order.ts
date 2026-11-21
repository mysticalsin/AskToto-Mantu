import ts from 'typescript'

/** True when a boot invocation of startSpeechPackForBoot() sits before every boot window. */
export function speechPackInvocationPrecedesBootWindow(source: string): boolean {
  const file = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const calls: number[] = []
  const windows: number[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const called = node.expression.getText(file)
      if (called === 'startSpeechPackForBoot' && node.arguments.length === 0) calls.push(node.getStart(file))
      if (called === 'withBootFirstShowDeferred') {
        const arg = node.arguments[0]?.getText(file) ?? ''
        if (arg.includes('createWindow')) windows.push(node.getStart(file))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  if (calls.length === 0 || windows.length === 0) return false
  const firstWindow = Math.min(...windows)
  return Math.min(...calls) < firstWindow
}


// RED-STUB: records nothing and rejects every order. The following fix walks the real boot path.
export type SpeechBootEvent = { phase: 'call' | 'await-start' | 'await-end'; name: string }

export async function runSpeechPackBoot(_deps: {
  startSpeechPack: () => void
  registerIpc: () => void
  yieldBeforeBootWindow: () => Promise<void>
  createWindow: () => void
  exclusive: () => boolean
  onExclusiveError: (error: unknown) => void
  trace: SpeechBootEvent[]
}): Promise<void> {
  return
}

export function speechBootTraceAllowsWindow(_trace: readonly SpeechBootEvent[]): boolean {
  return true
}
