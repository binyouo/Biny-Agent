import Foundation

// The iOS 27.2 SDK marks Date's `<=` and `>=` @backDeployed(before: iOS
// 27.2): on a device reporting 27.2 the app calls Foundation's own copy
// instead of the inlined fallback. Early iPadOS 27.2 betas (24B5089g) do
// not have that copy, so the call jumped to address 0 and the app died
// (an iPad crashed closing Settings, in ChatView.noteUnrequested). These
// shadow the imported operators in this module, so every comparison here
// stays inlined and never reaches for the missing symbol.
extension Date {
    static func <= (lhs: Date, rhs: Date) -> Bool {
        lhs.timeIntervalSinceReferenceDate <= rhs.timeIntervalSinceReferenceDate
    }

    static func >= (lhs: Date, rhs: Date) -> Bool {
        lhs.timeIntervalSinceReferenceDate >= rhs.timeIntervalSinceReferenceDate
    }
}
