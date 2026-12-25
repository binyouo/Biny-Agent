// Full-screen landscape viewer for Markdown tables in Biny Chat and Herdr
// Agent chats. Each inline table wears a compact header bar with a top-right
// maximize button; tapping it opens the table full screen and turns a phone
// sideways (even when Portrait Orientation Lock is on), then hands the
// previous orientation back cleanly on dismissal.
//
// Presented through a dedicated UIHostingController on the topmost view
// controller rather than a `.fullScreenCover` attached to a LazyVStack cell:
// rotating to landscape halves the chat viewport height and can recycle the
// row beneath, which would immediately tear down a cell-owned cover (see
// postmortem/361).

import MarkdownUI
import SwiftUI
import UIKit

// MARK: - Table Data Model

/// Parsed GFM table used by the full-screen viewer for sticky headers,
/// aligned column layout, dimension display, and Markdown / TSV export.
struct MarkdownTableModel: Equatable, Sendable {
    enum ColumnAlignment: Equatable, Sendable {
        case leading, center, trailing

        var horizontalAlignment: HorizontalAlignment {
            switch self {
            case .leading: .leading
            case .center: .center
            case .trailing: .trailing
            }
        }

        var alignment: Alignment {
            switch self {
            case .leading: .leading
            case .center: .center
            case .trailing: .trailing
            }
        }

        var textAlignment: TextAlignment {
            switch self {
            case .leading: .leading
            case .center: .center
            case .trailing: .trailing
            }
        }
    }

    let alignments: [ColumnAlignment]
    let headers: [String]
    let rows: [[String]]
    let markdown: String

    var columnCount: Int { headers.count }
    var bodyRowCount: Int { rows.count }
    var totalRowCount: Int { headers.isEmpty ? 0 : 1 + rows.count }

    /// All rows in display order, row 0 being the header.
    var allRows: [[String]] {
        headers.isEmpty ? [] : [headers] + rows
    }

    func alignment(forColumn col: Int) -> ColumnAlignment {
        guard col >= 0, col < alignments.count else { return .leading }
        return alignments[col]
    }

    /// Parse a GFM pipe table rendered by MarkdownUI (`content.renderMarkdown()`).
    static func parse(_ raw: String) -> MarkdownTableModel? {
        let normalized = raw.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        guard lines.count >= 2 else { return nil }

        let rawHeaders = splitRow(lines[0])
        let rawDelimiter = splitRow(lines[1])
        guard !rawHeaders.isEmpty, rawDelimiter.count == rawHeaders.count,
              let alignments = parseAlignments(rawDelimiter) else {
            return nil
        }

        let colCount = rawHeaders.count
        var bodyRows: [[String]] = []
        bodyRows.reserveCapacity(max(0, lines.count - 2))
        for line in lines.dropFirst(2) {
            var cells = splitRow(line)
            if cells.count < colCount {
                cells.append(contentsOf: repeatElement("", count: colCount - cells.count))
            } else if cells.count > colCount {
                cells = Array(cells.prefix(colCount))
            }
            bodyRows.append(cells)
        }

        return MarkdownTableModel(
            alignments: alignments,
            headers: rawHeaders,
            rows: bodyRows,
            markdown: normalized.trimmingCharacters(in: .whitespacesAndNewlines)
        )
    }

    /// Split a GFM table row into trimmed cell contents, respecting escaped
    /// pipes (`\|`) and pipes inside inline backtick code spans.
    static func splitRow(_ row: String) -> [String] {
        var s = row.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("|") { s.removeFirst() }
        if s.hasSuffix("|"), !hasEscapedTrailingPipe(s) { s.removeLast() }

        var cells: [String] = []
        var current = ""
        var i = s.startIndex
        var codeFenceTicks = 0

        while i < s.endIndex {
            let ch = s[i]
            if ch == "`" {
                var end = i
                var count = 0
                while end < s.endIndex, s[end] == "`" {
                    count += 1
                    end = s.index(after: end)
                }
                current.append(contentsOf: s[i..<end])
                if codeFenceTicks == 0 {
                    codeFenceTicks = count
                } else if codeFenceTicks == count {
                    codeFenceTicks = 0
                }
                i = end
                continue
            }
            if ch == "\\" {
                let next = s.index(after: i)
                if next < s.endIndex {
                    let escaped = s[next]
                    if escaped == "|" {
                        // GFM replaces `\|` before inline parsing, even inside code spans.
                        current.append("|")
                        i = s.index(after: next)
                        continue
                    } else if codeFenceTicks == 0 {
                        current.append(ch)
                        current.append(escaped)
                        i = s.index(after: next)
                        continue
                    }
                }
            }
            if ch == "|", codeFenceTicks == 0 {
                cells.append(current.trimmingCharacters(in: .whitespaces))
                current = ""
                i = s.index(after: i)
                continue
            }
            current.append(ch)
            i = s.index(after: i)
        }
        cells.append(current.trimmingCharacters(in: .whitespaces))
        return cells
    }

    /// Prevents a table cell parsed standalone with `MarkdownContent(...)` from
    /// turning leading block markers (`- 10`, `> 5`, `# title`, `1. item`,
    /// `---`, or unclosed fences) into lists, quotes, headings, or rules while
    /// preserving all inline Markdown formatting.
    static func inlineCellMarkdown(_ cell: String) -> String {
        let trimmed = cell.trimmingCharacters(in: .whitespaces)
        guard let first = trimmed.first else { return "" }

        // Thematic break: three or more `-`, `*`, or `_` with optional spaces.
        if first == "-" || first == "*" || first == "_" {
            let stripped = trimmed.filter { $0 != " " && $0 != "\t" }
            if stripped.count >= 3, stripped.allSatisfy({ $0 == first }) {
                return "\\" + trimmed
            }
        }

        // Blockquote marker (`>` or `> ...`).
        if first == ">" {
            return "\\" + trimmed
        }

        // ATX heading (`#`..`######` followed by space or end).
        if first == "#" {
            let hashes = trimmed.prefix(while: { $0 == "#" })
            if hashes.count <= 6 {
                let after = trimmed.dropFirst(hashes.count)
                if after.isEmpty || after.first == " " || after.first == "\t" {
                    return "\\" + trimmed
                }
            }
        }

        // Unordered list marker (`- `, `+ `, `* `).
        if first == "-" || first == "+" || first == "*" {
            let after = trimmed.dropFirst()
            if after.isEmpty || after.first == " " || after.first == "\t" {
                return "\\" + trimmed
            }
        }

        // Ordered list marker (`1. ` or `1) `).
        if first.isASCII && first.isNumber {
            let digits = trimmed.prefix(while: { $0.isASCII && $0.isNumber })
            if digits.count <= 9 {
                let afterDigits = trimmed.dropFirst(digits.count)
                if let punct = afterDigits.first, punct == "." || punct == ")" {
                    let rest = afterDigits.dropFirst()
                    if rest.isEmpty || rest.first == " " || rest.first == "\t" {
                        return "\(digits)\\\(punct)\(rest)"
                    }
                }
            }
        }

        // Unclosed tilde/backtick fence opener at line start.
        if first == "~" {
            let tildes = trimmed.prefix(while: { $0 == "~" })
            if tildes.count >= 3 {
                return "\\" + trimmed
            }
        } else if first == "`" {
            let ticks = trimmed.prefix(while: { $0 == "`" })
            if ticks.count >= 3, !trimmed.dropFirst(ticks.count).contains("`") {
                return "\\" + trimmed
            }
        }

        return trimmed
    }

    /// Tab-separated export suitable for pasting into Numbers / Excel / Sheets.
    func tsv() -> String {
        allRows.map { row in
            row.map { cell in
                let plain = MarkdownContent(Self.inlineCellMarkdown(cell)).renderPlainText()
                return plain
                    .replacingOccurrences(of: "\t", with: " ")
                    .replacingOccurrences(of: "\r\n", with: " ")
                    .replacingOccurrences(of: "\n", with: " ")
                    .trimmingCharacters(in: .whitespaces)
            }.joined(separator: "\t")
        }.joined(separator: "\n")
    }

    private static func hasEscapedTrailingPipe(_ s: String) -> Bool {
        guard s.hasSuffix("|") else { return false }
        var backslashes = 0
        var idx = s.index(before: s.endIndex)
        while idx > s.startIndex {
            idx = s.index(before: idx)
            if s[idx] == "\\" { backslashes += 1 } else { break }
        }
        return backslashes % 2 == 1
    }

    private static func parseAlignments(_ cells: [String]) -> [ColumnAlignment]? {
        var result: [ColumnAlignment] = []
        result.reserveCapacity(cells.count)
        for raw in cells {
            let trimmed = raw.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty else { return nil }
            let startsColon = trimmed.hasPrefix(":")
            let endsColon = trimmed.hasSuffix(":")
            var inner = trimmed[...]
            if startsColon { inner = inner.dropFirst() }
            if endsColon, !inner.isEmpty { inner = inner.dropLast() }
            guard !inner.isEmpty, inner.allSatisfy({ $0 == "-" }) else { return nil }
            if startsColon && endsColon {
                result.append(.center)
            } else if endsColon {
                result.append(.trailing)
            } else {
                result.append(.leading)
            }
        }
        return result
    }
}

// MARK: - Orientation Lifecycle Controller

@MainActor
protocol TableOrientationDriver: AnyObject {
    var currentMask: UIInterfaceOrientationMask { get }
    var isFree: Bool { get }
    var isSideways: Bool { get }
    var deviceIsPhysicallyLandscape: Bool { get }
    func allow(_ mask: UIInterfaceOrientationMask)
    func request(_ mask: UIInterfaceOrientationMask)
}

@MainActor
final class LiveTableOrientationDriver: TableOrientationDriver {
    static let shared = LiveTableOrientationDriver()

    var currentMask: UIInterfaceOrientationMask { OrientationLock.mask }
    var isFree: Bool {
        let scene = AppWindow.current?.windowScene
            ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        return OrientationLock.isFree(scene)
    }
    var isSideways: Bool { OrientationLock.isSideways }
    var deviceIsPhysicallyLandscape: Bool { UIDevice.current.orientation.isLandscape }
    func allow(_ mask: UIInterfaceOrientationMask) { OrientationLock.allow(mask) }
    func request(_ mask: UIInterfaceOrientationMask) { OrientationLock.request(mask) }
}

/// Manages entering landscape when a table opens full screen and cleanly
/// restoring the pre-fullscreen orientation on dismissal.
///
/// - On regular iPhones: pins `.landscape` (allowing either landscape side)
///   and requests `.landscapeRight` if currently upright so the screen turns
///   sideways immediately even under Portrait Orientation Lock.
/// - On dismissal: restores the previous `OrientationLock.mask` and returns
///   to `.portrait` if the user entered from portrait (or had a portrait lock).
/// - On iPad / iPhone Duo (`isFree == true`): never forces rotation.
@MainActor
final class TableFullscreenOrientationController {
    struct SavedState: Equatable, Sendable {
        let mask: UIInterfaceOrientationMask
        let wasSideways: Bool
    }

    private let driver: any TableOrientationDriver
    private(set) var saved: SavedState?
    private(set) var pendingPortraitReconcile = false

    var isActive: Bool { saved != nil }

    init(driver: any TableOrientationDriver = LiveTableOrientationDriver.shared) {
        self.driver = driver
    }

    func enter() {
        pendingPortraitReconcile = false
        guard saved == nil else { return }
        let snapshot = SavedState(mask: driver.currentMask, wasSideways: driver.isSideways)
        saved = snapshot
        guard !driver.isFree else { return }
        driver.allow(.landscape)
        if !snapshot.wasSideways {
            driver.request(.landscapeRight)
        }
    }

    /// Re-asserts landscape after modal presentation settles in case UIKit
    /// dropped the geometry update that raced with the presentation transition.
    func ensureLandscapeAfterPresent() {
        guard isActive, !driver.isFree, !driver.isSideways else { return }
        driver.allow(.landscape)
        driver.request(.landscapeRight)
    }

    func exit() {
        guard let previous = saved else { return }
        saved = nil
        guard !driver.isFree else {
            pendingPortraitReconcile = false
            return
        }
        driver.allow(previous.mask)
        let priorWasLandscapeLock = previous.mask == .landscape
            || previous.mask == .landscapeLeft
            || previous.mask == .landscapeRight
        let shouldTurnPortrait = previous.mask == .portrait || (!previous.wasSideways && !priorWasLandscapeLock)
        pendingPortraitReconcile = shouldTurnPortrait
        if shouldTurnPortrait {
            driver.request(.portrait)
        }
    }

    /// Fallback invoked after the modal dismissal completes: UIKit can drop a
    /// geometry update requested during dismissal, so re-request portrait if
    /// the window is still sideways when the phone isn't held sideways.
    func reconcileAfterDismiss() {
        guard !isActive, pendingPortraitReconcile else { return }
        pendingPortraitReconcile = false
        guard !driver.isFree, driver.isSideways, !driver.deviceIsPhysicallyLandscape else { return }
        driver.request(.portrait)
    }
}

// MARK: - Presenter

/// Presents a Markdown table in a dedicated full-screen UIHostingController
/// on top of the active presentation chain, decoupled from inline row lifetime.
@MainActor
@Observable
final class MarkdownTablePresenter {
    static let shared = MarkdownTablePresenter()

    struct Context {
        var app: AppModel? = nil
        var herdrComputer: String? = nil
        var openOnComputer: OpenOnComputer? = nil
    }

    struct Item: Identifiable {
        let id = UUID()
        let content: MarkdownContent
        let markdown: String
        let parsed: MarkdownTableModel?
        let context: Context
    }

    private(set) var item: Item?
    let orientation: TableFullscreenOrientationController
    @ObservationIgnored private weak var hostingController: TableFullscreenHostingController<TableFullscreenHostView>?
    @ObservationIgnored private var reconcileTask: Task<Void, Never>?

    init(orientation: TableFullscreenOrientationController? = nil) {
        self.orientation = orientation ?? TableFullscreenOrientationController()
    }

    func present(_ content: MarkdownContent, context: Context = Context()) {
        let markdown = content.renderMarkdown()
        let next = Item(
            content: content,
            markdown: markdown,
            parsed: MarkdownTableModel.parse(markdown),
            context: context
        )
        reconcileTask?.cancel()
        reconcileTask = nil
        Haptics.selection()
        item = next

        if let existing = hostingController, existing.presentingViewController != nil {
            existing.rootView = TableFullscreenHostView(item: next, dismiss: { [weak self] in self?.dismiss() })
            orientation.enter()
            orientation.ensureLandscapeAfterPresent()
            return
        }

        guard let topVC = Self.topViewController() else {
            item = nil
            return
        }

        // Narrow orientation before presenting so UIKit reads `.landscape` from
        // `supportedInterfaceOrientations` and `preferredInterfaceOrientationForPresentation`.
        orientation.enter()

        let host = TableFullscreenHostingController(
            rootView: TableFullscreenHostView(item: next, dismiss: { [weak self] in self?.dismiss() })
        )
        host.modalPresentationStyle = .fullScreen
        host.modalTransitionStyle = .crossDissolve
        host.view.backgroundColor = UIColor(Theme.Surface.background)
        host.onDidDismiss = { [weak self] in
            self?.handleExternalDismiss(host)
        }
        hostingController = host

        topVC.present(host, animated: true) { [weak self] in
            self?.orientation.ensureLandscapeAfterPresent()
        }
    }

    func dismiss() {
        Haptics.selection()
        let host = hostingController
        hostingController = nil
        item = nil
        orientation.exit()
        if let host, host.presentingViewController != nil {
            host.dismiss(animated: true) { [weak self] in
                self?.scheduleDismissReconcile()
            }
        } else {
            scheduleDismissReconcile()
        }
    }

    private func handleExternalDismiss(_ host: TableFullscreenHostingController<TableFullscreenHostView>) {
        guard hostingController === host else { return }
        hostingController = nil
        item = nil
        orientation.exit()
        scheduleDismissReconcile()
    }

    private func scheduleDismissReconcile() {
        orientation.reconcileAfterDismiss()
        reconcileTask?.cancel()
        reconcileTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            self?.orientation.reconcileAfterDismiss()
        }
    }

    private static func topViewController() -> UIViewController? {
        guard var vc = AppWindow.current?.rootViewController else { return nil }
        while let presented = vc.presentedViewController, !presented.isBeingDismissed {
            vc = presented
        }
        return vc
    }
}

private final class TableFullscreenHostingController<Content: View>: UIHostingController<Content> {
    var onDidDismiss: (() -> Void)?

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        OrientationLock.supported(for: view.window)
    }

    override var preferredInterfaceOrientationForPresentation: UIInterfaceOrientation {
        if OrientationLock.isFree(view.window?.windowScene ?? AppWindow.current?.windowScene) {
            return super.preferredInterfaceOrientationForPresentation
        }
        return .landscapeRight
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || presentingViewController == nil {
            onDidDismiss?()
        }
    }
}

// MARK: - Inline Table Card (Top-Right Maximize Button)

/// Wraps every inline Markdown table in a clean card with a compact header bar
/// and a non-intrusive top-right maximize button.
///
/// The bar sits above the table (never floating over header cells), and uses an
/// overlay over `.padding(.top, barHeight)` so narrow tables keep their exact
/// natural width while wide tables pin the maximize button to the visible
/// top-right corner during horizontal scrolling.
struct MarkdownTableBlockView: View {
    let content: MarkdownContent
    /// MarkdownUI's own; none for a table read before (PlainTable.block).
    var label: BlockConfiguration.Label?
    var block: PlainTable.Block?
    /// See PlainTableView.
    var rows: Int?

    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.herdrComputer) private var herdrComputer
    @Environment(\.openOnComputer) private var openOnComputer
    @Environment(\.dynamicTypeSize) private var typeSize

    private static let barHeight: CGFloat = 32

    var body: some View {
        let read = block?.read ?? PlainTable.read(content.renderMarkdown(), typeSize: typeSize)
        ScrollsIfWide(least: read.least) {
            // A block with a link in it is not selectable to begin with
            // (SelectableUnlessLinked).
            if read.linked {
                cells(read)
            } else {
                cells(read).modifier(SelectableOnceStill())
            }
        }
        .padding(.top, Self.barHeight)
        .overlay(alignment: .top) {
            VStack(spacing: 0) {
                SwiftUI.Group {
                    // Three columns are wide enough at any text size.
                    if read.table.map({ $0.alignments.count > 2 }) ?? false {
                        titled
                    } else {
                        ViewThatFits(in: .horizontal) {
                            titled
                            HStack(spacing: 0) {
                                Spacer(minLength: 0)
                                expandButton
                            }
                        }
                    }
                }
                .padding(.horizontal, 10)
                .frame(height: Self.barHeight - 0.5)
                .background(Theme.Surface.codeBlock)
                .textSelection(.disabled)
                Theme.Surface.separator.frame(height: 0.5)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: Theme.Radius.code, style: .continuous)
                .strokeBorder(Theme.Surface.separator, lineWidth: 1)
        )
    }

    @ViewBuilder private func cells(_ read: PlainTable.Read) -> some View {
        if let table = read.table {
            PlainTableView(table: table, rows: rows)
        } else if let label {
            label
                .markdownTableBorderStyle(.init(.insideHorizontalBorders, color: Theme.Surface.separator))
                .markdownTableBackgroundStyle(.clear)
        }
    }

    private var titled: some View {
        HStack(spacing: 6) {
            Text("Table")
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Spacer(minLength: 4)
            expandButton
        }
    }

    private var expandButton: some View {
        Button {
            MarkdownTablePresenter.shared.present(
                content,
                context: .init(
                    app: app ?? AppDelegate.app,
                    herdrComputer: herdrComputer,
                    openOnComputer: openOnComputer
                )
            )
        } label: {
            Image(systemName: "arrow.up.left.and.arrow.down.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(width: 28, height: 24)
                .contentShape(Rectangle())
        }
        .buttonStyle(PressableStyle(scale: 0.92, dim: 0.75))
        .accessibilityLabel("Expand table")
        .accessibilityIdentifier("markdown.table.expand")
    }
}

// MARK: - Fullscreen Host & Viewer

private struct TableFullscreenHostView: View {
    let item: MarkdownTablePresenter.Item
    let dismiss: () -> Void

    var body: some View {
        Group {
            if let app = item.context.app {
                core.environment(app)
            } else {
                core
            }
        }
        .environment(\.herdrComputer, item.context.herdrComputer)
        .environment(\.openOnComputer, item.context.openOnComputer)
        .environment(\.openURL, OpenURLAction { ThreadLink.open($0) })
        .modifier(LoopbackOpensOnComputer())
        .modifier(TextSizeOverride())
    }

    private var core: some View {
        TableFullscreenView(item: item, dismiss: dismiss)
    }
}

private struct TableFullscreenView: View {
    let item: MarkdownTablePresenter.Item
    let dismiss: () -> Void

    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var copied = false
    @State private var copyTask: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 0) {
            toolbar
            Theme.Surface.separator.frame(height: 0.5)
            tableViewport
        }
        .background(Theme.Surface.background.ignoresSafeArea())
        .onDisappear { copyTask?.cancel() }
        .accessibilityIdentifier("markdown.table.fullscreen")
    }

    private var toolbar: some View {
        HStack(spacing: 10) {
            HStack(spacing: 6) {
                Text("Table")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .lineLimit(1)
                if let parsed = item.parsed, parsed.columnCount > 0 {
                    Text("\(parsed.columnCount) × \(parsed.totalRowCount)")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            copyMenu
            Button(action: dismiss) {
                Image(systemName: "xmark")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Text.primary)
                    .frame(width: 32, height: 32)
                    .background(Theme.Surface.code, in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(PressableStyle(scale: 0.92, dim: 0.75))
            .accessibilityLabel("Close")
            .accessibilityIdentifier("markdown.table.close")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(Theme.Surface.background)
    }

    private var copyMenu: some View {
        Menu {
            Button {
                copyToClipboard(item.markdown)
            } label: {
                Label("Copy Markdown", systemImage: "doc.on.doc")
            }
            if let parsed = item.parsed {
                Button {
                    copyToClipboard(parsed.tsv())
                } label: {
                    Label("Copy TSV", systemImage: "doc.text")
                }
            }
        } label: {
            HStack(spacing: 4) {
                if copied {
                    Text("Copied")
                        .font(.caption.weight(.medium))
                        .transition(.opacity.combined(with: .scale(scale: 0.94)))
                }
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .font(.subheadline.weight(.semibold))
                    .contentTransition(.symbolEffect(.replace))
            }
            .foregroundStyle(copied ? Motion.copiedTint(scheme) : Theme.Text.primary)
            .padding(.horizontal, copied ? 10 : 8)
            .frame(height: 32)
            .background(Theme.Surface.code, in: Capsule())
            .contentShape(Capsule())
        }
        .accessibilityLabel("Copy")
        .accessibilityIdentifier("markdown.table.copy")
    }

    @ViewBuilder
    private var tableViewport: some View {
        if let parsed = item.parsed, parsed.columnCount > 0 {
            GeometryReader { geo in
                ScrollView([.horizontal, .vertical], showsIndicators: true) {
                    FullscreenStickyTableView(
                        table: parsed,
                        typeSize: typeSize,
                        minViewportWidth: geo.size.width
                    )
                }
                .coordinateSpace(name: "tableFullScroll")
            }
        } else {
            let mathSize = round(typeSize.markdownBody * 15 / 17)
            ScrollView([.horizontal, .vertical], showsIndicators: true) {
                Markdown(item.content)
                    .markdownTheme(.binyFullscreenTable(typeSize))
                    .markdownImageProvider(BinyImageProvider(fontSize: mathSize))
                    .markdownInlineImageProvider(BinyInlineImageProvider(fontSize: mathSize))
                    .padding(16)
            }
        }
    }

    private func copyToClipboard(_ text: String) {
        UIPasteboard.general.string = text
        Haptics.impact(.light)
        copyTask?.cancel()
        withAnimation(Motion.pop) { copied = true }
        copyTask = Task {
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled else { return }
            withAnimation(Motion.enter) { copied = false }
        }
    }
}

// MARK: - Sticky Header Fullscreen Table Grid

private struct FullscreenStickyTableView: View {
    let table: MarkdownTableModel
    let typeSize: DynamicTypeSize
    let minViewportWidth: CGFloat

    var body: some View {
        let allRows = table.allRows
        let cols = table.columnCount
        FullscreenTableLayout(rowCount: allRows.count, columnCount: cols, minTotalWidth: minViewportWidth) {
            ForEach(0..<allRows.count, id: \.self) { row in
                let isHeader = row == 0
                // Direct child 0 of each row group: full-width row background & bottom rule.
                VStack(spacing: 0) {
                    (isHeader
                        ? Theme.Surface.codeBlock
                        : (row % 2 == 0 ? Theme.Surface.codeBlock.opacity(0.45) : Theme.Surface.background))
                    Theme.Surface.separator
                        .opacity(isHeader ? 1 : 0.7)
                        .frame(height: isHeader ? 1 : 0.5)
                }
                .zIndex(isHeader ? 10 : 0)
                .modifier(StickyHeaderPin(active: isHeader))

                ForEach(0..<cols, id: \.self) { col in
                    let cellText = col < allRows[row].count ? allRows[row][col] : ""
                    let align = table.alignment(forColumn: col)
                    FullscreenTableCellView(
                        markdown: cellText,
                        isHeader: isHeader,
                        alignment: align,
                        showTrailingDivider: col < cols - 1,
                        typeSize: typeSize
                    )
                    .zIndex(isHeader ? 11 : 1)
                    .modifier(StickyHeaderPin(active: isHeader))
                }
            }
        }
    }
}

/// Pins header row elements to the top of the named `tableFullScroll` viewport
/// purely in the visual layer (no SwiftUI layout invalidation on scroll).
private struct StickyHeaderPin: ViewModifier {
    let active: Bool

    func body(content: Content) -> some View {
        if active {
            content.visualEffect { view, proxy in
                let minY = proxy.frame(in: .named("tableFullScroll")).minY
                return view.offset(y: minY < 0 ? -minY : 0)
            }
        } else {
            content
        }
    }
}

private struct FullscreenTableCellView: View {
    let markdown: String
    let isHeader: Bool
    let alignment: MarkdownTableModel.ColumnAlignment
    let showTrailingDivider: Bool
    let typeSize: DynamicTypeSize

    var body: some View {
        let safeMarkdown = MarkdownTableModel.inlineCellMarkdown(markdown)
        let mathSize = round(typeSize.markdownBody * 15 / 17)
        Group {
            if safeMarkdown.isEmpty {
                Color.clear.frame(height: 1)
            } else {
                Markdown(MarkdownInlineImages.content(safeMarkdown))
                    .markdownTheme(.binyTableCell(typeSize, isHeader: isHeader))
                    .markdownImageProvider(BinyImageProvider(fontSize: mathSize))
                    .markdownInlineImageProvider(BinyInlineImageProvider(fontSize: mathSize))
                    .multilineTextAlignment(alignment.textAlignment)
                    .modifier(SelectableUnlessLinked(linked: MarkdownCache.hasLink(safeMarkdown)))
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: alignment.alignment)
        .overlay(alignment: .trailing) {
            if showTrailingDivider {
                Theme.Surface.separator.opacity(0.35).frame(width: 0.5)
            }
        }
    }
}

/// Single-pass table grid layout: computes exact column widths across header
/// and body rows (clamped to `[minColWidth, maxColWidth]`), then measures
/// each row's wrapped height so every column lines up identically.
private struct FullscreenTableLayout: Layout {
    let rowCount: Int
    let columnCount: Int
    let minTotalWidth: CGFloat

    private let minColWidth: CGFloat = 88
    private let maxColWidth: CGFloat = 360

    struct Cache {
        var colWidths: [CGFloat] = []
        var rowHeights: [CGFloat] = []
        var totalWidth: CGFloat = 0
        var totalHeight: CGFloat = 0
    }

    func makeCache(subviews: Subviews) -> Cache { Cache() }

    private func compute(_ subviews: Subviews, cache: inout Cache) {
        guard rowCount > 0, columnCount > 0 else {
            cache = Cache()
            return
        }
        let stride = columnCount + 1
        var colWidths = Array(repeating: minColWidth, count: columnCount)

        for r in 0..<rowCount {
            let base = r * stride
            for c in 0..<columnCount {
                let idx = base + 1 + c
                guard idx < subviews.count else { continue }
                let ideal = subviews[idx].sizeThatFits(.unspecified).width
                let clamped = min(maxColWidth, max(minColWidth, ceil(ideal)))
                if clamped > colWidths[c] { colWidths[c] = clamped }
            }
        }

        let naturalWidth = colWidths.reduce(0, +)
        if naturalWidth < minTotalWidth, naturalWidth > 0 {
            let extra = (minTotalWidth - naturalWidth) / CGFloat(columnCount)
            for c in 0..<columnCount { colWidths[c] += extra }
        }

        var rowHeights = Array(repeating: CGFloat(38), count: rowCount)
        for r in 0..<rowCount {
            let base = r * stride
            var maxH: CGFloat = r == 0 ? 40 : 38
            for c in 0..<columnCount {
                let idx = base + 1 + c
                guard idx < subviews.count else { continue }
                let h = subviews[idx].sizeThatFits(ProposedViewSize(width: colWidths[c], height: nil)).height
                if h > maxH { maxH = ceil(h) }
            }
            rowHeights[r] = maxH
        }

        cache.colWidths = colWidths
        cache.rowHeights = rowHeights
        cache.totalWidth = max(minTotalWidth, colWidths.reduce(0, +))
        cache.totalHeight = rowHeights.reduce(0, +)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        compute(subviews, cache: &cache)
        return CGSize(width: cache.totalWidth, height: cache.totalHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        if cache.colWidths.count != columnCount || cache.rowHeights.count != rowCount {
            compute(subviews, cache: &cache)
        }
        let stride = columnCount + 1
        var y = bounds.minY
        for r in 0..<rowCount {
            let base = r * stride
            let rowH = cache.rowHeights[r]
            if base < subviews.count {
                subviews[base].place(
                    at: CGPoint(x: bounds.minX, y: y),
                    anchor: .topLeading,
                    proposal: ProposedViewSize(width: cache.totalWidth, height: rowH)
                )
            }
            var x = bounds.minX
            for c in 0..<columnCount {
                let idx = base + 1 + c
                let colW = cache.colWidths[c]
                if idx < subviews.count {
                    subviews[idx].place(
                        at: CGPoint(x: x, y: y),
                        anchor: .topLeading,
                        proposal: ProposedViewSize(width: colW, height: rowH)
                    )
                }
                x += colW
            }
            y += rowH
        }
    }
}
