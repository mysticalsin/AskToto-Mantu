// metis-mac-helper — dependency-free macOS sidecar for Métis (compiled by scripts/build-mac-helper.mjs,
// shipped via electron-builder's mac extraResources; mirrors the llama-server sidecar pattern).
//
// Subcommands, each spawned by the main process:
//
//   watch-frontmost   Long-running. Prints one TSV line per app activation — the SAME
//                     `windowId \t pid \t title` shape foreground-watcher.ts already parses from the
//                     Windows PowerShell watcher (windowId = bundle id on mac; app-level granularity —
//                     intra-app tab/window switches are covered by screen-preprocess's 6s content
//                     re-check, so AX permissions are deliberately NOT required here).
//
//   ocr --serve       One long-lived process. Background QoS. A request line is id, tab, base64.
//                     One JSON reply line, then it waits. It exits after 60s idle. `ocr [path|-]`
//                     remains the one-shot reader.
//
//   transcribe <wav> [locale]  One-shot. Runs Apple's Speech framework (SFSpeechRecognizer) fully
//                     on-device over a 16kHz mono WAV file and prints the plain-text transcription to
//                     stdout. The optional locale (BCP-47, e.g. pt-BR) pins the recognizer's language
//                     — the app's spoken-language setting — falling back to the system locale. No Apple
//                     Intelligence toggle required — SFSpeechRecognizer has shipped on-device dictation
//                     since macOS 13. Mirrors the batch-per-window contract the Parakeet ASR engine
//                     already uses (see main/apple-speech.ts): one call in, one text result out.
//
//   screen-metrics    One-shot. Enumerates NSScreen.screens and prints ONE JSON object
//                     {screens:[{displayID, frame, visibleFrame, safeAreaInsetTop, auxLeftWidth,
//                     auxRightWidth, notchWidth, backingScaleFactor}, ...]} to stdout. Feeds the
//                     Métis-island notch-aware top clamp (src/main/island/metrics.ts): displayID IS the
//                     CGDirectDisplayID, which is exactly Electron's `Display.id` on macOS, so the
//                     TypeScript side joins by id directly — no heuristic display matching needed.
//                     `frame`/`visibleFrame` are AppKit rects (bottom-left origin) — the TS side must
//                     NEVER treat them as Electron bounds/workArea (top-left origin); only the magnitude
//                     fields (notchWidth, safeAreaInsetTop, backingScaleFactor) cross that boundary.
//
//   stat-flags        One-shot. Reads NUL-separated UTF-8 paths from stdin and prints ONE JSON array
//                     holding each path's st_flags, or null where stat(2) failed, in input order.
//                     stat(2) reads the inode and never opens the file, so probing a dataless
//                     (cloud-only) file cannot materialize it. src/main/infra/storage/dataless.ts owns
//                     the protocol and decodes SF_DATALESS; this command reports the raw word.
//
//   proc-info <pid>   One-shot. Prints process identity JSON for PID if alive:
//                     {pid, ppid, pgid, osStartTime, exeRealpath, args}. osStartTime is the kernel start
//                     time in ISO-8601 UTC. Used by the sidecar registry/reaper; name is deliberately not
//                     part of the identity, because names are not safe across PID reuse.
//
//   supervise --parent <pid> -- <cmd> [args...]  Long-running wrapper. Creates a process group, spawns
//                     <cmd> with inherited stdout/stderr, watches <pid> with kqueue NOTE_EXIT, and
//                     kills the process group if the parent dies. This is the source-of-orphan fix for
//                     local sidecars; the registry/reaper remains the next-launch safety net.
//
//   stall-watch       Long-running, one per boot. --pid <main> --alive <file> --capture-prefix <path>
//                     --stale-after-ms <ms>. Every 5 s it stats <file>; when its mtime has not changed
//                     for more than <ms> of awake time it runs /usr/bin/sample on <main> into
//                     <path>.<epochMs>.<stalledMs>.sample, once per stall and at most once per 10 minutes,
//                     then prints `sampled` or `failed`. It samples only its own parent and exits once
//                     <main> is no longer its parent. src/main/infra/observability/stall-sampler.ts owns
//                     the protocol; all redaction, retention and auditing happen there, not here.
//
//   code-identity <path>  One-shot, read-only. Reads the static code signature of <path> (an app bundle or a
//                     binary) and prints ONE JSON object {identifier, cdhash, teamId, adhoc}. cdhash is the
//                     lowercase hex code-directory hash macOS pins Screen Recording to for an ad-hoc build;
//                     it is "" for unsigned code. src/main/capture-permissions uses it to tell a grant held
//                     by another build from a plain denial. Never touches the permissions database.
//
//   bundle-copies <bundle-id>  One-shot, read-only. Asks LaunchServices for every installed app with that
//                     bundle id and prints ONE JSON object {copies:[{path, version}]}. Several copies with one
//                     bundle id compete for one Screen Recording entry.
//
//   tcc-status <listen-event|automation> [bundle-id]  One-shot, read-only. Preflights one privacy permission
//                     WITHOUT raising a system prompt and prints ONE JSON object {status} where status is
//                     "granted", "denied" or "unknown". listen-event is Input Monitoring
//                     (CGPreflightListenEventAccess; there is no request call here). automation asks whether
//                     this app may send Apple Events to <bundle-id> (AEDeterminePermissionToAutomateTarget with
//                     askUserIfNeeded=false): "unknown" when the user has not been asked yet or the target is
//                     not running. Accessibility is probed in-process by Electron, so it is not here.
//   automation-ask <bundle-id>  One-shot (V04). The ONLY call here that may raise a system prompt: it asks
//                     whether this app may send Apple Events to <bundle-id> (AEDeterminePermissionToAutomateTarget
//                     with askUserIfNeeded=true) and prints ONE JSON object {status} like tcc-status. Metis calls
//                     it after the person pressed Return and before anything is dispatched, so a prompt still being
//                     read can never turn into an uncertain effect. tcc-status stays read-only.
//   activate-pid <pid>  One-shot (V04). Brings the running application with that pid to the front again, so a
//                     confirmation card hands focus back to the app the person was in. Prints {activated}.
//   ax-focus-snapshot  One-shot, read-only (G23). Looks at the frontmost application's focused element WITHOUT any
//                     prompt (AXIsProcessTrusted) and prints ONE JSON object: status (ok|permission|no_focus), pid,
//                     bundle id, process start, an opaque window id and element token, role/subrole, secure,
//                     editable and terminal flags, and the value as a SHA-256 hash plus its UTF-16 length and the
//                     selection range. The text of the field is never printed, and the value of a secure field
//                     (AXSecureTextField, or secure keyboard input on) is never even read.
//   ax-insert         One-shot (G23). Reads ONE JSON request on stdin (pid, window id, element token, value hash and
//                     length, selection, text): it looks again, refuses secure fields always, refuses unless process,
//                     window, element, value hash and selection all still match (compare-and-insert), then writes by
//                     replacing the selected text through Accessibility, reads the value back and reports whether
//                     it is exactly the expected one. Only when Accessibility refused the write does it fall back to
//                     a paste: it writes the clipboard, keeps the change count as an ownership token, pastes, and
//                     restores the previous clipboard only if the change count is still its token. Terminals take
//                     the paste only, with control characters removed and no Return. Prints ONE JSON object.
//   watch-modifiers [--interval-ms N]  Long-running, permission-free (V01, the voice hold chord). Polls two idle
//                     state queries every N ms (default 40, clamped to 20-200): which modifier keys are down
//                     (CGEventSource.flagsState, device-dependent bits kept so Right Command differs from Left)
//                     and a wrapping counter of other key-down, mouse-down and scroll events
//                     (CGEventSource.counterForEventType). It prints ONE line `m <mask> <seq>` only when either
//                     changed, plus one on start, and exits when its parent dies. There is no event tap, no
//                     global monitor and no Input Monitoring request, and the protocol has no field for a key
//                     code: a key press only moves the counter. src/shared/voice/modifier-mask.ts owns the
//                     line format and the bit values below.
//
//   calendar-status   One-shot, read-only (G65). Prints {status}: notDetermined, denied, restricted, writeOnly or
//                     fullAccess (EKEventStore.authorizationStatus). It never raises a system prompt.
//   calendar-access-ask  One-shot (G65). The ONLY calendar call that may raise the Calendar prompt
//                     (requestFullAccessToEvents). Prints {status} like calendar-status. Metis calls it only after the
//                     person pressed Confirm.
//   calendar-event-create  One-shot (G65). Reads {subject, body, startIso, endIso} from stdin (event text is never
//                     in argv), re-checks full access, saves ONE event to the default calendar with no attendees
//                     and no alarms. Prints {ok:true, id} or {ok:false, error} with error one of permission,
//                     no_calendar, save_failed, bad_input.
//   calendar-event-read <id>  One-shot, read-only (G65). Prints {ok:true, subject, startIso, endIso, cancelled} for
//                     the event with that identifier, or {ok:false, error:"not_found"|"permission"}. Metis compares
//                     it with what the person confirmed before reporting the event as created.
import AppKit
import EventKit
import ApplicationServices
import Carbon.HIToolbox
import CryptoKit
import Darwin
import IOKit
import Security
import Speech

func fail(_ message: String) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(1)
}

// MARK: - watch-frontmost

private var lastEmittedFrontmost = ""

func frontmostWindowTitle(pid: pid_t) -> String {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return ""
    }
    for info in list {
        guard let ownerPid = info[kCGWindowOwnerPID as String] as? Int32, ownerPid == pid else { continue }
        let layer = (info[kCGWindowLayer as String] as? Int) ?? 0
        if layer != 0 { continue }
        if let raw = info[kCGWindowName as String] as? String {
            let cleaned = raw
                .replacingOccurrences(of: "\t", with: " ")
                .replacingOccurrences(of: "\r", with: " ")
                .replacingOccurrences(of: "\n", with: " ")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !cleaned.isEmpty { return cleaned }
        }
    }
    return ""
}

func emitFrontmost(_ app: NSRunningApplication?, deduplicate: Bool = false) {
    guard let app else { return }
    // Tabs are the field separator — strip them from free-text fields (same rule as the PS watcher).
    let bundle = (app.bundleIdentifier ?? "pid-\(app.processIdentifier)")
        .replacingOccurrences(of: "\t", with: " ")
    let name = (app.localizedName ?? "").replacingOccurrences(of: "\t", with: " ")
    let winTitle = frontmostWindowTitle(pid: app.processIdentifier)
    let display = winTitle.isEmpty || winTitle.caseInsensitiveCompare(name) == .orderedSame
        ? name
        : "\(name) - \(winTitle)"
    let line = "\(bundle)\t\(app.processIdentifier)\t\(display)"
    if deduplicate && line == lastEmittedFrontmost { return }
    lastEmittedFrontmost = line
    print(line)
    fflush(stdout)
}

func watchFrontmost() -> Never {
    // Exit the moment the launching process dies: this watcher only prints on app activation, so without the
    // parent watch a hard-killed main would leave it running until its next write hits a closed pipe.
    let parent = getppid()
    let parentWatch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .main)
    parentWatch.setEventHandler { exit(0) }
    parentWatch.resume()
    if getppid() != parent { exit(0) }
    // Emit the current app immediately so the consumer has initial state without waiting for a switch.
    emitFrontmost(NSWorkspace.shared.frontmostApplication)
    NSWorkspace.shared.notificationCenter.addObserver(
        forName: NSWorkspace.didActivateApplicationNotification,
        object: nil,
        queue: .main
    ) { note in
        emitFrontmost(note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)
    }
    // Also notice same-app window switches (e.g. opening an Incognito / Private Browsing window in Chrome/Safari).
    Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { _ in
        emitFrontmost(NSWorkspace.shared.frontmostApplication, deduplicate: true)
    }
    RunLoop.main.run()
    exit(0)
}

// MARK: - watch-modifiers

// Bit values of the `m <mask> <seq>` protocol. Mirrored in src/shared/voice/modifier-mask.ts (MODIFIER_BITS) and
// pinned by src/main/voice/chord-helper.contract.test.ts.
let modLeftControl = 1
let modRightControl = 2
let modLeftOption = 4
let modRightOption = 8
let modLeftCommand = 16
let modRightCommand = 32
let modLeftShift = 64
let modRightShift = 128
let modFn = 256
let modUnsided = 512

// Device-dependent flag bits (IOKit NX_DEVICE*KEYMASK). They ride in the low bits of the flags word and say which
// physical side is down. The device-independent CGEventFlags masks say that a family is down at all.
let nxDeviceLeftControl: UInt64 = 0x1
let nxDeviceLeftShift: UInt64 = 0x2
let nxDeviceRightShift: UInt64 = 0x4
let nxDeviceLeftCommand: UInt64 = 0x8
let nxDeviceRightCommand: UInt64 = 0x10
let nxDeviceLeftOption: UInt64 = 0x20
let nxDeviceRightOption: UInt64 = 0x40
let nxDeviceRightControl: UInt64 = 0x2000

/// Reduces a raw CGEventFlags word to the protocol mask. A family reported as down with neither device bit gets
/// `modUnsided`, which never matches a sided chord: if this macOS does not expose sides, the chord simply never
/// fires (fail closed) and the owner spike catches it. Caps Lock and the numeric-pad flag are ignored.
func modifierMask(rawFlags: UInt64) -> Int {
    var mask = 0
    var unsided = false
    func family(_ independent: CGEventFlags, left: UInt64, right: UInt64, leftBit: Int, rightBit: Int) {
        guard rawFlags & independent.rawValue != 0 else { return }
        let leftDown = rawFlags & left != 0
        let rightDown = rawFlags & right != 0
        if leftDown { mask |= leftBit }
        if rightDown { mask |= rightBit }
        if !leftDown && !rightDown { unsided = true }
    }
    family(.maskControl, left: nxDeviceLeftControl, right: nxDeviceRightControl, leftBit: modLeftControl, rightBit: modRightControl)
    family(.maskAlternate, left: nxDeviceLeftOption, right: nxDeviceRightOption, leftBit: modLeftOption, rightBit: modRightOption)
    family(.maskCommand, left: nxDeviceLeftCommand, right: nxDeviceRightCommand, leftBit: modLeftCommand, rightBit: modRightCommand)
    family(.maskShift, left: nxDeviceLeftShift, right: nxDeviceRightShift, leftBit: modLeftShift, rightBit: modRightShift)
    if rawFlags & CGEventFlags.maskSecondaryFn.rawValue != 0 { mask |= modFn }
    if unsided { mask |= modUnsided }
    return mask
}

/// One wrapping sum of the "something else was pressed" counters. Only the fact that it moved is used.
func otherInputCounter() -> UInt32 {
    let state = CGEventSourceStateID.combinedSessionState
    let types: [CGEventType] = [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel]
    return types.reduce(UInt32(0)) { $0 &+ CGEventSource.counterForEventType(state, eventType: $1) }
}

func watchModifiers(_ options: [String]) -> Never {
    var intervalMs = 40
    var index = 0
    while index < options.count {
        guard options[index] == "--interval-ms", index + 1 < options.count, let value = Int(options[index + 1]) else {
            fail("usage: metis-mac-helper watch-modifiers [--interval-ms N]")
        }
        intervalMs = min(200, max(20, value))
        index += 2
    }
    // Exit the moment the launching process dies: this only prints on change, so a hard-killed main would
    // otherwise leave it polling until its next write hits a closed pipe.
    let parent = getppid()
    let parentWatch = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .main)
    parentWatch.setEventHandler { exit(0) }
    parentWatch.resume()
    if getppid() != parent { exit(0) }
    var last: (Int, UInt32)? = nil
    func poll() {
        let mask = modifierMask(rawFlags: CGEventSource.flagsState(.combinedSessionState).rawValue)
        let seq = otherInputCounter()
        if last == nil || last!.0 != mask || last!.1 != seq {
            last = (mask, seq)
            print("m \(mask) \(seq)")
            fflush(stdout)
        }
    }
    poll()
    let timer = DispatchSource.makeTimerSource(queue: .main)
    timer.schedule(deadline: .now() + .milliseconds(intervalMs), repeating: .milliseconds(intervalMs), leeway: .milliseconds(10))
    timer.setEventHandler { poll() }
    timer.resume()
    RunLoop.main.run()
    exit(0)
}

// MARK: - transcribe

/// One-shot, fully on-device speech-to-text over a WAV file via SFSpeechRecognizer. Never sends audio
/// off-device: requiresOnDeviceRecognition is forced true, so this either transcribes locally or fails —
/// it never silently falls back to Apple's cloud recognizer. Any failure (missing file, no on-device
/// model for this locale, authorization denied, timeout) prints to stderr and exits non-zero; the TS
/// caller (apple-speech.ts) treats that as "no result" and the app falls back to another ASR engine.
func runTranscribe(path: String, localeIdentifier: String?) -> Never {
    guard FileManager.default.fileExists(atPath: path) else {
        fail("transcribe: file not found at \(path)")
    }

    // Locale precedence: the caller's explicit identifier (the app's spoken-language setting — a system
    // locale says nothing about what language a meeting is held in) → the user's current locale → en-US
    // (always available). SFSpeechRecognizer returns nil for a locale it has no model for, so each step
    // falls through instead of failing outright.
    let requested = localeIdentifier.flatMap { SFSpeechRecognizer(locale: Locale(identifier: $0)) }
    guard let recognizer = requested ?? SFSpeechRecognizer(locale: Locale.current) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")) else {
        fail("transcribe: no speech recognizer available for this Mac")
    }
    guard recognizer.supportsOnDeviceRecognition else {
        fail("transcribe: on-device recognition is not available for this language on this Mac")
    }

    // SFSpeechRecognizer.requestAuthorization's completion handler queue is not documented, so this
    // waits by pumping the run loop rather than blocking on a semaphore — safe whether the callback
    // lands on the main queue or a background one (a semaphore would risk a main-thread deadlock if a
    // future OS ever dispatches it back onto the main queue), and still bounded to ~15s so a stuck
    // authorization prompt can never hang the caller forever.
    var authStatus: SFSpeechRecognizerAuthorizationStatus?
    SFSpeechRecognizer.requestAuthorization { status in authStatus = status }
    let authDeadline = Date().addingTimeInterval(15)
    while authStatus == nil && Date() < authDeadline {
        RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
    }
    switch authStatus {
    case .authorized:
        break
    case .denied, .restricted:
        fail("transcribe: speech recognition access denied")
    default:
        fail("transcribe: speech recognition authorization timed out")
    }

    let request = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = false

    var finalText: String?
    var recognitionError: Error?
    var finished = false
    let task = recognizer.recognitionTask(with: request) { result, error in
        if let error {
            recognitionError = error
            finished = true
            return
        }
        if let result, result.isFinal {
            finalText = result.bestTranscription.formattedString
            finished = true
        }
    }

    let resultDeadline = Date().addingTimeInterval(15)
    while !finished && Date() < resultDeadline {
        RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
    }
    if !finished {
        task.cancel()
        fail("transcribe: recognition timed out")
    }
    if let recognitionError {
        // The message is in the Mac's language; apple-speech.ts reads the domain and code after it.
        let nsError = recognitionError as NSError
        fail("transcribe: \(nsError.localizedDescription) [\(nsError.domain) \(nsError.code)]")
    }
    print(finalText ?? "")
    fflush(stdout)
    exit(0)
}

// MARK: - screen-metrics

struct ScreenMetric: Codable {
    let displayID: UInt32
    /// [x, y, width, height] — AppKit NSScreen coordinate space (origin bottom-left of the primary
    /// screen). NOT Electron's Display.bounds coordinate space (origin top-left) — see this file's
    /// header comment and island/metrics.ts's header for why the TS side never uses this for placement.
    let frame: [Double]
    /// Same shape as `frame`, minus the menu bar and Dock (AppKit's own `visibleFrame`).
    let visibleFrame: [Double]
    /// `NSScreen.safeAreaInsets.top` — the menu-bar/notch obstruction height, in points.
    let safeAreaInsetTop: Double
    /// `NSScreen.auxiliaryTopLeftArea.width`, or 0 when the API reports none (non-notch screen).
    let auxLeftWidth: Double
    /// `NSScreen.auxiliaryTopRightArea.width`, or 0 when the API reports none (non-notch screen).
    let auxRightWidth: Double
    /// 0 on a non-notch screen (both aux areas absent); otherwise `frame.width - (auxLeft + auxRight)`.
    let notchWidth: Double
    let backingScaleFactor: Double
}

struct ScreenMetricsResult: Codable {
    let screens: [ScreenMetric]
}

/// `NSScreen.deviceDescription[.init("NSScreenNumber")]` IS the `CGDirectDisplayID` — the same id
/// Electron's `Display.id` exposes on macOS (see Electron's own screen.ts), so main/island/metrics.ts
/// joins on this value directly with no heuristic bounds-overlap matching required.
private let screenNumberKey = NSDeviceDescriptionKey("NSScreenNumber")

func runScreenMetrics() -> Never {
    var screens: [ScreenMetric] = []
    for screen in NSScreen.screens {
        guard let number = screen.deviceDescription[screenNumberKey] as? NSNumber else { continue }
        let frame = screen.frame
        let visible = screen.visibleFrame
        // auxiliaryTopLeftArea/auxiliaryTopRightArea are non-nil ONLY on a notched screen (macOS 12+);
        // both nil means "no notch API surface at all" for this screen, which must report notchWidth 0 —
        // NOT frame.width (which plugging 0-width aux areas into the subtraction below would produce).
        let leftArea = screen.auxiliaryTopLeftArea
        let rightArea = screen.auxiliaryTopRightArea
        let leftWidth = Double(leftArea?.width ?? 0)
        let rightWidth = Double(rightArea?.width ?? 0)
        let notchWidth: Double = (leftArea == nil && rightArea == nil)
            ? 0
            : max(0, Double(frame.width) - (leftWidth + rightWidth))
        screens.append(
            ScreenMetric(
                displayID: number.uint32Value,
                frame: [Double(frame.origin.x), Double(frame.origin.y), Double(frame.width), Double(frame.height)],
                visibleFrame: [
                    Double(visible.origin.x), Double(visible.origin.y), Double(visible.width), Double(visible.height)
                ],
                safeAreaInsetTop: Double(screen.safeAreaInsets.top),
                auxLeftWidth: leftWidth,
                auxRightWidth: rightWidth,
                notchWidth: notchWidth,
                backingScaleFactor: Double(screen.backingScaleFactor)
            )
        )
    }
    let result = ScreenMetricsResult(screens: screens)
    do {
        let encoded = try JSONEncoder().encode(result)
        FileHandle.standardOutput.write(encoded)
        FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    } catch {
        fail("screen-metrics: could not encode result: \(error.localizedDescription)")
    }
    exit(0)
}

// MARK: - stat-flags

func runStatFlags() -> Never {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    let flags: [UInt32?] = input.split(separator: 0).map { pathBytes in
        var info = stat()
        let path = String(decoding: pathBytes, as: UTF8.self)
        return stat(path, &info) == 0 ? info.st_flags : nil
    }
    do {
        let encoded = try JSONEncoder().encode(flags)
        FileHandle.standardOutput.write(encoded)
        FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    } catch {
        fail("stat-flags: could not encode result: \(error.localizedDescription)")
    }
    exit(0)
}

// MARK: - proc-info

struct ProcInfo: Codable {
    let pid: Int32
    let ppid: Int32
    let pgid: Int32
    let osStartTime: String
    let exeRealpath: String
    let args: [String]
}

func processStartIso(_ info: kinfo_proc) -> String {
    let seconds = TimeInterval(info.kp_proc.p_starttime.tv_sec)
    let micros = TimeInterval(info.kp_proc.p_starttime.tv_usec) / 1_000_000
    let date = Date(timeIntervalSince1970: seconds + micros)
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    formatter.timeZone = TimeZone(secondsFromGMT: 0)
    return formatter.string(from: date)
}

func kinfoForPid(_ pid: Int32) -> kinfo_proc? {
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    let rc = mib.withUnsafeMutableBufferPointer { ptr in
        sysctl(ptr.baseAddress, u_int(ptr.count), &info, &size, nil, 0)
    }
    return rc == 0 && size > 0 ? info : nil
}

func argsForPid(_ pid: Int32) -> [String] {
    var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 0
    guard sysctl(&mib, u_int(mib.count), nil, &size, nil, 0) == 0, size > 0 else { return [] }
    var buffer = [UInt8](repeating: 0, count: size)
    guard sysctl(&mib, u_int(mib.count), &buffer, &size, nil, 0) == 0, size >= MemoryLayout<Int32>.size else { return [] }
    let argc = buffer.withUnsafeBytes { $0.load(as: Int32.self) }
    var offset = MemoryLayout<Int32>.size
    while offset < size && buffer[offset] != 0 { offset += 1 }
    while offset < size && buffer[offset] == 0 { offset += 1 }
    var args: [String] = []
    for _ in 0..<argc {
        if offset >= size { break }
        let start = offset
        while offset < size && buffer[offset] != 0 { offset += 1 }
        if offset > start {
            args.append(String(decoding: buffer[start..<offset], as: UTF8.self))
        }
        while offset < size && buffer[offset] == 0 { offset += 1 }
    }
    return args
}

func runProcInfo(pidText: String) -> Never {
    guard let pid = Int32(pidText), let info = kinfoForPid(pid) else { exit(0) }
    var pathBuffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    let pathLength = pathBuffer.withUnsafeMutableBufferPointer { buffer in
        proc_pidpath(pid, buffer.baseAddress, UInt32(buffer.count))
    }
    guard pathLength > 0 else { exit(0) }
    let exePath = String(cString: pathBuffer)
    let real = URL(fileURLWithPath: exePath).resolvingSymlinksInPath().path
    let result = ProcInfo(
        pid: pid,
        ppid: info.kp_eproc.e_ppid,
        pgid: getpgid(pid),
        osStartTime: processStartIso(info),
        exeRealpath: real,
        args: argsForPid(pid)
    )
    do {
        let encoded = try JSONEncoder().encode(result)
        FileHandle.standardOutput.write(encoded)
        FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    } catch {
        fail("proc-info: could not encode result: \(error.localizedDescription)")
    }
    exit(0)
}

// MARK: - stall-watch

let stallPollSeconds: UInt32 = 5
let stallCooldownMs: UInt64 = 600_000
let sampleDeadlineMs: UInt64 = 60_000

/// Awake milliseconds. CLOCK_UPTIME_RAW stops while the Mac sleeps, so a lid-close never counts toward a
/// stall.
func awakeMs() -> UInt64 {
    clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1_000_000
}

/// The file's mtime in nanoseconds, or nil when stat(2) fails. Only ever compared for equality, so a
/// wall-clock step cannot fake a stall either.
func mtimeNs(_ path: String) -> Int? {
    var info = stat()
    guard stat(path, &info) == 0 else { return nil }
    return info.st_mtimespec.tv_sec * 1_000_000_000 + info.st_mtimespec.tv_nsec
}

/// Samples `pid` into `path` for 5 s at 10 ms; -mayDie keeps the symbols if `pid` dies mid-sample. True
/// only when sample exited 0 within the deadline; otherwise it is killed and its partial output removed,
/// so a failed sample never becomes a bundle.
func sampleInto(_ path: String, pid: Int32) -> Bool {
    let sampler = Process()
    sampler.executableURL = URL(fileURLWithPath: "/usr/bin/sample")
    sampler.arguments = [String(pid), "5", "10", "-mayDie", "-file", path]
    // This helper's stdout is the protocol pipe to the main process: sample must never write to it.
    sampler.standardOutput = FileHandle.nullDevice
    sampler.standardError = FileHandle.nullDevice
    do {
        try sampler.run()
    } catch {
        return false
    }
    let deadline = awakeMs() + sampleDeadlineMs
    while sampler.isRunning && awakeMs() < deadline {
        usleep(100_000)
    }
    if sampler.isRunning {
        kill(sampler.processIdentifier, SIGKILL)
        sampler.waitUntilExit()
    }
    let captured = sampler.terminationReason == .exit && sampler.terminationStatus == 0
    if !captured { unlink(path) }
    return captured
}

func runStallWatch(_ options: [String]) -> Never {
    func value(of flag: String) -> String? {
        guard let i = options.firstIndex(of: flag), i + 1 < options.count else { return nil }
        return options[i + 1]
    }
    guard let pid = value(of: "--pid").flatMap({ Int32($0) }),
          let alivePath = value(of: "--alive"),
          let capturePrefix = value(of: "--capture-prefix"),
          let staleAfterMs = value(of: "--stale-after-ms").flatMap({ UInt64($0) })
    else {
        fail("usage: metis-mac-helper stall-watch --pid <pid> --alive <file> --capture-prefix <path> --stale-after-ms <ms>")
    }
    guard getppid() == pid else { fail("stall-watch: --pid \(pid) is not this helper's parent") }

    // The poll wait is a kqueue wait on the parent, so main's death ends this helper at once instead of at the
    // next 5 s tick: a hard-killed app must leave no helper behind within the supervision bound.
    let kq = kqueue()
    if kq >= 0 {
        var parentEvent = kevent(
            ident: UInt(pid),
            filter: Int16(EVFILT_PROC),
            flags: UInt16(EV_ADD | EV_ENABLE),
            fflags: UInt32(NOTE_EXIT),
            data: 0,
            udata: nil
        )
        _ = kevent(kq, &parentEvent, 1, nil, 0, nil)
    }
    guard getppid() == pid else { exit(0) }

    var lastMtime = mtimeNs(alivePath)
    var lastChangeAt = awakeMs()
    var sampledThisStall = false
    var lastSampleAt: UInt64?
    while true {
        if kq >= 0 {
            var out = kevent()
            var timeout = timespec(tv_sec: Int(stallPollSeconds), tv_nsec: 0)
            if kevent(kq, nil, 0, &out, 1, &timeout) > 0 { exit(0) }
        } else {
            sleep(stallPollSeconds)
        }
        // A dead parent reparents this helper, so getppid() changes: exit rather than ever sample a
        // process this helper did not come from.
        guard getppid() == pid else { exit(0) }
        let now = awakeMs()
        let mtime = mtimeNs(alivePath)
        // An unreadable marker is no evidence of a stall: treat it like a fresh write.
        if mtime == nil || mtime != lastMtime {
            lastMtime = mtime
            lastChangeAt = now
            sampledThisStall = false
            continue
        }
        let stalledMs = now - lastChangeAt
        let cooledDown = lastSampleAt.map { now - $0 >= stallCooldownMs } ?? true
        guard stalledMs > staleAfterMs, !sampledThisStall, cooledDown else { continue }
        sampledThisStall = true
        lastSampleAt = now
        let epochMs = Int64(Date().timeIntervalSince1970 * 1000)
        let captured = sampleInto("\(capturePrefix).\(epochMs).\(stalledMs).sample", pid: pid)
        print(captured ? "sampled" : "failed")
        fflush(stdout)
    }
}

// MARK: - supervise

private var supervisedChildPid: pid_t = -1
private var forwardedSignal: Int32 = 0

func signalForwarder(_ signal: Int32) {
    forwardedSignal = signal
    if supervisedChildPid > 0 {
        kill(supervisedChildPid, signal)
    }
}

// Xcode 26's SDK marks WIFEXITED/WIFSIGNALED/WTERMSIG/WEXITSTATUS as function-like C macros,
// which Swift cannot import. Reimplement them over the raw wait(2) status word.
private func waitTermSig(_ status: Int32) -> Int32 { status & 0x7f }
private func waitExited(_ status: Int32) -> Bool { waitTermSig(status) == 0 }
private func waitSignaled(_ status: Int32) -> Bool {
    let termsig = waitTermSig(status)
    return termsig != 0 && termsig != 0x7f
}
private func waitExitStatus(_ status: Int32) -> Int32 { (status >> 8) & 0xff }

func exitWithChildStatus(_ status: Int32) -> Never {
    if waitExited(status) {
        exit(waitExitStatus(status))
    }
    if waitSignaled(status) {
        let termsig = waitTermSig(status)
        signal(SIGTERM, SIG_DFL)
        signal(termsig, SIG_DFL)
        raise(termsig)
        exit(128 + termsig)
    }
    exit(1)
}

// Exit status of a supervise setup failure (bad arguments, setpgid, kqueue, spawn). The supervised child was
// never started, so the caller may spawn it directly. Any other status is the child's own or a later abort.
let superviseSetupFailureStatus: Int32 = 125

func superviseSetupFailure(_ message: String) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(superviseSetupFailureStatus)
}

// TERM the group, wait up to 2 s for the direct child, then SIGKILL the whole group unconditionally so
// grandchildren that ignore TERM die too. The helper leads the group, so the final SIGKILL ends it as well:
// callers write any diagnostic before calling.
func terminateSupervisedGroup() {
    guard supervisedChildPid > 0 else { return }
    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)
    killpg(getpgrp(), SIGTERM)
    let deadline = Date().addingTimeInterval(2)
    var status: Int32 = 0
    while Date() < deadline {
        let waited = waitpid(supervisedChildPid, &status, WNOHANG)
        if waited == supervisedChildPid {
            supervisedChildPid = -1
            break
        }
        usleep(50_000)
    }
    killpg(getpgrp(), SIGKILL)
}

func abortSupervise(_ message: String? = nil) -> Never {
    if let message { FileHandle.standardError.write((message + "\n").data(using: .utf8)!) }
    terminateSupervisedGroup()
    exit(1)
}

func runSupervise(_ options: [String]) -> Never {
    guard options.count >= 4, options[0] == "--parent", let parent = pid_t(options[1]), options[2] == "--" else {
        superviseSetupFailure("usage: metis-mac-helper supervise --parent <pid> -- <cmd> [args...]")
    }
    let command = options[3]
    let childArgs = Array(options.dropFirst(3))
    guard getppid() == parent else {
        superviseSetupFailure("supervise: --parent \(parent) is not this helper's parent")
    }
    guard setpgid(0, 0) == 0 else {
        superviseSetupFailure("supervise: setpgid failed: \(String(cString: strerror(errno)))")
    }

    let kq = kqueue()
    guard kq >= 0 else { superviseSetupFailure("supervise: kqueue failed: \(String(cString: strerror(errno)))") }
    var parentEvent = kevent(
        ident: UInt(parent),
        filter: Int16(EVFILT_PROC),
        flags: UInt16(EV_ADD | EV_ENABLE),
        fflags: UInt32(NOTE_EXIT),
        data: 0,
        udata: nil
    )
    guard kevent(kq, &parentEvent, 1, nil, 0, nil) == 0 else {
        superviseSetupFailure("supervise: parent watch failed: \(String(cString: strerror(errno)))")
    }
    guard getppid() == parent else { superviseSetupFailure("supervise: parent exited before the watch was armed") }

    let argv = childArgs.map { strdup($0) } + [nil]
    defer {
        for arg in argv where arg != nil { free(arg) }
    }
    var child: pid_t = 0
    let spawnResult = command.withCString { commandC in
        argv.withUnsafeBufferPointer { buffer in
            posix_spawn(&child, commandC, nil, nil, UnsafeMutablePointer(mutating: buffer.baseAddress!), environ)
        }
    }
    guard spawnResult == 0 else {
        superviseSetupFailure("supervise: spawn failed: \(String(cString: strerror(spawnResult)))")
    }
    supervisedChildPid = child
    signal(SIGTERM, signalForwarder)
    signal(SIGINT, signalForwarder)

    var status: Int32 = 0
    while true {
        let waited = waitpid(child, &status, WNOHANG)
        if waited == child {
            supervisedChildPid = -1
            exitWithChildStatus(status)
        }
        if waited < 0 && errno != EINTR {
            abortSupervise("supervise: waitpid failed: \(String(cString: strerror(errno)))")
        }
        if getppid() != parent {
            abortSupervise()
        }
        var out = kevent()
        var timeout = timespec(tv_sec: 0, tv_nsec: 50_000_000)
        let events = kevent(kq, nil, 0, &out, 1, &timeout)
        if events > 0 {
            abortSupervise()
        }
        if events < 0 && errno != EINTR {
            abortSupervise("supervise: parent watch read failed: \(String(cString: strerror(errno)))")
        }
        if forwardedSignal != 0 {
            usleep(50_000)
        }
    }
}

// MARK: - code-identity / bundle-copies

struct CodeIdentityResult: Encodable {
    let identifier: String
    let cdhash: String
    let teamId: String
    let adhoc: Bool
}

struct BundleCopy: Encodable {
    let path: String
    let version: String
}

struct BundleCopiesResult: Encodable {
    let copies: [BundleCopy]
}

func emitJson<T: Encodable>(_ value: T, command: String) -> Never {
    do {
        let encoded = try JSONEncoder().encode(value)
        FileHandle.standardOutput.write(encoded)
        FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    } catch {
        fail("\(command): could not encode result: \(error.localizedDescription)")
    }
    exit(0)
}

func runCodeIdentity(path: String) -> Never {
    var staticCode: SecStaticCode?
    guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &staticCode) == errSecSuccess,
          let code = staticCode else {
        fail("code-identity: cannot read code at \(path)")
    }
    var infoRef: CFDictionary?
    guard SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &infoRef) == errSecSuccess,
          let info = infoRef as? [String: Any] else {
        fail("code-identity: no signing information for \(path)")
    }
    let cdhash = (info[kSecCodeInfoUnique as String] as? Data)?.map { String(format: "%02x", $0) }.joined() ?? ""
    let flags = (info[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
    emitJson(CodeIdentityResult(
        identifier: info[kSecCodeInfoIdentifier as String] as? String ?? "",
        cdhash: cdhash,
        teamId: info[kSecCodeInfoTeamIdentifier as String] as? String ?? "",
        adhoc: SecCodeSignatureFlags(rawValue: flags).contains(.adhoc)
    ), command: "code-identity")
}

func runBundleCopies(bundleId: String) -> Never {
    let copies = NSWorkspace.shared.urlsForApplications(withBundleIdentifier: bundleId).map { url in
        BundleCopy(
            path: url.path,
            version: Bundle(url: url)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        )
    }
    emitJson(BundleCopiesResult(copies: copies), command: "bundle-copies")
}

struct TccStatusResult: Encodable {
    let status: String
}

func runTccStatus(_ options: [String]) -> Never {
    guard let probe = options.first else {
        fail("usage: metis-mac-helper tcc-status <listen-event|automation> [bundle-id]")
    }
    switch probe {
    case "listen-event":
        // Read-only: CGRequestListenEventAccess is the prompting call and is deliberately never used.
        emitJson(TccStatusResult(status: CGPreflightListenEventAccess() ? "granted" : "denied"), command: "tcc-status")
    case "automation":
        guard options.count >= 2 else {
            fail("usage: metis-mac-helper tcc-status automation <bundle-id>")
        }
        let target = NSAppleEventDescriptor(bundleIdentifier: options[1])
        guard let desc = target.aeDesc else {
            fail("tcc-status: cannot address \(options[1])")
        }
        let result = AEDeterminePermissionToAutomateTarget(desc, AEEventClass(typeWildCard), AEEventID(typeWildCard), false)
        switch result {
        case noErr:
            emitJson(TccStatusResult(status: "granted"), command: "tcc-status")
        case OSStatus(errAEEventNotPermitted):
            emitJson(TccStatusResult(status: "denied"), command: "tcc-status")
        default:
            // errAEEventWouldRequireUserConsent (not asked yet), procNotFound (target not running), anything else.
            emitJson(TccStatusResult(status: "unknown"), command: "tcc-status")
        }
    default:
        fail("tcc-status: unknown probe \(probe)")
    }
}

func runAutomationAsk(bundleId: String) -> Never {
    let target = NSAppleEventDescriptor(bundleIdentifier: bundleId)
    guard let desc = target.aeDesc else {
        fail("automation-ask: cannot address \(bundleId)")
    }
    let result = AEDeterminePermissionToAutomateTarget(desc, AEEventClass(typeWildCard), AEEventID(typeWildCard), true)
    switch result {
    case noErr:
        emitJson(TccStatusResult(status: "granted"), command: "automation-ask")
    case OSStatus(errAEEventNotPermitted):
        emitJson(TccStatusResult(status: "denied"), command: "automation-ask")
    default:
        // procNotFound (target not running) and anything else: the person was not asked, so the answer is unknown.
        emitJson(TccStatusResult(status: "unknown"), command: "automation-ask")
    }
}

struct CalendarStatusResult: Encodable {
    let status: String
}

struct CalendarEventInput: Decodable {
    let subject: String
    let body: String?
    let startIso: String
    let endIso: String
}

struct CalendarEventResult: Encodable {
    let ok: Bool
    var id: String?
    var error: String?
    var subject: String?
    var startIso: String?
    var endIso: String?
    var cancelled: Bool?
}

func calendarAuthStatusName() -> String {
    let status = EKEventStore.authorizationStatus(for: .event)
    if #available(macOS 14.0, *) {
        switch status {
        case .fullAccess: return "fullAccess"
        case .writeOnly: return "writeOnly"
        case .notDetermined: return "notDetermined"
        case .restricted: return "restricted"
        case .denied: return "denied"
        default: return "denied"
        }
    }
    switch status {
    case .notDetermined: return "notDetermined"
    case .restricted: return "restricted"
    case .denied: return "denied"
    default: return "fullAccess"
    }
}

func runCalendarStatus() -> Never {
    emitJson(CalendarStatusResult(status: calendarAuthStatusName()), command: "calendar-status")
}

func runCalendarAccessAsk() -> Never {
    if calendarAuthStatusName() == "notDetermined" {
        let store = EKEventStore()
        let done = DispatchSemaphore(value: 0)
        if #available(macOS 14.0, *) {
            store.requestFullAccessToEvents { _, _ in done.signal() }
        } else {
            store.requestAccess(to: .event) { _, _ in done.signal() }
        }
        _ = done.wait(timeout: .now() + 110)
    }
    emitJson(CalendarStatusResult(status: calendarAuthStatusName()), command: "calendar-access-ask")
}

func parseCalendarDate(_ text: String) -> Date? {
    let plain = ISO8601DateFormatter()
    if let date = plain.date(from: text) { return date }
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return fractional.date(from: text)
}

func formatCalendarDate(_ date: Date) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    return formatter.string(from: date)
}

func runCalendarEventCreate() -> Never {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard let input = try? JSONDecoder().decode(CalendarEventInput.self, from: data),
          let start = parseCalendarDate(input.startIso),
          let end = parseCalendarDate(input.endIso),
          end > start else {
        emitJson(CalendarEventResult(ok: false, error: "bad_input"), command: "calendar-event-create")
    }
    // Only full access can read the event back, so write-only counts as missing.
    guard calendarAuthStatusName() == "fullAccess" else {
        emitJson(CalendarEventResult(ok: false, error: "permission"), command: "calendar-event-create")
    }
    let store = EKEventStore()
    guard let calendar = store.defaultCalendarForNewEvents else {
        emitJson(CalendarEventResult(ok: false, error: "no_calendar"), command: "calendar-event-create")
    }
    let event = EKEvent(eventStore: store)
    event.calendar = calendar
    event.title = input.subject
    event.notes = input.body
    event.startDate = start
    event.endDate = end
    do {
        try store.save(event, span: .thisEvent, commit: true)
    } catch {
        emitJson(CalendarEventResult(ok: false, error: "save_failed"), command: "calendar-event-create")
    }
    guard let identifier = event.eventIdentifier else {
        emitJson(CalendarEventResult(ok: false, error: "save_failed"), command: "calendar-event-create")
    }
    emitJson(CalendarEventResult(ok: true, id: identifier), command: "calendar-event-create")
}

func runCalendarEventRead(id: String) -> Never {
    guard calendarAuthStatusName() == "fullAccess" else {
        emitJson(CalendarEventResult(ok: false, error: "permission"), command: "calendar-event-read")
    }
    let store = EKEventStore()
    guard let event = store.event(withIdentifier: id) else {
        emitJson(CalendarEventResult(ok: false, error: "not_found"), command: "calendar-event-read")
    }
    emitJson(CalendarEventResult(
        ok: true,
        subject: event.title ?? "",
        startIso: formatCalendarDate(event.startDate),
        endIso: formatCalendarDate(event.endDate),
        cancelled: event.status == .canceled
    ), command: "calendar-event-read")
}

struct ActivatePidResult: Encodable {
    let activated: Bool
}

func runActivatePid(pidText: String) -> Never {
    guard let pid = pid_t(pidText), pid > 0, let app = NSRunningApplication(processIdentifier: pid) else {
        fail("activate-pid: no running application for \(pidText)")
    }
    func waitUntilActive(_ seconds: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(seconds)
        while !app.isActive && Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.01))
        }
        return app.isActive
    }
    _ = app.activate(options: [.activateAllWindows])
    var activated = waitUntilActive(0.15)
    if !activated, let url = app.bundleURL {
        // macOS 14 and later only honours a direct activation from the frontmost app. Ask LaunchServices instead.
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: configuration) { _, _ in }
        activated = waitUntilActive(1.2)
    }
    emitJson(ActivatePidResult(activated: activated), command: "activate-pid")
}

// MARK: - ax-focus-snapshot / ax-insert (G23, dictation insertion)

/// Applications that are terminals whatever their elements say. Anything else is classified from its element.
let axTerminalBundleIds: Set<String> = [
    "com.apple.Terminal", "com.googlecode.iterm2", "net.kovidgoyal.kitty", "com.github.wez.wezterm",
    "io.alacritty", "org.alacritty", "dev.warp.Warp-Stable", "dev.warp.Warp", "com.mitchellh.ghostty",
    "co.zeit.hyper", "org.tabby", "com.raphaelamorim.rio", "com.cmuxterm.app", "net.sourceforge.iTerm"
]
/// Label words that make a text field secure (S-13). Mirrors the Windows helper's list.
let axSecretLabelPattern = "pass(word|code|phrase)|\\bpin\\b|secret|\\bcvv\\b|security code|card number|senha|contrase\u{00F1}a|mot de passe|passwort"
/// Applications positively known to host plain text fields (no shell, no embedded terminal). Terminal-safe is the
/// DEFAULT: an application that is neither listed here nor showing a single-line field is sanitised and paste-only.
/// Browsers and editors that embed terminals (VS Code, web consoles) are deliberately not listed.
let axPlainTextBundleIds: Set<String> = [
    "com.apple.TextEdit", "com.apple.Notes", "com.apple.mail", "com.apple.iChat", "com.apple.MobileSMS",
    "com.apple.iWork.Pages", "com.apple.iWork.Keynote", "com.apple.reminders", "com.apple.stickies",
    "com.microsoft.Word", "com.microsoft.Outlook", "notion.id", "md.obsidian", "com.tinyspeck.slackmacgap"
]
/// AX calls to a hung application block for the system default (about 6 s). One second per call, an internal clock:
/// the clipboard is not touched once 3 s are used, and every wait after it is over by 5 s, well before the 8 s kill.
let axMessagingTimeout: Float = 1.0
let axClipboardGateSeconds: TimeInterval = 3.0
let axPasteDeadlineSeconds: TimeInterval = 5.0
/// Statuses that mean the attribute was NOT written. Anything else (a messaging timeout, an unknown error) may
/// still be applied late by the application: that is "attempted", never "nothing written".
let axDefiniteRefusals: Set<AXError> = [.attributeUnsupported, .notImplemented, .illegalArgument]
let axMaxValueUnits = 4_000_000
let axMaxInsertUnits = 32_768
let axMaxClipboardBytes = 16 * 1_024 * 1_024

func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

func sha256Hex(_ text: String) -> String {
    sha256Hex(Data(text.utf8))
}

struct AxRectOut: Encodable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let unit: String
}

struct AxSnapshot {
    let element: AXUIElement
    let pid: pid_t
    let bundleId: String
    let processStartMs: Int64
    let windowId: String
    let role: String
    let subrole: String
    let token: String
    let secure: Bool
    let editable: Bool
    let terminal: Bool
    /// Never set for a secure field: the value of one is not read.
    let value: String?
    let valueTooLarge: Bool
    let selection: CFRange?
    let caretRect: AxRectOut?
    let beforeCaret: String?
    let afterCaret: String?
    let secureInputApp: String?
    /// Chooses the writing style only. Never set for a secure field.
    let windowTitle: String?
}

enum AxResolution {
    case permission
    case noFocus
    case secure(AxSnapshot)
    case found(AxSnapshot)
}

private var axManualUnlockedPids = Set<pid_t>()

func axCopy(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success ? value : nil
}

func axText(_ element: AXUIElement, _ attribute: String) -> String {
    (axCopy(element, attribute) as? String) ?? ""
}

func axRange(_ element: AXUIElement) -> CFRange? {
    guard let raw = axCopy(element, kAXSelectedTextRangeAttribute as String),
          CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
    var range = CFRange()
    guard AXValueGetValue(raw as! AXValue, .cfRange, &range), range.location >= 0, range.length >= 0 else { return nil }
    return range
}

func axCaretRect(_ element: AXUIElement, selection: CFRange?) -> AxRectOut? {
    if var sel = selection {
        if let rangeValue = AXValueCreate(.cfRange, &sel) {
            var raw: CFTypeRef?
            if AXUIElementCopyParameterizedAttributeValue(
                element,
                kAXBoundsForRangeParameterizedAttribute as CFString,
                rangeValue,
                &raw
            ) == .success, let value = raw, CFGetTypeID(value) == AXValueGetTypeID() {
                var rect = CGRect.zero
                if AXValueGetValue(value as! AXValue, .cgRect, &rect),
                   rect.origin.x.isFinite, rect.origin.y.isFinite,
                   rect.size.width.isFinite, rect.size.height.isFinite,
                   rect.size.width >= 0, rect.size.height > 0 {
                    return AxRectOut(
                        x: Double(rect.origin.x),
                        y: Double(rect.origin.y),
                        width: Double(rect.size.width),
                        height: Double(rect.size.height),
                        unit: "dip"
                    )
                }
            }
        }
    }
    if let posRaw = axCopy(element, kAXPositionAttribute as String),
       let sizeRaw = axCopy(element, kAXSizeAttribute as String),
       CFGetTypeID(posRaw) == AXValueGetTypeID(),
       CFGetTypeID(sizeRaw) == AXValueGetTypeID() {
        var pos = CGPoint.zero
        var size = CGSize.zero
        if AXValueGetValue(posRaw as! AXValue, .cgPoint, &pos),
           AXValueGetValue(sizeRaw as! AXValue, .cgSize, &size),
           pos.x.isFinite, pos.y.isFinite, size.width.isFinite, size.height.isFinite,
           size.width > 0, size.height > 0 {
            return AxRectOut(
                x: Double(pos.x),
                y: Double(pos.y),
                width: Double(size.width),
                height: Double(size.height),
                unit: "dip"
            )
        }
    }
    return nil
}

func axSettable(_ element: AXUIElement, _ attribute: String) -> Bool {
    var settable: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(element, attribute as CFString, &settable) == .success && settable.boolValue
}

/// Strictly bounded surrounding-character readback (max 2 chars before and 2 chars after selection).
/// Called ONLY on non-secure fields so Smart Insertion Spacing works without exfiltrating field text.
func axSurroundingChars(_ value: String, selection: CFRange) -> (before: String?, after: String?) {
    let utf16 = value.utf16
    let count = utf16.count
    guard selection.location >= 0, selection.length >= 0, selection.location + selection.length <= count else {
        return (nil, nil)
    }
    let startU16 = utf16.index(utf16.startIndex, offsetBy: selection.location)
    let endU16 = utf16.index(utf16.startIndex, offsetBy: selection.location + selection.length)
    guard let startIdx = String.Index(startU16, within: value),
          let endIdx = String.Index(endU16, within: value) else {
        return (nil, nil)
    }
    let rawBefore = String(value[..<startIdx].suffix(2))
    let rawAfter = String(value[endIdx...].prefix(2))
    let before = rawBefore.utf16.count <= 4 ? rawBefore : nil
    let after = rawAfter.utf16.count <= 4 ? rawAfter : nil
    return (before, after)
}

/// Attributes the process holding macOS Secure Event Input via IOKit IOConsoleUsers.
func axSecureInputAppName() -> String? {
    guard IsSecureEventInputEnabled() else { return nil }
    let root = IORegistryGetRootEntry(kIOMainPortDefault)
    guard root != 0 else { return nil }
    defer { IOObjectRelease(root) }
    guard let prop = IORegistryEntryCreateCFProperty(
        root, "IOConsoleUsers" as CFString, kCFAllocatorDefault, 0
    )?.takeRetainedValue(),
          let users = prop as? [[String: Any]] else {
        return nil
    }
    for user in users {
        guard let rawPid = user["kCGSSessionSecureInputPID"] as? NSNumber else { continue }
        let pid = pid_t(rawPid.int32Value)
        guard pid > 0 else { continue }
        if let name = NSRunningApplication(processIdentifier: pid)?.localizedName, !name.isEmpty {
            return String(name.prefix(80))
        }
        var buf = [CChar](repeating: 0, count: 256)
        let len = proc_name(pid, &buf, UInt32(buf.count))
        if len > 0 {
            let name = String(cString: buf)
            if !name.isEmpty { return String(name.prefix(80)) }
        }
    }
    return nil
}

/// Looks at the frontmost application's focused element. Read-only; Accessibility trust is checked without a prompt.
func resolveFocusedElement() -> AxResolution {
    guard AXIsProcessTrusted() else { return .permission }
    guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier > 0 else { return .noFocus }
    let appElement = AXUIElementCreateApplication(app.processIdentifier)
    _ = AXUIElementSetMessagingTimeout(appElement, axMessagingTimeout)
    var focusedRaw = axCopy(appElement, kAXFocusedUIElementAttribute as String)
    if focusedRaw == nil, !axManualUnlockedPids.contains(app.processIdentifier) {
        axManualUnlockedPids.insert(app.processIdentifier)
        _ = AXUIElementSetAttributeValue(appElement, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        focusedRaw = axCopy(appElement, kAXFocusedUIElementAttribute as String)
    }
    guard let raw = focusedRaw, CFGetTypeID(raw) == AXUIElementGetTypeID() else { return .noFocus }
    let element = raw as! AXUIElement
    _ = AXUIElementSetMessagingTimeout(element, axMessagingTimeout)
    var owner: pid_t = 0
    guard AXUIElementGetPid(element, &owner) == .success, owner == app.processIdentifier else { return .noFocus }

    let bundleId = app.bundleIdentifier ?? "pid-\(app.processIdentifier)"
    let role = axText(element, kAXRoleAttribute as String)
    let subrole = axText(element, kAXSubroleAttribute as String)
    let roleDescription = axText(element, kAXRoleDescriptionAttribute as String).lowercased()
    let description = axText(element, kAXDescriptionAttribute as String).lowercased()
    // Secure: a secure text field, or the system says secure keyboard input is on (a password prompt anywhere).
    // A text field that names itself a password (title, description, placeholder) is secure even when the application
    // does not use the secure subrole (S-13), as on Windows (metis-win-ax.ps1).
    let labelText = [kAXTitleAttribute, kAXPlaceholderValueAttribute].map { axText(element, $0 as String) }
        .joined(separator: " ") + " " + description + " " + roleDescription
    let namesSecret = (role == (kAXTextFieldRole as String) || role == (kAXTextAreaRole as String)
        || role == (kAXComboBoxRole as String))
        && labelText.count <= 400
        && labelText.range(of: axSecretLabelPattern, options: [.regularExpression, .caseInsensitive]) != nil
    let secure = subrole == (kAXSecureTextFieldSubrole as String)
        || subrole.localizedCaseInsensitiveContains("secure")
        || roleDescription.contains("secure")
        || namesSecret
        || IsSecureEventInputEnabled()
    // Terminal-safe is the default. Only a positively known plain-text host skips the sink: a listed application,
    // or a single-line field (a shell is never one). A terminal signal always wins over a positive one.
    let terminalHost = axTerminalBundleIds.contains(bundleId)
        || description.contains("terminal") || roleDescription.contains("terminal") || description == "shell"
        || subrole.localizedCaseInsensitiveContains("terminal") || subrole.localizedCaseInsensitiveContains("console")
    let singleLine = role == (kAXTextFieldRole as String) || role == (kAXComboBoxRole as String)
    let plainHost = !terminalHost && (axPlainTextBundleIds.contains(bundleId) || singleLine)
    let terminal = !plainHost

    var windowHash = "none"
    var windowTitle: String?
    if let windowRaw = axCopy(element, kAXWindowAttribute as String), CFGetTypeID(windowRaw) == AXUIElementGetTypeID() {
        windowHash = String(CFHash(windowRaw))
        if !secure {
            windowTitle = String(axText(windowRaw as! AXUIElement, kAXTitleAttribute as String).prefix(300))
        }
    }
    let windowId = "w" + String(sha256Hex("\(owner)|\(windowHash)").prefix(16))
    let token = String(sha256Hex("\(owner)|\(windowHash)|\(role)|\(subrole)|\(CFHash(element))").prefix(32))
    let textRole = role == (kAXTextFieldRole as String) || role == (kAXTextAreaRole as String)
        || role == (kAXComboBoxRole as String)
    let editable = textRole && axSettable(element, kAXValueAttribute as String) || terminalHost && textRole

    var value: String?
    var tooLarge = false
    var selection: CFRange?
    var caretRect: AxRectOut?
    var beforeCaret: String?
    var afterCaret: String?
    let secureInputApp: String? = secure ? axSecureInputAppName() : nil
    if !secure {
        if let text = axCopy(element, kAXValueAttribute as String) as? String {
            if text.utf16.count > axMaxValueUnits { tooLarge = true } else { value = text }
        }
        selection = axRange(element)
        caretRect = axCaretRect(element, selection: selection)
        if let val = value, let sel = selection {
            let surrounding = axSurroundingChars(val, selection: sel)
            beforeCaret = surrounding.before
            afterCaret = surrounding.after
        }
    }
    // A missing launch date is no process identity: never 0, which would let two unknown processes match.
    guard let launchDate = app.launchDate else { return .noFocus }
    let launch = Int64(launchDate.timeIntervalSince1970 * 1000)
    guard launch > 0 else { return .noFocus }
    let snapshot = AxSnapshot(
        element: element, pid: owner, bundleId: bundleId, processStartMs: launch, windowId: windowId,
        role: role, subrole: subrole, token: token, secure: secure, editable: editable, terminal: terminal,
        value: value, valueTooLarge: tooLarge, selection: selection, caretRect: caretRect,
        beforeCaret: beforeCaret, afterCaret: afterCaret, secureInputApp: secureInputApp, windowTitle: windowTitle
    )
    return secure ? .secure(snapshot) : .found(snapshot)
}

struct AxSelectionOut: Encodable {
    let location: Int
    let length: Int
}

struct AxSnapshotResult: Encodable {
    /// ok | permission | no_focus
    let status: String
    let pid: Int32?
    let bundleId: String?
    let processStartMs: Int64?
    let windowId: String?
    let role: String?
    let subrole: String?
    let token: String?
    let secure: Bool
    let editable: Bool
    let terminal: Bool
    let valueHash: String?
    let valueLength: Int?
    let valueTooLarge: Bool
    let selection: AxSelectionOut?
    let caretRect: AxRectOut?
    let beforeCaret: String?
    let afterCaret: String?
    let secureInputApp: String?
    let windowTitle: String?
}

func axSnapshotResult(_ resolution: AxResolution) -> AxSnapshotResult {
    func empty(_ status: String) -> AxSnapshotResult {
        AxSnapshotResult(status: status, pid: nil, bundleId: nil, processStartMs: nil, windowId: nil, role: nil,
                         subrole: nil, token: nil, secure: false, editable: false, terminal: false, valueHash: nil,
                         valueLength: nil, valueTooLarge: false, selection: nil, caretRect: nil,
                         beforeCaret: nil, afterCaret: nil, secureInputApp: nil, windowTitle: nil)
    }
    switch resolution {
    case .permission: return empty("permission")
    case .noFocus: return empty("no_focus")
    case .secure(let s), .found(let s):
        return AxSnapshotResult(
            status: "ok", pid: s.pid, bundleId: s.bundleId, processStartMs: s.processStartMs, windowId: s.windowId,
            role: s.role, subrole: s.subrole, token: s.token, secure: s.secure, editable: s.editable,
            terminal: s.terminal, valueHash: s.value.map { sha256Hex($0) }, valueLength: s.value?.utf16.count,
            valueTooLarge: s.valueTooLarge,
            selection: s.selection.map { AxSelectionOut(location: $0.location, length: $0.length) },
            caretRect: s.caretRect,
            beforeCaret: s.beforeCaret,
            afterCaret: s.afterCaret,
            secureInputApp: s.secureInputApp,
            windowTitle: s.windowTitle
        )
    }
}

func runAxFocusSnapshot() -> Never {
    emitJson(axSnapshotResult(resolveFocusedElement()), command: "ax-focus-snapshot")
}

/// The inert-text sink, applied to every target (S-12: a newline must not reach a form field through the paste
/// fallback); only the trailing-blank trim is terminal-only. A dictation can never run a command.
/// Control characters (newline, return, tab, escape, the
/// C1 range, DEL), line and paragraph separators and bidi overrides become a space (line breaks) or are dropped,
/// then trailing blanks are trimmed, so no Return can be sent.
func terminalSafe(_ text: String, trimTrailing: Bool = true) -> String {
    var out = String.UnicodeScalarView()
    for scalar in text.unicodeScalars {
        let v = scalar.value
        switch v {
        case 0x0A, 0x0D, 0x09, 0x0B, 0x0C, 0x85, 0x2028, 0x2029:
            out.append(" ")
        case 0x00...0x1F, 0x7F...0x9F, 0x200E, 0x200F, 0x202A...0x202E, 0x2066...0x2069:
            continue
        default:
            out.append(scalar)
        }
    }
    // Trimmed on Unicode scalars: String.last is a Character, and U+0600 followed by a space is a single one.
    if trimTrailing { while let last = out.last, last == " " { out.removeLast() } }
    return String(out)
}

struct AxInsertRequest: Decodable {
    let pid: Int32
    let processStartMs: Int64
    let windowId: String
    let token: String
    let valueHash: String
    let valueLength: Int
    let selectionLocation: Int
    let selectionLength: Int
    let text: String
    let allowPaste: Bool, preferPaste: Bool? // preferPaste: per-app rule, skip the AX write and paste (needs allowPaste)
}

struct AxInsertResult: Encodable {
    /// verified | unverified | refused | unsupported
    let outcome: String
    /// secure_field | target_changed | permission | unsupported | invalid_request
    let reason: String?
    /// ax | paste | none
    let method: String
    let terminal: Bool
    /// The text was changed by the terminal sink before it was written.
    let sanitized: Bool
    let textHash: String?
    let textLength: Int
    /// not_used | restored | kept_newer | left_unrestored
    let clipboard: String
    /// A write (an AX set or the paste key) may have reached the application, whatever the outcome says.
    let attempted: Bool
}

func axInsertResult(
    _ outcome: String, reason: String? = nil, method: String = "none", terminal: Bool = false,
    sanitized: Bool = false, text: String = "", clipboard: String = "not_used", attempted: Bool = false
) -> AxInsertResult {
    AxInsertResult(
        outcome: outcome, reason: reason, method: method, terminal: terminal, sanitized: sanitized,
        textHash: text.isEmpty ? nil : sha256Hex(text), textLength: text.utf16.count, clipboard: clipboard,
        attempted: attempted
    )
}

/// The value after replacing the range [location, location+length) of `value` (UTF-16 units) with `text`.
func axExpectedValue(_ value: String, location: Int, length: Int, text: String) -> String? {
    let units = Array(value.utf16)
    guard location >= 0, length >= 0, location + length <= units.count else { return nil }
    let merged = Array(units[0..<location]) + Array(text.utf16) + Array(units[(location + length)...])
    return String(utf16CodeUnits: merged, count: merged.count)
}

/// Polls the element's value until it hashes to `expected` or the time is up.
func axWaitForValue(_ element: AXUIElement, expectedHash: String, seconds: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    repeat {
        if let now = axCopy(element, kAXValueAttribute as String) as? String, sha256Hex(now) == expectedHash { return true }
        RunLoop.current.run(until: Date().addingTimeInterval(0.03))
    } while Date() < deadline
    return false
}

/// After the paste key: polls until the field shows the paste was handled (the value is the expected one, or the
/// value or the selection moved) or the deadline passes. `verified` is only the exact expected value.
func axPollPaste(
    _ element: AXUIElement, originalHash: String, selection: CFRange?, expectedHash: String, deadline: Date
) -> (verified: Bool, consumed: Bool) {
    var consumed = false
    repeat {
        if let now = axCopy(element, kAXValueAttribute as String) as? String {
            let hash = sha256Hex(now)
            if hash == expectedHash { return (true, true) }
            if hash != originalHash { consumed = true }
        }
        if let range = axRange(element), let before = selection,
           range.location != before.location || range.length != before.length { consumed = true }
        RunLoop.current.run(until: Date().addingTimeInterval(0.03))
    } while Date() < deadline
    return (false, consumed)
}

struct SavedPasteboard {
    /// The pasteboard's change count at the moment the contents were read: the owner of what was saved.
    let changeCount: Int
    let items: [[(NSPasteboard.PasteboardType, Data)]]
}

let axChromiumCustomDataType = NSPasteboard.PasteboardType("org.chromium.web-custom-data")

func savePasteboard(_ pasteboard: NSPasteboard) -> SavedPasteboard? {
    let count = pasteboard.changeCount
    var total = 0
    var items: [[(NSPasteboard.PasteboardType, Data)]] = []
    for item in pasteboard.pasteboardItems ?? [] {
        var entries: [(NSPasteboard.PasteboardType, Data)] = []
        for type in item.types {
            // Skip Chromium web-custom-data to avoid synchronous browser pasteboard IPC stalls.
            if type == axChromiumCustomDataType { continue }
            guard let data = item.data(forType: type) else { continue }
            total += data.count
            if total > axMaxClipboardBytes { return nil }
            entries.append((type, data))
        }
        items.append(entries)
    }
    // A copy that landed while the contents were being read makes the snapshot stale: never act on it.
    guard pasteboard.changeCount == count else { return nil }
    return SavedPasteboard(changeCount: count, items: items)
}

func restorePasteboard(_ pasteboard: NSPasteboard, _ saved: SavedPasteboard) {
    pasteboard.clearContents()
    let restored = saved.items.map { entries -> NSPasteboardItem in
        let item = NSPasteboardItem()
        for (type, data) in entries { item.setData(data, forType: type) }
        return item
    }
    if !restored.isEmpty { pasteboard.writeObjects(restored) }
}

func axSameTarget(_ snapshot: AxSnapshot, _ request: AxInsertRequest) -> Bool {
    snapshot.pid == request.pid && snapshot.processStartMs > 0 && snapshot.processStartMs == request.processStartMs
        && snapshot.windowId == request.windowId && snapshot.token == request.token
}

/// The field is still exactly what the guard bound: identity, editability, value AND selection.
func axStillBound(_ snapshot: AxSnapshot, _ request: AxInsertRequest) -> Bool {
    guard axSameTarget(snapshot, request), snapshot.editable, let value = snapshot.value,
          let selection = snapshot.selection else { return false }
    return sha256Hex(value) == request.valueHash && value.utf16.count == request.valueLength
        && selection.location == request.selectionLocation && selection.length == request.selectionLength
}

/// Detects the DOM placeholder overlay trap on AXTextArea: when a non-empty placeholder equals
/// the current field value, direct AX mutation overwrites or collides with placeholder text, so
/// refuse direct AX write and fall through cleanly to Cmd+V.
func axIsPlaceholderTrap(_ element: AXUIElement, role: String, currentValue: String) -> Bool {
    guard role == (kAXTextAreaRole as String), !currentValue.isEmpty else { return false }
    let placeholder = axText(element, kAXPlaceholderValueAttribute as String)
    return !placeholder.isEmpty && placeholder == currentValue
}

func runAxInsert() -> Never {
    let axStarted = Date()
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard let request = try? JSONDecoder().decode(AxInsertRequest.self, from: input),
          request.pid > 0, request.processStartMs > 0, request.selectionLocation >= 0, request.selectionLength >= 0, !request.text.isEmpty,
          request.text.utf16.count <= axMaxInsertUnits else {
        emitJson(axInsertResult("refused", reason: "invalid_request"), command: "ax-insert")
    }
    // 1. Look again, right now. Secure and permission win over everything else.
    let snapshot: AxSnapshot
    switch resolveFocusedElement() {
    case .permission: emitJson(axInsertResult("refused", reason: "permission"), command: "ax-insert")
    case .noFocus: emitJson(axInsertResult("refused", reason: "target_changed"), command: "ax-insert")
    case .secure: emitJson(axInsertResult("refused", reason: "secure_field"), command: "ax-insert")
    case .found(let found): snapshot = found
    }
    // 2. Compare: process, window, element and the exact value and selection the guard bound.
    guard axSameTarget(snapshot, request), let before = snapshot.value, sha256Hex(before) == request.valueHash,
          before.utf16.count == request.valueLength, let selection = snapshot.selection,
          selection.location == request.selectionLocation, selection.length == request.selectionLength else {
        emitJson(axInsertResult("refused", reason: "target_changed", terminal: snapshot.terminal), command: "ax-insert")
    }
    guard snapshot.editable else {
        emitJson(axInsertResult("unsupported", reason: "unsupported", terminal: snapshot.terminal), command: "ax-insert")
    }
    let terminal = snapshot.terminal
    let text = terminalSafe(request.text, trimTrailing: terminal)
    let sanitized = text != request.text
    guard !text.isEmpty else {
        emitJson(axInsertResult("refused", reason: "invalid_request", terminal: terminal, sanitized: sanitized), command: "ax-insert")
    }
    guard let expected = axExpectedValue(before, location: selection.location, length: selection.length, text: text) else {
        emitJson(axInsertResult("refused", reason: "target_changed", terminal: terminal), command: "ax-insert")
    }
    let expectedHash = sha256Hex(expected)

    // 3. AX insertion by selected-text replacement. Terminals never take this path: their text area is the
    //    scrollback, not the shell, so only a paste reaches the command line. Also refuse direct AX write
    //    when an AXTextArea value matches its non-empty placeholder (DOM placeholder overlay trap).
    if !terminal, axSettable(snapshot.element, kAXSelectedTextAttribute as String),
       !axIsPlaceholderTrap(snapshot.element, role: snapshot.role, currentValue: before),
       !(request.allowPaste && request.preferPaste == true) {
        let status = AXUIElementSetAttributeValue(snapshot.element, kAXSelectedTextAttribute as CFString, text as CFString)
        if status == .success || !axDefiniteRefusals.contains(status) {
            // Only a definite refusal means nothing was written. A success, a messaging timeout or any other status
            // may still be applied (late) by the application: never retried and never pasted over.
            let verified = status == .success
                && axWaitForValue(snapshot.element, expectedHash: expectedHash, seconds: 0.5)
            emitJson(axInsertResult(verified ? "verified" : "unverified", method: "ax", sanitized: sanitized, text: text,
                                    attempted: true), command: "ax-insert")
        }
        // A definite refusal: nothing was written, so the paste fallback may run.
    }
    guard request.allowPaste else {
        emitJson(axInsertResult("unsupported", reason: "unsupported", terminal: terminal), command: "ax-insert")
    }

    // 4. Paste fallback with a clipboard ownership token.
    let pasteboard = NSPasteboard.general
    guard let saved = savePasteboard(pasteboard) else {
        emitJson(axInsertResult("unsupported", reason: "unsupported", terminal: terminal), command: "ax-insert")
    }
    // The front application and the field must still be the same one at the moment of the paste.
    switch resolveFocusedElement() {
    case .found(let again) where axStillBound(again, request) && again.terminal == terminal:
        break
    case .permission:
        emitJson(axInsertResult("refused", reason: "permission", terminal: terminal), command: "ax-insert")
    case .secure:
        emitJson(axInsertResult("refused", reason: "secure_field", terminal: terminal), command: "ax-insert")
    default:
        emitJson(axInsertResult("refused", reason: "target_changed", terminal: terminal), command: "ax-insert")
    }
    // Nothing of the user's may be overwritten that this helper did not save: a copy made during the look above wins.
    guard pasteboard.changeCount == saved.changeCount else {
        emitJson(axInsertResult("refused", reason: "target_changed", terminal: terminal), command: "ax-insert")
    }
    // A slow application: leave the clipboard alone once the internal clock says the rest could outlive the kill.
    guard Date().timeIntervalSince(axStarted) < axClipboardGateSeconds else {
        emitJson(axInsertResult("refused", reason: "target_changed", terminal: terminal), command: "ax-insert")
    }
    let concealed = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
    let transient = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
    let transientLegacy = NSPasteboard.PasteboardType("de.petermaurer.TransientPasteboardType")
    let token = pasteboard.declareTypes([.string, concealed, transient, transientLegacy], owner: nil)
    let wrote = pasteboard.setString(text, forType: .string)
        && pasteboard.setData(Data(), forType: concealed)
        && pasteboard.setData(Data(), forType: transient)
        && pasteboard.setData(Data(), forType: transientLegacy)
    guard wrote, pasteboard.changeCount == token else {
        // Still ours (a partial write): give the user's contents back. A newer copy is never touched.
        if pasteboard.changeCount == token { restorePasteboard(pasteboard, saved) }
        emitJson(axInsertResult("refused", reason: "target_changed", terminal: terminal), command: "ax-insert")
    }
    // Every exit from here on restores the user's clipboard first, and only while it is still the helper's own.
    func restoreOwned() -> String {
        if pasteboard.changeCount == token {
            restorePasteboard(pasteboard, saved)
            return "restored"
        }
        return "kept_newer"
    }
    guard let source = CGEventSource(stateID: .hidSystemState),
          let down = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: 9, keyDown: false) else {
        let clipboard = restoreOwned()
        emitJson(axInsertResult("unsupported", reason: "unsupported", terminal: terminal, clipboard: clipboard), command: "ax-insert")
    }
    // The last look before the key: focus can move to a password prompt within the same process.
    guard !IsSecureEventInputEnabled() else {
        let clipboard = restoreOwned()
        emitJson(axInsertResult("refused", reason: "secure_field", terminal: terminal, clipboard: clipboard), command: "ax-insert")
    }
    down.flags = .maskCommand
    up.flags = .maskCommand
    down.postToPid(request.pid)
    up.postToPid(request.pid)
    // The clipboard goes back only once the field shows the paste was handled, so a slow application is not left to
    // paste the user's earlier clipboard. If that is never seen, the result is unverified (never a second paste) and
    // the clipboard is still restored. A terminal has no readback worth trusting: it waits longer and is never verified.
    let window: TimeInterval = terminal ? 1.5 : 2.5
    let deadline = min(Date().addingTimeInterval(window), axStarted.addingTimeInterval(axPasteDeadlineSeconds))
    let polled = axPollPaste(snapshot.element, originalHash: request.valueHash, selection: snapshot.selection,
                             expectedHash: expectedHash, deadline: deadline)
    let verified = !terminal && polled.verified
    let clipboard = restoreOwned()
    emitJson(axInsertResult(verified ? "verified" : "unverified", method: "paste", terminal: terminal,
                            sanitized: sanitized, text: text, clipboard: clipboard, attempted: true), command: "ax-insert")
}

// MARK: - entry point

let arguments = CommandLine.arguments
guard arguments.count >= 2 else {
    fail("usage: metis-mac-helper <watch-frontmost|ocr|transcribe|screen-metrics|stat-flags|proc-info|supervise|stall-watch|code-identity|bundle-copies|tcc-status|automation-ask|activate-pid|ax-focus-snapshot|ax-insert|watch-modifiers|calendar-status|calendar-access-ask|calendar-event-create|calendar-event-read> [path|-]")
}
switch arguments[1] {
case "watch-frontmost":
    watchFrontmost()
case "watch-modifiers":
    watchModifiers(Array(arguments.dropFirst(2)))
case "ocr":
    if arguments.count >= 3 && arguments[2] == "--serve" {
        runOcrServer()
    } else {
        runOcr(inputPath: arguments.count >= 3 ? arguments[2] : "-")
    }
case "transcribe":
    guard arguments.count >= 3 else {
        fail("usage: metis-mac-helper transcribe <wav-path> [locale]")
    }
    runTranscribe(path: arguments[2], localeIdentifier: arguments.count >= 4 ? arguments[3] : nil)
case "screen-metrics":
    runScreenMetrics()
case "stat-flags":
    runStatFlags()
case "proc-info":
    guard arguments.count >= 3 else {
        fail("usage: metis-mac-helper proc-info <pid>")
    }
    runProcInfo(pidText: arguments[2])
case "supervise":
    runSupervise(Array(arguments.dropFirst(2)))
case "stall-watch":
    runStallWatch(Array(arguments.dropFirst(2)))
case "code-identity":
    guard arguments.count >= 3 else {
        fail("usage: metis-mac-helper code-identity <path>")
    }
    runCodeIdentity(path: arguments[2])
case "bundle-copies":
    guard arguments.count >= 3 else {
        fail("usage: metis-mac-helper bundle-copies <bundle-id>")
    }
    runBundleCopies(bundleId: arguments[2])
case "tcc-status":
    runTccStatus(Array(arguments.dropFirst(2)))
case "automation-ask":
    guard arguments.count >= 3 else {
        fail("usage: metis-mac-helper automation-ask <bundle-id>")
    }
    runAutomationAsk(bundleId: arguments[2])
case "calendar-status":
    runCalendarStatus()
case "calendar-access-ask":
    runCalendarAccessAsk()
case "calendar-event-create":
    runCalendarEventCreate()
case "calendar-event-read":
    guard arguments.count >= 3 else {
        fail("usage: metis-mac-helper calendar-event-read <id>")
    }
    runCalendarEventRead(id: arguments[2])
case "activate-pid":
    guard arguments.count >= 3 else {
        fail("usage: metis-mac-helper activate-pid <pid>")
    }
    runActivatePid(pidText: arguments[2])
case "ax-focus-snapshot":
    runAxFocusSnapshot()
case "ax-insert":
    runAxInsert()
default:
    fail("unknown command: \(arguments[1])")
}
