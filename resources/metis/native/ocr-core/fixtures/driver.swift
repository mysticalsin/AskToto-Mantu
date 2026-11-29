import Foundation

func fail(_ message: String) -> Never {
    fputs("ocr-fail\n", stderr)
    exit(1)
}

@main
enum CurrentEngine {
    static func main() {
        if CommandLine.arguments.contains("--serve") {
            runOcrServer()
        }
        let path = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "-"
        runOcr(inputPath: path)
    }
}
