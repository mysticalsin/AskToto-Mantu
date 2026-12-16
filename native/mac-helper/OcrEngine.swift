import Foundation
import CoreGraphics
import CoreImage
import CoreML
import ImageIO
import Vision
import Darwin

private let ocrIdleSeconds: TimeInterval = 60

struct OcrLine: Codable {
    let text: String
    let confidence: Double
    let box: [Double]
}

struct OcrResult: Codable {
    let width: Int
    let height: Int
    let lines: [OcrLine]
}

private struct OcrServeReply: Codable {
    let id: Int
    let ok: Bool
    let width: Int
    let height: Int
    let lines: [OcrLine]
}

private func applyBackgroundQos() {
    // Background QoS deadlocks the fast recognizer before the serve loop reads a request,
    // and nice(19) throttles Vision OCR by ~20x (4.7s vs ~0.2s) causing 8s helper timeouts.
    // Utility QoS stays below the audio thread while keeping OCR fast (~150-250ms).
    pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0)
}

private let firstPassEdge = 1280
private let secondPassEdge = 1920
private let cellCount = 32
private let cellDelta: UInt64 = 16
private let strongCellDelta: UInt64 = 48
private let ocrTrace = ProcessInfo.processInfo.environment["METIS_OCR_TRACE"] == "1"

private struct CachedOcr {
    var cells: [UInt64]
    var lines: [OcrLine]
}

private var cachedOcr = CachedOcr(cells: [], lines: [])

private func scaled(_ image: CGImage, maxEdge: Int) -> CGImage {
    let edge = max(image.width, image.height)
    if edge <= maxEdge || edge == 0 { return image }
    let scale = Double(maxEdge) / Double(edge)
    let width = max(1, Int((Double(image.width) * scale).rounded()))
    let height = max(1, Int((Double(image.height) * scale).rounded()))
    guard let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return image }
    ctx.interpolationQuality = .low
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return ctx.makeImage() ?? image
}

/// Downscaled luma print. The first row is the top of the image, matching CGImage's crop origin.
func cellPrint(_ image: CGImage) -> [UInt64] {
    let n = cellCount
    guard let ctx = CGContext(
        data: nil,
        width: n,
        height: n,
        bitsPerComponent: 8,
        bytesPerRow: n,
        space: CGColorSpaceCreateDeviceGray(),
        bitmapInfo: CGImageAlphaInfo.none.rawValue
    ) else { return [] }
    ctx.interpolationQuality = .low
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: n, height: n))
    guard let data = ctx.data else { return [] }
    let bytes = data.bindMemory(to: UInt8.self, capacity: n * n)
    var cells: [UInt64] = []
    cells.reserveCapacity(n * n)
    for i in 0..<(n * n) { cells.append(UInt64(bytes[i])) }
    return cells
}

private func lumaDelta(_ left: UInt64, _ right: UInt64) -> UInt64 {
    left >= right ? left - right : right - left
}

private func changedNeighbor(_ index: Int, _ marks: Set<Int>) -> Bool {
    let row = index / cellCount
    let col = index % cellCount
    let neighbors = [(row - 1, col), (row + 1, col), (row, col - 1), (row, col + 1)]
    for (nextRow, nextCol) in neighbors {
        if nextRow < 0 || nextCol < 0 || nextRow >= cellCount || nextCol >= cellCount { continue }
        if marks.contains(nextRow * cellCount + nextCol) { return true }
    }
    return false
}

/// Real changes only. A one-level JPEG flicker, or a single weak cell, must not expand into a full-frame read.
func changedCells(_ previous: [UInt64], _ next: [UInt64]) -> [Int]? {
    if previous.count != next.count || next.count != cellCount * cellCount { return nil }
    let raw = (0..<next.count).filter { lumaDelta(previous[$0], next[$0]) > cellDelta }
    if raw.isEmpty { return raw }
    let marks = Set(raw)
    return raw.filter { index in
        lumaDelta(previous[index], next[index]) > strongCellDelta || changedNeighbor(index, marks)
    }
}

func shouldReuseReading(_ previous: [UInt64], _ next: [UInt64]) -> Bool {
    changedCells(previous, next)?.isEmpty == true
}

/// Union of changed cells, plus a one-cell pad. Row 0 is the top. Nil when the union covers most of the frame.
func cropRect(_ image: CGImage, indexes: [Int]) -> CGRect? {
    if indexes.isEmpty { return nil }
    let cellW = Double(image.width) / Double(cellCount)
    let cellH = Double(image.height) / Double(cellCount)
    var minX = Double(image.width)
    var minY = Double(image.height)
    var maxX = 0.0
    var maxY = 0.0
    for index in indexes {
        let col = index % cellCount
        let row = index / cellCount
        let x = Double(col) * cellW
        let y = Double(row) * cellH
        minX = min(minX, x)
        minY = min(minY, y)
        maxX = max(maxX, x + cellW)
        maxY = max(maxY, y + cellH)
    }
    minX = max(0, minX - cellW)
    minY = max(0, minY - cellH)
    maxX = min(Double(image.width), maxX + cellW)
    maxY = min(Double(image.height), maxY + cellH)
    let raw = CGRect(x: minX, y: minY, width: max(1, maxX - minX), height: max(1, maxY - minY))
    let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    let rect = raw.integral.intersection(bounds)
    let full = Double(image.width * image.height)
    if rect.width < 1 || rect.height < 1 || rect.width * rect.height > full * 0.85 { return nil }
    return rect
}

private func traceOcr(_ message: String) {
    if !ocrTrace { return }
    fputs("\(message)\n", stderr)
    fflush(stderr)
}

// Software CIContext + CPU compute device avoid VisionCoreCIContextManager -> Metal binary-archive
// LMDB lock deadlocks (MTLVersionedDB::openDB -> mdb_txn_renew0) on macOS, keeping OCR ~140 ms.
private let softwareOcrContext = CIContext(options: [.useSoftwareRenderer: true])

private func configureCpuCompute(_ request: VNRecognizeTextRequest) {
    if #available(macOS 14.0, *) {
        if let cpu = MLComputeDevice.allComputeDevices.first(where: {
            if case .cpu = $0 { return true }
            return false
        }) {
            request.setComputeDevice(cpu, for: .main)
        }
    } else {
        request.usesCPUOnly = true
    }
}

private func recognizeFast(_ image: CGImage) throws -> [OcrLine] {
    try autoreleasepool {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .fast
        request.usesLanguageCorrection = false
        configureCpuCompute(request)
        let handler = VNImageRequestHandler(cgImage: image, options: [.ciContext: softwareOcrContext])
        traceOcr("ocr vision level=fast w=\(image.width) h=\(image.height)")
        try handler.perform([request])
        var lines: [OcrLine] = []
        for observation in request.results ?? [] {
            guard let candidate = observation.topCandidates(1).first else { continue }
            let box = observation.boundingBox
            lines.append(
                OcrLine(
                    text: candidate.string,
                    confidence: Double(candidate.confidence),
                    box: [box.origin.x, box.origin.y, box.size.width, box.size.height]
                )
            )
        }
        return lines
    }
}

private func recognizeAccurate(_ image: CGImage) throws -> [OcrLine] {
    try autoreleasepool {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = ["en-US", "fr-FR"]
        configureCpuCompute(request)
        let handler = VNImageRequestHandler(cgImage: image, options: [.ciContext: softwareOcrContext])
        traceOcr("ocr vision level=accurate w=\(image.width) h=\(image.height)")
        try handler.perform([request])
        var lines: [OcrLine] = []
        for observation in request.results ?? [] {
            guard let candidate = observation.topCandidates(1).first else { continue }
            let box = observation.boundingBox
            lines.append(
                OcrLine(
                    text: candidate.string,
                    confidence: Double(candidate.confidence),
                    box: [box.origin.x, box.origin.y, box.size.width, box.size.height]
                )
            )
        }
        return lines
    }
}

private func prewarmOcr() {
    guard let ctx = CGContext(
        data: nil,
        width: 32,
        height: 32,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ), let image = ctx.makeImage() else { return }
    _ = try? recognizeFast(image)
}

func remap(_ line: OcrLine, crop: CGRect, image: CGImage) -> OcrLine {
    let width = Double(image.width)
    let height = Double(image.height)
    let cropBottom = height - (crop.origin.y + crop.height)
    return OcrLine(
        text: line.text,
        confidence: line.confidence,
        box: [
            (crop.origin.x + line.box[0] * crop.width) / width,
            (cropBottom + line.box[1] * crop.height) / height,
            line.box[2] * crop.width / width,
            line.box[3] * crop.height / height
        ]
    )
}

func hitsCrop(_ line: OcrLine, crop: CGRect, image: CGImage) -> Bool {
    let width = Double(image.width)
    let height = Double(image.height)
    let x = line.box[0] * width
    let yBottom = line.box[1] * height
    let lineTop = height - (yBottom + line.box[3] * height)
    let rect = CGRect(x: x, y: lineTop, width: line.box[2] * width, height: line.box[3] * height)
    return rect.intersects(crop)
}

private func remember(_ cells: [UInt64], _ lines: [OcrLine], _ image: CGImage) -> OcrResult {
    cachedOcr = CachedOcr(cells: cells, lines: lines)
    return OcrResult(width: image.width, height: image.height, lines: lines)
}

private func recognize(_ image: CGImage) throws -> OcrResult {
    let started = CFAbsoluteTimeGetCurrent()
    let cells = cellPrint(image)
    if shouldReuseReading(cachedOcr.cells, cells) {
        traceOcr(String(format: "ocr mode=cache ms=%.0f", (CFAbsoluteTimeGetCurrent() - started) * 1000))
        return OcrResult(width: image.width, height: image.height, lines: cachedOcr.lines)
    }
    if let changed = changedCells(cachedOcr.cells, cells),
       !changed.isEmpty,
       !cachedOcr.lines.isEmpty,
       let crop = cropRect(image, indexes: changed),
       let cropped = image.cropping(to: crop) {
        let fresh = try recognizeFast(scaled(cropped, maxEdge: firstPassEdge))
        // An empty crop must not drop cached lines that cross the band.
        if !fresh.isEmpty {
            let kept = cachedOcr.lines.filter { !hitsCrop($0, crop: crop, image: image) }
            let merged = kept + fresh.map { remap($0, crop: crop, image: image) }
            traceOcr(String(format: "ocr mode=crop ms=%.0f", (CFAbsoluteTimeGetCurrent() - started) * 1000))
            return remember(cells, merged, image)
        }
    }
    var lines = try recognizeFast(scaled(image, maxEdge: firstPassEdge))
    if lines.isEmpty {
        lines = try recognizeAccurate(scaled(image, maxEdge: secondPassEdge))
    }
    traceOcr(String(format: "ocr mode=full ms=%.0f", (CFAbsoluteTimeGetCurrent() - started) * 1000))
    return remember(cells, lines, image)
}

/// Decode at the recognition size. 1920 px preserves dense Retina/4K UI typography cleanly.
func decodeCapped(_ data: Data, maxEdge: Int) -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    let edge = max(1, maxEdge)
    let options: [CFString: Any] = [
        kCGImageSourceThumbnailMaxPixelSize: edge,
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
}

func recognizeData(_ data: Data) throws -> OcrResult? {
    guard let full = decodeCapped(data, maxEdge: secondPassEdge) else { return nil }
    return try recognize(full)
}

func runOcr(inputPath: String) -> Never {
    let data: Data
    if inputPath == "-" {
        data = FileHandle.standardInput.readDataToEndOfFile()
    } else {
        guard let fileData = FileManager.default.contents(atPath: inputPath) else {
            fail("ocr: could not read \(inputPath)")
        }
        data = fileData
    }
    guard !data.isEmpty else { fail("ocr: input is not a decodable image") }
    let result: OcrResult
    do {
        guard let recognized = try recognizeData(data) else { fail("ocr: input is not a decodable image") }
        result = recognized
    } catch {
        fail("ocr: unreadable")
    }
    do {
        let encoded = try JSONEncoder().encode(result)
        FileHandle.standardOutput.write(encoded)
        FileHandle.standardOutput.write(Data("\n".utf8))
    } catch {
        fail("ocr: could not encode result")
    }
    exit(0)
}

private func writeServeError(_ id: Int, output: FileHandle) {
    let body = "{\"id\":\(id),\"ok\":false,\"error\":\"unreadable\"}\n"
    output.write(Data(body.utf8))
}

private func serveLine(_ line: Data, output: FileHandle) {
    guard let text = String(data: line, encoding: .utf8) else { return }
    let parts = text.split(separator: "\t", maxSplits: 1, omittingEmptySubsequences: false)
    guard parts.count == 2, let id = Int(parts[0]) else { return }
    let payload = parts[1].filter { !$0.isWhitespace }
    guard let bytes = Data(base64Encoded: String(payload)) else {
        writeServeError(id, output: output)
        return
    }
    do {
        guard let recognized = try recognizeData(bytes) else {
            writeServeError(id, output: output)
            return
        }
        let reply = OcrServeReply(
            id: id,
            ok: true,
            width: recognized.width,
            height: recognized.height,
            lines: recognized.lines
        )
        var encoded = try JSONEncoder().encode(reply)
        encoded.append(0x0A)
        output.write(encoded)
    } catch {
        writeServeError(id, output: output)
    }
}

/// poll is level-triggered, so a frame that arrives during recognition is still waiting afterward.
/// Recognition stays on this thread. A dispatch read source dropped that frame and the client timed out.
func runOcrServer() -> Never {
    applyBackgroundQos()
    prewarmOcr()
    let fd = FileHandle.standardInput.fileDescriptor
    let output = FileHandle.standardOutput
    var buffer = Data()
    var scratch = [UInt8](repeating: 0, count: 64 * 1024)
    let waitMs = Int32(ocrIdleSeconds * 1000)
    while true {
        var pfd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        let ready = poll(&pfd, 1, waitMs)
        if ready == 0 { exit(0) }
        if ready < 0 {
            if errno == EINTR { continue }
            exit(0)
        }
        let count = Darwin.read(fd, &scratch, scratch.count)
        if count == 0 { exit(0) }
        if count < 0 {
            if errno == EINTR { continue }
            exit(0)
        }
        buffer.append(contentsOf: scratch[0..<count])
        while let newline = buffer.firstIndex(of: 0x0A) {
            let line = buffer.subdata(in: 0..<newline)
            buffer.removeSubrange(0...newline)
            autoreleasepool { serveLine(line, output: output) }
        }
    }
}
