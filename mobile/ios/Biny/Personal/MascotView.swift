// Biny herself: the line-art character, animated (breathing, blinking,
// glances, hair that swings when she moves her head). The animation is a
// WebGL page in the bundle's Mascot folder; this hosts it and tells it
// what the conversation is doing.

import SwiftUI
import WebKit

enum MascotMood: String {
    case idle, listen, think, speak, happy
    // feelings, read from the conversation (MascotCue)
    case shy, angry, busy, relaxed, embarrassed, nervous, scared
    case tired, exhausted, sob, wronged, hurt, like, smitten, love

    /// Moods a reply leaves her in until you act, not a two-second flash.
    static let lingering: Set<MascotMood> = [.relaxed, .tired, .exhausted, .sob, .wronged, .hurt, .smitten, .love]
}

/// What a line of the conversation makes her feel. Emoji are the strongest
/// signal (Biny uses them in her own replies); then words, Chinese and
/// English. Nil when nothing in it is about feelings.
enum MascotCue {
    private static let table: [(MascotMood, emoji: [String], words: [String])] = [
        (.shy, ["😳", "☺️", "😊", "🙈"],
         ["害羞", "脸红", "被夸", "好可爱", "真可爱", "你真好", "夸我", "真棒", "好厉害", "太厉害", "谢谢你", "辛苦了", "you're cute", "so cute", "thank you so much", "you're amazing", "good job", "well done"]),
        (.love, ["❤️", "💕", "💞", "💖", "🥰", "😘", "💘"],
         ["爱你", "我爱", "爱情", "恋爱", "心动", "亲亲", "抱抱", "么么哒", "love you", "in love", "kiss", "hugs"]),
        (.like, ["💗", "👍🏻", "🫶", "💓"],
         ["喜欢你", "喜欢", "好喜欢", "超喜欢", "i like", "like it", "love it", "fond of"]),
        (.smitten, ["😍", "🤩"],
         ["痴迷", "着迷", "迷上", "沉迷", "入迷", "上头", "太美", "好美", "绝美", "obsessed", "smitten", "gorgeous", "stunning"]),
        (.sob, ["😭"],
         ["爆哭", "大哭", "哭死", "呜呜呜", "哇哇", "泪崩", "破防", "崩溃", "sobbing", "crying", "in tears"]),
        (.wronged, ["🥺", "😢", "😞"],
         ["委屈", "冤枉", "不公平", "凭什么", "又怪我", "不是我的错", "受委屈", "呜呜", "unfair", "not my fault", "wronged"]),
        (.hurt, ["🤕", "🩹", "🤒", "😣"],
         ["受伤", "好疼", "疼死", "痛死", "摔了", "撞到", "划伤", "流血", "生病", "发烧", "hurt", "ouch", "injur", "painful", "bleeding"]),
        (.exhausted, ["😵", "🫠", "😩", "😫"],
         ["疲惫", "精疲力尽", "筋疲力尽", "累死", "累瘫", "身体被掏空", "通宵", "熬夜", "撑不住", "exhausted", "burned out", "burnt out", "drained", "all-nighter"]),
        (.tired, ["😪", "🥱", "😮‍💨", "😴", "💤", "🌙", "🛌"],
         ["劳累", "好累", "有点累", "累了", "困了", "好困", "犯困", "困死", "该睡", "睡了", "睡觉", "睡吧", "去睡", "晚安", "哈欠", "加班", "忙了一天", "tired", "sleepy", "go to bed", "bedtime", "good night", "long day", "overtime"]),
        (.angry, ["😠", "😡", "🤬", "💢", "😤"],
         ["生气", "气死", "可恶", "滚", "闭嘴", "笨蛋", "蠢", "垃圾", "废物", "哼", "烦死", "你怎么又", "shut up", "stupid", "idiot", "useless", "angry", "wtf"]),
        (.embarrassed, ["😅", "🫣", "😓", "🙃", "😬"],
         ["尴尬", "抱歉", "对不起", "不好意思", "我搞错", "我弄错", "是我的错", "翻车", "失误", "说错了", "oops", "my bad", "sorry", "i apologize", "my mistake", "awkward"]),
        (.scared, ["😱", "😨", "😰", "👻", "💀"],
         ["害怕", "吓", "恐怖", "可怕", "鬼", "危险", "rm -rf", "格式化", "删库", "全部删除", "不可恢复", "无法恢复", "scary", "terrif", "dangerous", "irreversible", "can't be undone", "cannot be undone"]),
        (.nervous, ["😟", "😥", "😖"],
         ["紧张", "着急", "急", "赶紧", "马上", "快点", "来不及", "截止", "deadline", "紧急", "千万别", "小心", "确认一下", "需要你确认", "urgent", "asap", "hurry", "nervous", "careful", "please confirm"]),
        (.relaxed, ["😌", "☕", "🍵", "🛀", "🌿"],
         ["惬意", "放松", "休息", "慢慢来", "不急", "周末", "喝茶", "咖啡", "躺平", "舒服", "悠闲", "relax", "chill", "take it easy", "weekend", "cozy"]),
        (.happy, ["😄", "😁", "🎉", "🥳", "✨", "👍", "✅", "😆", "🤩"],
         ["太好了", "哈哈", "开心", "高兴", "成功", "搞定", "完成了", "好耶", "棒", "恭喜", "nice", "great", "awesome", "yay", "done!", "congrat", "haha"]),
    ]

    static func feeling(in text: String) -> MascotMood? {
        guard !text.isEmpty else { return nil }
        let lower = text.lowercased()
        var best: (MascotMood, Int)?
        for (mood, emoji, words) in table {
            var score = 0
            for e in emoji where text.contains(e) { score += 3 }
            for w in words where lower.contains(w) { score += 2 }
            if score > 0, score > (best?.1 ?? 0) { best = (mood, score) }
        }
        return best?.0
    }
}

struct MascotView: UIViewRepresentable {
    var mood: MascotMood
    /// Bumped once per streamed chunk while she speaks; each bump opens
    /// her mouth for a syllable.
    var pulse: Int = 0
    /// Visual effects off: she holds still between changes of mood instead
    /// of drawing a frame every display refresh while she is on screen.
    var still: Bool = false
    /// Pauses the embedded WebGL loop while offscreen or occluded.
    var paused: Bool = false

    /// Her row on top of the chat list: every rebuild of the row shows the
    /// same loaded page. Switching the layout swaps the whole list, and a
    /// page of the new row's own left her disc blank while it loaded.
    var shared: Bool = false

    func makeUIView(context: Context) -> MascotStage {
        let page = shared ? MascotPage.row ?? MascotPage(still: still) : MascotPage(still: still)
        if shared { MascotPage.row = page }
        let stage = MascotStage(page: page)
        stage.look = look
        return stage
    }

    func updateUIView(_ stage: MascotStage, context: Context) { stage.look = look }

    private var look: Look { Look(mood: mood, pulse: pulse, still: still, paused: paused) }

    struct Look: Equatable {
        var mood: MascotMood
        var pulse: Int
        var still: Bool
        var paused: Bool
    }
}

/// Where her page is shown. A web view can be in one place only: when two
/// rows are up at once (the old list and the new one mid-swap) the one that
/// came on screen last has it, and hands it on when it goes.
final class MascotStage: UIView {
    let page: MascotPage
    var look: MascotView.Look? {
        didSet { if look != oldValue, holdsPage { act() } }
    }
    var holdsPage: Bool { page.web.superview === self }

    init(page: MascotPage) {
        self.page = page
        super.init(frame: .zero)
        page.stages.add(self)
        if page.web.superview == nil { take() }
    }

    required init?(coder: NSCoder) { fatalError() }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            take()
        } else if holdsPage {
            page.stages.allObjects.first { $0 !== self && $0.window != nil }?.take()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if holdsPage { page.web.frame = bounds }
    }

    private func take() {
        guard !holdsPage else { return }
        addSubview(page.web)
        page.web.frame = bounds
        // Next turn: a row just made says idle first and her real mood as it
        // appears, and she would drop her face for a moment in between.
        DispatchQueue.main.async { [weak self] in
            guard let self, holdsPage else { return }
            act()
        }
    }

    private func act() {
        guard let look else { return }
        page.apply(mood: look.mood, pulse: look.pulse, still: look.still, paused: look.paused)
    }
}

/// Her page, loaded once, and what it was last told.
@MainActor final class MascotPage: NSObject, WKNavigationDelegate {
    /// The chat list row's, alive as long as a row shows it.
    fileprivate(set) static weak var row: MascotPage?

    let web: MascotWebView
    let stages = NSHashTable<MascotStage>.weakObjects()
    private var mood: MascotMood?
    private var pulse = 0
    private var lastPulseAt: TimeInterval = 0
    private static let pulseThrottle: TimeInterval = 0.14
    private var still: Bool
    private var paused = false

    init(still: Bool) {
        self.still = still
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(MascotFiles(), forURLScheme: MascotFiles.scheme)
        web = MascotWebView(frame: .zero, configuration: config)
        super.init()
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.isAccessibilityElement = true
        web.accessibilityLabel = "Biny"
        web.navigationDelegate = self
        if let url = URL(string: "\(MascotFiles.scheme)://biny/index.html?embed&bust\(still ? "&still" : "")") {
            web.load(URLRequest(url: url))
        }
    }

    /// A mood sent while the page was still loading went to the blank
    /// page before it (its window is replaced when the page commits), so
    /// a face that has just appeared would show her ordinary self while
    /// every other face of her on screen is sleepy. Say it again now.
    /// Same for holding still: a reload keeps the URL it was first
    /// built with, not the switch as it is now.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        var js = "window.__still=\(still);window.biny&&window.biny.still(\(still));window.__paused=\(paused);window.biny&&window.biny.setPaused&&window.biny.setPaused(\(paused));"
        if let mood { js += "window.__mood='\(mood.rawValue)';window.biny&&window.biny.setMood('\(mood.rawValue)')" }
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    /// iOS kills a web view's content process under memory pressure or
    /// in the background; the view then keeps her last frame, frozen.
    /// Load her again (didFinish sends the mood back).
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    func apply(mood: MascotMood, pulse: Int, still: Bool, paused: Bool) {
        if still != self.still {
            self.still = still
            web.evaluateJavaScript("window.__still=\(still);window.biny&&window.biny.still(\(still))", completionHandler: nil)
        }
        if paused != self.paused {
            self.paused = paused
            web.evaluateJavaScript("window.__paused=\(paused);window.biny&&window.biny.setPaused&&window.biny.setPaused(\(paused))", completionHandler: nil)
        }
        if mood != self.mood {
            self.mood = mood
            // Kept on window too: the page may still be loading its art,
            // and picks the mood up when it is ready.
            web.evaluateJavaScript("window.__mood='\(mood.rawValue)';window.biny&&window.biny.setMood('\(mood.rawValue)')", completionHandler: nil)
        }
        if pulse != self.pulse {
            self.pulse = pulse
            let now = ProcessInfo.processInfo.systemUptime
            if !self.paused, now - lastPulseAt >= Self.pulseThrottle {
                lastPulseAt = now
                web.evaluateJavaScript("window.biny&&window.biny.pulse()", completionHandler: nil)
            }
        }
    }
}

/// Each time she is put back on screen (a list cell reused, a page pushed
/// back), make sure her frame loop is running: WebKit can leave
/// requestAnimationFrame stopped after a view leaves and rejoins a window.
final class MascotWebView: WKWebView {
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { evaluateJavaScript("window.biny&&window.biny.kick&&window.biny.kick()", completionHandler: nil) }
    }
}

/// Serves the Mascot folder under its own scheme, so the page and its
/// images share an origin (WebGL refuses art it may not read, and fetch
/// does not work on file URLs).
final class MascotFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "biny-mascot"

    private static let types = ["html": "text/html", "png": "image/png", "json": "application/json"]

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url,
              let dir = Bundle.main.url(forResource: "Mascot", withExtension: nil) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        // Only a plain name inside the folder.
        let file = dir.appendingPathComponent(url.lastPathComponent)
        guard let data = try? Data(contentsOf: file),
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                             headerFields: ["Content-Type": Self.types[file.pathExtension] ?? "application/octet-stream"]) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

/// Biny at the top of her conversation, the way a chat shows who you are
/// talking to: her face, standing on the page. She acts out what
/// is going on (listening while you type, thinking while the Mac works,
/// talking while the reply streams in, pleased when it is done).
struct MascotBadge: View {
    /// nil while the conversation is still being opened.
    let model: ThreadModel?
    /// Shown in the tag instead of her name (the Routines page).
    var title: String?
    /// 72 over her conversation; small in the list's Biny row, where she
    /// acts out the same conversation.
    var size: CGFloat = 96
    /// The list's Biny row: her page outlives the row (MascotView.shared).
    var keepsPage = false
    /// A double tap on her ("拍一拍"): she reacts, and this runs.
    var onPat: (() -> Void)?
    @AppEnvironment private var app
    @PlainEffects private var plain
    @State private var mood: MascotMood = .idle
    private var vitals: BinyVitalsModel { .shared }
    /// A feeling she is showing for a moment: from what you just said, from
    /// what she is saying, or from how the turn ended.
    @State private var flash: MascotMood?
    /// A mood a reply left her in (sleepy, in tears, in love…): it stays
    /// until you do something, rather than flashing for two seconds.
    @State private var linger: MascotMood?
    @State private var flashTask: Task<Void, Never>?
    /// Text arrived in the last moment (a pause in the stream is thinking).
    @State private var talking = false
    /// The current turn has run a while with tools: she is hard at work.
    @State private var longRun = false
    /// Nothing has happened for a while: she settles in.
    @State private var lazing = false
    /// Throttles streaming `MascotCue.feeling` keyword scans to ~1 Hz.
    @State private var lastFeelingScanAt: TimeInterval = 0

    var body: some View {
        // In a soft gray disc, like a contact's photo: gray so her white
        // line art never runs into a white page, flat (no shadow), and a
        // touch smaller than the disc so her hair has room. Her face says
        // what is going on; the words are for VoiceOver.
        // Big on the home page she gets air around her head (90/96 of the
        // disc, shoulders on its rim); a list-row avatar stays a close crop.
        let fig = size >= 56 ? size * 90 / 96 : size * 0.98
        MascotView(mood: mood, pulse: model?.streamTick ?? 0, still: plain, shared: keepsPage)
            .frame(width: fig, height: fig)
            .offset(y: (size - fig) / 2 + size * 0.042)
            .frame(width: size, height: size)
            .background(Theme.Personal.mascotDisc)
            .clipShape(Circle())
            .accessibilityElement()
            .accessibilityLabel(tag)
            .modifier(PatGesture(enabled: onPat != nil && model != nil) {
                Haptics.impact(.soft)
                linger = nil
                show(.shy, for: 2.2)
                onPat?()
            })
        .onChange(of: target) { _, now in mood = now }
        .onAppear { mood = target }
        .task(id: model?.streamTick) {
            guard let model, model.isGenerating, lastPartIsText else { talking = false; return }
            talking = true
            // What she is saying shows on her face while she says it (throttled to ~1s).
            let now = ProcessInfo.processInfo.systemUptime
            if now - lastFeelingScanAt >= 1.0 {
                lastFeelingScanAt = now
                if let f = MascotCue.feeling(in: String(replyText.suffix(160))) { show(f, for: 3) }
            }
            try? await Task.sleep(for: .milliseconds(700))
            if !Task.isCancelled { talking = false }
        }
        .task(id: model?.sendTick) {
            // What you just said: praise makes her shy, a snap makes her cross.
            linger = nil
            guard let model, model.sendTick > 0,
                  let text = model.messages.last(where: { $0.role == .user && !$0.isRecoveryInjected })?.plainText,
                  let f = MascotCue.feeling(in: text) else { return }
            show(f == .happy ? .shy : f, for: 2.6)
        }
        .task(id: model?.isGenerating) {
            // A turn that keeps going with tools is work, not a pause to think.
            longRun = false
            guard model?.isGenerating == true else { return }
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled, ranTools { longRun = true }
        }
        .task(id: activity) {
            lazing = false
            try? await Task.sleep(for: .seconds(75))
            if !Task.isCancelled { lazing = true }
        }
        .onChange(of: model?.isGenerating ?? false) { was, now in
            if now {
                linger = nil
                lastFeelingScanAt = 0
            }
            guard was, !now, let model else { return }
            // A turn can tire her or change her mood: look again.
            Task { await vitals.refresh(app.api) }
            if model.lastError != nil { show(.embarrassed, for: 3); return }
            guard let last = model.messages.last, last.role == .assistant,
                  last.parts.contains(where: { $0.kind == .text }) else { return }
            // How the reply ends is how she feels about it; a plain good answer
            // is a smile, unless she is really tired or low right now.
            guard let f = MascotCue.feeling(in: String(replyText.suffix(240))) ?? (vitals.vitals?.face == nil ? .happy : nil) else { return }
            if MascotMood.lingering.contains(f) { linger = f } else { show(f, for: 2.4) }
        }
        .onChange(of: model?.composerFocused ?? false) { _, now in if now { linger = nil } }
        .task(id: app.connectionGeneration) { await vitals.watch(app.api) }
    }

    /// Only where there is a pat to give: elsewhere a tap goes through.
    private struct PatGesture: ViewModifier {
        let enabled: Bool
        let pat: () -> Void
        func body(content: Content) -> some View {
            if enabled {
                content
                    .contentShape(Circle())
                    .onTapGesture(count: 2, perform: pat)
                    .accessibilityAction(named: Text("Pat"), pat)
            } else {
                content
            }
        }
    }

    private func show(_ feeling: MascotMood, for seconds: Double) {
        flashTask?.cancel()
        flash = feeling
        flashTask = Task {
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { flash = nil }
        }
    }

    private var tag: String {
        if let title { return title }
        switch target {
        case .listen: return String(localized: "Listening")
        case .think: return String(localized: "Thinking…")
        case .busy: return String(localized: "Working…")
        case .nervous where awaitingApproval: return String(localized: "Needs your OK")
        default: return "Biny"
        }
    }

    private var target: MascotMood {
        guard let model, title == nil else { return .idle }
        // Waiting on you to approve something on the Mac is nerve-racking.
        if awaitingApproval { return .nervous }
        if let flash { return flash }
        if model.isGenerating { return talking ? .speak : longRun ? .busy : .think }
        if model.composerFocused { return .listen }
        // Between turns her face is how she actually is on the Mac (tired
        // after a long night, sad, in love…), set by the fatigue and emotion
        // systems. That outranks a mood guessed from the words of her last
        // reply, or two faces of her on screen would disagree.
        if let face = vitals.vitals?.face { return face }
        if let linger { return linger }
        return lazing ? .relaxed : .idle
    }

    private var activity: [Int] {
        [model?.streamTick ?? 0, model?.sendTick ?? 0, model?.composerFocused == true ? 1 : 0, model?.isGenerating == true ? 1 : 0]
    }

    private var lastReply: ChatMessage? {
        guard let last = model?.messages.last, last.role == .assistant else { return nil }
        return last
    }

    private var replyText: String {
        lastReply?.parts.filter { $0.kind == .text }.map(\.text).joined(separator: "\n") ?? ""
    }

    private var ranTools: Bool { lastReply?.parts.contains { $0.kind == .tool } ?? false }

    private var awaitingApproval: Bool {
        guard model?.isGenerating == true else { return false }
        return lastReply?.parts.contains { $0.kind == .tool && $0.state == "approval-requested" } ?? false
    }

    private var lastPartIsText: Bool {
        lastReply?.parts.last?.kind == .text
    }
}
