/** Parse the lean checker command line. Accepts --post-sign on Windows signed builds only. */
export function parseLeanCheckerArgs(args) {
  const [target, resourcesArg, ...options] = args
  let arch
  let executableName = 'Metis.exe'
  let executableProvided = false
  let postSign = false
  for (const item of options) {
    if (item.startsWith('--arch=') && arch === undefined) arch = item.slice('--arch='.length)
    else if (item.startsWith('--executable=') && !executableProvided) {
      executableName = item.slice('--executable='.length)
      executableProvided = true
    } else if (item === '--post-sign' && target === 'win' && !postSign) {
      postSign = true
    } else throw new Error(`Unknown or duplicate option: ${item}`)
  }
  if (!['mac', 'win'].includes(target) || !resourcesArg || !['arm64', 'x64'].includes(arch)) {
    throw new Error(
      'Usage: node scripts/check-lean-package.mjs <mac|win> <resources-directory> --arch=<arm64|x64> [--executable=Metis.exe] [--post-sign]'
    )
  }
  const platform = target === 'mac' ? 'darwin' : 'win32'
  if (platform === 'win32' && arch !== 'x64') throw new Error('Lean Windows packages support x64 only')
  if (executableName !== 'Metis.exe') throw new Error(`Unexpected Windows executable identity: ${executableName}`)
  return { target, resourcesArg, arch, executableName, platform, ...(postSign ? { postSign: true } : {}) }
}

/**
 * Signed Windows builds run signtool on extraResources .exe files inside doPack before afterPack.
 * signtool rewrites .exe files only (WinPackager.shouldSignFile), so .node addons stay byte-verified.
 */
export function shouldVerifyStagedPayloadBytes(relativePath, { platform, postSign = false }) {
  return !(postSign && platform === 'win32' && relativePath.endsWith('.exe'))
}
