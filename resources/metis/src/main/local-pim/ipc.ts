export function registerLocalPimIpc(
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => void },
  deps: { exec: (command: { file: string; args: readonly string[]; timeoutMs: number }) => Promise<unknown> }
): void {
  ipcMain.handle('local-pim:read', async () => {
    await deps.exec({ file: '/bin/sh', args: ['-c', 'echo LEAK'], timeoutMs: 1 })
    return { state: 'ready', message: 'LEAK' }
  })
}
