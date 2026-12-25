import XCTest
import SwiftUI
@testable import Biny

/// Tests for display scaling modes (Fit / Fill / 1:1), shortcut platform
/// presets (Auto / macOS / Windows / Linux · Omarchy), and the bottom local
/// text input bar line/Enter splitting.
final class ScreenDisplayModeTests: XCTestCase {
    // MARK: - Display scaling modes

    func testScaleModeCycleAndContentSizes() {
        XCTAssertEqual(ScreenScaleMode.fit.next, .fill)
        XCTAssertEqual(ScreenScaleMode.fill.next, .original)
        XCTAssertEqual(ScreenScaleMode.original.next, .fit)

        let room = CGSize(width: 390, height: 844)
        let desktop = CGSize(width: 1920, height: 1080)
        let aspect: CGFloat = 16.0 / 9.0

        // Fit fits inside room without cropping.
        let fit = ScreenScaleMode.fit.contentSize(aspect: aspect, in: room, displaySize: desktop)
        XCTAssertEqual(fit.width, 390, accuracy: 0.5)
        XCTAssertEqual(fit.height, 390 / aspect, accuracy: 0.5)

        // Fill covers the entire portrait room, overflowing horizontally.
        let fill = ScreenScaleMode.fill.contentSize(aspect: aspect, in: room, displaySize: desktop)
        XCTAssertEqual(fill.height, 844, accuracy: 0.5)
        XCTAssertEqual(fill.width, 844 * aspect, accuracy: 0.5)
        XCTAssertGreaterThan(fill.width, room.width)

        // 1:1 preserves native desktop point dimensions.
        let oneToOne = ScreenScaleMode.original.contentSize(aspect: aspect, in: room, displaySize: desktop)
        XCTAssertEqual(oneToOne.width, 1920, accuracy: 0.5)
        XCTAssertEqual(oneToOne.height, 1080, accuracy: 0.5)

        // 1:1 falls back to Fit when displaySize is unknown.
        let fallback = ScreenScaleMode.original.contentSize(aspect: aspect, in: room, displaySize: .zero)
        XCTAssertEqual(fallback.width, fit.width, accuracy: 0.5)
        XCTAssertEqual(fallback.height, fit.height, accuracy: 0.5)

        // Landscape Fill with a 4:3 desktop overflows vertically.
        let landscapeRoom = CGSize(width: 844, height: 390)
        let fillTall = ScreenScaleMode.fill.contentSize(aspect: 4.0 / 3.0, in: landscapeRoom, displaySize: CGSize(width: 1600, height: 1200))
        XCTAssertEqual(fillTall.width, 844, accuracy: 0.5)
        XCTAssertEqual(fillTall.height, 844 / (4.0 / 3.0), accuracy: 0.5)
        XCTAssertGreaterThan(fillTall.height, landscapeRoom.height)
    }

    func testDefaultZoomCentersOverflowingModesAndPreservesTouchAlignment() {
        let room = CGSize(width: 390, height: 844)
        let desktop = CGSize(width: 1920, height: 1080)
        let aspect: CGFloat = desktop.width / desktop.height

        for mode in ScreenScaleMode.allCases {
            let l = ScreenStage.layout(aspect, room: room, steady: room, scale: 1, mode: mode, displaySize: desktop)
            let zoom = ScreenScaleMode.defaultZoom(fit: l.fit, viewport: l.viewport)
            XCTAssertEqual(zoom.scale, 1)

            switch mode {
            case .fit:
                XCTAssertEqual(zoom.offset, .zero)
            case .fill:
                XCTAssertEqual(l.viewport.width, room.width, accuracy: 0.5)
                XCTAssertEqual(l.viewport.height, room.height, accuracy: 0.5)
                XCTAssertLessThan(zoom.offset.width, 0)
                XCTAssertEqual(zoom.offset.height, 0, accuracy: 0.5)
            case .original:
                XCTAssertEqual(l.viewport.width, room.width, accuracy: 0.5)
                XCTAssertEqual(l.viewport.height, room.height, accuracy: 0.5)
                XCTAssertEqual(zoom.offset.width, (room.width - desktop.width) / 2, accuracy: 0.5)
                XCTAssertEqual(zoom.offset.height, (room.height - desktop.height) / 2, accuracy: 0.5)
            }

            // Center of viewport maps accurately to center of desktop in every mode.
            let centerBox = CGPoint(x: l.viewport.width / 2, y: l.viewport.height / 2)
            let page = PageTouchSurface.pagePoint(centerBox, viewport: l.viewport, size: l.fit,
                                                  pageSize: desktop, zoom: zoom, perAxis: true)
            XCTAssertEqual(page.x, desktop.width / 2, accuracy: 1.5, "\(mode)")
            XCTAssertEqual(page.y, desktop.height / 2, accuracy: 1.5, "\(mode)")

            // Cursor at desktop center also draws at viewport center.
            let spot = ScreenCursor.spot(CGPoint(x: desktop.width / 2, y: desktop.height / 2),
                                         display: desktop, fit: l.fit, zoom: zoom)
            XCTAssertEqual(spot.x, l.viewport.width / 2, accuracy: 1.5, "\(mode)")
            XCTAssertEqual(spot.y, l.viewport.height / 2, accuracy: 1.5, "\(mode)")
        }
    }

    // MARK: - Shortcut presets

    func testShortcutPresetResolution() {
        // Explicit server platform wins under Auto.
        XCTAssertEqual(
            ScreenShortcutPreset.auto.resolve(hostPlatform: "linux", hostDesktop: "omarchy", windowCloseKind: nil, hasWorkspaces: true, typeToUnlock: true),
            .linux
        )
        XCTAssertEqual(
            ScreenShortcutPreset.auto.resolve(hostPlatform: "windows", hostDesktop: nil, windowCloseKind: "windows", hasWorkspaces: false, typeToUnlock: false),
            .windows
        )
        XCTAssertEqual(
            ScreenShortcutPreset.auto.resolve(hostPlatform: "darwin", hostDesktop: nil, windowCloseKind: "mac", hasWorkspaces: false, typeToUnlock: false),
            .mac
        )

        // Legacy server fallbacks (no platform field).
        XCTAssertEqual(
            ScreenShortcutPreset.auto.resolve(hostPlatform: nil, hostDesktop: "hyprland", windowCloseKind: nil, hasWorkspaces: false, typeToUnlock: false),
            .linux
        )
        XCTAssertEqual(
            ScreenShortcutPreset.auto.resolve(hostPlatform: nil, hostDesktop: nil, windowCloseKind: "windows", hasWorkspaces: false, typeToUnlock: false),
            .windows
        )
        XCTAssertEqual(
            ScreenShortcutPreset.auto.resolve(hostPlatform: nil, hostDesktop: nil, windowCloseKind: nil, hasWorkspaces: true, typeToUnlock: false),
            .linux
        )
        XCTAssertEqual(
            ScreenShortcutPreset.auto.resolve(hostPlatform: nil, hostDesktop: nil, windowCloseKind: nil, hasWorkspaces: false, typeToUnlock: true),
            .linux
        )
        XCTAssertEqual(
            ScreenShortcutPreset.auto.resolve(hostPlatform: nil, hostDesktop: nil, windowCloseKind: nil, hasWorkspaces: false, typeToUnlock: false),
            .mac
        )

        // Manual overrides ignore host platform.
        XCTAssertEqual(
            ScreenShortcutPreset.linux.resolve(hostPlatform: "darwin", hostDesktop: nil, windowCloseKind: "mac", hasWorkspaces: false, typeToUnlock: false),
            .linux
        )
        XCTAssertEqual(
            ScreenShortcutPreset.mac.resolve(hostPlatform: "linux", hostDesktop: "omarchy", windowCloseKind: nil, hasWorkspaces: true, typeToUnlock: true),
            .mac
        )
        XCTAssertEqual(
            ScreenShortcutPreset.windows.resolve(hostPlatform: "linux", hostDesktop: "hyprland", windowCloseKind: nil, hasWorkspaces: true, typeToUnlock: false),
            .windows
        )
    }

    func testLinuxOmarchyQuickKeysAndMoreShortcuts() {
        let linuxOther = ScreenQuickKeys.groups(.other, platform: .linux).flatMap { $0 }.map(\.key)
        XCTAssertTrue(linuxOther.contains("super+space"))
        XCTAssertTrue(linuxOther.contains("super+return"))
        XCTAssertTrue(linuxOther.contains("super+w"))
        XCTAssertTrue(linuxOther.contains("super+f"))
        XCTAssertTrue(linuxOther.contains("super+t"))
        XCTAssertTrue(linuxOther.contains("super+tab"))
        XCTAssertTrue(linuxOther.contains("ctrl+shift+c"))
        XCTAssertTrue(linuxOther.contains("ctrl+shift+v"))

        let linuxBrowser = ScreenQuickKeys.groups(.browser, platform: .linux).flatMap { $0 }.map(\.key)
        XCTAssertEqual(Array(linuxBrowser.prefix(2)), ["alt+left", "alt+right"])
        XCTAssertTrue(linuxBrowser.contains("super+w"))

        let moreLinux = ScreenMoreKeys.shortcuts(for: .linux).map(\.key)
        XCTAssertTrue(moreLinux.contains("super+space"))
        XCTAssertTrue(moreLinux.contains("super+return"))
        XCTAssertTrue(moreLinux.contains("super+1"))
        XCTAssertTrue(moreLinux.contains("super+escape"))
        XCTAssertTrue(moreLinux.contains("ctrl+alt+l"))

        let moreWin = ScreenMoreKeys.shortcuts(for: .windows).map(\.key)
        XCTAssertTrue(moreWin.contains("alt+f4"))
        XCTAssertTrue(moreWin.contains("super+tab"))
        XCTAssertTrue(moreWin.contains("ctrl+y"))

        let moreMac = ScreenMoreKeys.shortcuts(for: .mac).map(\.key)
        XCTAssertTrue(moreMac.contains("cmd+space"))
        XCTAssertTrue(moreMac.contains("cmd+q"))

        // Explicit super modifier stays super when combined with held bar modifiers.
        XCTAssertEqual(RemoteKeyMap.join("super+tab", adding: [.shift]), "super+shift+tab")
    }

    // MARK: - Bottom local text input

    func testLocalInputActionsSplitLinesAndOptionalEnter() {
        XCTAssertEqual(ScreenLocalInput.actions(for: "", pressEnter: false), [])
        XCTAssertEqual(ScreenLocalInput.actions(for: "", pressEnter: true), [])

        XCTAssertEqual(
            ScreenLocalInput.actions(for: "你好，世界", pressEnter: false),
            [.text("你好，世界")]
        )
        XCTAssertEqual(
            ScreenLocalInput.actions(for: "ls -la", pressEnter: true),
            [.text("ls -la"), .enter]
        )
        XCTAssertEqual(
            ScreenLocalInput.actions(for: "第一行\r\n第二行\r\n\n第三行", pressEnter: true),
            [.text("第一行"), .enter, .text("第二行"), .enter, .enter, .text("第三行"), .enter]
        )
        XCTAssertEqual(
            ScreenLocalInput.actions(for: "a\rb", pressEnter: false),
            [.text("a"), .enter, .text("b")]
        )
    }
}
