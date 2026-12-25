import XCTest
@testable import Biny

@MainActor
private final class FakeAppIconBackend: AppIconBackend {
    var supportsAlternateIcons: Bool
    var alternateIconName: String?
    var requestedNames: [String?] = []
    var nextError: Error?

    init(supportsAlternateIcons: Bool = true, alternateIconName: String? = nil) {
        self.supportsAlternateIcons = supportsAlternateIcons
        self.alternateIconName = alternateIconName
    }

    func setAlternateIconName(_ name: String?) async throws {
        requestedNames.append(name)
        if let err = nextError {
            throw err
        }
        alternateIconName = name
    }
}

private struct FakeIconError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

final class AppIconSettingsTests: XCTestCase {
    func testAlternateIconNameMapping() {
        XCTAssertNil(AppIconChoice.default.alternateIconName)
        XCTAssertEqual(AppIconChoice.alt1.alternateIconName, "AppIconAlt1")
        XCTAssertEqual(AppIconChoice.dark.alternateIconName, "AppIconDark")

        XCTAssertEqual(AppIconChoice.from(alternateIconName: nil), .default)
        XCTAssertEqual(AppIconChoice.from(alternateIconName: "AppIconAlt1"), .alt1)
        XCTAssertEqual(AppIconChoice.from(alternateIconName: "AppIconDark"), .dark)
        XCTAssertEqual(AppIconChoice.from(alternateIconName: "UnknownLegacyIcon"), .default)
    }

    func testDisplayAssetsMatchChoices() {
        XCTAssertEqual(AppIconChoice.default.displayAssetName, "AppIcon-Display")
        XCTAssertEqual(AppIconChoice.alt1.displayAssetName, "AppIconAlt1-Display")
        XCTAssertEqual(AppIconChoice.dark.displayAssetName, "AppIconDark-Display")
        // Verify all preview image assets are bundled in the app target.
        for choice in AppIconChoice.allCases {
            XCTAssertNotNil(UIImage(named: choice.displayAssetName), "Missing preview image \(choice.displayAssetName)")
        }
    }

    func testBundleDeclaresAlternateIcons() {
        let icons = Bundle.main.object(forInfoDictionaryKey: "CFBundleIcons") as? [String: Any]
        let alternates = icons?["CFBundleAlternateIcons"] as? [String: Any]
        XCTAssertNotNil(alternates, "Expected CFBundleAlternateIcons in Biny.app Info.plist")
        for choice in AppIconChoice.allCases {
            guard let name = choice.alternateIconName else { continue }
            XCTAssertNotNil(alternates?[name], "Missing alternate icon \(name) in CFBundleAlternateIcons")
        }
    }

    @MainActor
    func testSelectSwitchesAndNoOpsWhenAlreadyActive() async {
        let backend = FakeAppIconBackend(supportsAlternateIcons: true, alternateIconName: nil)
        let store = AppIconStore(backend: backend)
        XCTAssertEqual(store.current, .default)

        let noop = await store.select(.default)
        XCTAssertTrue(noop)
        XCTAssertTrue(backend.requestedNames.isEmpty)

        let switched = await store.select(.alt1)
        XCTAssertTrue(switched)
        XCTAssertEqual(store.current, .alt1)
        XCTAssertEqual(backend.alternateIconName, "AppIconAlt1")
        XCTAssertNil(store.lastError)

        let switchedDark = await store.select(.dark)
        XCTAssertTrue(switchedDark)
        XCTAssertEqual(store.current, .dark)
        XCTAssertEqual(backend.alternateIconName, "AppIconDark")

        let restored = await store.select(.default)
        XCTAssertTrue(restored)
        XCTAssertEqual(store.current, .default)
        XCTAssertNil(backend.alternateIconName)
        XCTAssertEqual(backend.requestedNames, ["AppIconAlt1", "AppIconDark", nil])
    }

    @MainActor
    func testSelectHandlesUnsupportedDevice() async {
        let backend = FakeAppIconBackend(supportsAlternateIcons: false, alternateIconName: nil)
        let store = AppIconStore(backend: backend)

        let ok = await store.select(.alt1)
        XCTAssertFalse(ok)
        XCTAssertEqual(store.current, .default)
        XCTAssertTrue(backend.requestedNames.isEmpty)
        XCTAssertNotNil(store.lastError)
    }

    @MainActor
    func testSelectFailureRevertsAndSurfacesError() async {
        let backend = FakeAppIconBackend(supportsAlternateIcons: true, alternateIconName: "AppIconAlt1")
        backend.nextError = FakeIconError(message: "SpringBoard rejected icon")
        let store = AppIconStore(backend: backend)
        XCTAssertEqual(store.current, .alt1)

        let ok = await store.select(.dark)
        XCTAssertFalse(ok)
        XCTAssertEqual(store.current, .alt1)
        XCTAssertEqual(store.lastError, "SpringBoard rejected icon")
        XCTAssertNil(store.applying)
    }

    @MainActor
    func testRefreshReconcilesExternalIconChange() {
        let backend = FakeAppIconBackend(supportsAlternateIcons: true, alternateIconName: nil)
        let store = AppIconStore(backend: backend)
        XCTAssertEqual(store.current, .default)

        backend.alternateIconName = "AppIconDark"
        store.refresh()
        XCTAssertEqual(store.current, .dark)
    }
}
