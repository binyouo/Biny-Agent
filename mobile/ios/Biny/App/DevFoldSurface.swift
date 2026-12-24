#if DEBUG
import SwiftUI

/// The agents list's folding sections, no pairing (BINY_DEV_SCREEN=folds):
/// four sections that fold and unfold on their own every 1.6s, for a
/// screen recording of the motion.
struct DevFoldSurface: View {
    @State private var folded: [Bool] = [false, false, false, false]
    @State private var folds = SectionFolds()
    private let titles = ["Pinned", "Needs You", "Working", "Settled"]
    private let counts = [4, 28, 2, 11]

    var body: some View {
        List {
            ForEach(0..<4, id: \.self) { i in
                Section {
                    if !folded[i] { rows(i).foldingRow(folds, titles[i]) }
                } header: {
                    FoldHeader(title: LocalizedStringKey(titles[i]), count: counts[i],
                               folded: folds.looksFolded(titles[i], folded[i])) {
                        folds.toggle(titles[i], folded: $folded[i])
                    }
                }
                .listSectionSeparator(.hidden)
            }
        }
        .listStyle(.sidebar)
        .environment(\.defaultMinListRowHeight, 0)
        .scrollContentBackground(.hidden)
        .task {
            // Fold 1 then 2, unfold 2 then 1, repeat.
            let steps = [1, 2, 2, 1, 0, 0]
            var k = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1.6))
                let i = steps[k % steps.count]
                folds.toggle(titles[i], folded: $folded[i])
                k += 1
            }
        }
    }

    private func rows(_ i: Int) -> some View {
        ForEach(0..<counts[i], id: \.self) { r in
            HStack(spacing: 10) {
                Circle().fill(.green).frame(width: 8, height: 8)
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(titles[i]) chat \(r + 1)").font(.body)
                    Text("some preview text of the last message").font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .padding(.vertical, 4)
            // The agents list's rows stand on the page, no card.
            .listRowBackground(Color.clear)
        }
    }
}
#endif
