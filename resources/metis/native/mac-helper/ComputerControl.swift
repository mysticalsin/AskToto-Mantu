// ComputerControl.swift — the Métis-owned Accessibility helper for computer control (G38, D-20 option B).
//
// Compiled together with main.swift into metis-mac-helper (scripts/build-mac-helper.mjs, Tests/run-helper-tests.sh);
// main.swift only dispatches `ax-control` here. Every symbol is prefixed `cc` / `Cc` so it can never collide with the
// dictation insertion helpers (G23) that share the binary.
//
//   ax-control        Long-running, one per owner session. Reads ONE JSON request per stdin line and answers with ONE
//                     JSON line on stdout (strictly in order). It exits when stdin closes or its parent dies. It is
//                     never started by, and never shares a process with, anything in the meeting-capture path.
//
//   {"v":1,"id":I,"op":"hello"}
//        -> {"v":1,"id":I,"op":"hello","status":"ok","trusted":bool,"secureInput":bool}   (never prompts)
//   {"v":1,"id":I,"op":"snapshot","bundleId":B,"pid":P}
//        Walks a bounded tree of the frontmost window of the application the owner granted (B/P must be the
//        frontmost app). Replies with the elements, each carrying an OPAQUE random token. A snapshot invalidates every
//        earlier token. Tokens are held only in this process: an Accessibility reference never leaves it.
//   {"v":1,"id":I,"op":"act","pid":P,"processStartMs":S,"windowId":W,"revision":R,"token":T,"action":A[,"value":V]}
//        action is press | focus | set-value | select, one per call. The helper re-checks the whole binding (token,
//        pid, process start, window id, snapshot revision, window still present, element still in that window, same
//        role, enabled, not secure, action supported) and refuses with a typed reason before touching anything. After
//        an attempted act it reads the element back and invalidates every token, so the next act needs a fresh look.
//   {"v":1,"id":I,"op":"release"}   Forgets every token. Always answers ok.
//
// Privacy: the value of a secure field is never read (not even to hash it), and while secure keyboard input is on no
// value is read at all and set-value is refused. Application text (labels, values) is clipped and only ever sent to
// the parent on stdout; it is never written to stderr or logged here.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CryptoKit
import Darwin

let ccProtocolVersion = 1
let ccMaxRequestBytes = 65_536
let ccMaxNodes = 300
let ccMaxDepth = 12
let ccMaxLabelUnits = 120
let ccMaxValueUnits = 200
let ccMaxSetValueUnits = 4_000
let ccSnapshotBudgetSeconds: TimeInterval = 2.5
let ccSettleSeconds: TimeInterval = 0.6

/// Applications this helper never drives, whatever the grant says: Métis itself, credential or security prompts,
/// password managers, script and automation tools, and every terminal (`axTerminalBundleIds`, main.swift, is shared
/// rather than copied; `ccDenied` unions it in at call time). The TypeScript list in computer-control.ts must match
/// this set plus `axTerminalBundleIds`; computer-control.parity.test.ts pins that.
let ccDeniedBundlePrefixes: [String] = ["com.mantu.asktoto"]
let ccDeniedBundleIds: Set<String> = [
    "com.apple.keychainaccess",
    "com.apple.SecurityAgent",
    "com.apple.loginwindow",
    "com.apple.Passwords",
    "com.apple.systempreferences",
    "com.1password.1password",
    "com.agilebits.onepassword7",
    "com.agilebits.onepassword-osx",
    "com.agilebits.onepassword4",
    "com.bitwarden.desktop",
    "com.dashlane.Dashlane",
    "com.dashlane.dashlanephonefinal",
    "com.lastpass.LastPass",
    "com.lastpass.lastpassmacdesktop",
    "org.keepassxc.keepassxc",
    "io.enpass.mac",
    "com.apple.ScriptEditor2",
    "com.apple.Automator",
    "com.apple.ActivityMonitor"
]
let ccTextRoles: Set<String> = [kAXTextFieldRole as String, kAXTextAreaRole as String, kAXComboBoxRole as String]
let ccValueRoles: Set<String> = [
    kAXTextFieldRole as String, kAXTextAreaRole as String, kAXComboBoxRole as String, kAXCheckBoxRole as String,
    kAXRadioButtonRole as String, kAXPopUpButtonRole as String, kAXSliderRole as String
]
let ccSecretHints = ["password", "passcode", "senha", "contraseña", "mot de passe", "passwort"]

// MARK: - wire shapes

struct CcRequest: Decodable {
    let v: Int?
    let id: String?
    let op: String?
    let bundleId: String?
    let pid: Int32?
    let processStartMs: Int64?
    let windowId: String?
    let revision: Int?
    let token: String?
    let action: String?
    let value: String?
}

struct CcNodeOut: Encodable {
    let token: String
    let parent: Int?
    let role: String
    let subrole: String?
    let label: String?
    let value: String?
    let enabled: Bool
    let focused: Bool
    let secure: Bool
    let frame: [Double]
    let actions: [String]
}

struct CcReadbackOut: Encodable {
    let exists: Bool
    let enabled: Bool
    let focused: Bool
    let selected: Bool?
    let valueHash: String?
    let valueLength: Int?
    let stateChanged: Bool
}

struct CcResponse: Encodable {
    let v: Int
    let id: String
    let op: String
    /// ok | refused | failed
    let status: String
    let reason: String?
    var trusted: Bool?
    var secureInput: Bool?
    var pid: Int32?
    var bundleId: String?
    var processStartMs: Int64?
    var windowId: String?
    var revision: Int?
    var truncated: Bool?
    var nodes: [CcNodeOut]?
    var attempted: Bool?
    var readback: CcReadbackOut?
}

func ccResponse(_ id: String, _ op: String, _ status: String, reason: String? = nil) -> CcResponse {
    CcResponse(v: ccProtocolVersion, id: id, op: op, status: status, reason: reason)
}

func ccRefused(_ id: String, _ op: String, _ reason: String) -> CcResponse {
    ccResponse(id, op, "refused", reason: reason)
}

func ccEmit(_ response: CcResponse) {
    guard let encoded = try? JSONEncoder().encode(response) else { return }
    var line = encoded
    line.append(0x0A)
    FileHandle.standardOutput.write(line)
}

// MARK: - small helpers

func ccSha256Hex(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}

func ccValidId(_ text: String?) -> Bool {
    guard let text, !text.isEmpty, text.utf8.count <= 64 else { return false }
    return text.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x41 && $0 <= 0x5A) || ($0 >= 0x61 && $0 <= 0x7A) || $0 == 0x5F || $0 == 0x2E || $0 == 0x3A || $0 == 0x2D }
}

func ccIsHex(_ text: String?, count: Int) -> Bool {
    guard let text, text.utf8.count == count else { return false }
    return text.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) }
}

func ccValidBundleId(_ text: String?) -> Bool {
    guard let text, !text.isEmpty, text.utf8.count <= 160 else { return false }
    return text.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x41 && $0 <= 0x5A) || ($0 >= 0x61 && $0 <= 0x7A) || $0 == 0x2E || $0 == 0x2D || $0 == 0x5F }
}

/// Clips to at most `units` UTF-16 units on a scalar boundary, drops control and bidi-override characters and folds
/// line breaks and tabs into one space, so a label can never smuggle a line or a layout trick into a card.
func ccClean(_ text: String, _ units: Int) -> String {
    var out = String.UnicodeScalarView()
    var used = 0
    var lastSpace = true
    for scalar in text.unicodeScalars {
        let v = scalar.value
        var piece = scalar
        switch v {
        case 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x85, 0x2028, 0x2029, 0x20:
            if lastSpace { continue }
            piece = " "
            lastSpace = true
        case 0x00...0x1F, 0x7F...0x9F, 0x200E, 0x200F, 0x202A...0x202E, 0x2066...0x2069:
            continue
        default:
            lastSpace = false
        }
        let width = piece.utf16.count
        if used + width > units { break }
        out.append(piece)
        used += width
    }
    while let last = out.last, last == " " { out.removeLast() }
    return String(out)
}

func ccNewToken() -> String {
    let high = UInt64.random(in: UInt64.min ... UInt64.max)
    let low = UInt64.random(in: UInt64.min ... UInt64.max)
    return String(format: "%016llx%016llx", high, low)
}

func ccCopy(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success ? value : nil
}

func ccText(_ element: AXUIElement, _ attribute: String) -> String {
    (ccCopy(element, attribute) as? String) ?? ""
}

func ccBool(_ element: AXUIElement, _ attribute: String) -> Bool? {
    guard let raw = ccCopy(element, attribute), CFGetTypeID(raw) == CFBooleanGetTypeID() else { return nil }
    return CFBooleanGetValue((raw as! CFBoolean))
}

func ccSettable(_ element: AXUIElement, _ attribute: String) -> Bool {
    var settable: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(element, attribute as CFString, &settable) == .success && settable.boolValue
}

func ccActionNames(_ element: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(element, &names) == .success, let array = names as? [String] else { return [] }
    return array
}

func ccChildren(_ element: AXUIElement) -> [AXUIElement] {
    guard let raw = ccCopy(element, kAXChildrenAttribute as String) as? [AnyObject] else { return [] }
    return raw.compactMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
}

func ccFrame(_ element: AXUIElement) -> [Double] {
    var point = CGPoint.zero
    var size = CGSize.zero
    if let raw = ccCopy(element, kAXPositionAttribute as String), CFGetTypeID(raw) == AXValueGetTypeID() {
        _ = AXValueGetValue(raw as! AXValue, .cgPoint, &point)
    }
    if let raw = ccCopy(element, kAXSizeAttribute as String), CFGetTypeID(raw) == AXValueGetTypeID() {
        _ = AXValueGetValue(raw as! AXValue, .cgSize, &size)
    }
    return [Double(point.x), Double(point.y), Double(size.width), Double(size.height)].map {
        $0.isFinite ? ($0 * 10).rounded() / 10 : 0
    }
}

func ccIsSecure(role: String, subrole: String, roleDescription: String, hints: [String]) -> Bool {
    if subrole == (kAXSecureTextFieldSubrole as String) || subrole.localizedCaseInsensitiveContains("secure")
        || roleDescription.localizedCaseInsensitiveContains("secure") { return true }
    guard ccTextRoles.contains(role) else { return false }
    let joined = hints.joined(separator: " ").lowercased()
    return ccSecretHints.contains { joined.contains($0) }
}

/// The value as text, for the roles that carry one. Never called for a secure element.
func ccValueText(_ element: AXUIElement, role: String) -> String? {
    guard ccValueRoles.contains(role), let raw = ccCopy(element, kAXValueAttribute as String) else { return nil }
    if let text = raw as? String { return text }
    if let number = raw as? NSNumber { return number.stringValue }
    return nil
}

func ccDenied(_ bundleId: String) -> Bool {
    ccDeniedBundleIds.contains(bundleId) || axTerminalBundleIds.contains(bundleId) || ccDeniedBundlePrefixes.contains { bundleId.hasPrefix($0) }
}

func ccProcessStartMs(_ app: NSRunningApplication) -> Int64? {
    // A missing launch date is no process identity: never 0, which would let two unknown processes match.
    guard let date = app.launchDate else { return nil }
    let ms = Int64(date.timeIntervalSince1970 * 1000)
    return ms > 0 ? ms : nil
}

// MARK: - state

struct CcEntry {
    let element: AXUIElement
    let role: String
}

struct CcBinding {
    let pid: Int32
    let processStartMs: Int64
    let windowId: String
    let revision: Int
    let window: AXUIElement
    let bundleId: String
}

/// Touched only by the request thread. Tokens live here and nowhere else.
var ccRevision = 0
var ccBinding: CcBinding?
var ccTable: [String: CcEntry] = [:]

func ccForgetAll() {
    ccBinding = nil
    ccTable = [:]
}

// MARK: - snapshot

func ccSnapshot(_ request: CcRequest, id: String) -> CcResponse {
    // Every earlier token dies the moment a new look starts, even when this one is refused.
    ccForgetAll()
    guard ccValidBundleId(request.bundleId), let bundleId = request.bundleId, let pid = request.pid, pid > 0 else {
        return ccRefused(id, "snapshot", "invalid_request")
    }
    if ccDenied(bundleId) { return ccRefused(id, "snapshot", "denied_app") }
    guard AXIsProcessTrusted() else { return ccRefused(id, "snapshot", "permission") }
    guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier > 0 else {
        return ccRefused(id, "snapshot", "not_frontmost")
    }
    guard app.processIdentifier == pid else { return ccRefused(id, "snapshot", "not_frontmost") }
    guard app.bundleIdentifier == bundleId else { return ccRefused(id, "snapshot", "not_granted") }
    if app.processIdentifier == getpid() || app.processIdentifier == getppid() {
        return ccRefused(id, "snapshot", "denied_app")
    }
    guard let startMs = ccProcessStartMs(app) else { return ccRefused(id, "snapshot", "target_changed") }

    let appElement = AXUIElementCreateApplication(pid)
    _ = AXUIElementSetMessagingTimeout(appElement, 1.0)
    var windowRaw = ccCopy(appElement, kAXFocusedWindowAttribute as String)
    if windowRaw == nil || CFGetTypeID(windowRaw!) != AXUIElementGetTypeID() {
        windowRaw = ccCopy(appElement, kAXMainWindowAttribute as String)
    }
    guard let windowRaw, CFGetTypeID(windowRaw) == AXUIElementGetTypeID() else {
        return ccRefused(id, "snapshot", "no_window")
    }
    let window = windowRaw as! AXUIElement
    guard ccText(window, kAXRoleAttribute as String) == (kAXWindowRole as String) else {
        return ccRefused(id, "snapshot", "no_window")
    }

    let secureInput = IsSecureEventInputEnabled()
    let windowId = "w" + String(ccSha256Hex("\(pid)|\(startMs)|\(CFHash(window))").prefix(16))
    let deadline = Date().addingTimeInterval(ccSnapshotBudgetSeconds)
    var nodes: [CcNodeOut] = []
    var table: [String: CcEntry] = [:]
    var truncated = false
    var queue: [(element: AXUIElement, parent: Int?, depth: Int)] = [(window, nil, 0)]
    var head = 0
    while head < queue.count {
        let item = queue[head]
        head += 1
        if nodes.count >= ccMaxNodes || Date() > deadline {
            truncated = true
            break
        }
        let element = item.element
        let role = ccText(element, kAXRoleAttribute as String)
        if role.isEmpty { continue }
        let subrole = ccText(element, kAXSubroleAttribute as String)
        let roleDescription = ccText(element, kAXRoleDescriptionAttribute as String)
        let title = ccText(element, kAXTitleAttribute as String)
        let description = ccText(element, kAXDescriptionAttribute as String)
        let placeholder = ccText(element, kAXPlaceholderValueAttribute as String)
        let secure = ccIsSecure(role: role, subrole: subrole, roleDescription: roleDescription,
                                hints: [title, description, placeholder, roleDescription])
        let enabled = ccBool(element, kAXEnabledAttribute as String) ?? true
        let focused = ccBool(element, kAXFocusedAttribute as String) ?? false
        let labelSource = !title.isEmpty ? title : (!description.isEmpty ? description : placeholder)
        let label = labelSource.isEmpty ? nil : ccClean(labelSource, ccMaxLabelUnits)
        // The value of a secure field is never read, and with secure keyboard input on no value is.
        var value: String?
        if !secure && !secureInput, let text = ccValueText(element, role: role) { value = ccClean(text, ccMaxValueUnits) }
        let actions = ccAllowedActions(element, role: role, secure: secure, secureInput: secureInput, enabled: enabled)
        let token = ccNewToken()
        let index = nodes.count
        nodes.append(CcNodeOut(
            token: token, parent: item.parent, role: ccClean(role, 80), subrole: subrole.isEmpty ? nil : ccClean(subrole, 80),
            label: (label?.isEmpty ?? true) ? nil : label, value: value, enabled: enabled, focused: focused, secure: secure,
            frame: ccFrame(element), actions: actions
        ))
        table[token] = CcEntry(element: element, role: role)
        if item.depth < ccMaxDepth {
            for child in ccChildren(element) { queue.append((child, index, item.depth + 1)) }
        } else if !ccChildren(element).isEmpty {
            truncated = true
        }
    }
    if head < queue.count { truncated = true }

    ccRevision += 1
    ccBinding = CcBinding(pid: pid, processStartMs: startMs, windowId: windowId, revision: ccRevision, window: window,
                          bundleId: bundleId)
    ccTable = table
    var response = ccResponse(id, "snapshot", "ok")
    response.pid = pid
    response.bundleId = bundleId
    response.processStartMs = startMs
    response.windowId = windowId
    response.revision = ccRevision
    response.truncated = truncated
    response.secureInput = secureInput
    response.nodes = nodes
    return response
}

/// What the helper would accept for this element right now. The same rule decides the list and the act.
func ccAllowedActions(_ element: AXUIElement, role: String, secure: Bool, secureInput: Bool, enabled: Bool) -> [String] {
    guard enabled, !secure else { return [] }
    var out: [String] = []
    if ccActionNames(element).contains(kAXPressAction as String) { out.append("press") }
    if ccSettable(element, kAXFocusedAttribute as String) { out.append("focus") }
    if !secureInput, ccTextRoles.contains(role), ccSettable(element, kAXValueAttribute as String) { out.append("set-value") }
    if ccSettable(element, kAXSelectedAttribute as String) { out.append("select") }
    return out
}

// MARK: - act

struct CcState {
    let exists: Bool
    let enabled: Bool
    let focused: Bool
    let selected: Bool?
    let valueHash: String?
    let valueLength: Int?
    let fingerprint: String
}

func ccReadState(_ element: AXUIElement, role: String, secure: Bool, window: AXUIElement, app: AXUIElement) -> CcState {
    let exists = !ccText(element, kAXRoleAttribute as String).isEmpty
    let enabled = ccBool(element, kAXEnabledAttribute as String) ?? true
    let focused = ccBool(element, kAXFocusedAttribute as String) ?? false
    let selected = ccBool(element, kAXSelectedAttribute as String)
    var valueHash: String?
    var valueLength: Int?
    if exists && !secure, let text = ccValueText(element, role: role) {
        valueHash = ccSha256Hex(text)
        valueLength = text.utf16.count
    }
    let focusedHash = ccCopy(app, kAXFocusedUIElementAttribute as String).map { String(CFHash($0)) } ?? "none"
    let parts = [
        String(exists), String(enabled), String(focused), selected.map { String($0) } ?? "-", valueHash ?? "-",
        ccText(window, kAXTitleAttribute as String), String(ccChildren(window).count), focusedHash
    ]
    return CcState(exists: exists, enabled: enabled, focused: focused, selected: selected, valueHash: valueHash,
                   valueLength: valueLength, fingerprint: ccSha256Hex(parts.joined(separator: "\u{1F}")))
}

func ccWindowPresent(_ window: AXUIElement, app: AXUIElement) -> Bool {
    guard !ccText(window, kAXRoleAttribute as String).isEmpty,
          let raw = ccCopy(app, kAXWindowsAttribute as String) as? [AnyObject] else { return false }
    return raw.contains { CFGetTypeID($0) == AXUIElementGetTypeID() && CFEqual($0, window) }
}

/// The user is still looking at the bound window: the target app is frontmost and its focused (else main) window is
/// the one the snapshot bound. Without this an act could land in a window the user switched away from.
func ccBoundWindowIsFrontmost(_ binding: CcBinding, app: AXUIElement) -> Bool {
    guard let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier == binding.pid else { return false }
    var current = ccCopy(app, kAXFocusedWindowAttribute as String)
    if current == nil || CFGetTypeID(current!) != AXUIElementGetTypeID() {
        current = ccCopy(app, kAXMainWindowAttribute as String)
    }
    guard let current, CFGetTypeID(current) == AXUIElementGetTypeID() else { return false }
    return CFEqual(current, binding.window)
}

func ccAct(_ request: CcRequest, id: String) -> CcResponse {
    // 1. Shape. Nothing below runs for a request that is not exactly the documented one.
    guard let action = request.action, ["press", "focus", "set-value", "select"].contains(action),
          let pid = request.pid, pid > 0, let startMs = request.processStartMs, startMs > 0,
          ccIsHex(request.token, count: 32), let windowId = request.windowId, windowId.utf8.count == 17,
          let revision = request.revision, revision > 0 else {
        return ccRefused(id, "act", "invalid_request")
    }
    if action == "set-value" {
        guard let value = request.value else { return ccRefused(id, "act", "invalid_request") }
        if value.utf16.count > ccMaxSetValueUnits { return ccRefused(id, "act", "value_too_large") }
    } else if request.value != nil {
        return ccRefused(id, "act", "invalid_request")
    }
    // 2. Binding. Any mismatch is stale; with no live snapshot there is nothing to act on, permission or not.
    guard let binding = ccBinding, let token = request.token, let entry = ccTable[token],
          binding.pid == pid, binding.processStartMs == startMs, binding.windowId == windowId,
          binding.revision == revision, revision == ccRevision else {
        return ccRefused(id, "act", "stale_token")
    }
    guard AXIsProcessTrusted() else { return ccRefused(id, "act", "permission") }
    // 3. The world still matches the binding.
    guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated,
          ccProcessStartMs(app) == startMs, app.bundleIdentifier == binding.bundleId else {
        ccForgetAll()
        return ccRefused(id, "act", "target_changed")
    }
    let appElement = AXUIElementCreateApplication(pid)
    _ = AXUIElementSetMessagingTimeout(appElement, 1.0)
    guard ccWindowPresent(binding.window, app: appElement) else {
        ccForgetAll()
        return ccRefused(id, "act", "window_changed")
    }
    guard ccBoundWindowIsFrontmost(binding, app: appElement) else {
        return ccRefused(id, "act", "not_frontmost")
    }
    let element = entry.element
    var owner: pid_t = 0
    guard AXUIElementGetPid(element, &owner) == .success, owner == pid,
          ccText(element, kAXRoleAttribute as String) == entry.role else {
        return ccRefused(id, "act", "stale_token")
    }
    guard let elementWindow = ccCopy(element, kAXWindowAttribute as String), CFEqual(elementWindow, binding.window) else {
        return ccRefused(id, "act", "window_changed")
    }
    // 4. The element itself: secure and disabled elements are never acted on.
    let secureInput = IsSecureEventInputEnabled()
    let subrole = ccText(element, kAXSubroleAttribute as String)
    let roleDescription = ccText(element, kAXRoleDescriptionAttribute as String)
    let secure = ccIsSecure(
        role: entry.role, subrole: subrole, roleDescription: roleDescription,
        hints: [ccText(element, kAXTitleAttribute as String), ccText(element, kAXDescriptionAttribute as String),
                ccText(element, kAXPlaceholderValueAttribute as String), roleDescription]
    )
    if secure || (action == "set-value" && secureInput) { return ccRefused(id, "act", "secure_field") }
    guard ccBool(element, kAXEnabledAttribute as String) ?? true else { return ccRefused(id, "act", "not_enabled") }
    guard ccAllowedActions(element, role: entry.role, secure: secure, secureInput: secureInput, enabled: true).contains(action)
    else { return ccRefused(id, "act", "unsupported_action") }

    // 5. One action, then read it back. Whatever happens, the next act needs a fresh look.
    let before = ccReadState(element, role: entry.role, secure: false, window: binding.window, app: appElement)
    var status: AXError = .failure
    switch action {
    case "press": status = AXUIElementPerformAction(element, kAXPressAction as CFString)
    case "focus": status = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    case "set-value": status = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, (request.value ?? "") as CFString)
    default: status = AXUIElementSetAttributeValue(element, kAXSelectedAttribute as CFString, kCFBooleanTrue)
    }
    ccForgetAll()
    // .cannotComplete is "the app did not answer in time": it may still have happened, so it is read back like a success.
    var response: CcResponse
    if status != .success && status != .cannotComplete {
        response = ccResponse(id, "act", "failed")
    } else {
        response = ccResponse(id, "act", "ok")
    }
    response.attempted = true
    var after = before
    let expectedHash = request.value.map { ccSha256Hex($0) }
    let deadline = Date().addingTimeInterval(ccSettleSeconds)
    repeat {
        after = ccReadState(element, role: entry.role, secure: false, window: binding.window, app: appElement)
        let reached: Bool
        switch action {
        case "set-value": reached = after.valueHash == expectedHash
        case "focus": reached = after.focused
        case "select": reached = after.selected == true
        default: reached = after.fingerprint != before.fingerprint
        }
        if reached { break }
        usleep(40_000)
    } while Date() < deadline
    response.readback = CcReadbackOut(
        exists: after.exists, enabled: after.enabled, focused: after.focused, selected: after.selected,
        valueHash: after.valueHash, valueLength: after.valueLength, stateChanged: after.fingerprint != before.fingerprint
    )
    return response
}

// MARK: - serve

func ccHandle(_ line: String) -> CcResponse {
    guard line.utf8.count <= ccMaxRequestBytes, let data = line.data(using: .utf8),
          let request = try? JSONDecoder().decode(CcRequest.self, from: data),
          request.v == ccProtocolVersion, ccValidId(request.id), let id = request.id, let op = request.op else {
        return ccRefused(ccValidIdSafe(line), "error", "invalid_request")
    }
    switch op {
    case "hello":
        var response = ccResponse(id, op, "ok")
        response.trusted = AXIsProcessTrusted()
        response.secureInput = IsSecureEventInputEnabled()
        return response
    case "snapshot":
        return ccSnapshot(request, id: id)
    case "act":
        return ccAct(request, id: id)
    case "release":
        ccForgetAll()
        return ccResponse(id, op, "ok")
    default:
        return ccRefused(id, "error", "invalid_request")
    }
}

/// The id to echo for a request that could not be parsed: the parsed one if it is valid, else a fixed word.
func ccValidIdSafe(_ line: String) -> String {
    if line.utf8.count <= ccMaxRequestBytes, let data = line.data(using: .utf8),
       let request = try? JSONDecoder().decode(CcRequest.self, from: data), ccValidId(request.id), let id = request.id {
        return id
    }
    return "invalid"
}

/// Reads one request line from stdin without ever holding more than `ccMaxRequestBytes + 1` bytes: an over-long line
/// is drained to its newline and returned as a marker that `ccHandle` refuses (its length is over the cap).
/// Returns nil at end of input.
func ccReadBoundedLine() -> String? {
    var bytes: [UInt8] = []
    var overflow = false
    var sawAny = false
    while true {
        let c = getchar()
        if c == EOF {
            if !sawAny { return nil }
            break
        }
        sawAny = true
        if c == 10 { break }
        if bytes.count <= ccMaxRequestBytes { bytes.append(UInt8(truncatingIfNeeded: c)) } else { overflow = true }
    }
    if overflow || bytes.count > ccMaxRequestBytes { return String(repeating: "x", count: ccMaxRequestBytes + 1) }
    return String(decoding: bytes, as: UTF8.self)
}

var ccParentWatch: DispatchSourceProcess?

func runAxControl(_ options: [String]) -> Never {
    guard options.isEmpty else { fail("usage: metis-mac-helper ax-control") }
    let parent = getppid()
    let watch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .main)
    watch.setEventHandler { exit(0) }
    watch.resume()
    ccParentWatch = watch
    if getppid() != parent { exit(0) }
    // Requests are served off the main thread so the main run loop keeps NSWorkspace's frontmost app current.
    Thread.detachNewThread {
        while let line = ccReadBoundedLine() {
            if line.isEmpty { continue }
            ccEmit(ccHandle(line))
        }
        exit(0)
    }
    RunLoop.main.run()
    exit(0)
}
