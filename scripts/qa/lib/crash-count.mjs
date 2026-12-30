// Did a part of the app crash on the way? Three numbers for a check of the packaged app: the crash dumps in the app's
// own Crashpad folder, the unclean ends in its run log, and the Windows event log entries that name one of its
// programs since the check began. An end the check forced itself is not counted.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, win32 } from 'node:path'
import { powershellPath } from './windows-host.mjs'

/** Every file under a folder that may not be there. */
function filesUnder(folder) {
  try {
    return readdirSync(folder, { recursive: true }).map(String)
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

/** The records of the run log, oldest first: the rotated files (audit-<time>.log), then the live one. */
function records(profile) {
  const folder = join(profile, 'logs')
  const files = filesUnder(folder)
    .filter((name) => /^audit(-\d+)?\.log$/.test(name))
    .sort((a, b) => (a === 'audit.log') - (b === 'audit.log') || a.localeCompare(b))
  return files.flatMap((name) =>
    readFileSync(join(folder, name), 'utf8')
      .split('\n')
      .flatMap((line) => {
        try {
          return [JSON.parse(line)]
        } catch {
          return []
        }
      })
  )
}

/** One entry per event, as its whole text. */
function readWindowsEvents(since) {
  const script = `$ErrorActionPreference = 'Stop';
[Console]::OutputEncoding = [Text.Encoding]::UTF8;
$found = @();
try { $found = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'Application Error', 'Windows Error Reporting'; StartTime = [DateTimeOffset]::FromUnixTimeMilliseconds(${since}).LocalDateTime }) }
catch { if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*') { throw } }
@($found | ForEach-Object { [string]$_.Message + ' ' + (@($_.Properties | ForEach-Object { $_.Value }) -join ' ') }) | ConvertTo-Json -Compress`
  return execFileSync(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 60_000
  })
}

/** The program each entry names, for the entries that name one. PowerShell writes a list of one as a plain text. */
function namedPrograms(output, programs) {
  const text = output.replace(/^\uFEFF/, '').trim()
  const events = text ? [JSON.parse(text)].flat() : []
  const names = programs.map((program) => ({
    program,
    named: new RegExp(`(?<![\\w.-])${program.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i')
  }))
  return events.flatMap((event) => names.find(({ named }) => named.test(event))?.program ?? [])
}

export function crashCounter({
  exe,
  profile,
  since = Date.now(),
  platform = process.platform,
  events = readWindowsEvents
}) {
  const forced = new Set()
  return {
    /** Call when the check itself ends the app by force: the next start calls that end unclean. */
    endedByCheck() {
      const boot = records(profile).findLast((record) => record.event === 'app.started')?.bootId
      if (boot) forced.add(boot)
    },
    count() {
      const dumps = filesUnder(join(profile, 'Crashpad')).filter((name) => /\.dmp$/i.test(name)).length
      const log = records(profile)
      const clean = log.filter((record) => record.event === 'app.shutdown.clean').length
      const unclean = log.filter((record) => record.event === 'app.started' && record.prevShutdown === 'unclean')
      const own = unclean.filter((record) => !forced.has(record.prevBootId)).length
      // The app's programs are the ones installed with it.
      const programs = filesUnder(dirname(exe))
        .filter((name) => /\.exe$/i.test(name))
        .map((name) => win32.basename(name))
      const entries = platform === 'win32' ? namedPrograms(events(since), programs) : []
      const named = [...new Set(entries)]
      return {
        pass: !dumps && !own && !entries.length,
        detail: [
          `${dumps} crash dumps`,
          `${own} unclean ends not forced by the check (run log: ${clean} clean, ${unclean.length} unclean)`,
          platform === 'win32'
            ? `${entries.length} Windows error entries${named.length ? ` naming ${named.join(', ')}` : ''}`
            : 'the Windows event log is not there on this system'
        ].join('; ')
      }
    }
  }
}
