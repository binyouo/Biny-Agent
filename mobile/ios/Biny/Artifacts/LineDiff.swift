// Line-level diff for the Changes view. Common prefix/suffix are peeled
// off first, then Myers O((N+M)D) shortest-edit-script over what is left;
// diffs exceeding `maxEditDistance` edits fall back to "all removed, all
// added" so memory stays bounded on completely unrelated huge files.

import Foundation

enum LineDiff {
    enum Op: Sendable, Equatable { case equal, insert, delete }

    struct Line: Identifiable, Sendable, Equatable {
        let id: Int
        let op: Op
        let text: String
        let oldNumber: Int?
        let newNumber: Int?
    }

    /// One row of a rendered diff: a line, or a folded run of unchanged lines.
    enum Row: Identifiable, Sendable, Equatable {
        case line(Line)
        case gap(id: Int, count: Int)

        var id: String {
            switch self {
            case .line(let l): return "l\(l.id)"
            case .gap(let id, _): return "g\(id)"
            }
        }
    }

    static func lines(_ text: String) -> [Substring] {
        // Scan UTF-8 bytes directly for 0x0A ('\n') instead of Character-level
        // grapheme segmentation (~10x faster on multi-thousand-line files).
        // Matches Swift's `split(separator: "\n")` behavior by not splitting
        // inside a "\r\n" grapheme cluster.
        let utf8 = text.utf8
        if utf8.isEmpty { return [] }
        var parts: [Substring] = []
        parts.reserveCapacity(max(8, utf8.count / 40))
        var start = utf8.startIndex
        var i = start
        var prev: UInt8 = 0
        let end = utf8.endIndex
        while i < end {
            let b = utf8[i]
            if b == 0x0A && prev != 0x0D {
                parts.append(text[start..<i])
                i = utf8.index(after: i)
                start = i
                prev = 0
                continue
            }
            prev = b
            i = utf8.index(after: i)
        }
        if start < end {
            parts.append(text[start..<end])
        }
        return parts
    }

    static func counts(_ old: String, _ new: String) -> (added: Int, removed: Int) {
        let a = lines(old), b = lines(new)
        let (pre, suf) = commonEdges(a, b)
        let ma = a[pre..<(a.count - suf)]
        let mb = b[pre..<(b.count - suf)]
        if ma.isEmpty { return (mb.count, 0) }
        if mb.isEmpty { return (0, ma.count) }
        // Myers edit distance d satisfies: removed + added = d, added - removed = m - n.
        if let d = myersDistance(Array(ma), Array(mb)) {
            let added = (d + mb.count - ma.count) / 2
            let removed = d - added
            return (added, removed)
        }
        return (mb.count, ma.count)
    }

    @inline(__always)
    private static func bytesEqual(_ x: Substring, _ y: Substring) -> Bool {
        if x.utf8.count != y.utf8.count { return false }
        let fast: Bool? = x.utf8.withContiguousStorageIfAvailable { bx in
            y.utf8.withContiguousStorageIfAvailable { by in
                if bx.count == 0 { return true }
                return memcmp(bx.baseAddress!, by.baseAddress!, bx.count) == 0
            }
        } ?? nil
        return fast ?? x.utf8.elementsEqual(y.utf8)
    }

    private static func commonEdges(_ a: [Substring], _ b: [Substring]) -> (pre: Int, suf: Int) {
        var pre = 0
        while pre < a.count, pre < b.count, (bytesEqual(a[pre], b[pre]) || a[pre] == b[pre]) { pre += 1 }
        var suf = 0
        while suf < a.count - pre, suf < b.count - pre,
              (bytesEqual(a[a.count - 1 - suf], b[b.count - 1 - suf]) || a[a.count - 1 - suf] == b[b.count - 1 - suf]) {
            suf += 1
        }
        return (pre, suf)
    }

    /// Raw UTF-8 byte key for O(1) line interning on ASCII inputs (avoids ICU
    /// canonical Unicode normalization on every hash & comparison in Myers).
    private struct RawUTF8Slice: Hashable {
        let sub: Substring
        let h: UInt64
        init(_ s: Substring) {
            self.sub = s
            var hash: UInt64 = 14695981039346656037
            let computed = s.utf8.withContiguousStorageIfAvailable { buf -> UInt64 in
                var x: UInt64 = 14695981039346656037
                for b in buf { x = (x ^ UInt64(b)) &* 1099511628211 }
                return x
            }
            if let computed {
                hash = computed
            } else {
                for b in s.utf8 { hash = (hash ^ UInt64(b)) &* 1099511628211 }
            }
            self.h = hash
        }
        func hash(into hasher: inout Hasher) { hasher.combine(h) }
        static func == (lhs: RawUTF8Slice, rhs: RawUTF8Slice) -> Bool {
            lhs.h == rhs.h && LineDiff.bytesEqual(lhs.sub, rhs.sub)
        }
    }

    /// Interns line slices to compact Int32 IDs so Myers compares integers (1 cycle)
    /// instead of running Unicode canonical string comparison inside the snake loop.
    private static func intern(_ a: [Substring], _ b: [Substring]) -> ([Int32], [Int32]) {
        let allASCII = a.allSatisfy { s in s.utf8.withContiguousStorageIfAvailable { buf in !buf.contains(where: { $0 >= 0x80 }) } ?? s.utf8.allSatisfy { $0 < 0x80 } }
            && b.allSatisfy { s in s.utf8.withContiguousStorageIfAvailable { buf in !buf.contains(where: { $0 >= 0x80 }) } ?? s.utf8.allSatisfy { $0 < 0x80 } }
        var idA = [Int32](repeating: 0, count: a.count)
        var idB = [Int32](repeating: 0, count: b.count)
        var nextID: Int32 = 1
        if allASCII {
            var map: [RawUTF8Slice: Int32] = [:]
            map.reserveCapacity(a.count + b.count / 4)
            for i in 0..<a.count {
                let key = RawUTF8Slice(a[i])
                if let id = map[key] { idA[i] = id } else { map[key] = nextID; idA[i] = nextID; nextID += 1 }
            }
            for i in 0..<b.count {
                let key = RawUTF8Slice(b[i])
                if let id = map[key] { idB[i] = id } else { map[key] = nextID; idB[i] = nextID; nextID += 1 }
            }
        } else {
            var map: [Substring: Int32] = [:]
            map.reserveCapacity(a.count + b.count / 4)
            for i in 0..<a.count {
                let s = a[i]
                if let id = map[s] { idA[i] = id } else { map[s] = nextID; idA[i] = nextID; nextID += 1 }
            }
            for i in 0..<b.count {
                let s = b[i]
                if let id = map[s] { idB[i] = id } else { map[s] = nextID; idB[i] = nextID; nextID += 1 }
            }
        }
        return (idA, idB)
    }

    private static func myersDistance(_ a: [Substring], _ b: [Substring]) -> Int? {
        let n = a.count, m = b.count
        let (idA, idB) = intern(a, b)
        let maxD = min(n + m, maxEditDistance)
        let offset = maxD
        var v = [Int32](repeating: 0, count: 2 * maxD + 1)
        return idA.withUnsafeBufferPointer { pa in
            idB.withUnsafeBufferPointer { pb in
                v.withUnsafeMutableBufferPointer { pv in
                    for d in 0...maxD {
                        var k = -d
                        while k <= d {
                            var x: Int
                            if k == -d || (k != d && pv[offset + k - 1] < pv[offset + k + 1]) {
                                x = Int(pv[offset + k + 1])
                            } else {
                                x = Int(pv[offset + k - 1]) + 1
                            }
                            var y = x - k
                            while x < n && y < m && pa[x] == pb[y] {
                                x += 1
                                y += 1
                            }
                            pv[offset + k] = Int32(x)
                            if x >= n && y >= m { return d }
                            k += 2
                        }
                    }
                    return nil
                }
            }
        }
    }

    static func diff(_ old: String, _ new: String) -> [Line] {
        let a = lines(old), b = lines(new)
        let (pre, suf) = commonEdges(a, b)

        var ops: [(Op, Substring)] = []
        ops.reserveCapacity(a.count + b.count)
        for i in 0..<pre { ops.append((.equal, a[i])) }
        ops += middle(Array(a[pre..<(a.count - suf)]), Array(b[pre..<(b.count - suf)]))
        for i in (a.count - suf)..<a.count { ops.append((.equal, a[i])) }

        var out: [Line] = []
        out.reserveCapacity(ops.count)
        var oldNo = 1, newNo = 1
        for (i, (op, text)) in ops.enumerated() {
            switch op {
            case .equal:
                out.append(Line(id: i, op: .equal, text: String(text), oldNumber: oldNo, newNumber: newNo))
                oldNo += 1; newNo += 1
            case .delete:
                out.append(Line(id: i, op: .delete, text: String(text), oldNumber: oldNo, newNumber: nil))
                oldNo += 1
            case .insert:
                out.append(Line(id: i, op: .insert, text: String(text), oldNumber: nil, newNumber: newNo))
                newNo += 1
            }
        }
        return out
    }

    /// Bounds Myers edit-distance search so worst-case trace memory stays <= ~16 MB
    /// even on unrelated 50k-line files, while diffs with <= 2,048 edited lines run
    /// in O((N+M)D) instead of O(N*M).
    private static let maxEditDistance = 2048

    private static func middle(_ a: [Substring], _ b: [Substring]) -> [(Op, Substring)] {
        if a.isEmpty { return b.map { (.insert, $0) } }
        if b.isEmpty { return a.map { (.delete, $0) } }
        let n = a.count, m = b.count
        let (idA, idB) = intern(a, b)
        let maxD = min(n + m, maxEditDistance)
        let offset = maxD
        var v = [Int32](repeating: 0, count: 2 * maxD + 1)
        var trace: [[Int32]] = []
        trace.reserveCapacity(min(maxD + 1, 64))
        var foundD = -1

        idA.withUnsafeBufferPointer { pa in
            idB.withUnsafeBufferPointer { pb in
                v.withUnsafeMutableBufferPointer { pv in
                    for d in 0...maxD {
                        trace.append(Array(pv[(offset - d)...(offset + d)]))
                        var k = -d
                        while k <= d {
                            var x: Int
                            if k == -d || (k != d && pv[offset + k - 1] < pv[offset + k + 1]) {
                                x = Int(pv[offset + k + 1]) // down (insert from b)
                            } else {
                                x = Int(pv[offset + k - 1]) + 1 // right (delete from a)
                            }
                            var y = x - k
                            while x < n && y < m && pa[x] == pb[y] {
                                x += 1
                                y += 1
                            }
                            pv[offset + k] = Int32(x)
                            if x >= n && y >= m {
                                foundD = d
                                break
                            }
                            k += 2
                        }
                        if foundD >= 0 { break }
                    }
                }
            }
        }

        guard foundD >= 0 else {
            return a.map { (.delete, $0) } + b.map { (.insert, $0) }
        }

        var rev: [(Op, Int)] = []
        rev.reserveCapacity(n + m)
        var x = n, y = m
        if foundD > 0 {
            for d in stride(from: foundD, through: 1, by: -1) {
                let snap = trace[d]
                let k = x - y
                let prevK: Int
                if k == -d || (k != d && snap[d + k - 1] < snap[d + k + 1]) {
                    prevK = k + 1
                } else {
                    prevK = k - 1
                }
                let prevX = Int(snap[d + prevK])
                let prevY = prevX - prevK
                while x > prevX && y > prevY {
                    x -= 1
                    y -= 1
                    rev.append((.equal, x))
                }
                if x == prevX {
                    y -= 1
                    rev.append((.insert, y))
                } else {
                    x -= 1
                    rev.append((.delete, x))
                }
            }
        }
        while x > 0 && y > 0 {
            x -= 1
            y -= 1
            rev.append((.equal, x))
        }

        // Emit forward, grouping deletions before insertions within each hunk.
        var out: [(Op, Substring)] = []
        out.reserveCapacity(rev.count)
        var dels: [(Op, Substring)] = []
        var adds: [(Op, Substring)] = []
        @inline(__always) func flush() {
            if !dels.isEmpty { out.append(contentsOf: dels); dels.removeAll(keepingCapacity: true) }
            if !adds.isEmpty { out.append(contentsOf: adds); adds.removeAll(keepingCapacity: true) }
        }
        for (op, idx) in rev.reversed() {
            switch op {
            case .equal:
                flush()
                out.append((.equal, a[idx]))
            case .delete:
                dels.append((.delete, a[idx]))
            case .insert:
                adds.append((.insert, b[idx]))
            }
        }
        flush()
        return out
    }

    /// Fold long unchanged runs down to `context` lines either side of a change.
    static func rows(_ lines: [Line], context: Int = 3) -> [Row] {
        guard lines.contains(where: { $0.op != .equal }) else {
            return lines.map { .line($0) }
        }
        var keep = [Bool](repeating: false, count: lines.count)
        for (i, l) in lines.enumerated() where l.op != .equal {
            for k in max(0, i - context)...min(lines.count - 1, i + context) { keep[k] = true }
        }
        var rows: [Row] = []
        var i = 0
        var gapId = 0
        while i < lines.count {
            if keep[i] {
                rows.append(.line(lines[i])); i += 1
            } else {
                var j = i
                while j < lines.count, !keep[j] { j += 1 }
                rows.append(.gap(id: gapId, count: j - i))
                gapId += 1
                i = j
            }
        }
        return rows
    }
}
