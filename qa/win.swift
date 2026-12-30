import CoreGraphics
import Foundation
// Prints the windows on screen that belong to the process given as the first argument.
let pid = Int(CommandLine.arguments[1]) ?? 0
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
for w in list where (w[kCGWindowOwnerPID as String] as? Int ?? 0) == pid {
  let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
  print("\(w[kCGWindowOwnerName as String] as? String ?? "?") \(b["Width"] ?? 0)x\(b["Height"] ?? 0)")
}
