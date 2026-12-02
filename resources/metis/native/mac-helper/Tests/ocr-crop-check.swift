import CoreGraphics
import Foundation
import ImageIO

func fail(_ message: String) -> Never {
    fputs("ocr: \(message)\n", stderr)
    exit(1)
}

func die(_ message: String) -> Never {
    fputs("FAIL \(message)\n", stderr)
    exit(1)
}

func painted() -> CGImage {
    let width = 80
    let height = 80
    guard let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { die("context") }
    ctx.setFillColor(CGColor(red: 0, green: 0, blue: 1, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height / 2))
    ctx.setFillColor(CGColor(red: 1, green: 0, blue: 0, alpha: 1))
    ctx.fill(CGRect(x: 0, y: height / 2, width: width, height: height / 2))
    guard let image = ctx.makeImage() else { die("image") }
    return image
}

func sample(_ image: CGImage) -> (Int, Int, Int) {
    guard let ctx = CGContext(
        data: nil,
        width: 1,
        height: 1,
        bitsPerComponent: 8,
        bytesPerRow: 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { die("sample") }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    let px = ctx.data!.bindMemory(to: UInt8.self, capacity: 4)
    return (Int(px[0]), Int(px[1]), Int(px[2]))
}

func expectRed(_ pixel: (Int, Int, Int), _ label: String) {
    if pixel.0 < 200 || pixel.2 > 80 { die("\(label) expected the red top, got \(pixel)") }
}

func pngData(_ image: CGImage) -> Data? {
    let data = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(dest, image, nil)
    guard CGImageDestinationFinalize(dest) else { return nil }
    return data as Data
}

func expectBlue(_ pixel: (Int, Int, Int), _ label: String) {
    if pixel.2 < 200 || pixel.0 > 80 { die("\(label) expected the blue bottom, got \(pixel)") }
}

@main
struct CropCheck {
    static func main() {
        let image = painted()
        let cells = cellPrint(image)
        let grid = Int(Double(cells.count).squareRoot())
        if grid * grid != cells.count || grid < 8 { die("print length \(cells.count)") }
        let bottomLeft = (grid - 1) * grid
        let bottomRight = cells.count - 1
        if !(cells[0] > cells[bottomLeft]) {
            die("row 0 should be the brighter top, \(cells[0]) vs \(cells[bottomLeft])")
        }
        if cropRect(image, indexes: []) != nil { die("an empty change must not crop") }
        let quiet = [UInt64](repeating: 0, count: cells.count)
        var moved = quiet
        for index in 0..<12 { moved[index] = 40 }
        guard let changed = changedCells(quiet, moved) else { die("a small move must stay a crop") }
        if changed.count != 12 { die("changed count \(changed.count)") }
        var flicker = quiet
        for index in 0..<12 { flicker[index] = 8 }
        guard let noise = changedCells(quiet, flicker) else { die("noise compare") }
        if !noise.isEmpty { die("a small luma flicker must not be a change, got \(noise.count)") }
        var speck = quiet
        speck[50] = 20
        guard let isolated = changedCells(quiet, speck) else { die("speck compare") }
        if !isolated.isEmpty { die("one weak cell must not force a crop") }
        speck[50] = 80
        guard let dot = changedCells(quiet, speck) else { die("dot compare") }
        if dot.count != 1 { die("a strong single cell must stay, got \(dot.count)") }
        var drift = quiet
        drift[3] = 4
        if !shouldReuseReading(quiet, drift) { die("sub-threshold drift must reuse the reading") }
        if shouldReuseReading(quiet, moved) { die("a real move must not reuse the reading") }

        guard let top = cropRect(image, indexes: [0]), let topImage = image.cropping(to: top) else {
            die("top cell produced no crop")
        }
        expectRed(sample(topImage), "top-left cell")

        guard let bottom = cropRect(image, indexes: [bottomLeft]), let bottomImage = image.cropping(to: bottom) else {
            die("bottom cell produced no crop")
        }
        expectBlue(sample(bottomImage), "bottom-left cell")

        guard let corner = cropRect(image, indexes: [bottomRight]), let cornerImage = image.cropping(to: corner) else {
            die("bottom-right cell produced no crop")
        }
        expectBlue(sample(cornerImage), "bottom-right cell")

        let known = CGRect(x: 0, y: 0, width: 80, height: 10)
        let line = OcrLine(text: "t", confidence: 1, box: [0, 0, 1, 1])
        let mapped = remap(line, crop: known, image: image)
        if abs(mapped.box[1] - 0.875) > 0.02 { die("remap placed the top band at \(mapped.box[1])") }
        if !hitsCrop(mapped, crop: known, image: image) { die("remapped top line missed its crop") }

        guard let png = pngData(image) else { die("png") }
        guard let capped = decodeCapped(png, maxEdge: 32) else { die("thumbnail") }
        if max(capped.width, capped.height) > 32 {
            die("thumbnail edge \(capped.width)x\(capped.height)")
        }
        let bandHeight = max(1, capped.height / 4)
        let bandRect = CGRect(x: 0, y: 0, width: capped.width, height: bandHeight)
        guard let band = capped.cropping(to: bandRect) else { die("thumbnail band") }
        expectRed(sample(band), "thumbnail kept the top")
        print("PASS")
    }
}
