// How Biny feels on the Mac right now (/api/biny/vitals): her fatigue,
// which climbs with work and late hours, and the mood she keeps with
// `biny emotion set-base`. Her face shows it when nothing else is going on.

import Foundation
import Observation

struct BinyVitals: Equatable, Sendable {
    var fatigue: Int
    /// awake, tired, sleepy, sleeping
    var level: String
    var mood: String?
    var energy: Int
    var valence: Int

    init?(_ j: JSONValue) {
        guard let level = j["level"]?.string else { return nil }
        self.level = level
        fatigue = j["fatigue"]?.int ?? 0
        mood = j["mood"]?.string
        energy = j["energy"]?.int ?? 7
        valence = j["valence"]?.int ?? 7
    }

    /// The face for this state, or nil for her ordinary self.
    var face: MascotMood? {
        // Worn out beats any mood: she can't hide it.
        if level == "sleeping" || fatigue >= 90 { return fatigue >= 90 ? .exhausted : .tired }
        if level == "sleepy" { return .tired }
        let felt = mood.flatMap { Self.face(for: $0, valence: valence) }
        // A strong feeling shows over a little tiredness; a calm or bright one doesn't.
        if let felt, felt != .relaxed, felt != .happy { return felt }
        if level == "tired" || energy <= 2 { return .tired }
        return felt
    }

    private static let words: [(MascotMood, [String])] = [
        (.exhausted, ["exhaust", "drained", "burn", "worn", "疲惫", "虚脱", "精疲力尽"]),
        (.tired, ["tired", "sleepy", "drowsy", "fatigue", "weary", "困", "累", "乏"]),
        (.hurt, ["hurt", "pain", "sick", "injur", "受伤", "疼", "痛", "病"]),
        (.wronged, ["wronged", "aggrieved", "sulk", "pout", "委屈"]),
        (.sob, ["sad", "down", "upset", "heartbroken", "grief", "cry", "depress", "lonely", "melanchol", "难过", "伤心", "哭", "失落", "沮丧", "孤独"]),
        (.smitten, ["smitten", "obsess", "infatuat", "enchant", "着迷", "痴迷"]),
        (.love, ["love", "loving", "affection", "romantic", "tender", "爱", "甜蜜"]),
        (.like, ["fond", "like", "喜欢"]),
        (.angry, ["angry", "annoy", "irritat", "grump", "furious", "mad", "frustrat", "生气", "烦", "恼"]),
        (.scared, ["scared", "afraid", "fear", "terrif", "害怕", "恐惧"]),
        (.nervous, ["nervous", "anxious", "worr", "stress", "tense", "uneasy", "紧张", "焦虑", "担心", "不安"]),
        (.embarrassed, ["embarrass", "awkward", "ashamed", "尴尬"]),
        (.shy, ["shy", "flustered", "bashful", "害羞"]),
        (.happy, ["happy", "excited", "joy", "thrill", "elated", "ecstatic", "开心", "兴奋", "高兴"]),
        (.relaxed, ["calm", "relax", "peace", "content", "chill", "serene", "cozy", "平静", "放松", "惬意", "安静", "踏实"]),
    ]

    static func face(for mood: String, valence: Int) -> MascotMood? {
        let m = mood.lowercased()
        for (face, keys) in words where keys.contains(where: { m.contains($0) }) {
            // Only deep sadness is tears; a low mood is a pout.
            if face == .sob, valence > 2 { return .wronged }
            return face
        }
        return nil
    }
}

/// One poll of the Mac shared by every face on screen.
@MainActor @Observable
final class BinyVitalsModel {
    static let shared = BinyVitalsModel()
    private(set) var vitals: BinyVitals?

    func refresh(_ api: BinyAPI?) async {
        guard let api, let r = try? api.check(await api.backend.get("/api/biny/vitals")),
              let v = r.json.flatMap(BinyVitals.init) else { return }
        if v != vitals { vitals = v }
    }

    /// Keeps her state fresh while a face is on screen: her fatigue moves
    /// with the clock, her mood when she changes it.
    func watch(_ api: BinyAPI?) async {
        while !Task.isCancelled {
            await refresh(api)
            try? await Task.sleep(for: .seconds(20))
        }
    }
}
