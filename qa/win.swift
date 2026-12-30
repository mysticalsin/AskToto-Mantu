import CoreGraphics
import Foundation
// The windows on screen of one process, front to back: size, place, level, and whether another window of it covers the middle.
let pid = Int(CommandLine.arguments[1]) ?? 0
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
var before: [CGRect] = []
for w in list where (w[kCGWindowOwnerPID as String] as? Int ?? 0) == pid {
  let r = CGRect(dictionaryRepresentation: (w[kCGWindowBounds as String] as! CFDictionary)) ?? .zero
  let covered = before.contains { $0.contains(CGPoint(x: r.midX, y: r.midY)) }
  print("\(Int(r.width))x\(Int(r.height)) at \(Int(r.minX)),\(Int(r.minY)) level \(w[kCGWindowLayer as String] as? Int ?? 0)\(covered ? " COVERED" : "")")
  before.append(r)
}
