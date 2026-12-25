import XCTest
@testable import Biny

final class SwipeReplyTests: XCTestCase {
    // MARK: - Right-Edge & TurnRail Exclusion

    func testRightEdgeAndTurnRailExclusion() {
        let width: CGFloat = 393

        // Default right-edge bezel exclusion (28pt)
        XCTAssertTrue(SwipeReplyMetrics.isInRightEdgeZone(startX: width, containerWidth: width))
        XCTAssertTrue(SwipeReplyMetrics.isInRightEdgeZone(startX: width - SwipeReplyMetrics.edgeExclusion + 0.1, containerWidth: width))
        XCTAssertFalse(SwipeReplyMetrics.isInRightEdgeZone(startX: width - SwipeReplyMetrics.edgeExclusion, containerWidth: width))
        XCTAssertFalse(SwipeReplyMetrics.isInRightEdgeZone(startX: 200, containerWidth: width))
        XCTAssertFalse(SwipeReplyMetrics.isInRightEdgeZone(startX: 200, containerWidth: 0))

        // Left side is not blocked by right-edge exclusion (LTR is rejected by direction gating)
        XCTAssertFalse(SwipeReplyMetrics.isInRightEdgeZone(startX: 10, containerWidth: width))

        // TurnRail widens trailing exclusion to cover TurnRail.touchWidth (30pt)
        let noRailRight = SwipeReplyMetrics.rightEdgeInset(hasTurnRail: false)
        let railRight = SwipeReplyMetrics.rightEdgeInset(hasTurnRail: true)
        XCTAssertEqual(noRailRight, SwipeReplyMetrics.edgeExclusion)
        XCTAssertEqual(railRight, max(SwipeReplyMetrics.edgeExclusion, TurnRail.touchWidth))
        XCTAssertGreaterThanOrEqual(railRight, 30)
        XCTAssertTrue(SwipeReplyMetrics.isInRightEdgeZone(startX: width - 29, containerWidth: width, edgeInset: railRight))
        XCTAssertFalse(SwipeReplyMetrics.isInRightEdgeZone(startX: width - 29, containerWidth: width, edgeInset: noRailRight))
        XCTAssertFalse(SwipeReplyMetrics.isInRightEdgeZone(startX: width - railRight, containerWidth: width, edgeInset: railRight))
    }

    func testHorizontallyScrollableInnerViewGuard() {
        // Fits within bounds (plus 1pt tolerance): not scrollable, allow swipe-to-reply.
        XCTAssertFalse(SwipeReplyMetrics.isHorizontallyScrollable(contentWidth: 200, boundsWidth: 300))
        XCTAssertFalse(SwipeReplyMetrics.isHorizontallyScrollable(contentWidth: 300, boundsWidth: 300))
        XCTAssertFalse(SwipeReplyMetrics.isHorizontallyScrollable(contentWidth: 301, boundsWidth: 300))
        // Overflows bounds (directly or via content insets): horizontally scrollable, yield to inner scroll.
        XCTAssertTrue(SwipeReplyMetrics.isHorizontallyScrollable(contentWidth: 302, boundsWidth: 300))
        XCTAssertTrue(SwipeReplyMetrics.isHorizontallyScrollable(contentWidth: 600, boundsWidth: 300))
        XCTAssertTrue(SwipeReplyMetrics.isHorizontallyScrollable(contentWidth: 295, boundsWidth: 300, horizontalInsets: 12))
    }

    // MARK: - Horizontal vs Vertical Gating (Right-to-Left Only)

    func testLockDecisionGatingRightToLeftOnly() {
        // Sub-slop movement stays undecided (and exact negative slop stays undecided so inner scrollers claim first).
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: 5, dy: 2), .undecided)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: -5, dy: 2), .undecided)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: 0, dy: 8), .undecided)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: -SwipeReplyMetrics.activationSlop, dy: 0), .undecided)

        // Clear right-to-left intent locks horizontal.
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: -16, dy: 0), .lockHorizontal)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: -20, dy: 10), .lockHorizontal)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: -20, dy: -10), .lockHorizontal)

        // Left-to-right swipe ALWAYS rejects at/past slop so system back/sidebar gestures stay untouched.
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: SwipeReplyMetrics.activationSlop, dy: 0), .reject)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: 16, dy: 0), .reject)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: 20, dy: 10), .reject)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: 20, dy: -10), .reject)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: 80, dy: 0), .reject)

        // Vertical scroll (up or down) or 45-degree diagonal rejects so vertical scroll wins.
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: 0, dy: 16), .reject)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: 0, dy: -16), .reject)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: -14, dy: 14), .reject)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: -14, dy: -13), .reject)
        XCTAssertEqual(SwipeReplyMetrics.evaluateLock(dx: 14, dy: 14), .reject)
    }

    func testShouldBeginPanRequiresLeftwardDominanceAndRejectsRightward() {
        // Right-to-left (negative dx) dominates vertical: begins.
        XCTAssertTrue(SwipeReplyMetrics.shouldBeginPan(dx: -14, dy: 0))
        XCTAssertTrue(SwipeReplyMetrics.shouldBeginPan(dx: -20, dy: 10))
        XCTAssertTrue(SwipeReplyMetrics.shouldBeginPan(dx: -20, dy: -10))

        // Left-to-right (positive dx): NEVER begins.
        XCTAssertFalse(SwipeReplyMetrics.shouldBeginPan(dx: 14, dy: 0))
        XCTAssertFalse(SwipeReplyMetrics.shouldBeginPan(dx: 20, dy: 10))
        XCTAssertFalse(SwipeReplyMetrics.shouldBeginPan(dx: 20, dy: -10))
        XCTAssertFalse(SwipeReplyMetrics.shouldBeginPan(dx: 100, dy: 0))

        // Vertical / diagonal / zero: rejected.
        XCTAssertFalse(SwipeReplyMetrics.shouldBeginPan(dx: 0, dy: 0))
        XCTAssertFalse(SwipeReplyMetrics.shouldBeginPan(dx: -10, dy: 10))
        XCTAssertFalse(SwipeReplyMetrics.shouldBeginPan(dx: 10, dy: 10))
        XCTAssertFalse(SwipeReplyMetrics.shouldBeginPan(dx: 0, dy: 20))
    }

    // MARK: - Rubber-Band Physics & Progress (Right-to-Left Only)

    func testVisualOffsetLinearThenRubberBandedLeftwardAndZeroForRightward() {
        // Positive (left-to-right) and zero produce zero offset.
        XCTAssertEqual(SwipeReplyMetrics.visualOffset(rawTranslation: 0), 0)
        XCTAssertEqual(SwipeReplyMetrics.visualOffset(rawTranslation: 25), 0)
        XCTAssertEqual(SwipeReplyMetrics.visualOffset(rawTranslation: 100), 0)

        // Negative (right-to-left): 1:1 linear down to -triggerThreshold, then rubber-banded toward -maxTranslation.
        XCTAssertEqual(SwipeReplyMetrics.visualOffset(rawTranslation: -24), -24, accuracy: 0.001)
        XCTAssertEqual(
            SwipeReplyMetrics.visualOffset(rawTranslation: -SwipeReplyMetrics.triggerThreshold),
            -SwipeReplyMetrics.triggerThreshold,
            accuracy: 0.001
        )

        let over1 = SwipeReplyMetrics.visualOffset(rawTranslation: -80)
        let over2 = SwipeReplyMetrics.visualOffset(rawTranslation: -200)
        let huge = SwipeReplyMetrics.visualOffset(rawTranslation: -5_000)

        XCTAssertLessThan(over1, -SwipeReplyMetrics.triggerThreshold)
        XCTAssertLessThan(over2, over1)
        XCTAssertGreaterThan(over1, -80)
        XCTAssertGreaterThan(over2, -SwipeReplyMetrics.maxTranslation)
        XCTAssertGreaterThan(huge, -SwipeReplyMetrics.maxTranslation)
        XCTAssertLessThan(huge, -SwipeReplyMetrics.maxTranslation + 0.2)
    }

    func testProgressClampsToUnitIntervalForLeftwardAndZeroForRightward() {
        XCTAssertEqual(SwipeReplyMetrics.progress(rawTranslation: 100), 0)
        XCTAssertEqual(SwipeReplyMetrics.progress(rawTranslation: 10), 0)
        XCTAssertEqual(SwipeReplyMetrics.progress(rawTranslation: 0), 0)
        XCTAssertEqual(
            SwipeReplyMetrics.progress(rawTranslation: -SwipeReplyMetrics.triggerThreshold / 2),
            0.5,
            accuracy: 0.001
        )
        XCTAssertEqual(SwipeReplyMetrics.progress(rawTranslation: -SwipeReplyMetrics.triggerThreshold), 1)
        XCTAssertEqual(SwipeReplyMetrics.progress(rawTranslation: -200), 1)
    }

    func testTrailingBadgeGeometryAndReduceMotion() {
        // Normal bubble centers vertically regardless of touchY.
        XCTAssertEqual(SwipeReplyMetrics.badgeCenterY(touchY: 10, contentHeight: 60), 30, accuracy: 0.001)
        // Tall bubble anchors near touchY, clamped inside margins.
        XCTAssertEqual(SwipeReplyMetrics.badgeCenterY(touchY: 180, contentHeight: 400), 180, accuracy: 0.001)
        let margin = SwipeReplyMetrics.badgeSize / 2 + SwipeReplyMetrics.badgeVerticalPadding
        XCTAssertEqual(SwipeReplyMetrics.badgeCenterY(touchY: 2, contentHeight: 400), margin, accuracy: 0.001)
        XCTAssertEqual(SwipeReplyMetrics.badgeCenterY(touchY: 398, contentHeight: 400), 400 - margin, accuracy: 0.001)
        XCTAssertEqual(SwipeReplyMetrics.badgeCenterY(touchY: nil, contentHeight: 400), 200, accuracy: 0.001)

        // Badge alpha starts hidden and reaches full opacity before threshold.
        XCTAssertEqual(SwipeReplyMetrics.badgeAlpha(progress: 0), 0, accuracy: 0.001)
        XCTAssertEqual(SwipeReplyMetrics.badgeAlpha(progress: 0.05), 0, accuracy: 0.001)
        XCTAssertGreaterThan(SwipeReplyMetrics.badgeAlpha(progress: 0.4), 0.5)
        XCTAssertEqual(SwipeReplyMetrics.badgeAlpha(progress: 1.0), 1.0, accuracy: 0.001)

        // Badge scale pops on arm and stays 1.0 under Reduce Motion.
        XCTAssertLessThan(SwipeReplyMetrics.badgeScale(progress: 0.2, armed: false, reduceMotion: false), 0.7)
        XCTAssertEqual(SwipeReplyMetrics.badgeScale(progress: 1.0, armed: true, reduceMotion: false), 1.12, accuracy: 0.001)
        XCTAssertEqual(SwipeReplyMetrics.badgeScale(progress: 0.2, armed: false, reduceMotion: true), 1.0, accuracy: 0.001)
        XCTAssertEqual(SwipeReplyMetrics.badgeScale(progress: 1.0, armed: true, reduceMotion: true), 1.0, accuracy: 0.001)

        // Trailing badge center X moves cleanly into the right gap without overlapping the bubble.
        let rowWidth: CGFloat = 360
        let trailingCx = SwipeReplyMetrics.badgeCenterX(
            visualOffset: -SwipeReplyMetrics.triggerThreshold,
            progress: 1.0,
            contentWidth: rowWidth
        )
        XCTAssertEqual(trailingCx, rowWidth - 18, accuracy: 0.001)
        XCTAssertGreaterThan(trailingCx - SwipeReplyMetrics.badgeSize / 2, rowWidth - SwipeReplyMetrics.triggerThreshold)

        // Over-pull gently nudges the trailing badge deeper into the widened gap.
        let insetOver = SwipeReplyMetrics.badgeCenterInset(visualOffset: -64, progress: 1.0)
        XCTAssertGreaterThan(insetOver, 18)
    }

    // MARK: - State Machine (Right-to-Left Triggers, Left-to-Right Never Triggers)

    func testStateMachineLeftSwipeThresholdHapticAndRetreatRearm() {
        var s = SwipeReplyState()

        // Inactive updates do nothing.
        XCTAssertFalse(s.update(rawTranslation: -100))
        XCTAssertFalse(s.armed)

        s.begin()
        XCTAssertTrue(s.active)
        XCTAssertFalse(s.armed)

        // Below threshold: negative visualOffset, not armed, no haptic.
        XCTAssertFalse(s.update(rawTranslation: -30))
        XCTAssertFalse(s.armed)
        XCTAssertEqual(s.visualOffset, -30, accuracy: 0.001)
        XCTAssertEqual(s.progress, 30 / SwipeReplyMetrics.triggerThreshold, accuracy: 0.001)

        // Cross negative threshold: arms and fires haptic ONCE.
        XCTAssertTrue(s.update(rawTranslation: -SwipeReplyMetrics.triggerThreshold))
        XCTAssertTrue(s.armed)
        XCTAssertEqual(s.visualOffset, -SwipeReplyMetrics.triggerThreshold, accuracy: 0.001)

        // Continuing further left does not re-fire haptic, visualOffset rubber-bands negatively.
        XCTAssertFalse(s.update(rawTranslation: -80))
        XCTAssertTrue(s.armed)
        XCTAssertLessThan(s.visualOffset, -SwipeReplyMetrics.triggerThreshold)
        XCTAssertGreaterThan(s.visualOffset, -SwipeReplyMetrics.maxTranslation)

        // Small jitter above disarm magnitude stays armed without re-firing.
        XCTAssertFalse(s.update(rawTranslation: -(SwipeReplyMetrics.disarmThreshold + 1)))
        XCTAssertTrue(s.armed)

        // Dragging back toward zero below disarm magnitude disarms cleanly.
        XCTAssertFalse(s.update(rawTranslation: -(SwipeReplyMetrics.disarmThreshold - 1)))
        XCTAssertFalse(s.armed)

        // Overshooting past zero into positive clamps to 0 and NEVER arms.
        XCTAssertFalse(s.update(rawTranslation: 80))
        XCTAssertEqual(s.rawTranslation, 0)
        XCTAssertEqual(s.visualOffset, 0)
        XCTAssertEqual(s.progress, 0)
        XCTAssertFalse(s.armed)

        // Re-crossing negative threshold re-arms and fires haptic again.
        XCTAssertTrue(s.update(rawTranslation: -(SwipeReplyMetrics.triggerThreshold + 4)))
        XCTAssertTrue(s.armed)

        // Releasing while armed triggers reply and resets state.
        XCTAssertTrue(s.end())
        XCTAssertFalse(s.active)
        XCTAssertFalse(s.armed)
        XCTAssertEqual(s.rawTranslation, 0)
    }

    func testStateMachineLeftToRightSwipeNeverTriggersReply() {
        var s = SwipeReplyState()
        s.begin()
        XCTAssertFalse(s.update(rawTranslation: 30))
        XCTAssertFalse(s.update(rawTranslation: SwipeReplyMetrics.triggerThreshold))
        XCTAssertFalse(s.update(rawTranslation: 120))
        XCTAssertEqual(s.rawTranslation, 0)
        XCTAssertEqual(s.visualOffset, 0)
        XCTAssertEqual(s.progress, 0)
        XCTAssertFalse(s.armed)
        XCTAssertFalse(s.end(), "left-to-right swipe must NEVER trigger reply")
    }

    func testStateMachineRetreatReleaseAndCancelDoNotTriggerReply() {
        var s = SwipeReplyState()
        s.begin()
        XCTAssertTrue(s.update(rawTranslation: -60))
        XCTAssertFalse(s.update(rawTranslation: -20))
        XCTAssertFalse(s.armed)
        XCTAssertFalse(s.end(), "releasing after sliding back below disarm threshold must not trigger reply")

        s.begin()
        XCTAssertTrue(s.update(rawTranslation: -60))
        s.cancel()
        XCTAssertFalse(s.active)
        XCTAssertFalse(s.armed)
        XCTAssertEqual(s.rawTranslation, 0)
        XCTAssertFalse(s.end(), "cancelled swipe must not trigger reply")
    }

    // MARK: - Eligibility Rules

    func testEligibilityRules() {
        // Normal assistant and user messages are eligible.
        XCTAssertTrue(SwipeReplyMetrics.canReply(
            hasThread: true, isOptimistic: false, isStreaming: false, isEditing: false,
            role: .assistant, replyText: "Hello from Biny"
        ))
        XCTAssertTrue(SwipeReplyMetrics.canReply(
            hasThread: true, isOptimistic: false, isStreaming: false, isEditing: false,
            role: .user, replyText: "Check the logs"
        ))

        // No thread.
        XCTAssertFalse(SwipeReplyMetrics.canReply(
            hasThread: false, isOptimistic: false, isStreaming: false, isEditing: false,
            role: .assistant, replyText: "Hello"
        ))
        // Optimistic (unsent) message.
        XCTAssertFalse(SwipeReplyMetrics.canReply(
            hasThread: true, isOptimistic: true, isStreaming: false, isEditing: false,
            role: .user, replyText: "Sending..."
        ))
        // Currently streaming assistant reply.
        XCTAssertFalse(SwipeReplyMetrics.canReply(
            hasThread: true, isOptimistic: false, isStreaming: true, isEditing: false,
            role: .assistant, replyText: "Half written..."
        ))
        // Editing another message.
        XCTAssertFalse(SwipeReplyMetrics.canReply(
            hasThread: true, isOptimistic: false, isStreaming: false, isEditing: true,
            role: .assistant, replyText: "Hello"
        ))
        // System role.
        XCTAssertFalse(SwipeReplyMetrics.canReply(
            hasThread: true, isOptimistic: false, isStreaming: false, isEditing: false,
            role: .system, replyText: "System note"
        ))
        // Empty / work-only / widget-only bubble with no quotable text.
        XCTAssertFalse(SwipeReplyMetrics.canReply(
            hasThread: true, isOptimistic: false, isStreaming: false, isEditing: false,
            role: .assistant, replyText: nil
        ))
        XCTAssertFalse(SwipeReplyMetrics.canReply(
            hasThread: true, isOptimistic: false, isStreaming: false, isEditing: false,
            role: .assistant, replyText: "   \n\t  "
        ))
    }

    // MARK: - Keyboard Focus Token on ThreadModel.beginReply

    @MainActor
    func testBeginReplyIncrementsFocusTokenEvenWhenReReplyingToSameMessage() throws {
        let app = AppModel()
        let model = ThreadModel(threadId: "t1", app: app)
        let msg = try XCTUnwrap(ChatMessage(.object([
            "id": "m1",
            "threadId": "t1",
            "message": .object([
                "role": "assistant",
                "parts": .array([.object(["type": "text", "text": "First bubble"])]),
            ]),
        ])))
        let userMsg = try XCTUnwrap(ChatMessage(.object([
            "id": "u1",
            "threadId": "t1",
            "message": .object([
                "role": "user",
                "parts": .array([.object(["type": "text", "text": "Original prompt"])]),
            ]),
        ])))

        XCTAssertEqual(model.replyFocusToken, 0)

        // First swipe-reply sets replying and bumps focus token.
        model.beginReply(msg, text: "First bubble")
        XCTAssertEqual(model.replying, ReplyTo(messageId: "m1", threadId: "t1", role: .assistant, excerpt: "First bubble"))
        XCTAssertEqual(model.replyFocusToken, 1)

        // Swiping the EXACT same message again after keyboard was dismissed still bumps focus token.
        model.beginReply(msg, text: "First bubble")
        XCTAssertEqual(model.replying, ReplyTo(messageId: "m1", threadId: "t1", role: .assistant, excerpt: "First bubble"))
        XCTAssertEqual(model.replyFocusToken, 2)

        // Swiping a second bubble of the same multi-bubble assistant message quotes that bubble and bumps focus token.
        model.beginReply(msg, text: "Second bubble")
        XCTAssertEqual(model.replying?.excerpt, "Second bubble")
        XCTAssertEqual(model.replyFocusToken, 3)

        // Cancelling reply clears replying without bumping focus token.
        model.cancelReply()
        XCTAssertNil(model.replying)
        XCTAssertEqual(model.replyFocusToken, 3)

        // Optimistic message cannot trigger reply or bump focus token.
        let optimistic = ChatMessage(optimisticId: "optimistic-1", threadId: "t1", text: "draft", files: [])
        model.beginReply(optimistic, text: "draft")
        XCTAssertNil(model.replying)
        XCTAssertEqual(model.replyFocusToken, 3)

        // Editing blocks beginReply and does not bump focus token.
        model.beginEdit(userMsg)
        model.beginReply(msg, text: "First bubble")
        XCTAssertNil(model.replying)
        XCTAssertEqual(model.replyFocusToken, 3)

        model.cancelEdit()
        model.beginReply(msg, text: "First bubble")
        XCTAssertNotNil(model.replying)
        XCTAssertEqual(model.replyFocusToken, 4)

        // Taking reply on send clears replying without bumping focus token.
        XCTAssertNotNil(model.takeReply())
        XCTAssertNil(model.replying)
        XCTAssertEqual(model.replyFocusToken, 4)
    }
}
