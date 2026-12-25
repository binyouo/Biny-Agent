import XCTest
import SwiftUI
import AVFoundation
@testable import Biny
import WebRTC

/// The remote screen's picture as the keyboard comes up: it keeps its
/// size, and rises into the band above it before the keyboard covers it.
final class ScreenStageLayoutTests: XCTestCase {
    /// An iPad sheet (Discord: Crispin): a 16:10 desktop in a 540×620 room
    /// is 337.5 tall in the middle, 141 below the top. The keyboard leaves
    /// 300 of the room: the picture used to stay at 141, under the
    /// keyboard, and the sheet showed the black band above it.
    func testPictureRisesAboveTheKeyboardInsteadOfHidingUnderIt() {
        let steady = CGSize(width: 540, height: 620)
        let l = ScreenStage.layout(16 / 10, room: CGSize(width: 540, height: 300), steady: steady, scale: 1)
        XCTAssertEqual(l.fit.width, 540, accuracy: 0.01)
        XCTAssertEqual(l.fit.height, 337.5, accuracy: 0.01)
        XCTAssertEqual(l.room, steady)
        // Up by what the keyboard would hide, never past the top.
        XCTAssertGreaterThanOrEqual(l.top, 0)
        XCTAssertEqual(l.covered, max(0, l.top + l.viewport.height - 300), accuracy: 0.01)
        XCTAssertLessThan(l.covered, l.viewport.height, "some of the picture stays above the keyboard")
        XCTAssertEqual(l.top, 0, accuracy: 0.01)
        XCTAssertEqual(l.covered, 37.5, accuracy: 0.01)
    }

    /// The full page on Crispin's 12.9" iPad in landscape: the page's
    /// reader starts 74 down and stops at the keyboard's top (506), 432
    /// tall, yet its bottom inset still says 518, the keyboard. Taken off
    /// again, that left the picture a room 0 tall: black above the keys
    /// until the keyboard went down. The room is what the page's safe area
    /// leaves above the keyboard bar.
    func testFullPageRoomIsWhatTheKeyboardLeavesNotZero() {
        let h = ScreenLaptopLayout<EmptyView, EmptyView>.fullRoomHeight(size: 432, bottomInset: 518, top: 74, visibleBottom: 506 - 92)
        XCTAssertEqual(h, 506 - 92 - 74, accuracy: 0.01)
        // The stage lays the picture out in the room it had (950) and lifts
        // it into this one: its top shows, the keyboard covers the rest.
        let steady = CGSize(width: 1366, height: 950)
        let l = ScreenStage.layout(1512 / 982, room: CGSize(width: 1366, height: h), steady: steady, scale: 1)
        XCTAssertEqual(l.top, 0, accuracy: 0.01)
        XCTAssertEqual(l.viewport.height - l.covered, h, accuracy: 0.01, "the room above the keyboard shows picture")
        // The iPad in portrait in the simulator: 889 tall, inset 403.
        XCTAssertEqual(ScreenLaptopLayout<EmptyView, EmptyView>.fullRoomHeight(size: 889, bottomInset: 403, top: 74, visibleBottom: 871), 797, accuracy: 0.01)
    }

    /// Without the keyboard the room keeps the whole page: the keyboard
    /// bar sits over the black band below the picture and doesn't move it.
    func testFullPageRoomWithoutTheKeyboardIsTheWholePage() {
        XCTAssertEqual(ScreenLaptopLayout<EmptyView, EmptyView>.fullRoomHeight(size: 1292, bottomInset: 0, top: 74, visibleBottom: 1254), 1292)
        XCTAssertEqual(ScreenLaptopLayout<EmptyView, EmptyView>.fullRoomHeight(size: 1292, bottomInset: 20, top: 74, visibleBottom: nil), 1272)
        // A reader whose inset is honest is never cut further.
        XCTAssertEqual(ScreenLaptopLayout<EmptyView, EmptyView>.fullRoomHeight(size: 889, bottomInset: 0, top: 74, visibleBottom: 871), 889)
    }

    func testPictureMovesOnlyAsFarAsTheKeyboardReaches() {
        // A tall phone room: the picture in the middle, 260 above it. A
        // keyboard over the bottom third rises it 60, not to the top.
        let steady = CGSize(width: 390, height: 763)
        let fit = ScreenStage.fit(16 / 10, in: steady)
        let middle = (763 - fit.height) / 2
        let room = CGSize(width: 390, height: middle + fit.height - 60)
        let l = ScreenStage.layout(16 / 10, room: room, steady: steady, scale: 1)
        XCTAssertEqual(l.lift, 60, accuracy: 0.01)
        XCTAssertEqual(l.covered, 0, accuracy: 0.01)
    }

    func testNoKeyboardNoLift() {
        let room = CGSize(width: 540, height: 620)
        let l = ScreenStage.layout(16 / 10, room: room, steady: room, scale: 1)
        XCTAssertEqual(l.lift, 0)
        XCTAssertEqual(l.covered, 0)
        XCTAssertEqual(l.top, (620 - l.viewport.height) / 2, accuracy: 0.01)
    }

    func testZoomedToTheRoomHasNoBandToRiseInto() {
        let steady = CGSize(width: 390, height: 763)
        let l = ScreenStage.layout(16 / 10, room: CGSize(width: 390, height: 450), steady: steady, scale: 4)
        XCTAssertEqual(l.lift, 0)
        XCTAssertEqual(l.covered, 763 - 450, accuracy: 0.01)
    }
}

/// The keyboard coming up must not leave the still desktop black: the
/// video view keeps its size, and draws its last frame again if resized.
final class ScreenStageStillPictureTests: XCTestCase {
    /// The iPad's 1512×982 desktop, 1024 wide: 665.06 tall. Laid at the
    /// keyboard-lifted place it came out 665, in the middle 665.5.
    func testPictureBoxIsWholePixels() {
        let fit = ScreenStage.fit(1512 / 982, in: CGSize(width: 1024, height: 1200))
        let h = ScreenStage.whole(fit.height, 2)
        XCTAssertEqual(h * 2, (h * 2).rounded(), "a whole number of pixels rounds the same wherever it is placed")
        XCTAssertEqual(h, 665, accuracy: 0.001)
        // Wherever the box lands, its two edges round by the same amount.
        for y in stride(from: 0.0, through: 1.0, by: 0.05) {
            let top = (CGFloat(y) * 2).rounded(), bottom = ((CGFloat(y) + h) * 2).rounded()
            XCTAssertEqual(bottom - top, h * 2)
        }
        XCTAssertEqual(ScreenStage.whole(10.3, 3), 31.0 / 3, accuracy: 0.0001)
    }

    /// Every frame reaches the display layer as a sample buffer shown at
    /// once: the decoder's own buffer when uncropped, a copy of the
    /// visible part when cropped.
    func testFramesBecomeImmediateSampleBuffers() {
        var pb: CVPixelBuffer?
        CVPixelBufferCreate(nil, 64, 32, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                            [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &pb)
        let whole = RTCVideoFrame(buffer: RTCCVPixelBuffer(pixelBuffer: pb!), rotation: ._0, timeStampNs: 1)
        XCTAssert(FrameLayerRenderer.pixelBuffer(whole) === pb!, "an uncropped frame is shown as decoded")
        let cropped = RTCVideoFrame(buffer: RTCCVPixelBuffer(pixelBuffer: pb!, adaptedWidth: 32, adaptedHeight: 16,
                                                             cropWidth: 32, cropHeight: 16, cropX: 8, cropY: 4),
                                    rotation: ._0, timeStampNs: 2)
        let part = FrameLayerRenderer.pixelBuffer(cropped)
        XCTAssertEqual(part.map(CVPixelBufferGetWidth), 32)
        XCTAssertEqual(part.map(CVPixelBufferGetHeight), 16)
        let sample = FrameLayerRenderer.sample(pb!)
        XCTAssertNotNil(sample)
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample!, createIfNecessary: false) as? [[CFString: Any]]
        XCTAssertEqual(attachments?.first?[kCMSampleAttachmentKey_DisplayImmediately] as? Bool, true)
    }

    /// The freeze watch hears of a video frame only once it was put on a
    /// surface that is in a window and not hidden under the still. Counting
    /// the frames the track received made a picture stuck on the phone
    /// read as moving: nothing rebuilt it until the page was left and
    /// opened again (2026-12-20).
    @MainActor func testOnlyFramesShownOnScreenAreCounted() {
        var pb: CVPixelBuffer?
        CVPixelBufferCreate(nil, 64, 32, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                            [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &pb)
        let frame = RTCVideoFrame(buffer: RTCCVPixelBuffer(pixelBuffer: pb!), rotation: ._0, timeStampNs: 1)
        let counter = ScreenVideoCounter()
        let renderer = FrameLayerRenderer(display: AVSampleBufferDisplayLayer())
        renderer.renderFrame(frame)
        XCTAssertEqual(counter.count, 0)
        renderer.counter = counter
        renderer.renderFrame(frame)
        renderer.renderFrame(frame)
        XCTAssertEqual(counter.count, 2, "each frame handed to the display layer")

        let host = VideoHost()
        host.count(into: counter, shown: true)
        XCTAssertEqual(counter.surfacesUp, 0, "a surface in no window shows nothing")
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        window.addSubview(host)
        XCTAssertEqual(counter.surfacesUp, 1)
        let other = ScreenVideoCounter()
        host.count(into: other, shown: false)
        XCTAssertEqual(counter.surfacesUp, 0, "the old counter lets go of it")
        XCTAssertEqual(other.surfacesUp, 1, "under the still: on screen, but its frames are not counted")
        host.removeFromSuperview()
        XCTAssertEqual(other.surfacesUp, 0)
    }

    /// One tall window (System Settings, 716×800) on an iPhone held
    /// sideways (874×402): its picture is an island in the middle with
    /// black either side. The touch view spans the whole room with the box
    /// at its origin, so a pinch beside the picture zooms, a tap there
    /// clicks nothing, and the scroll strip sits at the room's right edge,
    /// not mid-screen at the island's (Discord: Been).
    @MainActor func testTallWindowSidewaysIsAnIslandTheRoomStillTakes() {
        let room = CGSize(width: 874, height: 402)
        let l = ScreenStage.layout(716.0 / 800.0, room: room, steady: room, scale: 1)
        XCTAssertEqual(l.viewport.height, 402, accuracy: 0.01)
        XCTAssertEqual(l.viewport.width, 402 * 716 / 800, accuracy: 0.01)
        let o = ScreenStage.boxOrigin(l.viewport, room: room, top: l.top)
        XCTAssertEqual(o.x, (874 - l.viewport.width) / 2, accuracy: 0.01)
        XCTAssertEqual(o.y, 0, accuracy: 0.01)
        XCTAssertGreaterThan(o.x, 200, "most of the screen is black beside the picture")

        let strip = ScreenStage.stripX(room: room.width, side: 0)
        XCTAssertEqual(strip + ScreenScrollStrip.width, 874, accuracy: 0.01)
        XCTAssertGreaterThan(strip, o.x + l.viewport.width, "the strip is at the screen's edge, beyond the picture's")
        // Clear of a side bar (the camera, sideways).
        XCTAssertEqual(ScreenStage.stripX(room: room.width, side: 59) + ScreenScrollStrip.width, 874 - 59, accuracy: 0.01)

        let c = PageTouchSurface.Coordinator()
        c.viewport = l.viewport
        c.origin = o
        let left = c.inBoxSpace(CGPoint(x: o.x / 2, y: 200))
        XCTAssertLessThan(left.x, 0)
        XCTAssertFalse(c.inBox(left), "the black left of the picture is not the picture")
        XCTAssertFalse(c.inBox(c.inBoxSpace(CGPoint(x: 860, y: 200))), "nor the black right of it")
        let middle = c.inBoxSpace(CGPoint(x: 437, y: 201))
        XCTAssertTrue(c.inBox(middle))
        XCTAssertEqual(middle.x, l.viewport.width / 2, accuracy: 0.01)
        XCTAssertEqual(middle.y, 201, accuracy: 0.01)
    }

    /// A desktop filling the room upright: the box is the room, as before.
    @MainActor func testDesktopUprightBoxIsTheRoom() {
        let room = CGSize(width: 402, height: 600)
        let l = ScreenStage.layout(1512.0 / 982.0, room: room, steady: room, scale: 1)
        let o = ScreenStage.boxOrigin(l.viewport, room: room, top: l.top)
        XCTAssertEqual(o.x, 0, accuracy: 0.01)
        XCTAssertEqual(ScreenStage.stripX(room: room.width, side: 0), l.viewport.width - ScreenScrollStrip.width, accuracy: 0.01)
    }
}
