/**
 * Read-only macOS accessibility walk of the front meeting window.
 * osascript -l JavaScript. No clicks, no typing, no attribute writes.
 * Prints one JSON object. On any failure the reason is a fixed code, never UI text.
 *
 * osascript invokes the entry function once. A second call at the bottom walks the window twice.
 * A container of at most NAME_POOL children is bulk-read and ranked. A wider one (up to WIDE_MAX)
 * is ranked from one name read and one description read, then only the top children are opened.
 * Anything larger is indexed a few nodes at a time. Apple Events stop at MAX_EVENTS so the walk
 * stays inside the helper timeout. Caps: 32 nodes, depth 6, 40 events.
 * Real AX walk time on this machine: UNKNOWN (no UI automation).
 */
var MAX_DEPTH = 6
var MAX_NODES = 32
var MAX_CHILDREN = 8
var DEEP_CHILDREN = 4
var NAME_POOL = 40
var WIDE_MAX = 80
var MAX_EVENTS = 40

function run() {
  try {
    return JSON.stringify(collect())
  } catch (err) {
    return JSON.stringify({ ok: false, reason: 'unavailable' })
  }
}

function collect() {
  var system = Application('System Events')
  var specs = [
    { process: 'zoom.us', app: 'zoom', browser: false },
    { process: 'Zoom', app: 'zoom', browser: false },
    { process: 'Microsoft Teams', app: 'teams', browser: false },
    { process: 'Teams', app: 'teams', browser: false },
    { process: 'Google Chrome', app: 'meet', browser: true },
    { process: 'Microsoft Edge', app: 'meet', browser: true },
    { process: 'Brave Browser', app: 'meet', browser: true },
    { process: 'Arc', app: 'meet', browser: true },
    { process: 'Safari', app: 'meet', browser: true }
  ]
  var best = null
  var bestScore = 0
  for (var i = 0; i < specs.length; i++) {
    var spec = specs[i]
    var proc = processNamed(system, spec.process)
    if (!proc) continue
    var title = windowTitle(proc)
    var front = false
    try {
      front = proc.frontmost() === true
    } catch (err) {
      front = false
    }
    var score = candidateScore(title, front, spec.browser)
    if (score > bestScore) {
      bestScore = score
      best = { spec: spec, proc: proc, title: title }
    }
  }
  if (!best) return { ok: true, found: false }
  var budget = { n: 0, ev: 0 }
  var nodes = []
  try {
    walkContainer(best.proc.windows[0], 0, nodes, budget)
  } catch (err) {
    nodes = []
  }
  return { ok: true, found: true, app: best.spec.app, title: String(best.title || '').slice(0, 200), nodes: nodes }
}

function processNamed(system, name) {
  try {
    var proc = system.processes.byName(name)
    if (!proc.exists()) return null
    return proc
  } catch (err) {
    return null
  }
}

function windowTitle(proc) {
  try {
    var win = proc.windows[0]
    return String(win.title() || win.name() || '')
  } catch (err) {
    return ''
  }
}

function browserMeeting(title) {
  return (
    /\bZoom\b/.test(title) ||
    /\bMicrosoft Teams\b|\bTeams Meeting\b/.test(title) ||
    /\bGoogle Meet\b|\bMeet\s[-–—]/.test(title) ||
    /meet\.google\.com/.test(title)
  )
}

function candidateScore(title, frontmost, browser) {
  var text = String(title || '').trim()
  if (browser) {
    if (!browserMeeting(text)) return 0
    return frontmost ? 3 : 2
  }
  var shell = /^(Zoom|Zoom Workplace|Zoom\.us|Microsoft Teams|Teams)$/i.test(text)
  if (shell || text.length === 0) return frontmost ? 1 : 0
  return frontmost ? 3 : 2
}

function asList(value) {
  if (value === null || value === undefined) return []
  if (typeof value === 'string' || typeof value === 'number') return [String(value)]
  try {
    return Array.prototype.slice.call(value)
  } catch (err) {
    return []
  }
}

function interesting(name, description) {
  var blob = String(name || '') + ' ' + String(description || '')
  if (/caption|subtitle|transcript|participant|attendee|\bpeople\b|speaking|talking/i.test(blob)) return 2
  if (String(name || '').trim()) return 1
  return 0
}

function rankEntries(entries) {
  var copy = []
  var list = entries || []
  for (var i = 0; i < list.length; i++) copy.push(list[i])
  copy.sort(function (a, b) {
    var diff = interesting(b.name, b.description) - interesting(a.name, a.description)
    if (diff) return diff
    return a.index - b.index
  })
  return copy
}

function isLeaf(role) {
  return /^(AXStaticText|AXButton|AXImage|AXCheckBox|AXMenuItem|AXRadioButton|AXPopUpButton)$/.test(role)
}

/** Groups first, then leaves. A Mute button must not take the slot of the tile that holds the name. */
function preferGroups(entries, fanout) {
  var groups = []
  var leaves = []
  var list = entries || []
  var keep = fanout > 0 ? fanout : 0
  for (var i = 0; i < list.length; i++) {
    if (isLeaf(String((list[i] && list[i].role) || ''))) leaves.push(list[i])
    else groups.push(list[i])
  }
  var picked = []
  for (var g = 0; g < groups.length && picked.length < keep; g++) picked.push(groups[g])
  for (var n = 0; n < leaves.length && picked.length < keep; n++) picked.push(leaves[n])
  return picked
}

function charge(budget) {
  if (budget.ev >= MAX_EVENTS) return false
  budget.ev += 1
  return true
}

function walkContainer(el, depth, out, budget) {
  if (!el || depth > MAX_DEPTH || budget.n >= MAX_NODES || budget.ev >= MAX_EVENTS) return
  var total = 0
  if (!charge(budget)) return
  try {
    total = Number(el.uiElements.count()) || 0
  } catch (err) {
    walkIndexed(el, depth, out, budget, MAX_CHILDREN)
    return
  }
  if (total < 1) return
  if (total > NAME_POOL) {
    var wideNames = null
    var wideDescriptions = []
    var wideRoles = []
    if (total <= WIDE_MAX && budget.ev + 3 <= MAX_EVENTS) {
      if (charge(budget)) {
        try {
          wideNames = asList(el.uiElements.name())
        } catch (err) {
          wideNames = null
        }
      }
      if (wideNames && wideNames.length && charge(budget)) {
        try {
          wideDescriptions = asList(el.uiElements.description())
        } catch (err) {
          wideDescriptions = []
        }
      }
      if (wideNames && wideNames.length && charge(budget)) {
        try {
          wideRoles = asList(el.uiElements.role())
        } catch (err) {
          wideRoles = []
        }
      }
    }
    if (wideNames && wideNames.length) {
      var listed = []
      var pool = Math.min(wideNames.length, WIDE_MAX)
      for (var w = 0; w < pool; w++) {
        listed.push({
          index: w,
          name: wideNames[w],
          description: wideDescriptions[w] || '',
          role: wideRoles[w] || ''
        })
      }
      var wideKeep = depth < 2 ? MAX_CHILDREN : DEEP_CHILDREN
      var rankedWide = preferGroups(rankEntries(listed), wideKeep)
      for (var r = 0; r < rankedWide.length; r++) {
        if (budget.n >= MAX_NODES) break
        var pickedWide = rankedWide[r]
        var wideRole = String(pickedWide.role || '')
        var wideChild = null
        if (!isLeaf(wideRole) && budget.ev < MAX_EVENTS && charge(budget)) {
          try {
            wideChild = el.uiElements[pickedWide.index]
          } catch (err) {
            wideChild = null
          }
        }
        remember(pickedWide.name, wideRole, pickedWide.description, wideChild, depth, out, budget)
      }
      return
    }
    walkIndexed(el, depth, out, budget, MAX_CHILDREN)
    return
  }
  if (budget.ev + 3 > MAX_EVENTS) {
    walkIndexed(el, depth, out, budget, MAX_CHILDREN)
    return
  }
  var nameList = []
  var roleList = []
  var descriptionList = []
  var listedOk = false
  if (charge(budget) && charge(budget) && charge(budget)) {
    try {
      nameList = asList(el.uiElements.name())
      roleList = asList(el.uiElements.role())
      descriptionList = asList(el.uiElements.description())
      listedOk = true
    } catch (err) {
      listedOk = false
    }
  }
  if (!listedOk) {
    walkIndexed(el, depth, out, budget, MAX_CHILDREN)
    return
  }
  var entries = []
  var smallPool = Math.min(total, NAME_POOL)
  for (var i = 0; i < smallPool; i++) {
    entries.push({ index: i, name: nameList[i], description: descriptionList[i], role: roleList[i] })
  }
  var fanout = depth < 2 ? MAX_CHILDREN : DEEP_CHILDREN
  var ranked = preferGroups(rankEntries(entries), fanout)
  for (var p = 0; p < ranked.length; p++) {
    if (budget.n >= MAX_NODES) break
    var item = ranked[p]
    var index = item.index
    var roleText = String(item.role || '')
    var child = null
    if (!isLeaf(roleText) && budget.ev < MAX_EVENTS && charge(budget)) {
      try {
        child = el.uiElements[index]
      } catch (err) {
        child = null
      }
    }
    remember(item.name, roleText, item.description, child, depth, out, budget)
  }
}

function childAt(el, index, budget) {
  if (!charge(budget)) return null
  try {
    return el.uiElements[index]
  } catch (err) {
    return null
  }
}

/** A few children by index. Ranked before any of them is opened, so chrome cannot eat the budget. */
function walkIndexed(el, depth, out, budget, fanout) {
  if (!el || budget.n >= MAX_NODES || budget.ev >= MAX_EVENTS) return
  var limit = fanout > MAX_CHILDREN ? MAX_CHILDREN : fanout
  var found = []
  for (var i = 0; i < limit; i++) {
    if (budget.n >= MAX_NODES || budget.ev >= MAX_EVENTS) break
    var child = childAt(el, i, budget)
    if (!child) continue
    var name = ''
    var role = ''
    var description = ''
    if (charge(budget)) {
      try {
        name = String(child.name() || '')
      } catch (err) {
        name = ''
      }
    }
    if (charge(budget)) {
      try {
        role = String(child.role() || '')
      } catch (err) {
        role = ''
      }
    }
    if (charge(budget)) {
      try {
        description = String(child.description() || '')
      } catch (err) {
        description = ''
      }
    }
    found.push({ index: i, child: child, name: name, role: role, description: description })
  }
  var ranked = preferGroups(rankEntries(found), limit)
  for (var r = 0; r < ranked.length; r++) {
    if (budget.n >= MAX_NODES) return
    var picked = ranked[r]
    remember(picked.name, picked.role, picked.description, picked.child, depth, out, budget)
  }
}

function remember(name, role, description, child, depth, out, budget) {
  if (budget.n >= MAX_NODES) return
  budget.n += 1
  var roleText = String(role || '')
  var node = { role: roleText }
  var nm = String(name || '')
  var ds = String(description || '')
  if (nm) node.name = nm.slice(0, 200)
  if (ds) node.description = ds.slice(0, 200)
  if (child && !isLeaf(roleText) && depth < MAX_DEPTH && budget.n < MAX_NODES && budget.ev < MAX_EVENTS) {
    var children = []
    walkContainer(child, depth + 1, children, budget)
    if (children.length) node.children = children
  }
  if (node.name || node.description || (node.children && node.children.length)) out.push(node)
}
