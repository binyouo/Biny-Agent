import XCTest
@testable import Biny

/// The session chip under a personal-agent message: which session a
/// message stands for, and how its status reads.
final class PersonalSessionChipTests: XCTestCase {
    private func json(_ s: String) -> JSONValue { JSONValue.parse(s)! }

    private func bash(_ command: String, output: String) -> Part {
        Part(json(#"{"type":"tool-Bash","toolCallId":"c1","state":"output-available","input":{"command":\#(String(reflecting: command))},"output":\#(String(reflecting: output))}"#))
    }

    func testReadsTheRunAndThreadANoticeNames() {
        let n = PersonalNotice(json(#"{"type":"message","runId":"r1","threadId":"t9","status":"done","title":"Flights"}"#))
        let refs = PersonalSessionRef.find(notice: n, parts: [], ownThread: "main")
        XCTAssertEqual(refs, [PersonalSessionRef(threadId: "t9", runId: "r1", title: "Flights", noticeStatus: "done")])
    }

    func testAMessageWithNothingBehindItHasNoChip() {
        // An ack, a herdr-stopped fallback, a budget notice: no run, no thread.
        XCTAssertTrue(PersonalSessionRef.find(notice: PersonalNotice(json(#"{"type":"message","status":"progress","title":"biny"}"#)), parts: [], ownThread: "main").isEmpty)
        XCTAssertTrue(PersonalSessionRef.find(notice: nil, parts: [], ownThread: "main").isEmpty)
        // A routine's reply draws its own card.
        XCTAssertTrue(PersonalSessionRef.find(notice: PersonalNotice(json(#"{"type":"routine","threadId":"t2"}"#)), parts: [], ownThread: "main").isEmpty)
        // A message never links to the conversation it is in.
        XCTAssertTrue(PersonalSessionRef.find(notice: PersonalNotice(json(#"{"type":"inbound","threadId":"main"}"#)), parts: [], ownThread: "main").isEmpty)
    }

    func testFindsWorkTheTurnDispatchedItself() {
        let out = #"Dispatched "Book a hotel" (run 3f2a-91) to thread th_abc123. Its conclusion will be posted to the main conversation when it finishes."#
        let parts = [
            bash(#"biny personal dispatch --title "Book a hotel" "Find and book…""#, output: out),
            // The same words in some other command's output are not a dispatch.
            bash("cat notes.txt", output: #"Dispatched "Old" (run x) to thread y."#),
        ]
        let refs = PersonalSessionRef.find(notice: nil, parts: parts, ownThread: "main")
        XCTAssertEqual(refs, [PersonalSessionRef(threadId: "th_abc123", runId: "3f2a-91", title: "Book a hotel", noticeStatus: "running")])
    }

    func testEachSessionOnce() {
        let n = PersonalNotice(json(#"{"type":"inbound","runId":"r1","threadId":"t1","status":"running"}"#))
        let parts = [bash("biny personal dispatch x", output: #"Dispatched "X" (run r1) to thread t1."#)]
        XCTAssertEqual(PersonalSessionRef.find(notice: n, parts: parts, ownThread: "main").count, 1)
    }

    func testStatusFollowsTheRunThenTheThread() {
        let run = { (s: String) in BackgroundRun(self.json(#"{"id":"r1","status":"\#(s)","threadId":"t1"}"#)) }
        XCTAssertEqual(PersonalSessionPhase.resolve(run: run("waiting"), noticeStatus: "running", generating: false, loaded: true), .waiting)
        XCTAssertEqual(PersonalSessionPhase.resolve(run: run("done"), noticeStatus: "running", generating: false, loaded: true), .done)
        XCTAssertEqual(PersonalSessionPhase.resolve(run: run("failed"), noticeStatus: nil, generating: false, loaded: true), .failed)
        // A turn going in the thread is running, whatever was last recorded.
        XCTAssertEqual(PersonalSessionPhase.resolve(run: run("done"), noticeStatus: "done", generating: true, loaded: true), .running)
    }

    func testWithoutARunTheNoticeStandsIn() {
        // Before the list arrives the notice's word is taken…
        XCTAssertEqual(PersonalSessionPhase.resolve(run: nil, noticeStatus: "running", generating: false, loaded: false), .running)
        // …after it, a "running" nobody confirms is just idle.
        XCTAssertEqual(PersonalSessionPhase.resolve(run: nil, noticeStatus: "running", generating: false, loaded: true), .idle)
        XCTAssertEqual(PersonalSessionPhase.resolve(run: nil, noticeStatus: "done", generating: false, loaded: true), .done)
        XCTAssertEqual(PersonalSessionPhase.resolve(run: nil, noticeStatus: nil, generating: false, loaded: true), .idle)
    }

    @MainActor
    func testAReportNamingOnlyItsRunOpensOnceTheRunIsKnown() {
        let store = PersonalRunStore()
        let ref = PersonalSessionRef(threadId: nil, runId: "r1", title: nil, noticeStatus: "done")
        XCTAssertNil(store.threadId(for: ref))
        XCTAssertEqual(store.threadId(for: PersonalSessionRef(threadId: "t5", runId: "r1")), "t5")
    }

    // MARK: What a tap does

    private func run(_ status: String, thread: String?) -> BackgroundRun {
        let t = thread.map { #","threadId":"\#($0)""# } ?? ""
        return BackgroundRun(json(#"{"id":"r1","status":"\#(status)"\#(t)}"#))!
    }

    private func state(_ ref: PersonalSessionRef, run: BackgroundRun? = nil, loaded: Bool = true, gone: Bool = false,
                       pane: PersonalSessionChipState.Pane = .unknown, _ status: ConnectionStatus) -> PersonalSessionChipState {
        PersonalSessionChipState.resolve(ref: ref, run: run, runsLoaded: loaded, runGone: gone, pane: pane, status: status)
    }

    private let named = PersonalSessionRef(threadId: "t9", runId: "r1", title: "herdr · biny", noticeStatus: "done")
    private let runOnly = PersonalSessionRef(threadId: nil, runId: "r1", title: "herdr · biny", noticeStatus: "done")

    func testOnlineAChipWithAThreadOpensIt() {
        // The thread the notice names, run listed or not.
        XCTAssertEqual(state(named, run: run("done", thread: "t9"), .online), .open(threadId: "t9"))
        XCTAssertEqual(state(named, run: nil, .online), .open(threadId: "t9"))
        XCTAssertEqual(state(named, run: nil, loaded: false, .online), .open(threadId: "t9"))
        // A notice that names only its run opens the run's thread.
        XCTAssertEqual(state(runOnly, run: run("done", thread: "t4"), .online), .open(threadId: "t4"))
    }

    func testNotOnlineTheChipSaysSoInsteadOfDoingNothing() {
        // Connecting (the first second after launch, coming back to the
        // foreground) and offline both leave a chip with a thread tappable
        // for a hint, never a silent disabled button.
        for status: ConnectionStatus in [.connecting, .offline("Reconnecting…"), .unpaired] {
            XCTAssertEqual(state(named, run: run("done", thread: "t9"), status), .offline, "\(status)")
            XCTAssertEqual(state(named, run: nil, loaded: false, status), .offline, "\(status)")
            XCTAssertEqual(state(runOnly, run: run("running", thread: "t4"), status), .offline, "\(status)")
            // Nothing known yet and no way to ask: still says why.
            XCTAssertEqual(state(runOnly, run: nil, loaded: false, status), .offline, "\(status)")
        }
        XCTAssertEqual(PersonalSessionChipState.offlineHint(.connecting), String(localized: "Connecting to your Mac…"))
        XCTAssertEqual(PersonalSessionChipState.offlineHint(.offline("x")), String(localized: "Your Mac is offline"))
    }

    func testARunThatIsGoneOrHasNoThreadIsGreyedOut() {
        for status: ConnectionStatus in [.online, .connecting, .offline("x")] {
            // The Mac answered 404 for the run.
            XCTAssertEqual(state(runOnly, run: nil, loaded: false, gone: true, status), .unavailable, "\(status)")
            // The list came back and the run is not in it.
            XCTAssertEqual(state(runOnly, run: nil, loaded: true, status), .unavailable, "\(status)")
            // The run is there but never got a thread.
            XCTAssertEqual(state(runOnly, run: run("done", thread: nil), status), .unavailable, "\(status)")
            XCTAssertEqual(state(runOnly, run: run("failed", thread: nil), loaded: false, status), .unavailable, "\(status)")
        }
    }

    func testOnlineAndNotAskedYetThereIsNoChipYet() {
        XCTAssertEqual(state(runOnly, run: nil, loaded: false, .online), .resolving)
    }

    // MARK: A herdr chat behind the message

    private let herdrNotice = #"{"type":"message","runId":"r1","threadId":"t9","status":"done","title":"herdr · biny","herdrPaneId":"w1:p2","herdrWorkspaceId":"w1"}"#
    private let followUp = PersonalSessionRef(threadId: "t9", runId: "r1", title: "herdr · biny", noticeStatus: "done", paneId: "w1:p2", workspaceId: "w1")

    func testANoticeAboutAHerdrChatNamesThePane() {
        let refs = PersonalSessionRef.find(notice: PersonalNotice(json(herdrNotice)), parts: [], ownThread: "main")
        XCTAssertEqual(refs, [followUp])
        // "The herdr chat stopped" with no run to follow up still links the chat.
        let bare = PersonalNotice(json(#"{"type":"message","status":"progress","title":"biny","herdrPaneId":"w1:p2"}"#))
        let only = PersonalSessionRef.find(notice: bare, parts: [], ownThread: "main")
        XCTAssertEqual(only.map(\.paneId), ["w1:p2"])
        XCTAssertEqual(only.first?.id, "herdr:w1:p2")
    }

    func testAMessageSavedBeforePanesWereSentStillParsesAsBefore() {
        let old = PersonalSessionRef.find(notice: PersonalNotice(json(#"{"type":"message","runId":"r1","threadId":"t9","status":"done","title":"herdr · biny"}"#)), parts: [], ownThread: "main")
        XCTAssertEqual(old, [named])
        XCTAssertNil(old.first?.paneId)
        // An empty id is no pane.
        XCTAssertNil(PersonalNotice(json(#"{"type":"message","runId":"r1","herdrPaneId":""}"#))?.herdrPaneId)
    }

    func testWithAPaneTheChipOpensTheHerdrChat() {
        for pane: PersonalSessionChipState.Pane in [.present, .unknown] {
            XCTAssertEqual(state(followUp, run: run("done", thread: "t9"), pane: pane, .online), .openAgent(paneId: "w1:p2"), "\(pane)")
            // Even before the run list answers, or once the Mac forgot the run.
            XCTAssertEqual(state(followUp, run: nil, loaded: false, pane: pane, .online), .openAgent(paneId: "w1:p2"), "\(pane)")
            XCTAssertEqual(state(followUp, run: nil, gone: true, pane: pane, .online), .openAgent(paneId: "w1:p2"), "\(pane)")
        }
        let paneOnly = PersonalSessionRef(threadId: nil, runId: nil, title: "biny", noticeStatus: "progress", paneId: "w1:p2")
        XCTAssertEqual(state(paneOnly, run: nil, loaded: false, pane: .unknown, .online), .openAgent(paneId: "w1:p2"))
    }

    func testWithoutAPaneTheChipOpensTheThreadAsBefore() {
        for pane: PersonalSessionChipState.Pane in [.present, .gone, .unknown, .unsupported] {
            XCTAssertEqual(state(named, run: run("done", thread: "t9"), pane: pane, .online), .open(threadId: "t9"), "\(pane)")
            XCTAssertEqual(state(runOnly, run: run("done", thread: "t4"), pane: pane, .online), .open(threadId: "t4"), "\(pane)")
        }
    }

    func testAClosedHerdrChatIsUnavailable() {
        XCTAssertEqual(state(followUp, run: run("done", thread: "t9"), pane: .gone, .online), .unavailable)
        let paneOnly = PersonalSessionRef(threadId: nil, runId: nil, title: "biny", noticeStatus: "progress", paneId: "w1:p2")
        XCTAssertEqual(state(paneOnly, run: nil, pane: .gone, .online), .unavailable)
    }

    /// A routed message Biny only told you about ("设备报警通知", a Discord
    /// channel) is a run that finished with no thread: nothing to open, so
    /// no chip, rather than a grey "Unavailable" under every one (Discord:
    /// tangcuyu).
    func testARunWithNothingToOpenShowsNoChip() {
        let s = state(runOnly, run: run("done", thread: nil), pane: .unknown, .online)
        XCTAssertEqual(s, .unavailable)
        XCTAssertFalse(s.shows)
        XCTAssertFalse(state(runOnly, run: nil, gone: true, pane: .unknown, .online).shows)
        XCTAssertFalse(PersonalSessionChipState.resolving.shows)
        XCTAssertTrue(PersonalSessionChipState.open(threadId: "t9").shows)
        XCTAssertTrue(PersonalSessionChipState.openAgent(paneId: "w1:p2").shows)
        XCTAssertTrue(PersonalSessionChipState.offline.shows)
    }

    func testAHerdrChipOfflineSaysSo() {
        for status: ConnectionStatus in [.connecting, .offline("x")] {
            XCTAssertEqual(state(followUp, run: run("done", thread: "t9"), pane: .unknown, status), .offline, "\(status)")
        }
    }

    func testAMacWithoutHerdrOpensTheBinySessionInstead() {
        XCTAssertEqual(state(followUp, run: run("done", thread: "t9"), pane: .unsupported, .online), .open(threadId: "t9"))
        let paneOnly = PersonalSessionRef(threadId: nil, runId: nil, title: "biny", noticeStatus: "progress", paneId: "w1:p2")
        XCTAssertEqual(state(paneOnly, run: nil, pane: .unsupported, .online), .unavailable)
    }

    @MainActor
    func testNoAgentsMeansUnsupported() {
        XCTAssertEqual(PersonalSessionChipState.pane("w1:p2", in: nil), .unsupported)
    }
}
