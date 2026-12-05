import AVFoundation
import Foundation

@MainActor
enum VoiceSettings {
    static let keepAudioKey = "dictation.keepAudio"
    static let readRepliesKey = "speech.readReplies"

    private static let synthesizer = AVSpeechSynthesizer()

    static var readReplies: Bool { UserDefaults.standard.bool(forKey: readRepliesKey) }

    static func speak(_ markdown: String) {
        let text = plain(markdown)
        guard !text.isEmpty else { return }
        synthesizer.stopSpeaking(at: .immediate)
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        let utterance = AVSpeechUtterance(string: String(text.prefix(1200)))
        utterance.voice = AVSpeechSynthesisVoice(language: text.unicodeScalars.contains { $0.properties.isIdeographic } ? "zh-CN" : "en-US")
        synthesizer.speak(utterance)
    }

    static func stopSpeaking() { synthesizer.stopSpeaking(at: .immediate) }

    static func plain(_ markdown: String) -> String {
        var text = markdown.replacingOccurrences(of: "```[\\s\\S]*?```", with: "（代码略）", options: .regularExpression)
        text = text.replacingOccurrences(of: "!?\\[([^\\]]*)\\]\\([^)]*\\)", with: "$1", options: .regularExpression)
        text = text.replacingOccurrences(of: "[`*_#>|]+", with: "", options: .regularExpression)
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
