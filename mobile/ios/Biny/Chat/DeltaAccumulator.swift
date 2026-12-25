// Port of src/lib/deltaAccumulator.ts: applies message_delta batches in seq
// order, buffers gaps, and keeps the streamed message ahead of the lagging
// DB snapshots that message_updated carries.

import Foundation

struct MessageDelta: Sendable {
    let type: String
    let seq: Int
    let streamEpoch: String?
    let explicitPartIndex: Int?
    let json: JSONValue

    init?(_ json: JSONValue) {
        guard let type = json["type"]?.string else { return nil }
        self.type = type
        seq = json["seq"]?.int ?? 0
        if let ep = json["streamEpoch"]?.string, !ep.isEmpty {
            streamEpoch = ep
        } else {
            streamEpoch = nil
        }
        explicitPartIndex = json["partIndex"]?.int
        self.json = json
    }
}

/// Exponential backoff matching Android's GapResync (3 s -> 60 s).
struct GapResync: Sendable {
    static let debounceNs: UInt64 = 300_000_000
    static let baseSeconds: TimeInterval = 3
    static let maxSeconds: TimeInterval = 60

    private var last: [String: Date] = [:]
    private var tries: [String: Int] = [:]

    mutating func due(_ id: String, now: Date = Date()) -> Bool {
        let n = tries[id] ?? 0
        let wait = n == 0 ? 0 : min(Self.maxSeconds, Self.baseSeconds * pow(2, Double(min(n - 1, 5))))
        if let prev = last[id], now.timeIntervalSince(prev) < wait { return false }
        last[id] = now
        tries[id] = n + 1
        if last.count > 32, let drop = last.keys.first(where: { $0 != id }) {
            last.removeValue(forKey: drop)
            tries.removeValue(forKey: drop)
        }
        return true
    }

    mutating func reset(_ id: String) {
        last.removeValue(forKey: id)
        tries.removeValue(forKey: id)
    }

    mutating func resetAll() {
        last.removeAll()
        tries.removeAll()
    }

    func count(_ id: String) -> Int { tries[id] ?? 0 }
}

/// A reply still comes in on a page that says nothing runs: the page took
/// the turn for over, or never heard it begin, and showed Send where Stop
/// belongs until the turn ended (Discord: Blues, after a compaction). It
/// then asks the computer, whose answer sets the flag. What trails a turn's
/// real end does not ask, and an answer that changes nothing is asked for
/// less and less.
struct MissedTurn: Sendable {
    static let settle: TimeInterval = 3
    /// The deltas only a running turn sends; metadata and a tool's late
    /// output also come after its end.
    static let output: Set<String> = ["text_append", "part_add", "tool_input_append"]

    private var ask = GapResync()
    private var ranAt: Date?

    /// Output came in while the page's flag was `generating`: ask now?
    mutating func due(generating: Bool, now: Date = Date()) -> Bool {
        if generating {
            ranAt = now
            ask.resetAll()
            return false
        }
        if let ranAt, now.timeIntervalSince(ranAt) < Self.settle { return false }
        return ask.due("turn", now: now)
    }
}

struct DeltaAccumulator: Sendable {
    static let maxStreamingTail = 100_000
    static let maxPendingDeltas = 512

    private(set) var message: ChatMessage
    private(set) var epoch: String?
    private(set) var lastSeq = 0
    private var seeded = false
    private var pending: [Int: MessageDelta] = [:]
    private var orphanStreaming: [String: [MessageDelta]] = [:]

    static func watermark(of message: ChatMessage) -> (epoch: String?, seq: Int, hasSeq: Bool) {
        let rawEpoch = message.metadata.raw["streamEpoch"]?.string
        let epoch = (rawEpoch?.isEmpty == false) ? rawEpoch : nil
        if let rawSeq = message.metadata.raw["streamSeq"]?.int, rawSeq >= 0 {
            return (epoch, rawSeq, true)
        }
        return (epoch, 0, false)
    }

    private static func isOutOfBand(_ d: MessageDelta) -> Bool {
        if d.type == "tool_output_streaming" { return true }
        return d.type == "part_update" && d.explicitPartIndex == -1 && !(d.json["toolCallId"]?.string?.isEmpty ?? true)
    }

    init(message: ChatMessage) {
        self.message = message
        let wm = Self.watermark(of: message)
        epoch = wm.epoch
        lastSeq = wm.seq
        seeded = wm.hasSeq
    }

    /// True whenever at least one delta is queued behind a missing sequence number.
    var hasGap: Bool { !pending.isEmpty }
    var pendingCount: Int { pending.count }

    /// A delta that never arrived (the socket dropped mid-turn) leaves every
    /// later one waiting in `pending` for good: the reasoning stops at its
    /// first token and the tool rows spin until the turn's final snapshot.
    /// Past this many waiting deltas the gap is not a reordering; the owner
    /// refetches immediately (smaller gaps still recover via the 300 ms timer).
    var isStalled: Bool { pending.count >= 20 }

    /// Apply a batch; returns true when the message changed.
    mutating func apply(_ deltas: [MessageDelta]) -> Bool {
        var changed = false
        for d in deltas.sorted(by: { $0.seq < $1.seq }) {
            if Self.isOutOfBand(d) {
                if let de = d.streamEpoch, let cur = epoch, de != cur { continue }
                changed = applyOne(d) || changed
                continue
            }
            if let de = d.streamEpoch {
                if epoch == nil {
                    epoch = de
                } else if de != epoch {
                    continue
                }
            }
            if (lastSeq > 0 || seeded) && d.seq <= lastSeq { continue }
            if (lastSeq > 0 || seeded) && d.seq > lastSeq + 1 {
                if pending[d.seq] != nil || pending.count < Self.maxPendingDeltas {
                    pending[d.seq] = d
                }
                continue
            }
            changed = applyOne(d) || changed
            lastSeq = d.seq
            if drainPending() { changed = true }
        }
        return changed
    }

    private mutating func drainPending() -> Bool {
        var changed = false
        while let next = pending.removeValue(forKey: lastSeq + 1) {
            changed = applyOne(next) || changed
            lastSeq = next.seq
        }
        return changed
    }

    private func resolveIndex(_ d: MessageDelta) -> Int? {
        let idx = d.json["partIndex"]?.int ?? -1
        if idx >= 0 && idx < message.parts.count { return idx }
        if let callId = d.json["toolCallId"]?.string {
            return message.parts.firstIndex { $0.toolCallId == callId }
        }
        return nil
    }

    private mutating func applyOne(_ d: MessageDelta) -> Bool {
        switch d.type {
        case "text_append":
            // Desktop rule (src/lib/deltaAccumulator.ts): a text delta only ever
            // grows an existing text/reasoning part. Parts are created by
            // part_add alone, never by an append that missed its target.
            let idx = d.json["partIndex"]?.int ?? -1
            guard idx >= 0, idx < message.parts.count,
                  message.parts[idx].kind == .text || message.parts[idx].kind == .reasoning else { return false }
            message.parts[idx].text += d.json["text"]?.string ?? ""
            message.parts[idx].state = "streaming"
            return true
        case "text_done":
            guard let idx = resolveIndex(d) else { return false }
            message.parts[idx].state = "done"
            return true
        case "part_add":
            guard let pj = d.json["part"] else { return false }
            let p = Part(pj, index: message.parts.count)
            if let callId = p.toolCallId, !callId.isEmpty,
               message.parts.contains(where: { $0.toolCallId == callId }) {
                return false
            }
            if let explicit = d.explicitPartIndex, explicit >= 0, explicit < message.parts.count {
                return false
            }
            message.parts.append(p)
            if let callId = p.toolCallId, let queued = orphanStreaming.removeValue(forKey: callId) {
                for q in queued { _ = applyOne(q) }
            }
            return true
        case "part_update":
            guard let idx = resolveIndex(d), let updates = d.json["updates"] else { return false }
            // Desktop rule: updates land on the live part (Object.assign).
            // `raw` is the part as it was added, so a rebuild from it would
            // drop everything the appends and output sets accumulated since;
            // carry those fields over unless this update replaces them.
            let old = message.parts[idx]
            let merged = old.raw.merging(updates)
            var p = Part(merged, index: idx)
            if updates["input"] == nil { p.input = old.input }
            if updates["output"] == nil { p.output = old.output }
            if updates["state"] == nil { p.state = old.state }
            if updates["errorText"] == nil { p.errorText = old.errorText }
            p.streamingOutput = old.streamingOutput
            message.parts[idx] = p
            return true
        case "tool_input_append":
            guard let idx = resolveIndex(d), let key = d.json["inputKey"]?.string else { return false }
            let text = d.json["text"]?.string ?? ""
            var obj = message.parts[idx].input.object ?? [:]
            obj[key] = .string((obj[key]?.string ?? "") + text)
            message.parts[idx].input = .object(obj)
            return true
        case "tool_output_set":
            guard let idx = resolveIndex(d) else { return false }
            if let out = d.json["output"] { message.parts[idx].output = ToolOutputMarkers.strip(out) }
            if let st = d.json["state"]?.string { message.parts[idx].state = st }
            if let e = d.json["errorText"]?.string { message.parts[idx].errorText = e }
            // The terminal transition carries only the final NON-STRING args
            // (server.ts: strings already arrived in full through the append
            // path). Merge them in, as the desktop does; replacing the input
            // with them threw the command/description away until the turn's
            // final snapshot refilled it ("Ran" with nothing after it while
            // the thread was generating).
            if let input = d.json["input"], input.object != nil {
                message.parts[idx].input = message.parts[idx].input.merging(input)
            }
            Self.mergeACPFlags(into: &message.parts[idx], from: d.json)
            return true
        case "tool_output_streaming":
            guard let stream = d.json["stream"] else { return false }
            guard let idx = resolveIndex(d) else {
                if let callId = d.json["toolCallId"]?.string { orphanStreaming[callId, default: []].append(d) }
                return false
            }
            var so = message.parts[idx].streamingOutput ?? StreamingOutput()
            if let out = stream["stdout"]?.string { so.stdout = Self.tail(so.stdout + out) }
            if let err = stream["stderr"]?.string { so.stderr = Self.tail(so.stderr + err) }
            message.parts[idx].streamingOutput = so
            return true
        case "metadata_update":
            guard let m = d.json["metadata"] else { return false }
            message.metadata.merge(m)
            return true
        default:
            return false
        }
    }

    private static func tail(_ s: String) -> String {
        s.count > maxStreamingTail ? String(s.suffix(maxStreamingTail)) : s
    }

    /// A streaming row whose message_added never came (the socket was down
    /// when it went out: Discord, Asty, after a long compaction), first seen
    /// in a fetch. The deltas buffered for it wait as behind a gap, and the
    /// fetched row steps over them, as `reconcile` does for any gap.
    mutating func adopt(_ early: [MessageDelta], row: ChatMessage) {
        let wm = Self.watermark(of: row)
        if wm.hasSeq || wm.epoch != nil {
            reconcile(snapshot: row, authoritative: true)
            _ = apply(early)
            return
        }
        for d in early where !Self.isOutOfBand(d) {
            if pending[d.seq] != nil || pending.count < Self.maxPendingDeltas {
                pending[d.seq] = d
            }
        }
        reconcile(snapshot: row, authoritative: true)
    }

    private mutating func mergeMetadataAndTools(from snapshot: ChatMessage, appendTrailing: Bool) {
        if var obj = snapshot.metadata.raw.object {
            obj.removeValue(forKey: "streamEpoch")
            obj.removeValue(forKey: "streamSeq")
            message.metadata.merge(.object(obj))
        } else {
            message.metadata.merge(snapshot.metadata.raw)
        }
        for sp in snapshot.parts where sp.isTool {
            if let idx = message.parts.firstIndex(where: { $0.toolCallId == sp.toolCallId && sp.toolCallId != nil }) {
                if message.parts[idx].state != sp.state && !Self.regresses(message.parts[idx].state, sp.state) {
                    message.parts[idx].state = sp.state
                    message.parts[idx].output = sp.output
                    message.parts[idx].errorText = sp.errorText
                }
                message.parts[idx].input = message.parts[idx].input.merging(sp.input)
                Self.mergeACPFlags(into: &message.parts[idx], from: sp.raw)
            }
        }
        if appendTrailing && snapshot.parts.count > message.parts.count {
            for sp in snapshot.parts[message.parts.count...] {
                var p = sp
                p.index = message.parts.count
                message.parts.append(p)
            }
        }
    }

    private func carryingLiveToolParts(into snapshot: ChatMessage) -> ChatMessage {
        var next = snapshot
        for i in next.parts.indices {
            if let old = message.parts.first(where: { $0.toolCallId == next.parts[i].toolCallId && $0.toolCallId != nil }) {
                next.parts[i].streamingOutput = old.streamingOutput
                if Self.regresses(old.state, next.parts[i].state) {
                    next.parts[i].state = old.state
                    next.parts[i].output = old.output
                    next.parts[i].errorText = old.errorText
                }
                Self.mergeACPFlags(into: &next.parts[i], from: old.raw)
            }
        }
        return next
    }

    private static func mergeACPFlags(into part: inout Part, from source: JSONValue) {
        var patch: [String: JSONValue] = [:]
        if part.raw["parentToolCallId"]?.string?.isEmpty != false,
           let parent = source["parentToolCallId"]?.string, !parent.isEmpty {
            patch["parentToolCallId"] = .string(parent)
        }
        if part.raw["asyncAgentLaunched"]?.bool != true,
           source["asyncAgentLaunched"]?.bool == true {
            patch["asyncAgentLaunched"] = .bool(true)
        }
        if !patch.isEmpty {
            part.raw = part.raw.merging(.object(patch))
        }
    }

    /// message_updated / message_sync / fetched snapshot reconciliation.
    /// Uses authoritative (streamEpoch, streamSeq) watermarks whenever supplied
    /// by the server so pending deltas above snapSeq are replayed losslessly.
    mutating func reconcile(snapshot: ChatMessage, authoritative: Bool) {
        let wm = Self.watermark(of: snapshot)
        if let se = wm.epoch, let cur = epoch, se != cur {
            message = snapshot
            epoch = se
            lastSeq = wm.seq
            seeded = wm.hasSeq
            pending.removeAll()
            orphanStreaming.removeAll()
            return
        }
        if wm.hasSeq && (wm.seq > 0 || wm.epoch != nil) {
            if epoch == nil { epoch = wm.epoch }
            seeded = true
            if let cur = epoch {
                pending = pending.filter { $0.value.streamEpoch == nil || $0.value.streamEpoch == cur }
            }
            if wm.seq < lastSeq {
                mergeMetadataAndTools(from: snapshot, appendTrailing: false)
                return
            }
            message = carryingLiveToolParts(into: snapshot)
            lastSeq = wm.seq
            pending = pending.filter { $0.key > wm.seq }
            _ = drainPending()
            return
        }
        if epoch == nil { epoch = wm.epoch }

        let accText = message.parts.reduce(0) { $0 + $1.text.count }
        let snapText = snapshot.parts.reduce(0) { $0 + $1.text.count }
        let ahead = lastSeq > 0 && accText >= snapText && message.parts.count >= snapshot.parts.count
        if ahead && !authoritative {
            mergeMetadataAndTools(from: snapshot, appendTrailing: true)
        } else {
            var finished: [MessageDelta] = []
            if authoritative, let newest = pending.keys.max() {
                lastSeq = max(lastSeq, newest)
                finished = pending.values
                    .filter { $0.type == "tool_output_set" && Self.isTerminal($0.json["state"]?.string) }
                    .sorted { $0.seq < $1.seq }
                pending.removeAll()
            }
            message = carryingLiveToolParts(into: snapshot)
            for d in finished {
                guard let idx = resolveIndex(d), message.parts[idx].isTool, !Self.isTerminal(message.parts[idx].state) else { continue }
                _ = applyOne(d)
            }
        }
    }

    static func isTerminal(_ state: String?) -> Bool {
        state == "output-available" || state == "output-error" || state == "output-denied"
    }

    /// A snapshot older than the stream would put a finished tool back to running.
    static func regresses(_ from: String?, _ to: String?) -> Bool { isTerminal(from) && !isTerminal(to) }
}
