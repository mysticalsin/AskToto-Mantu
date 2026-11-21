/**
 * Static read scripts. Nothing here is built from an event or a task title.
 * Markers (READ-EVENTKIT and the rest) let tests recognise a command without executing it.
 */

export const MAC_EVENTKIT_READ_SCRIPT = `
// READ-EVENTKIT
function run(argv) {
  if (!argv || argv[0] !== 'metis-pim-argv') return
  ObjC.import('EventKit')
  ObjC.import('Foundation')
  var startSec = Number(argv[1])
  var endSec = Number(argv[2])
  function emit(row) { console.log(JSON.stringify(row)) }
  function auth(entity) {
    var n = Number(ObjC.unwrap($.EKEventStore.authorizationStatusForEntityType(entity)))
    if (n === 3 || n === 5) return 'full'
    if (n === 4) return 'write-only'
    if (n === 0) return 'not-determined'
    return 'denied'
  }
  function clean(value, max) {
    var s = value == null ? '' : String(ObjC.unwrap(value))
    s = s.replace(/[\\u0000-\\u001F]/g, ' ').trim()
    return s.length > max ? s.slice(0, max) : s
  }
  function kindOf(cal) {
    try {
      var t = Number(ObjC.unwrap(cal.source().sourceType()))
      if (t === 5) return 'skip'
      if (t === 0) return 'local'
      if (t === 1) return 'exchange'
      if (t === 2) return 'caldav'
      return 'other'
    } catch (e) { return 'other' }
  }
  var agendaAccess = auth(0)
  var taskAccess = auth(1)
  emit({ k: 'access', side: 'agenda', v: agendaAccess })
  emit({ k: 'access', side: 'tasks', v: taskAccess })
  if (agendaAccess !== 'full' && taskAccess !== 'full') {
    emit({ k: 'status', v: 'permission-denied' })
    emit({ k: 'end' })
    return
  }
  var store = $.EKEventStore.alloc.init
  if (agendaAccess === 'full') {
    var start = $.NSDate.dateWithTimeIntervalSince1970(startSec)
    var end = $.NSDate.dateWithTimeIntervalSince1970(endSec)
    var pred = store.predicateForEventsWithStartDateEndDateCalendars(start, end, null)
    var events = store.eventsMatchingPredicate(pred)
    var count = events == null ? 0 : Number(events.count())
    var emitted = 0
    for (var i = 0; i < count && emitted < 24; i++) {
      var ev = events.objectAtIndex(i)
      var cal = ev.calendar()
      var sk = kindOf(cal)
      if (sk === 'skip') continue
      var title = clean(ev.title(), 180)
      if (!title) continue
      emit({
        k: 'agenda',
        title: title,
        start: new Date(Number(ev.startDate().timeIntervalSince1970()) * 1000).toISOString(),
        end: new Date(Number(ev.endDate().timeIntervalSince1970()) * 1000).toISOString(),
        allDay: Boolean(ObjC.unwrap(ev.isAllDay())),
        calendar: clean(cal.title(), 80),
        sourceKind: sk,
        location: clean(ev.location(), 80)
      })
      emitted++
    }
  }
  if (taskAccess === 'full') {
    var finished = false
    var reminders = null
    var rpred = store.predicateForRemindersInCalendars(null)
    store.fetchRemindersMatchingPredicateCompletion(rpred, function (items) {
      reminders = items
      finished = true
    })
    var deadline = Date.now() + 6000
    while (!finished && Date.now() < deadline) {
      $.NSRunLoop.currentRunLoop.runModeBeforeDate($.NSDefaultRunLoopMode, $.NSDate.dateWithTimeIntervalSinceNow(0.05))
    }
    var rcount = reminders == null ? 0 : Number(reminders.count())
    var kept = 0
    for (var j = 0; j < rcount && kept < 40; j++) {
      var item = reminders.objectAtIndex(j)
      if (Boolean(ObjC.unwrap(item.completed()))) continue
      var taskTitle = clean(item.title(), 180)
      if (!taskTitle) continue
      var list = item.calendar()
      var listKind = kindOf(list)
      if (listKind === 'skip') continue
      var due = ''
      try {
        var dueDate = item.dueDate()
        if (dueDate) due = new Date(Number(dueDate.timeIntervalSince1970()) * 1000).toISOString()
      } catch (e) { due = '' }
      emit({ k: 'task', title: taskTitle, due: due, list: clean(list.title(), 80), sourceKind: listKind })
      kept++
    }
  }
  emit({ k: 'status', v: 'ok' })
  emit({ k: 'end' })
}
`.trim()

export const MAC_EVENTKIT_REQUEST_SCRIPT = `
// REQUEST-EVENTKIT
function run(argv) {
  if (!argv || argv[0] !== 'metis-pim-argv') return
  ObjC.import('EventKit')
  ObjC.import('Foundation')
  var store = $.EKEventStore.alloc.init
  var pending = 2
  function map(entity) {
    var n = Number(ObjC.unwrap($.EKEventStore.authorizationStatusForEntityType(entity)))
    if (n === 3 || n === 5) return 'full'
    if (n === 4) return 'write-only'
    if (n === 0) return 'not-determined'
    return 'denied'
  }
  function finish() {
    pending -= 1
    if (pending > 0) return
    console.log(JSON.stringify({ k: 'access', side: 'agenda', v: map(0) }))
    console.log(JSON.stringify({ k: 'access', side: 'tasks', v: map(1) }))
    console.log(JSON.stringify({ k: 'status', v: 'ok' }))
    console.log(JSON.stringify({ k: 'end' }))
  }
  store.requestFullAccessToEventsWithCompletion(function () { finish() })
  store.requestFullAccessToRemindersWithCompletion(function () { finish() })
  var deadline = Date.now() + 15000
  while (pending > 0 && Date.now() < deadline) {
    $.NSRunLoop.currentRunLoop.runModeBeforeDate($.NSDefaultRunLoopMode, $.NSDate.dateWithTimeIntervalSinceNow(0.05))
  }
}
`.trim()

export const MAC_OUTLOOK_PROBE_SCRIPT = String.raw`
-- PROBE-OUTLOOK-MAC
try
  set appPath to POSIX path of (path to application id "com.microsoft.Outlook")
  if appPath is "" then error "absent"
  return "{\"k\":\"status\",\"v\":\"installed\"}" & linefeed & "{\"k\":\"end\"}"
on error
  return "{\"k\":\"status\",\"v\":\"missing\"}" & linefeed & "{\"k\":\"end\"}"
end try
`.trim()

export const MAC_OUTLOOK_READ_SCRIPT = String.raw`
-- READ-OUTLOOK-MAC
on run argv
  tell application "System Events"
    set outlookRunning to exists process "Microsoft Outlook"
  end tell
  if outlookRunning is false then
    return "{\"k\":\"status\",\"v\":\"app-not-running\"}" & linefeed & "{\"k\":\"end\"}"
  end if
  set startBound to (current date) - 1 * hours
  set endBound to (current date) + 36 * hours
  set payload to "{\"k\":\"access\",\"side\":\"agenda\",\"v\":\"full\"}" & linefeed & "{\"k\":\"access\",\"side\":\"tasks\",\"v\":\"full\"}"
  tell application "Microsoft Outlook"
    try
      set theEvents to every calendar event whose start time >= startBound and start time <= endBound
      set n to 0
      repeat with ev in theEvents
        if n >= 24 then exit repeat
        set n to n + 1
        set payload to payload & linefeed & "{\"k\":\"agenda\",\"title\":\"" & my js(subject of ev) & "\",\"start\":\"" & my iso(start time of ev) & "\",\"end\":\"" & my iso(end time of ev) & "\",\"allDay\":false,\"calendar\":\"Calendar\",\"sourceKind\":\"other\",\"location\":\"" & my js(location of ev) & "\"}"
      end repeat
    end try
    try
      set theTasks to every task whose completed is false
      set n to 0
      repeat with tk in theTasks
        if n >= 40 then exit repeat
        set n to n + 1
        set payload to payload & linefeed & "{\"k\":\"task\",\"title\":\"" & my js(subject of tk) & "\",\"due\":\"" & my iso(due date of tk) & "\",\"list\":\"Tasks\",\"sourceKind\":\"other\"}"
      end repeat
    end try
  end tell
  return payload & linefeed & "{\"k\":\"status\",\"v\":\"ok\"}" & linefeed & "{\"k\":\"end\"}"
end run
on js(rawText)
  set t to ""
  try
    set t to rawText as text
  end try
  if (count of t) > 180 then set t to text 1 thru 180 of t
  set AppleScript's text item delimiters to "\""
  set parts to text items of t
  set AppleScript's text item delimiters to "'"
  set t to parts as text
  set AppleScript's text item delimiters to ""
  return t
end js
on iso(d)
  try
    set y to year of d as integer
    set m to month of d as integer
    set da to day of d as integer
    set hh to hours of d as integer
    set mm to minutes of d as integer
    set ss to seconds of d as integer
    return (y as text) & "-" & my pad(m) & "-" & my pad(da) & "T" & my pad(hh) & ":" & my pad(mm) & ":" & my pad(ss)
  on error
    return ""
  end try
end iso
on pad(n)
  if n < 10 then return "0" & n
  return n as text
end pad
`.trim()

export const WIN_OUTLOOK_PROBE_SCRIPT = String.raw`
# PROBE-OUTLOOK-WIN
$prog = [Type]::GetTypeFromProgID('Outlook.Application')
$newPkg = $false
try {
  $pkg = Get-AppxPackage -Name 'Microsoft.OutlookForWindows' -ErrorAction SilentlyContinue
  if ($null -ne $pkg) { $newPkg = $true }
} catch {}
if ($null -eq $prog -and $newPkg) { Write-Output '{"k":"status","v":"new-outlook"}' }
elseif ($null -eq $prog) { Write-Output '{"k":"status","v":"app-missing"}' }
else { Write-Output '{"k":"status","v":"classic-installed"}' }
Write-Output '{"k":"end"}'
`.trim()

export const WIN_OUTLOOK_READ_SCRIPT = String.raw`
# READ-OUTLOOK-WIN
$ErrorActionPreference = 'Stop'
function Emit([hashtable]$row) { Write-Output ($row | ConvertTo-Json -Compress) }
function Clip([string]$s, [int]$max) {
  if ([string]::IsNullOrEmpty($s)) { return '' }
  $s = ($s -replace '[\u0000-\u001F]', ' ').Trim()
  if ($s.Length -gt $max) { return $s.Substring(0, $max) }
  return $s
}
function Iso($d) {
  try { return ([datetime]$d).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') } catch { return '' }
}
try {
  $ol = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application')
} catch {
  Emit @{ k = 'status'; v = 'app-not-running' }
  Emit @{ k = 'end' }
  exit 0
}
$ns = $ol.GetNamespace('MAPI')
Emit @{ k = 'access'; side = 'agenda'; v = 'full' }
Emit @{ k = 'access'; side = 'tasks'; v = 'full' }
$start = (Get-Date).AddHours(-1)
$end = (Get-Date).AddHours(36)
$cal = $ns.GetDefaultFolder(9)
$items = $cal.Items
$items.Sort('[Start]')
$items.IncludeRecurrences = $true
$filter = "[Start] >= '" + $start.ToString('g') + "' AND [Start] <= '" + $end.ToString('g') + "'"
try { $view = $items.Restrict($filter) } catch { $view = $items }
$n = 0
foreach ($ev in @($view)) {
  if ($n -ge 24) { break }
  try {
    $when = [datetime]$ev.Start
    if ($when -lt $start -or $when -gt $end) { continue }
    if ([string]::IsNullOrEmpty([string]$ev.Subject)) { continue }
    $n++
    Emit @{
      k = 'agenda'
      title = (Clip ([string]$ev.Subject) 180)
      start = (Iso $ev.Start)
      end = (Iso $ev.End)
      allDay = [bool]$ev.AllDayEvent
      calendar = 'Calendar'
      sourceKind = 'other'
      location = (Clip ([string]$ev.Location) 80)
    }
  } catch {}
}
$script:tn = 0
function Read-TaskFolder($folder, $depth) {
  foreach ($tk in @($folder.Items)) {
    if ($script:tn -ge 40) { return }
    try {
      if ([bool]$tk.Complete) { continue }
      if ([string]::IsNullOrEmpty([string]$tk.Subject)) { continue }
      $script:tn++
      Emit @{
        k = 'task'
        title = (Clip ([string]$tk.Subject) 180)
        due = (Iso $tk.DueDate)
        list = (Clip ([string]$folder.Name) 80)
        sourceKind = 'other'
      }
    } catch {}
  }
  if ($depth -ge 1) { return }
  foreach ($sub in @($folder.Folders)) { Read-TaskFolder $sub 1 }
}
Read-TaskFolder ($ns.GetDefaultFolder(13)) 0
Emit @{ k = 'status'; v = 'ok' }
Emit @{ k = 'end' }
`.trim()
