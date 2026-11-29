import AppKit
import Foundation

struct Card {
    let name: String
    let category: String
    let lines: [String]
    let dark: Bool
    let small: Bool
    let code: Bool
    let wide: Int
    let high: Int
}

let cards = [
    Card(
        name: "slides",
        category: "slides",
        lines: ["Quarterly plan", "Ship the build", "Measure the gate"],
        dark: false,
        small: false,
        code: false,
        wide: 1200,
        high: 800
    ),
    Card(
        name: "code",
        category: "code",
        lines: ["func add(left: Int, right: Int) -> Int {", "return left + right", "}"],
        dark: false,
        small: false,
        code: true,
        wide: 1200,
        high: 800
    ),
    Card(
        name: "chat",
        category: "chat",
        lines: ["User: the patch is ready", "Bot: tests passed"],
        dark: false,
        small: false,
        code: false,
        wide: 1200,
        high: 800
    ),
    Card(
        name: "small-ui",
        category: "small-ui",
        lines: ["Save", "Cancel", "Settings"],
        dark: false,
        small: true,
        code: false,
        wide: 1200,
        high: 800
    ),
    Card(
        name: "dark",
        category: "dark",
        lines: ["Night mode label", "Dim panel text"],
        dark: true,
        small: false,
        code: false,
        wide: 1200,
        high: 800
    ),
    Card(
        name: "fr",
        category: "fr",
        lines: ["Bonjour le monde", "Les fenêtres sont ouvertes"],
        dark: false,
        small: false,
        code: false,
        wide: 1200,
        high: 800
    ),
    Card(
        name: "en",
        category: "en",
        lines: ["Hello from the screen", "The quick brown fox"],
        dark: false,
        small: false,
        code: false,
        wide: 1200,
        high: 800
    ),
    Card(
        name: "speed-base",
        category: "speed",
        lines: ["Screen sample for the speed gate", "Token alpha"],
        dark: false,
        small: false,
        code: false,
        wide: 2560,
        high: 1440
    ),
    Card(
        name: "speed-next",
        category: "speed",
        lines: ["Screen sample for the speed gate", "Token beta"],
        dark: false,
        small: false,
        code: false,
        wide: 2560,
        high: 1440
    )
]

func draw(_ card: Card) -> Data {
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: card.wide,
        pixelsHigh: card.high,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: card.wide * 4,
        bitsPerPixel: 32
    ) else {
        fputs("bitmap failed\n", stderr)
        exit(1)
    }
    let background = card.dark ? NSColor(calibratedWhite: 0.12, alpha: 1) : NSColor.white
    let foreground = card.dark ? NSColor.white : NSColor.black
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    background.setFill()
    NSRect(x: 0, y: 0, width: card.wide, height: card.high).fill()
    var cursor = CGFloat(card.high) - 64
    for (index, line) in card.lines.enumerated() {
        let point: CGFloat = card.small ? 13 : (card.code ? 22 : (index == 0 ? 36 : 24))
        let font = card.code
            ? NSFont.monospacedSystemFont(ofSize: point, weight: .regular)
            : NSFont.systemFont(ofSize: point, weight: .regular)
        let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: foreground]
        (line as NSString).draw(at: NSPoint(x: 48, y: cursor - point), withAttributes: attrs)
        cursor -= point * 1.8
    }
    NSGraphicsContext.restoreGraphicsState()
    guard let png = rep.representation(using: .png, properties: [:]) else {
        fputs("png failed\n", stderr)
        exit(1)
    }
    return png
}

let root = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : ".", isDirectory: true)
try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
var truth: [[String: String]] = []
for card in cards {
    try draw(card).write(to: root.appendingPathComponent("\(card.name).png"))
    if card.category == "speed" { continue }
    truth.append([
        "name": card.name,
        "category": card.category,
        "text": card.lines.joined(separator: "\n")
    ])
}
let data = try JSONSerialization.data(withJSONObject: truth, options: [.prettyPrinted, .sortedKeys])
try data.write(to: root.appendingPathComponent("truth.json"))
