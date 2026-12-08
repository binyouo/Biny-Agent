import AVFoundation
import Foundation

/// 语音相关的本机设置，以及回复朗读。
@MainActor
enum VoiceSettings {
    /// 按住说话时同时把原声作为语音附件发给电脑。
    static let keepAudioKey = "dictation.keepAudio"
    /// 正在看的对话这一轮结束时朗读回复。
    static let readRepliesKey = "speech.readReplies"

    private static let synthesizer = AVSpeechSynthesizer()

    static var readReplies: Bool { UserDefaults.standard.bool(forKey: readRepliesKey) }

    /// 朗读一段回复：去掉代码块与常见 Markdown 标记，太长时只读开头。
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
