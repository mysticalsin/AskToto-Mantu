import AVFAudio

/// Build the AVAudioEngine callback outside the MainActor. The engine invokes it on its
/// own realtime queue, even though microphone setup is owned by a MainActor object.
enum AudioTapForwarder {
    nonisolated static func makeBlock(
        accept: @escaping @Sendable (AVAudioPCMBuffer) -> Void
    ) -> AVAudioNodeTapBlock {
        { buffer, _ in accept(buffer) }
    }
}
