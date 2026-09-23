import Foundation
import XCTest
@testable import MetisKit

final class LegacyTranscriptStitcherTests: XCTestCase {
    private func segment(_ word: String, in text: String, after location: Int = 0,
                         start: Double, end: Double) -> TimedSpeechSegment {
        let range = (text as NSString).range(of: word, options: [], range: NSRange(location: location,
                                                                                   length: (text as NSString).length - location))
        XCTAssertNotEqual(range.location, NSNotFound)
        return TimedSpeechSegment(start: start, end: end, utf16Location: range.location)
    }

    func testRepeatedPartialsAndBoundaryOverlapKeepOnlyNewWords() {
        var stitcher = LegacyTranscriptStitcher()
        let firstPartial = "orange lantern"
        XCTAssertEqual(stitcher.text(firstPartial, segments: [
            segment("orange", in: firstPartial, start: 43.0, end: 43.4),
            segment("lantern", in: firstPartial, start: 43.5, end: 44.0)
        ]), firstPartial)
        let firstFinal = "orange lantern is bright."
        XCTAssertEqual(stitcher.text(firstFinal, segments: [
            segment("orange", in: firstFinal, start: 43.0, end: 43.4),
            segment("lantern", in: firstFinal, start: 43.5, end: 44.0),
            segment("is", in: firstFinal, start: 44.1, end: 44.3),
            segment("bright", in: firstFinal, start: 44.4, end: 44.8)
        ]), firstFinal)

        stitcher.beginSession(audioStartSeconds: 43)
        let repeated = "is bright. Run now."
        let repeatedSegments = [
            segment("is", in: repeated, start: 1.1, end: 1.3),
            segment("bright", in: repeated, start: 1.4, end: 1.8),
            segment("Run", in: repeated, start: 2.0, end: 2.4),
            segment("now", in: repeated, start: 2.5, end: 2.9)
        ]
        XCTAssertEqual(stitcher.text(repeated, segments: repeatedSegments), "Run now.")
        XCTAssertEqual(stitcher.text(repeated, segments: repeatedSegments), "Run now.",
                       "a repeated partial must not append duplicate boundary words")
    }

    func testNoTimestampCannotGuessWhetherBoundaryWordsAreDuplicates() {
        var stitcher = LegacyTranscriptStitcher()
        _ = stitcher.text("first", segments: [TimedSpeechSegment(start: 1, end: 1.4, utf16Location: 0)])
        stitcher.beginSession(audioStartSeconds: 0)
        XCTAssertNil(stitcher.text("first again", segments: []))
    }

    func testAllOverlapPartialDoesNotMoveCutoffBackwards() {
        var stitcher = LegacyTranscriptStitcher()
        _ = stitcher.text("first", segments: [TimedSpeechSegment(start: 44, end: 44.8,
                                                                 utf16Location: 0)])
        stitcher.beginSession(audioStartSeconds: 43)
        XCTAssertNil(stitcher.text("first", segments: [TimedSpeechSegment(start: 1,
                                                                          end: 1.8,
                                                                          utf16Location: 0)]))
        stitcher.beginSession(audioStartSeconds: 43)
        XCTAssertEqual(stitcher.text("first new", segments: [
            TimedSpeechSegment(start: 1, end: 1.8, utf16Location: 0),
            TimedSpeechSegment(start: 2, end: 2.3, utf16Location: 6)
        ]), "new")
    }

    func testTimestampDriftDoesNotDuplicateAnOverlappingWord() {
        var stitcher = LegacyTranscriptStitcher()
        _ = stitcher.text("orange lantern bright.", segments: [
            TimedSpeechSegment(start: 43, end: 43.5, utf16Location: 0),
            TimedSpeechSegment(start: 43.6, end: 44.1, utf16Location: 7),
            TimedSpeechSegment(start: 44.4, end: 44.8, utf16Location: 15)
        ])
        stitcher.beginSession(audioStartSeconds: 43)
        XCTAssertEqual(stitcher.text("bright. Run now.", segments: [
            TimedSpeechSegment(start: 1.4, end: 1.9, utf16Location: 0),
            TimedSpeechSegment(start: 2.0, end: 2.3, utf16Location: 8),
            TimedSpeechSegment(start: 2.4, end: 2.7, utf16Location: 12)
        ]), "Run now.", "a pre-roll word estimated 100ms later must not appear twice")
    }

    func testIntentionalRepeatedWordAfterBoundaryIsKept() {
        var stitcher = LegacyTranscriptStitcher()
        _ = stitcher.text("bright.", segments: [TimedSpeechSegment(start: 44.4,
                                                                   end: 44.8, utf16Location: 0)])
        stitcher.beginSession(audioStartSeconds: 43)
        XCTAssertEqual(stitcher.text("bright again", segments: [
            TimedSpeechSegment(start: 2.0, end: 2.3, utf16Location: 0),
            TimedSpeechSegment(start: 2.4, end: 2.8, utf16Location: 7)
        ]), "bright again", "a new word spoken after the boundary must not be over-deduplicated")
    }
}
