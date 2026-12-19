import SwiftUI

/// 按住说话时手指指向哪里，松开就执行对应的动作。
enum VoiceAim: Equatable {
    case send, cancel, edit

    /// 按钮外这么远仍算选中，不用低头对准。
    static let slop: CGFloat = 8
    /// 没落在按钮上时，上滑超过这个距离也算取消。
    static let cancelDistance: CGFloat = 60
    /// 从按下算起短于这个时长当作误触，不发送。
    static let minimumHold: TimeInterval = 0.5

    static func at(_ point: CGPoint, from start: CGPoint, cancel: CGRect, edit: CGRect) -> VoiceAim {
        if cancel.insetBy(dx: -slop, dy: -slop).contains(point) { return .cancel }
        if edit.insetBy(dx: -slop, dy: -slop).contains(point) { return .edit }
        return start.y - point.y > cancelDistance ? .cancel : .send
    }
}

/// 录音时浮在输入框上方：当前会发生什么、实时转写，以及可以拖上去松开的「取消」和「编辑」。
struct VoiceHoldCard: View {
    let speech: SpeechRecognizer
    let aim: VoiceAim
    let recognizing: Bool
    @Binding var cancelFrame: CGRect
    @Binding var editFrame: CGRect

    private var status: String {
        if recognizing { return "正在识别…" }
        switch aim {
        case .cancel: return "松开 取消"
        case .edit: return "松开 编辑"
        case .send: return !speech.isRecording ? "正在准备…" : speech.transcript.isEmpty ? "正在听…" : "松开 发送"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(status)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(aim == .cancel && !recognizing ? Palette.red : Palette.secondary)
                .contentTransition(.opacity)
            if !speech.transcript.isEmpty {
                Text(speech.transcript).font(.body).foregroundStyle(Palette.text).lineLimit(4).truncationMode(.head)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if !recognizing {
                HStack(spacing: 10) {
                    target("取消", on: aim == .cancel, tint: Palette.destructive, onText: .white)
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { cancelFrame = $0 }
                    target("编辑", on: aim == .edit, tint: Palette.accent, onText: Palette.onAccent)
                        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { editFrame = $0 }
                }
                .padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .padding(.bottom, 14)
        .glassSurface(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private func target(_ title: String, on: Bool, tint: Color, onText: Color) -> some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        return Text(title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(on ? onText : tint)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(shape.fill(on ? tint : .clear))
            .overlay(shape.strokeBorder(on ? .clear : Palette.controlBorder, lineWidth: 1))
    }
}

/// 录音时输入框里显示的时长和波形。
struct VoiceRecordingRow: View {
    let speech: SpeechRecognizer
    let since: Date

    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(Palette.destructive).frame(width: 8, height: 8)
            TimelineView(.periodic(from: since, by: 1)) { context in
                let seconds = max(0, Int(context.date.timeIntervalSince(since)))
                Text(String(format: "%d:%02d", seconds / 60, seconds % 60)).font(.subheadline.monospacedDigit()).foregroundStyle(Palette.text)
            }
            HStack(spacing: 3) {
                let idle = SpeechRecognizer.levelCount - speech.levels.count
                ForEach(0..<SpeechRecognizer.levelCount, id: \.self) { index in
                    Capsule().fill(Palette.secondary)
                        .frame(width: 3, height: 3 + 19 * CGFloat(index < idle ? 0 : speech.levels[index - idle]))
                }
            }
            .frame(maxWidth: .infinity, minHeight: 22, maxHeight: 22, alignment: .trailing)
            .clipped()
            .animation(.linear(duration: 0.1), value: speech.levels)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("正在录音")
    }
}
