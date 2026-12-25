// The floating-thumbnail chrome shared by the live pictures that shrink
// into a corner of the chat (the Mac's screen, the sidebar browser): a
// fixed-width card that drags to any corner, opens on a tap and closes
// for the turn with its × button. The picture inside is the caller's.

import SwiftUI

struct PIPFrame<Picture: View>: View {
    let label: LocalizedStringKey
    let closeLabel: LocalizedStringKey
    let onOpen: () -> Void
    let onClose: () -> Void
    @ViewBuilder let picture: () -> Picture

    @State private var corner: Corner = .bottomTrailing
    @State private var drag: CGSize = .zero

    enum Corner: CaseIterable {
        case topLeading, topTrailing, bottomLeading, bottomTrailing
        var alignment: Alignment {
            switch self {
            case .topLeading: .topLeading
            case .topTrailing: .topTrailing
            case .bottomLeading: .bottomLeading
            case .bottomTrailing: .bottomTrailing
            }
        }
    }

    static var width: CGFloat { 160 }
    private static var inset: CGFloat { 12 }

    var body: some View {
        GeometryReader { geo in
            card
                .frame(width: Self.width)
                .padding(Self.inset)
                .offset(drag)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: corner.alignment)
                .gesture(
                    DragGesture(minimumDistance: 4)
                        .onChanged { v in
                            var t = Transaction()
                            t.disablesAnimations = true
                            withTransaction(t) { drag = v.translation }
                        }
                        .onEnded { v in
                            settle(in: geo.size, predicted: v.predictedEndTranslation, velocity: v.velocity)
                        }
                )
        }
    }

    private var card: some View {
        ZStack(alignment: .topLeading) {
            picture()
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(Theme.Surface.separator, lineWidth: 1)
                }
                .shadow(color: Theme.shade(0.18), radius: 10, y: 4)
                .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .onTapGesture {
                    Haptics.selection()
                    onOpen()
                }

            Button {
                Haptics.selection()
                onClose()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 20, height: 20)
                    .background(.black.opacity(0.55), in: Circle())
            }
            .buttonStyle(.plain)
            .offset(x: -6, y: -6)
            .accessibilityLabel(closeLabel)
        }
        .accessibilityLabel(label)
    }

    /// Let go: the thumbnail slides to the corner nearest where it was heading.
    private func settle(in size: CGSize, predicted: CGSize, velocity: CGSize) {
        let startX: CGFloat = (corner == .topTrailing || corner == .bottomTrailing) ? size.width : 0
        let startY: CGFloat = (corner == .bottomLeading || corner == .bottomTrailing) ? size.height : 0
        let x = startX + predicted.width
        let y = startY + predicted.height
        let right = x > size.width / 2
        let bottom = y > size.height / 2
        let next: Corner = switch (right, bottom) {
        case (false, false): .topLeading
        case (true, false): .topTrailing
        case (false, true): .bottomLeading
        case (true, true): .bottomTrailing
        }
        let moved = next != corner
        let targetX: CGFloat = right ? size.width : 0
        let targetY: CGFloat = bottom ? size.height : 0
        let remX = targetX - (startX + drag.width)
        let remY = targetY - (startY + drag.height)
        let dist = hypot(remX, remY)
        let speed = hypot(velocity.width, velocity.height)
        let initialVel = dist > 1 ? max(0, min(12, speed / dist)) : 0
        let spring: Animation = initialVel > 0.1
            ? .interpolatingSpring(mass: 1.0, stiffness: 300, damping: 32, initialVelocity: initialVel)
            : Motion.interactive
        withAnimation(spring) {
            corner = next
            drag = .zero
        }
        if moved { Haptics.selection() }
    }
}
